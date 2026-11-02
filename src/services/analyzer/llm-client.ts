// LLM calling, response parsing, and JSON repair.

import type { IModelService } from '@/interfaces/model-service';
import type { ProviderConfig } from '@/types/provider';
import type { LLMAnalysisResult, ParsedRefineResponse, ParsedTemplatePayload } from './types';
import { ModelScenario } from '@/services/llm-gateway/gateway';

/**
 * 逐字符修复 LLM 返回的 JSON 中未转义的双引号
 */
export function fixUnescapedQuotes(jsonStr: string): string {
  let result = '';
  let inString = false;
  let i = 0;

  while (i < jsonStr.length) {
    const ch = jsonStr[i];

    if (ch === '\\' && inString) {
      result += ch;
      i++;
      if (i < jsonStr.length) {
        result += jsonStr[i];
        i++;
      }
      continue;
    }

    if (ch === '"') {
      if (!inString) {
        inString = true;
        result += ch;
      } else {
        const next = i + 1 < jsonStr.length ? jsonStr[i + 1] : '';
        if (next === '' || next === ',' || next === ':' || next === ']' || next === '}' || next === '\n' || next === '\r' || next === ' ' || next === '\t') {
          inString = false;
          result += ch;
        } else {
          result += '\\"';
        }
      }
    } else {
      result += ch;
    }
    i++;
  }

  return result;
}

/**
 * 调用 LLM 并返回完整响应文本
 */
