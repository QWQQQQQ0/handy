// ChatMessage[] → LLMMessage[] 的唯一转换出口。
//
// 此前三处各自手写了一遍同样的 mapper（tool-loop 的 historyMsgs / agentMessages、
// free-agent 的 chatMessages），都漏了两样东西：
//   1. toolCallName —— LLMMessage 里定义了、google.ts/openai.ts 读了，但全项目无写入处。
//      Gemini 按 functionResponse.name 配对工具结果，一直是空串。
//   2. reasoning_content —— types/message.ts 注明 MiMo 等思考模型必须回传，否则 400。
//
// toolCallName 不落库：assistant 行的 tool_calls JSON 里带 function.name，
// 按 toolCallId 反查即可，无需加列。

import type { ChatMessage, LLMMessage } from '@/types/message';

export interface BuildLLMHistoryOptions {
  /** true = 保留 _agentInternal 消息（FreeAgent 用）；false = 过滤掉（工具循环默认） */
  includeInternal: boolean;
}

/**
 * 构建发给 LLM 的消息数组。
 *
 * 保证：
 * - 不含 role:'system'（系统提示由 apiStreamCompat 另行注入）
 * - 每条 role:'tool' 同时带 toolCallId 与 toolCallName（跨适配器配对键不同，缺一即残）
 * - reasoning_content 原样透传
 */
export function buildLLMHistory(
  messages: ChatMessage[],
  opts: BuildLLMHistoryOptions,
): LLMMessage[] {
  // toolCallId → 工具名。必须按 id 配对，不能按相邻：
  // request_agent 路径会在 assistant 的 toolCalls 与其 tool 结果之间插入一条内部 assistant。
  const toolCallNameById = new Map<string, string>();
  for (const m of messages) {
    if (m.role !== 'assistant' || !m.toolCalls) continue;
    for (const tc of m.toolCalls) {
      const name = tc?.function?.name;
      if (tc?.id && name) toolCallNameById.set(tc.id, name);
    }
  }

  const out: LLMMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (!opts.includeInternal && m._agentInternal) continue;

    // ChatMessage.content 是 MessageContent（string | ContentPart[]），直接兼容 LLMMessage.content
    const content: LLMMessage['content'] =
      typeof m.content === 'string' ? m.content
      : Array.isArray(m.content) ? m.content
      : '';

    const base: LLMMessage = { role: m.role, content };
    if (m.reasoning_content) base.reasoning_content = m.reasoning_content;
    if (m.role === 'assistant' && m.toolCalls) base.toolCalls = m.toolCalls;
    if (m.role === 'tool' && m.toolCallId) {
      base.toolCallId = m.toolCallId;
      const name = toolCallNameById.get(m.toolCallId);
      if (name) base.toolCallName = name;
    }
    out.push(base);
  }
  return out;
}
