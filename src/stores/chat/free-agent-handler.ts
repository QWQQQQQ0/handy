import type { ChatMessage, LLMMessage } from '@/types/message';
import type { ToolCallEntry } from '@/types/chat';
import type { SQLiteAdapter } from '@/db/adapter';
import type { ProviderConfig } from '@/types/provider';
import type { FreeAgentGateway } from '@/services/free-agent';
import { buildLLMHistory } from './build-llm-history';
import {
  ModelScenario,
  MAX_TOKENS_PER_SCENARIO,
  estimateTokensOf,
} from '@/services/llm-gateway/gateway';
import { compactConversation, DEFAULT_KEEP_RECENT } from '@/services/context-compaction';

// 预检用的系统提示 + 工具文本余量（后端 checkLength 看到的比 chatMessages 多出这两块）
const BUDGET_RESERVE_TOKENS = 3000;

export interface FreeAgentContext {
  get: () => { messages: ChatMessage[] };
  set: (fn: (s: { messages: ChatMessage[] }) => void) => void;
  gateway: FreeAgentGateway;
  userText: string;
  provider: Record<string, unknown>;
  apiKey: string;
  password?: string;
  abortController: AbortController;
  conversationId: string;
  db: SQLiteAdapter;
  systemExtra?: string;
  historyBeforeCurrent: ChatMessage[];
}

/**
 * FreeAgent 分支：toolMode=all 时使用 FreeAgentGateway 执行全工具开放模式。
 * 返回 true 表示已处理（调用方应 return）。
 */
