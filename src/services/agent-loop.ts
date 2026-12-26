// Shared agent chat loop — stream LLM response + execute tools + multi-turn.
// Extracted from chat-store.ts so the Projects page chat can reuse it.

import type { LLMMessage, ToolCall } from '@/types/message';
import type { ProviderConfig } from '@/types/provider';
import { AgentEndpoint } from '@/api/types';
import type { ISkillExecutor } from '@/interfaces/skill-executor';
import { apiStreamCompat } from '@/api/client';
import { truncateToolResult, parseToolArgs } from '@/utils/content';
import { TRUNCATED_MARKER } from '@/adapters/types';
import { markUserInteraction } from '@/services/self-admin/confirm';

export interface AgentLoopOptions {
  endpoint: AgentEndpoint;
  provider: ProviderConfig;
  apiKey: string;
  executor: ISkillExecutor;
  /** Tool names to include. Defaults to all enabled tools. */
  toolFilter?: Set<string>;
  maxRounds?: number;
  /** Called on every text chunk — first arg is cumulative, second is this round. */
  onText?: (cumulative: string, roundDelta: string) => void;
  /** Called when a tool call is about to be executed. */
  onToolCall?: (name: string, args: Record<string, unknown>) => void;
  /** Called after a tool finishes executing. */
  onToolResult?: (name: string, success: boolean, message: string) => void;
  abortSignal?: AbortSignal;
  noSystemPrompt?: boolean;
  /** 追加到系统提示词末尾的额外内容（项目/会话 prompt 注入）。 */
  systemPromptExtra?: string;
  /** 完全替换静态 base prompt 的系统提示词（override_base_prompt 开启时用项目 prompt）。 */
  systemPromptOverride?: string;
  /** 命令确认：run_command / execute_code / doc_code_exec 执行前回调。返回 false 则拒绝执行。 */
  onConfirm?: (command: string) => Promise<boolean>;
  /** request_user_input 时暂停等待用户输入。返回用户填写的字段值（key → value）。 */
  onUserInput?: (message: string, fields: Array<{ label: string; key: string; type?: string }>) => Promise<Record<string, string>>;
}

export interface AgentLoopResult {
  responseText: string;
  rounds: number;
}

/**
 * Run a multi-turn agent loop: stream → parse tool calls → execute → repeat.
 * The caller manages the LLMMessage array and can inspect it after the loop
 * for the full conversation history (including tool calls and tool results).
 */
