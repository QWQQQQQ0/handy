// 来源: lib/services/chat_service.dart

import { getModelService } from '@/services/model-service-singleton';
import { ChatAgent } from '@/agents/chat-api';
import type { LLMMessage, ChatMessage, MessageContent, ToolCall, ToolCallResult } from '@/types/message';
import { serializeContent, deserializeContent, truncateToolResult, parseToolArgs } from '@/utils/content';
import { TRUNCATED_MARKER } from '@/adapters/types';
import { getDB } from '@/db';
import { markUserInteraction } from '@/services/self-admin/confirm';

export interface ChatStateUpdate {
  messages?: ChatMessage[];
  debugMessages?: ChatMessage[];
  isStreaming?: boolean;
  error?: string;
  logEntries?: Array<{ text: string }>;
  /** When present, the generator is paused waiting for user confirmation. */
  awaitingConfirmation?: {
    toolName: string;
    args: Record<string, unknown>;
    command: string;
  };
}

export { ToolMode } from '@/stores/chat-store';

interface SendMessageParams {
  conversationId: string;
  messages: ChatMessage[];
  provider: {
    id: string;
    name: string;
    type: string;
    baseUrl: string;
    model: string;
    encryptedApiKey: string;
    supportsTools?: boolean;
    thinkingMode?: boolean;
    supportsMultimodal?: boolean;
  };
  tools?: Record<string, unknown>[];
  noSystemPrompt?: boolean;
  /** Probe 阶段产生的思考内容，传入后主流程首条消息会带上此 reasoning */
  probeReasoning?: string;
}

type ToolExecutor = (toolName: string, params: Record<string, unknown>) => Promise<{
  success: boolean;
  message: string;
  data?: Record<string, unknown>;
}>;

// System prompt is injected by apiStreamCompat (client.ts), not here.
// Do NOT add it in buildInternal to avoid duplicate system messages.

let _skillExecutor: ToolExecutor | null = null;

export function setSkillExecutor(executor: ToolExecutor | null) {
  _skillExecutor = executor;
}

// Build LLMMessages from ChatMessages for sending to the model
function buildInternal(source: ChatMessage[]): LLMMessage[] {
  const result: LLMMessage[] = [];
  for (const m of source) {
    if ((m.role as string) === 'tool_call') continue;
    if (m.role === 'tool') {
      result.push({ role: 'tool', toolCallId: m.toolCallId, content: m.content });
    } else if (m.role === 'assistant') {
      const hasContent = typeof m.content === 'string' ? m.content.length > 0 : true;
      if (!hasContent && !m.toolCalls) continue;
      const llmMsg: LLMMessage = { role: 'assistant', content: m.content, toolCalls: m.toolCalls };
      // MiMo 等思考模型：回传 reasoning_content 避免多轮工具调用 400 错误
      if (m.reasoning_content) llmMsg.reasoning_content = m.reasoning_content;
      result.push(llmMsg);
    } else {
      result.push({ role: m.role, content: m.content });
    }
  }
  return result;
}

// Filter only user + assistant messages for visible display
function buildVisible(source: ChatMessage[]): ChatMessage[] {
  return source.filter((m) => m.role === 'user' || m.role === 'assistant');
}