export async function handleFreeAgent(ctx: FreeAgentContext): Promise<boolean> {
  const {
    get, set, gateway, userText, provider, apiKey, password,
    abortController, conversationId, db, systemExtra, historyBeforeCurrent,
  } = ctx;

  try {
    // 按轮次管理 assistant 消息：每个 turn 一条，保留 runner 产出的自然交替结构。
    // UI 渲染时合并连续 assistant 为一条气泡，存储层不做变形。
    const turnAssistants = new Map<number, string>(); // turn → msgId
    const getOrCreateAssistant = (turn: number, s: { messages: ChatMessage[] }): ChatMessage => {
      let msgId = turnAssistants.get(turn);
      if (msgId) return s.messages.find(m => m.id === msgId)!;
      msgId = crypto.randomUUID();
      turnAssistants.set(turn, msgId);
      const msg: ChatMessage = {
        id: msgId, role: 'assistant', content: '',
        status: 'streaming', timestamp: new Date().toISOString(),
        toolCalls: [],
      } as ChatMessage;
      s.messages.push(msg);
      return msg;
    };

    // 构建对话历史：不过滤 _agentInternal（已统一为 0），所有消息直接注入
    // 注意：historyBeforeCurrent 是 send-message 在 loadMessages 替换 store 之前捕获的**过期数组引用**，
    // 它不含本轮 user 消息（那条走 goal 参数单独传）。压缩会重写 store，所以压缩后必须按 id 过滤重建，
    // 不能假设这个快照被原地改了。
    console.log(`[FreeAgent] historyBeforeCurrent: ${historyBeforeCurrent.length} 条`);
    const historyIds = new Set(historyBeforeCurrent.map((m) => m.id));
    for (const m of historyBeforeCurrent) {
      console.log(`  [${m.role}] toolCalls=${(m as any).toolCalls?.length ?? 'none'} toolCallId=${(m as any).toolCallId ?? 'none'} content=${typeof m.content === 'string' ? m.content.substring(0, 60) : '[array]'}`);
    }

    let chatMessages: LLMMessage[] = buildLLMHistory(historyBeforeCurrent, { includeInternal: true });

    // 入口预压缩：超预算就先折一次，否则 FreeAgent 起步就撞 checkLength。
    // （运行中途 runner 内部 messages[] 的压缩留待下期，见 docs 里的范围说明。）
    {
      const providerCfg = provider as unknown as ProviderConfig;
      const budget = MAX_TOKENS_PER_SCENARIO[ModelScenario.freeAgent];
      const est = estimateTokensOf(chatMessages) + BUDGET_RESERVE_TOKENS;
      if (est > budget) {
        const res = await compactConversation({
          conversationId,
          messages: get().messages,
          keepRecent: DEFAULT_KEEP_RECENT,
          reason: 'auto',
          provider: providerCfg,
          apiKey,
          model: providerCfg.model,
        });
        if (res.compacted) {
          // 保留区里含本轮 user 消息（走 goal 传），用 historyIds 把它排除掉
          chatMessages = buildLLMHistory(
            get().messages.filter((m) => m._contextSummary === true || historyIds.has(m.id)),
            { includeInternal: true },
          );
          console.log(`[FreeAgent] 入口预压缩完成：折叠 ${res.foldedCount} 条，chatMessages 重建为 ${chatMessages.length} 条`);
        }
      }
    }

    console.log(`[FreeAgent] chatMessages: ${chatMessages.length} 条`);
    for (const m of chatMessages) {
      console.log(`  [${m.role}] toolCalls=${m.toolCalls?.length ?? 'none'} toolCallId=${m.toolCallId ?? 'none'} content=${typeof m.content === 'string' ? m.content.substring(0, 60) : '[array]'}`);
    }

    const result = await gateway.handleUserGoal({
      goal: userText,
      provider,
      apiKey,
      password,
      signal: abortController.signal,
      maxTurns: 30,
      customSystemPrompt: systemExtra || '',
      chatMessages,
      onProgress: async (ev) => {
        if (ev.type === 'stream_chunk') {
          set((s) => {
            const msg = getOrCreateAssistant(ev.turn, s);
            msg.content = (msg.content || '') + ev.text;
            if (ev.reasoning) msg.reasoning_content = ev.reasoning;
          });
        } else if (ev.type === 'llm_thinking') {
          set((s) => {
            const msg = getOrCreateAssistant(ev.turn, s);
            if (ev.reasoning) msg.reasoning_content = ev.reasoning;
            if (!msg.content && ev.text && ev.text.trim()) {
              msg.content = ev.text;
            }
          });
        } else if (ev.type === 'tool_start') {
          const toolCall: ToolCallEntry = {
            id: ev.id || `${ev.name}-${ev.turn}`,
            type: 'function',
            function: { name: ev.name, arguments: JSON.stringify(ev.args) },
          };
          set((s) => {
            const msg = getOrCreateAssistant(ev.turn, s);
            msg.toolCalls = [...(msg.toolCalls || []), toolCall];
            if (['finalize', 'desktop_done', 'web_done', 'doc_done', 'code_done'].includes(ev.name)) {
              const summary = ev.args?.summary || ev.args?.message;
              if (summary && typeof summary === 'string') msg.content = summary;
            } else if (!msg.content || (typeof msg.content === 'string' && msg.content.length === 0)) {
              const toolNames = (msg.toolCalls || []).map((tc: ToolCallEntry) => tc.function.name);
              msg.content = `🔧 正在执行：${toolNames.join(' → ')}`;
            }
          });
        } else if (ev.type === 'tool_end') {
          const toolMsgId = crypto.randomUUID();
          const toolCallId = ev.id || `${ev.name}-${ev.turn}`;
          const toolResult = ev.message
            ? (typeof ev.message === 'string' ? ev.message : JSON.stringify(ev.message))
            : `ok`;
          const isDoneTool = ['finalize', 'desktop_done', 'web_done', 'doc_done', 'code_done'].includes(ev.name);
          set((s) => {
            const turnId = turnAssistants.get(ev.turn);
            if (turnId) {
              const msg = s.messages.find((m) => m.id === turnId);
              if (msg) {
                if (isDoneTool && (!msg.content || typeof msg.content !== 'string' || !msg.content.trim())) {
                  msg.content = ev.message && typeof ev.message === 'string' ? ev.message : `✓ 完成`;
                }
                if (!isDoneTool && (!msg.content || typeof msg.content !== 'string' || !msg.content.trim())) {
                  const toolNames = (msg.toolCalls || []).map((tc: ToolCallEntry) => tc.function.name);
                  msg.content = `🔧 已执行：${toolNames.join(' → ')}`;
                }
              }
            }
            s.messages.push({
              id: toolMsgId, role: 'tool', content: toolResult,
              timestamp: new Date().toISOString(), toolCallId,
              _internal: true,
            } as ChatMessage);
          });
          // 持久化 tool 消息到 DB
          await db.execute(
            'INSERT INTO messages (id, conversation_id, role, content, timestamp, tool_call_id, agent_internal, agent_type) VALUES (?, ?, ?, ?, ?, ?, 0, \'free\')',
            [toolMsgId, conversationId, 'tool', toolResult, new Date().toISOString(), toolCallId],
          );
        } else if (ev.type === 'agent_done') {
          set((s) => {
            for (const msgId of turnAssistants.values()) {
              const msg = s.messages.find((m) => m.id === msgId);
              if (msg) msg.status = ev.success ? 'done' : 'error';
            }
          });
        }
      },
    });

    // 所有轮次的 assistant 标记为 done，无内容的兜底
    set((s) => {
      for (const msgId of turnAssistants.values()) {
        const msg = s.messages.find((m) => m.id === msgId);
        if (msg) {
          if (msg.status === 'streaming') msg.status = 'done';
          if (!msg.content || (typeof msg.content === 'string' && msg.content.length === 0)) {
            msg.content = result.message || '任务完成';
          }
        }
      }
    });

    // 持久化所有轮次的 assistant 到 DB（agent_internal=0，不做变形）
    try {
      const currentMessages = get().messages;
      for (const msgId of turnAssistants.values()) {
        const msg = currentMessages.find((m) => m.id === msgId);
        if (!msg) continue;
        const serContent = typeof msg.content === 'string' ? msg.content : '';
        await db.execute(
          'INSERT INTO messages (id, conversation_id, role, content, timestamp, reasoning_content, tool_calls, agent_internal, agent_type) VALUES (?, ?, ?, ?, ?, ?, ?, 0, \'free\')',
          [
            msg.id, conversationId, 'assistant', serContent,
            msg.timestamp, msg.reasoning_content ?? null,
            msg.toolCalls?.length ? JSON.stringify(msg.toolCalls) : null,
          ],
        );
      }
    } catch (dbErr) {
      console.warn('[ChatStore] FreeAgent 持久化 assistant 消息失败:', dbErr);
    }

    return true;
  } catch (err) {
    set((s) => {
      // @ts-expect-error accessing error on state
      s.error = `FreeAgent 执行失败: ${err instanceof Error ? err.message : String(err)}`;
      // @ts-expect-error accessing isStreaming on state
      s.isStreaming = false;
    });
    return true;
  }
}
