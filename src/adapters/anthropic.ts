// 来源: lib/adapters/anthropic_adapter.dart

import type { LLMMessage } from '@/types/message';
import type { LLMAdapter } from './types';
import { DEFAULT_MAX_OUTPUT_TOKENS, TRUNCATED_MARKER } from './types';
import { logLLMRequest } from './request-logger';

export class AnthropicAdapter implements LLMAdapter {
  readonly adapterId = 'anthropic';
  readonly displayName = 'Anthropic';
  readonly defaultBaseUrl = 'https://api.anthropic.com';

  async *chat({ messages, model, apiKey, baseUrl, tools, thinkingMode, maxOutputTokens }: {
    messages: LLMMessage[];
    model: string;
    apiKey: string;
    baseUrl?: string;
    tools?: Record<string, unknown>[];
    thinkingMode?: boolean;
    maxOutputTokens?: number;
  }): AsyncGenerator<string> {
    const url = `${baseUrl ?? this.defaultBaseUrl}/v1/messages`;

    // Separate system messages from conversation
    const systemMessages = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content?.toString() ?? '');
    const conversationMessages = convertMessagesForAnthropic(
      messages.filter((m) => m.role !== 'system')
    );

    const body: Record<string, unknown> = {
      model,
      messages: conversationMessages,
      max_tokens: maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      stream: true,
    };
    if (systemMessages.length > 0) {
      body['system'] = systemMessages.join('\n');
    }
    if (tools && tools.length > 0) {
      body['tools'] = convertTools(tools);
    }

    // thinking 模型：true 显式开启；false 显式关闭（DeepSeek 等 thinking 模型不传时默认输出 reasoning）
    if (thinkingMode === true) {
      body['thinking'] = { type: 'enabled' };
      console.log('[anthropic] 🧠 thinking mode enabled');
    } else if (thinkingMode === false) {
      body['thinking'] = { type: 'disabled' };
      console.log('[anthropic] 🧠 thinking mode disabled');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 120_000);
    let response: Response;
    try {
      const bodyJson = JSON.stringify(body);
      // 记录最终发给 LLM 厂商的请求概要
      const bodyPreview = bodyJson.length > 2000
        ? bodyJson.substring(0, 2000) + `...[+${bodyJson.length - 2000} chars]`
        : bodyJson;
      console.log('[anthropic] 🚀 Final request → LLM provider:', {
        model,
        url,
        bodySize: bodyJson.length,
        bodySizeKB: Math.round(bodyJson.length / 1024),
        messageCount: conversationMessages.length,
        systemPromptLen: systemMessages.join('\n').length,
        toolsCount: tools?.length ?? 0,
        thinkingMode: thinkingMode ?? false,
        bodyPreview,
      });
      // 写入完整请求到日志文件
      await logLLMRequest('anthropic', model, url, bodyJson);
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        },
        body: bodyJson,
        signal: controller.signal,
      });
    } catch (e) {
      clearTimeout(timeout);
      if (e instanceof DOMException && e.name === 'AbortError') {
        throw new Error('Anthropic API request timed out (120s).');
      }
      throw e;
    }
    clearTimeout(timeout);

    if (!response.ok) {
      const errBody = await response.text().catch(() => '(no body)');
      throw new Error(`Anthropic API error ${response.status}: ${errBody}`);
    }
    if (!response.body) throw new Error('Anthropic API response has no body');

    const toolUseBlocks = new Map<number, Record<string, unknown>>();
    let truncated = false;

    for await (const line of decodeStreamToLines(response.body)) {
      if (!line.startsWith('data: ')) continue;
      const data = line.substring(6).trim();
      if (data === '[DONE]') break;

      try {
        const json = JSON.parse(data);
        const type = json['type'] as string | undefined;

        if (type === 'content_block_start') {
          const block = json['content_block'] as Record<string, unknown> | undefined;
          if (block && block['type'] === 'tool_use') {
            const index = json['index'] as number;
            toolUseBlocks.set(index, {
              id: block['id'],
              name: block['name'],
              _jsonBuf: '',
            });
          }
        } else if (type === 'content_block_delta') {
          const delta = json['delta'] as Record<string, unknown> | undefined;
          if (delta?.['type'] === 'input_json_delta') {
            const idx = json['index'] as number;
            const partial = (delta['partial_json'] as string) ?? '';
            const block = toolUseBlocks.get(idx);
            if (block) block['_jsonBuf'] = (block['_jsonBuf'] as string) + partial;
          }
          // 深度思考内容 (thinking_delta)
          const thinking = delta?.['thinking'] as string | undefined;
          if (thinking && thinking.length > 0) yield `__REASONING__:${thinking}`;
          // 签名内容 (signature_delta) — 也是思考过程的一部分
          const signature = delta?.['signature'] as string | undefined;
          if (signature && signature.length > 0) yield `__REASONING__:${signature}`;
          // 普通文本
          const text = delta?.['text'] as string | undefined;
          if (text && text.length > 0) yield text;
        } else if (type === 'message_delta') {
          // 输出被长度上限截断（此时 tool_use 的 input_json 很可能是残缺的）
          const stop = (json['delta'] as Record<string, unknown> | undefined)?.['stop_reason'];
          if (stop === 'max_tokens') truncated = true;
        }
        // content_block_stop — handled at stream end
      } catch {
        // Skip malformed SSE chunks
      }
    }

    // Emit tool calls if any were accumulated
    if (toolUseBlocks.size > 0) {
      const calls = Array.from(toolUseBlocks.values()).map((b) => {
        // 残缺 JSON（输出被截断）原样透传，交下游 parseToolArgs 报错回传模型；
        // 这里不能 catch 成 {}，否则截断会伪装成合法空参数混过去
        const rawInput = ((b['_jsonBuf'] as string) || '').trim();
        return {
          id: b['id'],
          function: {
            name: b['name'],
            arguments: rawInput || '{}',
          },
        };
      });
      yield `__TOOLS__:${JSON.stringify(calls)}`;
    }

    // 输出被截断：通知消费方（工具循环据此判断参数可能不完整）
    if (truncated) yield `${TRUNCATED_MARKER}1`;
  }
}