export async function* sendChatMessage(params: SendMessageParams): AsyncGenerator<ChatStateUpdate> {
  const { conversationId, messages, provider, tools, noSystemPrompt, probeReasoning } = params;
  const modelService = getModelService();

  const visibleMessages = [...messages];
  const internalMessages: ChatMessage[] = [...messages];
  const debugMessages: ChatMessage[] = [];

  // Initial state
  yield { messages: buildVisible(visibleMessages), debugMessages: [...debugMessages], isStreaming: true };

  // Up to 5 turns of tool calling
  for (let turn = 0; turn < 15; turn++) {
    const assistantMsgId = crypto.randomUUID();
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      conversationId,
      role: 'assistant',
      content: '',
      timestamp: new Date().toISOString(),
      status: 'streaming',
      // First turn: carry over probe reasoning so UI shows thinking from probe phase
      ...(turn === 0 && probeReasoning ? { reasoning_content: probeReasoning } : {}),
    };
    visibleMessages.push(assistantMsg);
    internalMessages.push(assistantMsg);

    const llmMessages = buildInternal(internalMessages);
    let textBuffer = '';
    let toolCallJson: string | undefined;
    let reasoningBuffer = (turn === 0 && probeReasoning) ? probeReasoning : '';

    try {
      const chatAgent = new ChatAgent();
      const stream = chatAgent.chat({
        messages: llmMessages,
        provider: {
          id: provider.id,
          name: provider.name,
          type: provider.type as 'openai' | 'anthropic' | 'google',
          baseUrl: provider.baseUrl,
          model: provider.model,
          encryptedApiKey: provider.encryptedApiKey,
          isDefault: false,
          supportsTools: provider.supportsTools ?? true,
          thinkingMode: provider.thinkingMode,
          createdAt: '',
        },
        apiKey: provider.encryptedApiKey,
        tools,
        noSystemPrompt,
      });

      for await (const chunk of stream) {
        if (chunk.startsWith('__ERROR__:')) {
          const errMsg = chunk.substring(10);
          visibleMessages[visibleMessages.length - 1] = {
            ...assistantMsg, content: errMsg, status: 'error',
          };
          yield { messages: buildVisible(visibleMessages), debugMessages: [...debugMessages], isStreaming: false, error: errMsg };
          return;
        } else if (chunk.startsWith('__REASONING__:')) {
          reasoningBuffer += chunk.substring(14);
          // Yield immediately so UI updates during thinking
          visibleMessages[visibleMessages.length - 1] = {
            ...assistantMsg, content: textBuffer, reasoning_content: reasoningBuffer || undefined,
          };
          internalMessages[internalMessages.length - 1] = {
            ...assistantMsg, content: textBuffer, reasoning_content: reasoningBuffer || undefined,
          };
          yield { messages: buildVisible(visibleMessages), debugMessages: [...debugMessages], isStreaming: true };
        } else if (chunk.startsWith('__TOOLS__:')) {
          toolCallJson = chunk.substring(10);
        } else if (chunk.startsWith(TRUNCATED_MARKER)) {
          // 输出被长度上限截断 —— 标记不进正文；下面参数解析失败时错误信息会体现
        } else {
          textBuffer += chunk;
          visibleMessages[visibleMessages.length - 1] = {
            ...assistantMsg, content: textBuffer, reasoning_content: reasoningBuffer || undefined,
          };
          internalMessages[internalMessages.length - 1] = {
            ...assistantMsg, content: textBuffer, reasoning_content: reasoningBuffer || undefined,
          };
          yield { messages: buildVisible(visibleMessages), debugMessages: [...debugMessages], isStreaming: true };
        }
      }
    } catch (e) {
      visibleMessages[visibleMessages.length - 1] = {
        ...assistantMsg,
        content: textBuffer ? textBuffer : `Error: ${e}`,
        status: 'error',
      };
      yield { messages: buildVisible(visibleMessages), debugMessages: [...debugMessages], isStreaming: false, error: String(e) };
      return;
    }

    const rawResponse = textBuffer;

    // ── Handle tool calls ──
    if (toolCallJson && _skillExecutor) {
      try {
        const toolCalls = JSON.parse(toolCallJson) as Array<Record<string, unknown>>;
        console.log(`[chat-service] ◀ tool calls received: ${toolCalls.length} call(s)`, toolCalls.map(tc => {
          const fn = tc['function'] as Record<string, unknown>;
          return fn['name'];
        }));

        // Update assistant message with tool_calls
        const rc = reasoningBuffer || undefined;
        if (rawResponse.length > 0) {
          visibleMessages[visibleMessages.length - 1] = {
            ...assistantMsg, content: rawResponse, status: 'done',
            toolCalls: toolCalls as unknown as ToolCall[], reasoning_content: rc,
          };
          internalMessages[internalMessages.length - 1] = {
            ...assistantMsg, content: rawResponse, status: 'done',
            toolCalls: toolCalls as unknown as ToolCall[], reasoning_content: rc,
          };
        } else {
          visibleMessages.pop();
          internalMessages[internalMessages.length - 1] = {
            ...assistantMsg, content: '', status: 'done',
            toolCalls: toolCalls as unknown as ToolCall[], reasoning_content: rc,
          };
        }

        for (const tc of toolCalls) {
          const tcId = tc['id'] as string;
          const func = tc['function'] as Record<string, unknown>;
          const funcName = func['name'] as string;
          const funcArgs = func['arguments'] as string;

          // 参数残缺（多为输出被截断）→ 不执行工具，把错误回传给模型重试
          const parsedArgs = parseToolArgs(funcArgs);
          const args = parsedArgs.ok ? parsedArgs.args : {};

          debugMessages.push({
            id: crypto.randomUUID(),
            conversationId,
            role: 'tool_call' as ChatMessage['role'],
            content: JSON.stringify({ function: funcName, arguments: args }),
            timestamp: new Date().toISOString(),
            status: 'done',
          });

          console.log(`[chat-service] ▶ executing tool: ${funcName}`, args);

          // ── run_command / execute_code / doc_code_exec: inline confirmation before execution ──
          let result: { success: boolean; message: string; data?: Record<string, unknown> };
          if (!parsedArgs.ok) {
            result = { success: false, message: parsedArgs.error };
          } else if (funcName === 'run_command' || funcName === 'execute_code' || funcName === 'doc_code_exec') {
            const displayCmd = funcName === 'run_command'
              ? (args['command'] as string ?? '')
              : (funcName === 'doc_code_exec' ? `[Python(doc)] ` : `[${args['language'] ?? 'code'}] `) + String(args['code'] ?? '').substring(0, 300);
            // Yield confirmation request — generator pauses here
            const confirmResponse = yield {
              messages: buildVisible(visibleMessages),
              debugMessages: [...debugMessages],
              isStreaming: true,
              awaitingConfirmation: { toolName: funcName, args, command: displayCmd },
            };
            // Resume: user confirmed or rejected
            if (confirmResponse?.confirmed) {
              markUserInteraction();
              result = await _skillExecutor(funcName, args);
            } else {
              result = { success: false, message: '用户拒绝执行此命令。请告知用户该命令的作用，并建议其手动执行。' };
            }
          } else {
            result = await _skillExecutor(funcName, args);
          }
          console.log(`[chat-service] ✓ tool result: ${funcName}`, result.success ? 'success' : 'failed', result.message?.substring(0, 120));

          // Filter out large image data + 超长截断：tool 保留截断版，完整内容 user 兜底
          const filteredResult = funcName === 'desktop_screenshot' && result.success && result.data
            ? { ...result, data: { ...result.data as Record<string, unknown>, image_data: '[image data omitted]' } }
            : result;
          const rawJson = JSON.stringify(filteredResult);
          const tr = truncateToolResult(funcName, rawJson);

          const toolMsgBase = {
            id: tcId,
            conversationId,
            role: 'tool' as const,
            content: tr.toolContent,
            timestamp: new Date().toISOString(),
            status: 'done' as const,
          };
          debugMessages.push(toolMsgBase);
          internalMessages.push({ ...toolMsgBase });
        }

        yield { messages: buildVisible(visibleMessages), debugMessages: [...debugMessages], isStreaming: true };
        continue; // Next turn
      } catch (e) {
        console.error(`[chat-service] ✗ tool execution error:`, e);
        debugMessages.push({
          id: crypto.randomUUID(),
          conversationId,
          role: 'tool_call' as ChatMessage['role'],
          content: `Tool error: ${e}`,
          timestamp: new Date().toISOString(),
          status: 'error',
        });
      }
    }

    // ── No tool calls → conversation turn complete ──
    const db = await getDB();
    if (rawResponse.length > 0) {
      const rc = reasoningBuffer || undefined;
      visibleMessages[visibleMessages.length - 1] = {
        ...assistantMsg, content: rawResponse, status: 'done', reasoning_content: rc,
      };
      internalMessages[internalMessages.length - 1] = {
        ...assistantMsg, content: rawResponse, status: 'done', reasoning_content: rc,
      };
      await db.execute(
        'INSERT INTO messages (id, conversation_id, role, content, timestamp, reasoning_content) VALUES (?, ?, ?, ?, ?, ?)',
        [assistantMsgId, conversationId, 'assistant', rawResponse, new Date().toISOString(), rc ?? null]
      );
    } else {
      visibleMessages.pop();
      internalMessages.pop();
    }

    yield { messages: buildVisible(visibleMessages), debugMessages: [...debugMessages], isStreaming: false };
    return;
  }

  // Exceeded max turns
  yield { messages: buildVisible(visibleMessages), debugMessages: [...debugMessages], isStreaming: false, error: 'Max iterations reached' };
}
