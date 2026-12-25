// 冒烟：工具注册面 + buildLLMHistory 的 toolCallName/reasoning_content 补齐
// 运行: npx tsx test/compaction-smoke.test.ts

import { ChatToolsSkill } from '../src/skills/chat-tools';
import { buildLLMHistory } from '../src/stores/chat/build-llm-history';
import { estimateTokensOf, isLengthLimitError, LENGTH_LIMIT_PREFIX } from '../src/services/llm-gateway/gateway';
import type { ChatMessage } from '../src/types/message';

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.log(`  ✗ ${name} ${detail}`); }
}

console.log('\n[1] compact_context 工具定义与可见性');
{
  const skill = new ChatToolsSkill();
  const names = skill.tools.map((t) => t.name);
  check('tools 里含 compact_context', names.includes('compact_context'), `实际: ${names.join(',')}`);
  const cc = skill.tools.find((t) => t.name === 'compact_context')!;
  check('有 description（非空）', typeof cc.description === 'string' && cc.description.length > 20);
  check('有中文名', cc.nameCn === '压缩上下文', `实际: ${cc.nameCn}`);
  check('有 returns 说明', typeof cc.returns === 'string' && cc.returns.includes('compacted'));
  const props = (cc.parameters as { properties?: Record<string, unknown> }).properties || {};
  check('参数含 keep_recent / focus', 'keep_recent' in props && 'focus' in props, `实际: ${Object.keys(props).join(',')}`);
}

console.log('\n[2] buildLLMHistory 补 toolCallName（Gemini 配对键）');
{
  const msgs: ChatMessage[] = [
    { id: 'u1', conversationId: 'c', role: 'user', content: '打开文件', timestamp: '1', status: 'done' },
    {
      id: 'a1', conversationId: 'c', role: 'assistant', content: '', timestamp: '2', status: 'done',
      toolCalls: [
        { id: 'tcA', function: { name: 'read_file', arguments: '{}' } },
        { id: 'tcB', function: { name: 'grep_files', arguments: '{}' } },
      ],
      reasoning_content: '先读文件再搜',
    },
    { id: 't1', conversationId: 'c', role: 'tool', content: '文件内容', toolCallId: 'tcA', timestamp: '3', status: 'done' },
    { id: 't2', conversationId: 'c', role: 'tool', content: '搜索结果', toolCallId: 'tcB', timestamp: '4', status: 'done' },
  ];
  const out = buildLLMHistory(msgs, { includeInternal: false });
  const toolMsgs = out.filter((m) => m.role === 'tool');
  check('toolCallName 已补齐 (tcA)', toolMsgs[0]?.toolCallName === 'read_file', `实际: ${toolMsgs[0]?.toolCallName}`);
  check('toolCallName 已补齐 (tcB)', toolMsgs[1]?.toolCallName === 'grep_files', `实际: ${toolMsgs[1]?.toolCallName}`);
  check('reasoning_content 已透传', out.find((m) => m.role === 'assistant')?.reasoning_content === '先读文件再搜');
  check('system 消息被过滤', out.every((m) => m.role !== 'system'));
}

console.log('\n[3] buildLLMHistory 过滤 _agentInternal');
{
  const msgs: ChatMessage[] = [
    { id: 'a1', conversationId: 'c', role: 'assistant', content: 'x', timestamp: '1', status: 'done' },
    { id: 'a2', conversationId: 'c', role: 'assistant', content: '内部', timestamp: '2', status: 'done', _agentInternal: true },
  ];
  check('includeInternal:false 过滤掉内部消息', buildLLMHistory(msgs, { includeInternal: false }).length === 1);
  check('includeInternal:true 保留内部消息', buildLLMHistory(msgs, { includeInternal: true }).length === 2);
}

console.log('\n[4] estimateTokens 修准（不再 8000 封顶）');
{
  const big = 'x'.repeat(50000);
  const est = estimateTokensOf([{ role: 'tool', content: big }]);
  check('5 万字工具结果按全长估算', est > 20000, `实际: ${est} tokens`);
  const estOld = Math.floor(Math.min(50000, 8000) / 2);
  check('（旧实现会低估到 ' + estOld + '）', est !== estOld);

  const withImage = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'A'.repeat(200000) } }] }];
  const estImg = estimateTokensOf(withImage as never);
  check('图片段按固定 2000 字符记账', estImg === 1000, `实际: ${estImg}`);
}

console.log('\n[5] 长度错误识别');
{
  check('识别 checkLength 告警', isLengthLimitError(`${LENGTH_LIMIT_PREFIX}：预估 99999 tokens，上限 96000 tokens。`));
  check('不误判普通错误', !isLengthLimitError('API key invalid'));
  check('空值安全', !isLengthLimitError(undefined) && !isLengthLimitError(null));
}

console.log(failures === 0 ? '\n全部通过 ✅' : `\n${failures} 项失败 ❌`);
process.exit(failures === 0 ? 0 : 1);