// Convert OpenAI-format tools to Anthropic format
function convertTools(tools: Record<string, unknown>[]): Record<string, unknown>[] {
  return tools.map((t) => {
    const func = t['function'] as Record<string, unknown>;
    return {
      name: func['name'],
      description: func['description'],
      input_schema: func['parameters'],
    };
  });
}

// Convert LLMMessages to Anthropic Messages API format.
// Merges consecutive tool_result blocks into a single user message to satisfy
// Anthropic's strict user/assistant alternation requirement.
function convertMessagesForAnthropic(messages: LLMMessage[]): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [];
  // Buffer for collecting consecutive tool_result blocks
  let toolResultBuffer: Array<Record<string, unknown>> = [];
  // tool_use id → 尚未被 tool_result 消费的次数。用于丢弃孤立的 tool_result
  // （其 tool_use_id 在之前的 assistant 消息中找不到对应 tool_use），避免 API 400。
  const toolUseIds = new Map<string, number>();

  // 取出缓冲中的合法 tool_result 块（消费 toolUseIds 计数），返回给调用方决定如何合并。
  function consumeToolResults(): Array<Record<string, unknown>> {
    const valid: Array<Record<string, unknown>> = [];
    for (const block of toolResultBuffer) {
      const id = block['tool_use_id'] as string;
      if (typeof id !== 'string' || id.length === 0) continue;  // 无 id → 必为孤立
      const remaining = toolUseIds.get(id) ?? 0;
      if (remaining <= 0) continue;  // 孤立或已被消费完
      toolUseIds.set(id, remaining - 1);
      valid.push(block);
    }
    toolResultBuffer = [];
    return valid;
  }

  function flushToolResults(): void {
    const valid = consumeToolResults();
    if (valid.length === 0) return;
    result.push({
      role: 'user',
      content: valid,
    });
  }

  function buildToolResultBlock(
    toolCallId: string,
    toolContent: string | Array<Record<string, unknown>>,
  ): Record<string, unknown> {
    return {
      type: 'tool_result',
      tool_use_id: toolCallId,
      content: toolContent,
    };
  }

  function parseMultimodalParts(content: unknown): Array<Record<string, unknown>> {
    if (!Array.isArray(content)) return [];
    const parts: Array<Record<string, unknown>> = [];
    for (const part of content) {
      const p = part as Record<string, unknown>;
      if (p['type'] === 'image_url') {
        const iu = p['image_url'] as Record<string, unknown>;
        let url = iu['url'] as string;
        let mediaType: string | undefined;
        let data: string;
        if (url.startsWith('data:')) {
          const comma = url.indexOf(',');
          if (comma >= 0) {
            const header = url.substring(5, comma);
            const semicolon = header.indexOf(';');
            mediaType = semicolon >= 0 ? header.substring(0, semicolon) : header;
            data = url.substring(comma + 1);
          } else {
            data = url.substring(5);
          }
        } else {
          data = url;
        }
        parts.push({
          type: 'image',
          source: { type: 'base64', media_type: mediaType ?? 'image/png', data },
        });
      } else if (p['type'] === 'input_audio') {
        const audio = p['input_audio'] as Record<string, unknown>;
        const data = (audio['data'] ?? '') as string;
        parts.push({ type: 'text', text: `[Audio: ${data.substring(0, 200)}]` });
      } else if (p['type'] === 'video_url') {
        const vu = p['video_url'] as Record<string, unknown>;
        parts.push({ type: 'text', text: `[Video: ${vu['url'] ?? ''}]` });
      } else if (p['type'] === 'text') {
        parts.push({ type: 'text', text: p['text'] });
      }
    }
    return parts;
  }

  for (const m of messages) {
    const content = m.content;

    // Tool result with multimodal content
    if (m.role === 'tool' && Array.isArray(content)) {
      const toolContent = parseMultimodalParts(content);
      toolResultBuffer.push(buildToolResultBlock(m.toolCallId ?? '', toolContent));
      continue;
    }

    // Tool result (plain text) — buffer it for merging
    if (m.role === 'tool') {
      toolResultBuffer.push(
        buildToolResultBlock(m.toolCallId ?? '', content?.toString() ?? ''),
      );
      continue;
    }

    // Non-tool message. 若紧跟缓冲 tool_result 的是 user 消息，把 tool_result 合并进
    // 同一条 user 消息（Anthropic 要求 user/assistant 严格交替，tool_result 与后续
    // user 文本连续时必须落在同一 user 消息，否则报 consecutive user 400）。
    if (m.role === 'user' && toolResultBuffer.length > 0) {
      const toolResults = consumeToolResults();
      const userBlocks = Array.isArray(content)
        ? parseMultimodalParts(content)
        : [{ type: 'text', text: content?.toString() ?? '' }];
      result.push({ role: 'user', content: [...toolResults, ...userBlocks] });
      continue;
    }

    // 其余非 tool 消息：先 flush 缓冲的 tool_result（作为独立 user 消息）
    flushToolResults();

    // Multimodal user/assistant message
    if (Array.isArray(content)) {
      result.push({ role: m.role, content: parseMultimodalParts(content) });
    }
    // Assistant message with tool calls
    else if (m.toolCalls && m.toolCalls.length > 0) {
      const blocks: Array<Record<string, unknown>> = [];
      if (content != null && content.toString().length > 0) {
        blocks.push({ type: 'text', text: content.toString() });
      }
      for (const tc of m.toolCalls) {
        const func = tc['function'] as Record<string, unknown>;
        let input: Record<string, unknown>;
        try {
          input = JSON.parse(func['arguments'] as string);
        } catch {
          input = {};
        }
        const toolUseId = String(tc['id'] ?? '');
        if (!toolUseId) continue;  // 空 id 无法与 tool_result 对应，直接跳过
        toolUseIds.set(toolUseId, (toolUseIds.get(toolUseId) ?? 0) + 1);
        blocks.push({
          type: 'tool_use',
          id: toolUseId,
          name: func['name'],
          input,
        });
      }
      // 所有 tool_use 都被跳过且无文本时，跳过整条空 assistant 消息，避免空 content 报错
      if (blocks.length === 0) continue;
      result.push({ role: 'assistant', content: blocks });
    }
    // Plain text message
    else {
      result.push({
        role: m.role,
        content: content?.toString() ?? '',
      });
    }
  }

  // Flush remaining tool results at end
  flushToolResults();

  // ── 序列校验：检测连续相同 role 的消息（Anthropic 要求严格 user↔assistant 交替）──
  if (result.length > 1) {
    for (let i = 1; i < result.length; i++) {
      const prevRole = result[i - 1]['role'] as string;
      const currRole = result[i]['role'] as string;
      if (prevRole === currRole) {
        console.warn(
          `[anthropic] ⚠️ 连续相同 role 消息（索引 ${i - 1} 和 ${i}，role="${currRole}"）— 将导致 API 400 错误。` +
          `请检查上游消息组装逻辑。`,
        );
      }
    }
  }

  // ── 调试日志：打印转换后的消息结构（含 tool_use / tool_result id）──
  console.log('[anthropic] 📤 转换后消息结构:', JSON.stringify(
    result.map((m, i) => {
      const blocks = Array.isArray(m['content'])
        ? (m['content'] as Array<Record<string, unknown>>).map((b) => ({
            type: b['type'],
            ...(b['id'] != null ? { id: b['id'] } : {}),
            ...(b['tool_use_id'] != null ? { tool_use_id: b['tool_use_id'] } : {}),
          }))
        : m['content'];
      return { idx: i, role: m['role'], blocks };
    }),
  ));

  // ── 校验：检测 tool_use 后是否紧跟对应 tool_result ──
  for (let i = 0; i < result.length - 1; i++) {
    const blocks = result[i]['content'];
    if (!Array.isArray(blocks)) continue;
    const toolUses = (blocks as Array<Record<string, unknown>>).filter((b) => b['type'] === 'tool_use');
    if (toolUses.length === 0) continue;
    const nextBlocks = result[i + 1]['content'];
    const nextToolResultIds = new Set(
      Array.isArray(nextBlocks)
        ? (nextBlocks as Array<Record<string, unknown>>)
            .filter((b) => b['type'] === 'tool_result')
            .map((b) => b['tool_use_id'])
        : [],
    );
    for (const tu of toolUses) {
      if (!nextToolResultIds.has(tu['id'])) {
        console.error(
          `[anthropic] ❌ tool_use 缺少 tool_result: 消息[${i}] role=${result[i]['role']} tool_use id=${tu['id']} name=${tu['name']}，` +
          `下一条消息[${i + 1}] role=${result[i + 1]['role']} 不含对应 tool_result`,
        );
      }
    }
  }

  return result;
}

// Replicate LLMAdapter.decodeStreamToLines
async function* decodeStreamToLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) yield line;
    if (done) {
      if (buffer.length > 0) yield buffer;
      break;
    }
  }
}