export async function callLLM(
  modelService: IModelService,
  provider: ProviderConfig,
  apiKey: string,
  prompt: string,
  timeoutMs = 600000,
  callbacks?: {
    onReasoning?: (text: string) => void;
    onProgress?: (text: string) => void;
  },
): Promise<string> {
  const stream = modelService.chatStream({
    scenario: ModelScenario.recorderAnalysis,
    messages: [{ role: 'user', content: prompt }],
    provider,
    apiKey,
  });

  let result = '';
  let reasoningBuffer = '';
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      reject(new Error(`LLM request timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
  });

  try {
    const streamIter = (async function* () {
      for await (const chunk of stream) {
        if (chunk.startsWith('__ERROR__:')) {
          throw new Error(chunk.substring(10));
        }
        if (chunk.startsWith('__REASONING__:')) {
          const reasoning = chunk.substring(14);
          reasoningBuffer += reasoning;
          callbacks?.onReasoning?.(reasoningBuffer);
          continue;
        }
        yield chunk;
      }
    })();

    const consume = async () => {
      for await (const chunk of streamIter) {
        result += chunk;
        callbacks?.onProgress?.(`正在生成模板... (${result.length} 字符)`);
      }
    };

    await Promise.race([consume(), timeoutPromise]);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }

  if (timedOut) {
    throw new Error(`LLM request timed out after ${timeoutMs / 1000}s`);
  }

  return result;
}

/**
 * 从 LLM 响应中提取 JSON 的通用逻辑
 */
function extractJsonFromResponse(response: string): string {
  const trimmed = response.trim();

  let jsonStr = '';
  const fenceStart = trimmed.indexOf('```');
  if (fenceStart !== -1) {
    const contentStart = trimmed.indexOf('\n', fenceStart);
    if (contentStart !== -1) {
      const fenceEnd = trimmed.indexOf('```', contentStart);
      if (fenceEnd !== -1) {
        jsonStr = trimmed.substring(contentStart + 1, fenceEnd).trim();
      }
    }
  }
  if (!jsonStr) {
    const braceMatch = trimmed.match(/\{[\s\S]*\}/);
    if (braceMatch) jsonStr = braceMatch[0];
  }
  if (!jsonStr) jsonStr = trimmed;

  return jsonStr;
}

/**
 * 解析 LLM 分析响应（含 pattern/dataFlow/parameters/steps）
 */
export function parseLLMResponse(response: string): LLMAnalysisResult {
  const jsonStr = extractJsonFromResponse(response);

  // 第 1 次尝试：直接解析
  try {
    return JSON.parse(jsonStr);
  } catch { /* fall through */ }

  // 第 2 次尝试：修复未转义的引号后解析
  try {
    const fixed = fixUnescapedQuotes(jsonStr);
    return JSON.parse(fixed);
  } catch { /* fall through */ }

  // 第 3 次尝试：正则提取 json 代码块
  const jsonBlockMatch = response.trim().match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (jsonBlockMatch) {
    try {
      return JSON.parse(jsonBlockMatch[1].trim());
    } catch { /* fall through */ }
  }

  console.error('[UnifiedAnalyzer] LLM 返回的完整内容:\n', response);
  throw new Error('Failed to parse LLM response as JSON');
}

/**
 * 将 LLM 返回的 refine JSON 规范化为 ParsedRefineResponse
 * - template：优先 obj.template，兼容旧扁平结构（顶层 steps）
 * - intent：显式值优先，缺失/非法时按有无可用 template 推断
 * - 冲突覆盖：intent=chat 但带 template → 丢弃（聊天轮绝不改模板）
 *           intent=modify 但 template 无效 → template 留空（下游降级为 chat）
 */
function normalizeRefineResponse(obj: Record<string, unknown>): ParsedRefineResponse {
  // template 提取
  let template: ParsedTemplatePayload | undefined;
  const rawTemplate = obj.template;
  if (rawTemplate && typeof rawTemplate === 'object' && !Array.isArray(rawTemplate)) {
    const t = rawTemplate as Record<string, unknown>;
    template = {
      name: typeof t.name === 'string' ? t.name : undefined,
      description: typeof t.description === 'string' ? t.description : undefined,
      parameters: Array.isArray(t.parameters) ? (t.parameters as ParsedTemplatePayload['parameters']) : [],
      steps: Array.isArray(t.steps) ? (t.steps as ParsedTemplatePayload['steps']) : [],
    };
  } else if (Array.isArray(obj.steps)) {
    // 兼容旧扁平结构：顶层 name/description/parameters/steps
    template = {
      name: typeof obj.name === 'string' ? obj.name : undefined,
      description: typeof obj.description === 'string' ? obj.description : undefined,
      parameters: Array.isArray(obj.parameters) ? (obj.parameters as ParsedTemplatePayload['parameters']) : [],
      steps: obj.steps as ParsedTemplatePayload['steps'],
    };
  }

  const hasUsableTemplate = !!template && template.steps.length > 0;

  // intent 解析
  const rawIntent = typeof obj.intent === 'string' ? obj.intent.toLowerCase() : '';
  let intent: 'chat' | 'modify';
  if (rawIntent === 'chat' || rawIntent === 'modify') {
    intent = rawIntent;
  } else {
    intent = hasUsableTemplate ? 'modify' : 'chat';
  }

  // 冲突覆盖：chat 丢弃 template；modify 无有效 template 则留空（下游降级）
  if (intent === 'chat' || !hasUsableTemplate) {
    template = undefined;
  }

  const rawReply = typeof obj.reply === 'string' ? obj.reply : (typeof obj.response === 'string' ? obj.response : '');

  const strArray = (v: unknown): string[] | undefined =>
    Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : undefined;

  return {
    intent,
    reply: rawReply.trim(),
    template,
    missing_tools: strArray(obj.missing_tools),
    added_steps: strArray(obj.added_steps),
    warnings: strArray(obj.warnings),
  };
}

/**
 * 解析 refine 响应（chat/modify 两态信封：intent + reply + template?）
 */
export function parseSimpleTemplateResponse(response: string): ParsedRefineResponse {
  const jsonStr = extractJsonFromResponse(response);

  try { return normalizeRefineResponse(JSON.parse(jsonStr)); } catch { /* fall through */ }

  try {
    const fixed = fixUnescapedQuotes(jsonStr);
    return normalizeRefineResponse(JSON.parse(fixed));
  } catch { /* fall through */ }

  const jsonBlockMatch = response.trim().match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (jsonBlockMatch) {
    try { return normalizeRefineResponse(JSON.parse(jsonBlockMatch[1].trim())); } catch { /* fall through */ }
  }

  // 纯文本降级：模型直接用散文回答（无任何 JSON 块）→ 按 chat 处理，原文即回复
  if (!/\{[\s\S]*\}/.test(response)) {
    return { intent: 'chat', reply: response.trim() };
  }

  console.error('[UnifiedAnalyzer] refine LLM response parse failed:\n', response);
  throw new Error('Failed to parse refine LLM response as JSON');
}
