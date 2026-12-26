// LLM Gateway — 统一的 LLM 调用入口。
// 所有 Agent API 都通过此类调用大模型，不直接接触 Adapter 层。
// 负责：适配器管理、系统提示构建、长度检查、调用缓存、图片保存。

import { OpenAIAdapter } from '@/adapters/openai';
import { AnthropicAdapter } from '@/adapters/anthropic';
import { GoogleAdapter } from '@/adapters/google';
import type { LLMAdapter } from '@/adapters/types';
import { TRUNCATED_MARKER } from '@/adapters/types';
import type { LLMMessage, ToolCallResponse } from '@/types/message';
import type { ProviderConfig } from '@/types/provider';
import { parseToolArgs } from '@/utils/content';
import systemPrompts from '@/config/system-prompts.json';
import { getOverrideSync } from '@/services/prompt-override-cache';

/** 取生效提示正文（STEP 6 覆盖层）：同步缓存命中用 override，否则出厂默认。缓存未加载=零影响。 */
function promptOf(key: string): string {
  return getOverrideSync(key) ?? (systemPrompts as Record<string, string>)[key] ?? '';
}
// LLM 缓存存储和命中检查已全部移至前端 client.ts
import type { IModelService } from '@/interfaces/model-service';
import { saveImagesBeforeLLMCall } from '@/utils/save-images';

// ── Scenario（从 model-call-service 迁移，保持兼容） ──

export enum ModelScenario {
  chat = 'chat',
  desktopAutomation = 'desktopAutomation',
  webAutomation = 'webAutomation',
  phoneAutomation = 'phoneAutomation',
  watcher = 'watcher',
  watcherResponse = 'watcherResponse',
  recorderAnalysis = 'recorderAnalysis',
  raw = 'raw',
  codeGeneration = 'codeGeneration',
  codeIteration = 'codeIteration',
  adminAgent = 'adminAgent',
  complexityJudge = 'complexityJudge',
  taskDecomposer = 'taskDecomposer',
  taskVerifier = 'taskVerifier',
  docAgent = 'docAgent',
  webAgent = 'webAgent',
  codeAgent = 'codeAgent',
  freeAgent = 'freeAgent',
  projectAgent = 'projectAgent',
  /** 上下文压缩摘要生成（compact_context / 超限自救） */
  compaction = 'compaction',
}

export interface LengthCheckResult {
  ok: boolean;
  estimatedTokens: number;
  maxTokens: number;
  warning?: string;
}

export const MAX_TOKENS_PER_SCENARIO: Record<ModelScenario, number> = {
  [ModelScenario.desktopAutomation]: 16000,
  [ModelScenario.webAutomation]: 16000,
  [ModelScenario.phoneAutomation]: 16000,
  [ModelScenario.chat]: 96000,
  [ModelScenario.watcher]: 8000,
  [ModelScenario.watcherResponse]: 8000,
  [ModelScenario.recorderAnalysis]: 8000,
  [ModelScenario.raw]: 96000,
  [ModelScenario.codeGeneration]: 96000,
  [ModelScenario.codeIteration]: 96000,
  [ModelScenario.taskDecomposer]: 4000,
  [ModelScenario.taskVerifier]: 8000,
  [ModelScenario.docAgent]: 32000,
  [ModelScenario.webAgent]: 96000,
  [ModelScenario.codeAgent]: 96000,
  [ModelScenario.freeAgent]: 96000,
  [ModelScenario.projectAgent]: 96000,
  [ModelScenario.adminAgent]: 16000,
  [ModelScenario.complexityJudge]: 8000,
  [ModelScenario.compaction]: 96000,
};

// ── 缓存响应拆分 ──

export function splitCachedResponse(text: string): string[] {
  const markers = ['__REASONING__:', '__TOOLS__:', '__ERROR__:'];
  const parts: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    let earliest = -1;
    let markerLen = 0;
    for (const marker of markers) {
      const idx = remaining.indexOf(marker);
      if (idx >= 0 && (earliest < 0 || idx < earliest)) {
        earliest = idx;
        markerLen = marker.length;
      }
    }
    if (earliest < 0) {
      if (remaining.length > 0) parts.push(remaining);
      break;
    }
    if (earliest > 0) parts.push(remaining.substring(0, earliest));
    const afterMarker = remaining.substring(earliest);
    let nextMarker = -1;
    for (const marker of markers) {
      const idx = afterMarker.indexOf(marker, markerLen);
      if (idx >= 0 && (nextMarker < 0 || idx < nextMarker)) nextMarker = idx;
    }
    if (nextMarker < 0) { parts.push(afterMarker); break; }
    parts.push(afterMarker.substring(0, nextMarker));
    remaining = afterMarker.substring(nextMarker);
  }
  return parts.filter(p => p.length > 0);
}