export async function runAgentLoop(
  messages: LLMMessage[],
  options: AgentLoopOptions,
): Promise<AgentLoopResult> {
  const {
    endpoint,
    provider,
    apiKey,
    executor,
    maxRounds = 50,
    onText,
    onToolCall,
    onToolResult,
    abortSignal,
    noSystemPrompt = false,
    systemPromptExtra,
    systemPromptOverride,
    onUserInput,
  } = options;

  const toolNames = options.toolFilter ?? new Set(executor.enabledToolNames);
  const allTools = executor.buildToolsForLLM(toolNames);

  let responseText = '';
  let completedRounds = 0;

  for (let round = 0; round < maxRounds; round++) {
    if (abortSignal?.aborted) break;

    const stream = apiStreamCompat(endpoint, provider, apiKey, {
      messages: [...messages],
      tools: allTools,
      noSystemPrompt,
      systemPromptExtra,
      systemPromptOverride,
    });

    let roundText = '';
    let roundReasoning = '';
    let toolCallJson = '';

    for await (const chunk of stream) {
      if (abortSignal?.aborted) break;
      if (chunk.startsWith('__ERROR__:')) {
        roundText = `❌ ${chunk.substring(10)}`;
        break;
      }
      if (chunk.startsWith('__REASONING__:')) {
        roundReasoning += chunk.substring(14);
        continue;
      }
      if (chunk.startsWith('__TOOLS__:')) {
        toolCallJson = chunk.substring(10);
        continue;
      }
      if (chunk.startsWith(TRUNCATED_MARKER)) {
        // 输出被长度上限截断 —— 标记不进正文
        continue;
      }
      roundText += chunk;
      onText?.(responseText + roundText, roundText);
    }

    // No tool calls → final answer, done
    if (!toolCallJson) {
      responseText += roundText;
      completedRounds = round + 1;
      break;
    }

    // Parse tool calls
    let calls: Array<{ id?: string; function?: { name?: string; arguments?: string } }> = [];
    try {
      calls = JSON.parse(toolCallJson);
    } catch {
      responseText += roundText;
      completedRounds = round + 1;
      break;
    }

    if (calls.length === 0) {
      responseText += roundText;
      completedRounds = round + 1;
      break;
    }

    // Accumulate text from this round
    responseText += roundText;

    // Add assistant message with tool_calls to LLM history
    messages.push({
      role: 'assistant',
      content: roundText || null,
      reasoning_content: roundReasoning || undefined,
      toolCalls: calls.map(
        (c): ToolCall => ({
          id: c.id || `call_${crypto.randomUUID().substring(0, 8)}`,
          function: {
            name: c.function?.name || 'unknown',
            arguments: c.function?.arguments || '{}',
          },
        }),
      ),
    });

    // Execute each tool and add results to history
    for (const call of calls) {
      const fnName = call.function?.name || 'unknown';
      // 参数残缺（多为输出被截断）→ 不执行工具，把错误回传给模型重试
      const parsedArgs = parseToolArgs(call.function?.arguments);
      if (!parsedArgs.ok) {
        const toolCallId = call.id || `call_${crypto.randomUUID().substring(0, 8)}`;
        messages.push({
          role: 'tool',
          toolCallId,
          content: JSON.stringify({ success: false, message: parsedArgs.error }),
        });
        onToolResult?.(fnName, false, parsedArgs.error);
        continue;
      }
      const args = parsedArgs.args;

      onToolCall?.(fnName, args);

      let result: { success: boolean; message: string; data?: Record<string, unknown> };

      // ── 安全确认：run_command / execute_code / doc_code_exec 需要用户同意 ──
      if (fnName === 'run_command' || fnName === 'execute_code' || fnName === 'doc_code_exec') {
        const displayCmd = fnName === 'run_command'
          ? String(args['command'] ?? '')
          : String(args['code'] ?? '').substring(0, 300);
        if (options.onConfirm) {
          const confirmed = await options.onConfirm(displayCmd);
          if (!confirmed) {
            result = { success: false, message: `用户拒绝执行: ${displayCmd}` };
            messages.push({
              role: 'tool',
              toolCallId: call.id || `call_${crypto.randomUUID().substring(0, 8)}`,
              content: JSON.stringify(result),
            });
            onToolResult?.(fnName, false, result.message);
            continue;
          }
        }
      }

      // ── request_user_input：暂停等待用户输入 ──
      if (fnName === 'request_user_input' && onUserInput) {
        const message = String(args['message'] ?? '');
        const fields = (args['fields'] as Array<{ label: string; key: string; type?: string }>) ?? [];
        try {
          const userValues = await onUserInput(message, fields);
          // 真人提交了表单 —— 记一笔，供 self-admin 的确认绑定消费（防模型自报 confirmed）
          markUserInteraction();
          result = { success: true, message: JSON.stringify(userValues) };
        } catch {
          result = { success: false, message: '用户取消输入' };
        }
        const rawToolContent = JSON.stringify(result);
        const { toolContent } = truncateToolResult(fnName, rawToolContent);
        messages.push({
          role: 'tool',
          toolCallId: call.id || `call_${crypto.randomUUID().substring(0, 8)}`,
          content: toolContent,
        });
        onToolResult?.(fnName, result.success, result.message);
        continue;
      }

      try {
        result = await executor.executeToolCall(fnName, args);
      } catch (e) {
        result = { success: false, message: String(e) };
      }

      onToolResult?.(fnName, result.success, result.message);

      // 工具结果超长截断
      const rawToolContent = JSON.stringify(result);
      const { toolContent } = truncateToolResult(fnName, rawToolContent);
      messages.push({
        role: 'tool',
        toolCallId: call.id || `call_${crypto.randomUUID().substring(0, 8)}`,
        content: toolContent,
      });
    }

    completedRounds = round + 1;
  }

  return { responseText, rounds: completedRounds };
}