// ── LLM 请求哈希 ──

export function computeLLMRequestHash(
  messages: LLMMessage[],
  tools: Record<string, unknown>[] | undefined,
  model: string,
  providerType: string,
): { hash: string; requestText: string } {
  const input = JSON.stringify({ messages, tools, model, providerType });
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
  }
  return { hash: `llm_${Math.abs(hash).toString(36)}`, requestText: input };
}

// ── 日志工具 ──

let _prevRequestSig = '';

function summarizeContent(content: LLMMessage['content']): string {
  if (content == null) return 'null';
  if (typeof content === 'string') {
    const preview = content.length > 120 ? content.substring(0, 120) + '...' : content;
    return `str(${content.length}) "${preview.replace(/\n/g, '\\n')}"`;
  }
  const parts = (content as Array<{ type: string; text?: string; image_url?: { url: string } }>).map(p => {
    if (p.type === 'text') return `text(${p.text?.length ?? 0})`;
    const url = p.image_url?.url ?? '';
    const len = url.startsWith('data:') ? url.length - url.indexOf(',') - 1 : url.length;
    return `image(base64:${len})`;
  });
  return `[${parts.join(', ')}]`;
}

function msgSignature(m: LLMMessage): string {
  const parts: string[] = [m.role];
  if (m.toolCallId) parts.push(`tcid:${m.toolCallId}`);
  if (m.toolCallName) parts.push(`tcname:${m.toolCallName}`);
  if (m.toolCalls) parts.push(`tc:${m.toolCalls.length}`);
  if (m.content != null) parts.push(summarizeContent(m.content));
  return parts.join('|');
}

function logRequest(
  provider: string,
  model: string,
  scenario: string,
  messages: LLMMessage[],
  tools: Record<string, unknown>[] | undefined,
) {
  const sig = messages.map(msgSignature).join('\n');
  const isSame = sig === _prevRequestSig;
  const header = `[LLM→] ${provider}/${model} scenario=${scenario} msgs=${messages.length} tools=${tools?.length ?? 0}`;
  if (isSame) { console.log(`${header} (unchanged)`); return; }
  const prevLines = _prevRequestSig.split('\n');
  const newLines = sig.split('\n');
  const minLen = Math.min(prevLines.length, newLines.length);
  let diffStart = 0;
  for (let i = 0; i < minLen; i++) {
    if (prevLines[i] !== newLines[i]) { diffStart = i; break; }
    diffStart = i + 1;
  }
  console.log(`${header} — ${diffStart} unchanged, +${messages.length - diffStart} new`);
  for (let i = diffStart; i < messages.length; i++) {
    const m = messages[i];
    console.log(`  [${i}] ${m.role}: ${summarizeContent(m.content)}`);
    if (m.toolCalls && m.toolCalls.length > 0) {
      for (const tc of m.toolCalls) {
        const fn = tc.function;
        const args = fn.arguments.length > 100 ? fn.arguments.substring(0, 100) + '...' : fn.arguments;
        console.log(`    → ${fn.name}(${args})`);
      }
    }
  }
  _prevRequestSig = sig;
}

// ── Token 估算（独立函数，供 gateway 之外的调用方复用：压缩触发判定等） ──

/**
 * 单个图片段记账字符数（≈1000 tokens）。
 * 不按 base64 长度算：既避免旧实现把大图封顶到 8000 的严重低估，
 * 也避免 base64/2 造成的病态放大。
 */
export const IMAGE_CHARS_PER_PART = 2000;

/** 估算一段消息列表的 token 数（chars/2 启发式） */
export function estimateTokensOf(messages: LLMMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    const c = m.content;
    if (typeof c === 'string') {
      chars += c.length;
    } else if (Array.isArray(c)) {
      for (const part of c) {
        if (part && typeof part === 'object' && 'type' in part) {
          if (part.type === 'text') chars += part.text?.length ?? 0;
          else if (part.type === 'image_url') chars += IMAGE_CHARS_PER_PART;
          else chars += IMAGE_CHARS_PER_PART;
        }
      }
    }
    if (m.toolCalls) chars += JSON.stringify(m.toolCalls).length;
  }
  return Math.floor(chars / 2);
}

// ── 长度超限错误识别（供调用方做「压缩后重试」判定） ──

/** checkLength 失败告警的固定前缀，勿改文案 */
export const LENGTH_LIMIT_PREFIX = '内容过长';

export function isLengthLimitError(msg: string | null | undefined): boolean {
  return typeof msg === 'string' && msg.startsWith(LENGTH_LIMIT_PREFIX);
}

// ── LlmGateway ──

export class LlmGateway implements IModelService {
  private _adapters: Record<string, LLMAdapter>;

  constructor() {
    this._adapters = {
      openai: new OpenAIAdapter(),
      anthropic: new AnthropicAdapter(),
      google: new GoogleAdapter(),
    };
  }

  // ── 系统提示构建 ──

  buildSystemPrompt(scenario: ModelScenario, goal = '', extra?: string, requiredTool = false): string {
    let base: string;
    switch (scenario) {
      case ModelScenario.chat:
        base = extra ? `${promptOf('chat')}\n\n${extra}` : promptOf('chat');
        break;
      case ModelScenario.desktopAutomation:
        base = promptOf('desktopAutomation').replaceAll('{goal}', goal);
        break;
      case ModelScenario.webAutomation:
        base = promptOf('webAutomation').replaceAll('{goal}', goal);
        break;
      case ModelScenario.phoneAutomation:
        base = promptOf('phoneAutomation').replaceAll('{goal}', goal);
        break;
      case ModelScenario.watcherResponse:
        base = promptOf('watcherResponse').replaceAll('{goal}', goal);
        break;
      case ModelScenario.watcher:
      case ModelScenario.raw:
        base = extra ?? '';
        break;
      case ModelScenario.recorderAnalysis:
        base = promptOf('recorderAnalysis') ?? '';
        break;
      case ModelScenario.codeGeneration:
        base = promptOf('codeGeneration');
        break;
      case ModelScenario.codeIteration:
        base = promptOf('codeIteration');
        break;
      case ModelScenario.adminAgent:
        base = promptOf('adminAgent').replace('{tools_list}', extra ?? '');
        break;
      case ModelScenario.complexityJudge:
        base = promptOf('complexityJudge').replace('{user_request}', goal).replace('{existing_tools}', extra ?? '');
        break;
      case ModelScenario.taskDecomposer:
        base = promptOf('taskDecomposer');
        break;
      case ModelScenario.taskVerifier:
        base = promptOf('taskVerifier');
        break;
      case ModelScenario.docAgent:
        base = promptOf('docAgent') || promptOf('chat');
        break;
      case ModelScenario.webAgent:
        base = promptOf('webAutomation').replaceAll('{goal}', goal);
        break;
      case ModelScenario.codeAgent:
        base = promptOf('codeAgent') || promptOf('chat');
        break;
      case ModelScenario.freeAgent:
        base = promptOf('freeAgent') || promptOf('chat');
        break;
      case ModelScenario.projectAgent:
        base = promptOf('projectAgent') || promptOf('codeAgent') || promptOf('chat');
        break;
      case ModelScenario.compaction:
        base = promptOf('contextCompaction');
        break;
    }
    if (requiredTool) {
      return `${base}\n\nYou MUST respond ONLY with function calls — do not output any text.`;
    }
    return base;
  }

  withSystemPrompt(messages: LLMMessage[], systemPrompt: string): LLMMessage[] {
    if (systemPrompt.length === 0) return messages;
    return [{ role: 'system', content: systemPrompt }, ...messages];
  }

  // ── Tokens 估算 ──

  estimateTokens(messages: LLMMessage[]): number {
    return estimateTokensOf(messages);
  }

  checkLength(scenario: ModelScenario, messages: LLMMessage[]): LengthCheckResult {
    const maxTokens = MAX_TOKENS_PER_SCENARIO[scenario] ?? 32000;
    const estimated = this.estimateTokens(messages);
    if (estimated > maxTokens) {
      return { ok: false, estimatedTokens: estimated, maxTokens, warning: `${LENGTH_LIMIT_PREFIX}：预估 ${estimated} tokens，上限 ${maxTokens} tokens。` };
    }
    return { ok: true, estimatedTokens: estimated, maxTokens };
  }

  // ── 核心：流式 LLM 调用 ──

  async *chatStream(params: {
    scenario: ModelScenario;
    messages: LLMMessage[];
    provider: ProviderConfig;
    apiKey: string;
    tools?: Record<string, unknown>[];
    goal?: string;
    skipCache?: boolean;
  }): AsyncGenerator<string> {
    const { scenario, messages, provider, apiKey, tools, goal = '' } = params;
    // LLM 缓存全局禁用
    const skipCache = true;

    const supportsTools = provider.supportsTools !== false;
    const adapterTools = supportsTools ? tools : undefined;

    // 系统提示词已由前端注入，后端只处理不支持 tools 的模型的工具格式化
    let fullMessages = messages;
    if (!supportsTools && tools && tools.length > 0) {
      fullMessages = [...messages, { role: 'system' as const, content: formatToolsForPrompt(tools) }];
    }

    // 调用 LLM 之前扫描消息中的截图并保存到本地
    saveImagesBeforeLLMCall(fullMessages);

    console.log('[LlmGateway] ▶', JSON.parse(JSON.stringify({
      scenario, provider: provider.type + '/' + provider.model,
      messageCount: fullMessages.length, tools: adapterTools?.length, goal,
      thinkingMode: provider.thinkingMode,
    })));

    const check = this.checkLength(scenario, fullMessages);
    if (!check.ok) {
      yield `__ERROR__:${check.warning}`;
      return;
    }

    const adapter = this._adapters[provider.type];
    if (!adapter) { yield `__ERROR__:Unknown provider type: ${provider.type}`; return; }

    // 记录完整的请求内容 + 模型信息（含增量 diff）
    logRequest(provider.type, provider.model, scenario, fullMessages, adapterTools);

    const stream = adapter.chat({
      messages: fullMessages,
      model: provider.model,
      apiKey,
      baseUrl: provider.baseUrl,
      tools: adapterTools,
      thinkingMode: provider.thinkingMode,
      maxOutputTokens: provider.maxOutputTokens,
    });

    let fullResponse = '';
    for await (const chunk of stream) {
      fullResponse += chunk;
      yield chunk;
    }

    console.log('[LlmGateway] ◀', { responseLen: fullResponse.length });
    // LLM 缓存存储已移至前端 client.ts，后端只负责 cache hit 检查
  }

  // ── 核心：工具调用 ──

  async callWithTools(params: {
    scenario: ModelScenario;
    messages: LLMMessage[];
    provider: ProviderConfig;
    apiKey: string;
    tools: Record<string, unknown>[];
    goal?: string;
    requiredTool?: boolean;
    skipCache?: boolean;
  }): Promise<ToolCallResponse> {
    const { scenario, messages, provider, apiKey, tools, goal = '', requiredTool = false } = params;
    // LLM 缓存全局禁用
    const stream = this.chatStream({ scenario, messages, provider, apiKey, tools, goal, skipCache: true });

    let toolJson: string | undefined;
    let responseText = '';
    let reasoningContent = '';
    for await (const chunk of stream) {
      if (chunk.startsWith('__TOOLS__:')) {
        const m = chunk.match(/__TOOLS__:(\[[\s\S]*\])/);
        toolJson = m ? m[1] : chunk.substring(10);
      } else if (chunk.startsWith('__ERROR__:')) {
        throw new Error(chunk.substring(10));
      } else if (chunk.startsWith('__REASONING__:')) {
        reasoningContent += chunk.substring(14);
      } else if (chunk.startsWith(TRUNCATED_MARKER)) {
        // 输出被截断标记，不进文本
      } else {
        responseText += chunk;
      }
    }

    if (toolJson == null) {
      if (requiredTool) throw new Error('No tool calls in response');
      return { toolCalls: [], assistantMessage: { role: 'assistant', content: responseText || null, reasoning_content: reasoningContent || undefined } };
    }

    const list = JSON.parse(toolJson) as Array<Record<string, unknown>>;
    const toolCallObjs = list.map((tc) => ({
      id: tc['id'] as string,
      type: 'function' as const,
      function: {
        name: (tc['function'] as Record<string, unknown>)['name'] as string,
        arguments: (tc['function'] as Record<string, unknown>)['arguments'] as string,
      },
    }));
    const results = toolCallObjs.map((tc) => {
      // 参数残缺（输出被截断）时必须报错，不能拿 {} 去执行工具
      const parsed = parseToolArgs(tc.function.arguments);
      if (!parsed.ok) throw new Error(`${tc.function.name}: ${parsed.error}`);
      return {
        id: tc.id,
        name: tc.function.name,
        arguments: parsed.args,
      };
    });

    const assistantMessage: LLMMessage = { role: 'assistant', content: responseText || null, toolCalls: toolCallObjs, reasoning_content: reasoningContent || undefined };
    console.debug(`[LlmGateway] callWithTools: hasRC=${!!reasoningContent}, rcLen=${reasoningContent.length}, tools=${results.map(t=>t.name).join(',')}`);
    return { toolCalls: results, assistantMessage };
  }

  dispose(): void { /* no explicit cleanup needed */ }
}

// ── Tools 格式化（不支持原生 tools 的模型） ──

function formatToolsForPrompt(tools: Record<string, unknown>[]): string {
  const toolDescs = tools.map((t) => {
    const func = t['function'] as Record<string, unknown>;
    return { name: func['name'], description: func['description'], parameters: func['parameters'] };
  });
  return (
    '\n\n## Available Tools\n\n' +
    'You have access to the following tools. To use a tool, you MUST respond with ONLY a tool call in this format:\n\n' +
    '<tool_call>\n{"name": "<tool_name>", "arguments": {<params>}}\n</tool_call>\n\n' +
    JSON.stringify(toolDescs, null, 2)
  );
}
