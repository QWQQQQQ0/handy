// 上下文压缩：把较早的对话历史折叠成一条摘要消息，让已达 token 上限的聊天能继续。
//
// 三层目标：
//   1. 折叠边界绝不切开 assistant.toolCalls 与其 role:'tool' 结果（Anthropic 会报
//      tool_use_id not found 400，见 tool-loop-handler.ts 里 request_agent 持久化处的注释）。
//   2. 配对按 toolCallId，不按相邻 —— request_agent 会在工具对中间插一条内部 assistant。
//   3. 原文一律进 context_archives，可恢复；messages 里只打 compacted 标记，
//      这样 search_chat_history / memory-compressor 直接查 messages 时事实不丢。
//
// 摘要消息用 role:'user'：聊天循环过滤 role:'system'，且 Anthropic 要求首条为 user
// （系统提示由 apiStreamCompat 另行注入，不在历史数组里）。

import type { ChatMessage, LLMMessage, ToolCall } from '@/types/message';
import type { ProviderConfig } from '@/types/provider';
import type { MessageRow } from '@/db/types';
import { getDB } from '@/db';
import { serializeContent, extractText } from '@/utils/content';
import { estimateTokensOf, ModelScenario, type LlmGateway } from '@/services/llm-gateway/gateway';
import { buildLLMHistory } from '@/stores/chat/build-llm-history';

// ── 对外 API ──

export type CompactReason = 'tool' | 'auto' | 'manual';

export interface CompactRequest {
  conversationId: string;
  /** 通常是 useChatStore.getState().messages */
  messages: ChatMessage[];
  /** 保留多少条最近消息原样不动，默认 20，钳到 [4, 60] */
  keepRecent?: number;
  /** 摘要必须保留的内容提示（当前目标、硬约束、关键事实） */
  focus?: string;
  reason: CompactReason;
  provider: ProviderConfig;
  apiKey: string;
  /** 模型标识，仅落库用 */
  model?: string;
}

export interface CompactResult {
  ok: boolean;
  /** false = 无需折叠（不是错误） */
  compacted: boolean;
  error?: string;
  archiveId?: string;
  summaryMessage?: ChatMessage;
  foldedCount?: number;
  keptCount?: number;
  beforeTokens?: number;
  afterTokens?: number;
}

export const MIN_KEEP_RECENT = 4;
export const MAX_KEEP_RECENT = 60;
export const DEFAULT_KEEP_RECENT = 20;

/** 钳制 keepRecent 到合法区间 */
export function clampKeepRecent(v: unknown, fallback = DEFAULT_KEEP_RECENT): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : fallback;
  return Math.max(MIN_KEEP_RECENT, Math.min(MAX_KEEP_RECENT, n));
}

// ── 折叠边界规划（纯函数） ──

interface PairGroup {
  /** 该组在 messages 数组里的最小下标 */
  lo: number;
  /** 最大下标 */
  hi: number;
}

/**
 * 收集 assistant.toolCalls ↔ role:'tool' 的配对组。
 * 按 toolCallId 关联，**绝不按相邻下标**：request_agent 路径会在两者之间插一条内部 assistant。
 */
export function buildPairGroups(messages: ChatMessage[]): PairGroup[] {
  const ownerById = new Map<string, number>();
  messages.forEach((m, i) => {
    if (m.role !== 'assistant' || !m.toolCalls) return;
    for (const tc of m.toolCalls as ToolCall[]) {
      if (tc?.id) ownerById.set(tc.id, i);
    }
  });

  const resultsByOwner = new Map<number, number[]>();
  messages.forEach((m, i) => {
    if (m.role !== 'tool' || !m.toolCallId) return;
    const owner = ownerById.get(m.toolCallId);
    if (owner === undefined) return; // 孤儿 tool 结果：保持既有行为，不阻塞折叠
    const list = resultsByOwner.get(owner) ?? [];
    list.push(i);
    resultsByOwner.set(owner, list);
  });

  const groups: PairGroup[] = [];
  for (const [owner, results] of resultsByOwner) {
    let lo = owner;
    let hi = owner;
    for (const r of results) {
      if (r < lo) lo = r;
      if (r > hi) hi = r;
    }
    groups.push({ lo, hi });
  }
  return groups;
}

/** 边界是否安全：没有任何配对组被切开 */
function isFoldSafe(groups: PairGroup[], boundary: number): boolean {
  for (const g of groups) {
    if (g.lo < boundary && boundary <= g.hi) return false;
  }
  return true;
}

/**
 * 计算折叠边界：messages[0, boundary) 折叠，messages[boundary, n) 保留。
 *
 * 主规则取「≤ target 的最大安全切点」，即把边界往前吸到配对组的起点 ——
 * 这样保留窗口只会比 keepRecent 多出跨界的那一两组，**绝不折进最近 keepRecent 条**。
 *
 * 兜底：若安全切点退到 0（有一组配对从很靠前一直跨过 target），就把那一组整体折掉
 * —— 宁可少留几条，也不能切开配对，更不能在超限时什么都不做。
 *
 * @returns 折叠条数；0 = 无可折；-1 = 不变量校验失败，拒绝压缩（宁可不压也不能写坏）
 */
export function planFoldBoundary(messages: ChatMessage[], keepRecent: number): number {
  const n = messages.length;
  const keep = clampKeepRecent(keepRecent);
  const target = n - keep;
  if (target <= 0) return 0;

  const groups = buildPairGroups(messages);

  // 主规则：跳到「最大违规组的 lo」，迭代到不动点 —— 得到 ≤ target 的最大安全切点
  let boundary = target;
  for (let guard = 0; guard <= groups.length + 1; guard++) {
    let next = boundary;
    for (const g of groups) {
      if (g.lo < boundary && boundary <= g.hi && g.lo < next) next = g.lo;
    }
    if (next === boundary) break;
    boundary = Math.max(0, next);
    if (boundary === 0) break;
  }

  // 兜底：整体折掉最小的那个「跨越 target」的组
  if (boundary === 0 && target > 0) {
    let bestHi = -1;
    for (const g of groups) {
      if (g.lo < target && target <= g.hi && g.hi < n - MIN_KEEP_RECENT) {
        if (bestHi < 0 || g.hi < bestHi) bestHi = g.hi;
      }
    }
    if (bestHi >= 0) boundary = bestHi + 1;
    else return 0;
  }

  // 绝不折掉最近 MIN_KEEP_RECENT 条（保住正在进行中的那一轮）
  const hardMax = n - MIN_KEEP_RECENT;
  if (boundary > hardMax) boundary = hardMax;
  if (boundary <= 0) return 0;

  return isFoldSafe(groups, boundary) ? boundary : -1;
}

// ── 转写序列化 ──

const TX_TEXT_CAP = 3000;
const TX_TOOL_CAP = 1500;
const TX_ARGS_CAP = 400;
const TX_TOTAL_CAP = 120000;

function clip(s: string, cap: number): string {
  if (s.length <= cap) return s;
  return s.slice(0, cap) + `\n[已截断，原文共 ${s.length} 字符]`;
}

function serializeTranscript(messages: ChatMessage[]): string {
  const toolNameById = new Map<string, string>();
  for (const m of messages) {
    if (m.role !== 'assistant' || !m.toolCalls) continue;
    for (const tc of m.toolCalls as ToolCall[]) {
      if (tc?.id && tc?.function?.name) toolNameById.set(tc.id, tc.function.name);
    }
  }

  const lines: string[] = [];
  let total = 0;
  for (const m of messages) {
    let line: string;
    if (m.role === 'tool') {
      const name = m.toolCallId ? toolNameById.get(m.toolCallId) : undefined;
      const body = typeof m.content === 'string' ? m.content : extractText(m.content);
      line = `[tool ${name || 'unknown'}] ${clip(body, TX_TOOL_CAP)}`;
    } else if (m.role === 'assistant') {
      const body = typeof m.content === 'string' ? m.content : extractText(m.content);
      let head = `[assistant] ${clip(body, TX_TEXT_CAP)}`;
      if (m.toolCalls?.length) {
        const calls = (m.toolCalls as ToolCall[])
          .map((tc) => `${tc?.function?.name || '?'}(${clip(tc?.function?.arguments || '', TX_ARGS_CAP)})`)
          .join(', ');
        head += `\n  → 调用工具: ${calls}`;
      }
      line = head;
    } else {
      const body = typeof m.content === 'string' ? m.content : extractText(m.content);
      line = `[${m.role}] ${clip(body, TX_TEXT_CAP)}`;
    }
    // 图片内容：extractText 已滤掉，这里显式标注存在过图片
    if (Array.isArray(m.content) && m.content.some((p) => (p as { type?: string })?.type === 'image_url')) {
      line += ' [图片]';
    }
    if (total + line.length > TX_TOTAL_CAP) {
      lines.push(`[已省略剩余 ${messages.length - lines.length} 条消息：超出转写总长度上限]`);
      break;
    }
    total += line.length;
    lines.push(line);
  }
  return lines.join('\n\n');
}

// ── LLM 摘要 ──

const SKIP_PREFIXES = ['__REASONING__:', '__TOOLS__:'];

async function summarizeTranscript(opts: {
  transcript: string;
  focus?: string;
  provider: ProviderConfig;
  apiKey: string;
}): Promise<{ ok: true; summary: string } | { ok: false; error: string }> {
  const { getModelService } = await import('@/services/model-service-singleton');
  const modelService = getModelService() as LlmGateway;

  const sys = modelService.buildSystemPrompt(ModelScenario.compaction);
  const userText = `${opts.focus ? `保留重点（必须在摘要中体现）：${opts.focus}\n\n` : ''}<transcript>\n${opts.transcript}\n</transcript>`;

  const messages: LLMMessage[] = [
    ...(sys ? [{ role: 'system' as const, content: sys }] : []),
    { role: 'user' as const, content: userText },
  ];

  let out = '';
  try {
    const stream = modelService.chatStream({
      scenario: ModelScenario.compaction,
      messages,
      provider: opts.provider,
      apiKey: opts.apiKey,
      tools: undefined,
      skipCache: true,
    });
    for await (const chunk of stream) {
      // 关键：绝不能照抄 memory-compressor 那样跳过 __ERROR__ 继续拼 ——
      // 那会得到一个空摘要并把折叠区白白丢掉。遇到错误立刻中止，不写任何东西。
      if (chunk.startsWith('__ERROR__:')) {
        return { ok: false, error: chunk.substring(10) };
      }
      if (SKIP_PREFIXES.some((p) => chunk.startsWith(p))) continue;
      out += chunk;
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  const summary = out.trim();
  if (!summary) return { ok: false, error: '摘要生成返回空内容' };
  return { ok: true, summary };
}

// ── DB 辅助 ──

function toSnapshot(m: ChatMessage): MessageRow {
  return {
    id: m.id,
    conversation_id: m.conversationId,
    role: m.role,
    content: serializeContent(m.content),
    timestamp: m.timestamp,
    reasoning_content: m.reasoning_content ?? null,
    tool_calls: m.toolCalls ? JSON.stringify(m.toolCalls) : null,
    tool_call_id: m.toolCallId ?? null,
    agent_internal: m._agentInternal ? 1 : 0,
    agent_type: m._agentType ?? '',
    compacted: 0,
    compaction_id: null,
    context_summary: m._contextSummary ? 1 : 0,
  };
}

async function insertMessageIfMissing(snap: MessageRow): Promise<void> {
  const db = await getDB();
  await db.execute(
    `INSERT OR IGNORE INTO messages
       (id, conversation_id, role, content, timestamp, reasoning_content, tool_calls, tool_call_id, agent_internal, agent_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      snap.id, snap.conversation_id, snap.role, snap.content, snap.timestamp,
      snap.reasoning_content ?? null, snap.tool_calls ?? null, snap.tool_call_id ?? null,
      snap.agent_internal ?? 0, snap.agent_type ?? '',
    ],
  );
}

// ── 主流程 ──

/**
 * 对某个会话做一次持久化压缩：归档旧消息 + 落摘要消息 + 打 compacted 标记 + 重写 store。
 *
 * 持久化顺序是 archive-first，任一步骤失败都补偿回滚，不会留下半成品状态。
 */
export async function compactConversation(req: CompactRequest): Promise<CompactResult> {
  const messages = req.messages;
  const keepRecent = clampKeepRecent(req.keepRecent);

  const boundary = planFoldBoundary(messages, keepRecent);
  if (boundary === -1) {
    return { ok: false, compacted: false, error: '折叠边界不变量校验失败，已拒绝压缩以避免上下文损坏' };
  }
  if (boundary === 0) {
    return { ok: false, compacted: false, error: '无可折叠的历史（剩余消息不足或无法在不切断工具配对的前提下切分）' };
  }

  const folded = messages.slice(0, boundary);
  const kept = messages.slice(boundary);

  const beforeTokens = estimateTokensOf(buildLLMHistory(messages, { includeInternal: true }));

  const transcript = serializeTranscript(folded);
  const summarized = await summarizeTranscript({
    transcript,
    focus: req.focus,
    provider: req.provider,
    apiKey: req.apiKey,
  });
  if (!summarized.ok) {
    // 摘要失败 = 什么都不写、什么都不改
    return { ok: false, compacted: false, error: `摘要生成失败：${summarized.error}` };
  }

  const archiveId = `ctx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const summaryId = `ctxsum_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();

  const summaryContent =
    `【上下文已压缩 · ${now}】${folded.length} 条历史消息已归档（可通过恢复归档还原）。\n` +
    `以下为保留摘要，请将其作为真实的历史上下文继续工作：\n\n${summarized.summary}`;

  const summaryMessage: ChatMessage = {
    id: summaryId,
    conversationId: req.conversationId,
    role: 'user',
    content: summaryContent,
    timestamp: folded[0]?.timestamp || now,
    status: 'done',
    _contextSummary: true,
  };

  const snapshots = folded.map(toSnapshot);
  const db = await getDB();

  let persistedArchive = false;
  try {
    await db.execute(
      `INSERT INTO context_archives
         (id, conversation_id, created_at, reason, keep_count, summary_message_id, message_count, model, restored_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [archiveId, req.conversationId, now, req.reason, kept.length, summaryId, folded.length, req.model ?? null],
    );
    persistedArchive = true;

    for (let i = 0; i < snapshots.length; i++) {
      await db.execute(
        `INSERT INTO context_archive_messages (archive_id, seq, message_id, snapshot_json)
         VALUES (?, ?, ?, ?)`,
        [archiveId, i, snapshots[i].id, JSON.stringify(snapshots[i])],
      );
    }

    // 折叠区里可能有尚未落库的行（工具循环只在整轮跑完后才写 assistant 行）——先补插
    for (const snap of snapshots) await insertMessageIfMissing(snap);

    for (const snap of snapshots) {
      await db.execute(
        `UPDATE messages SET compacted = 1, compaction_id = ? WHERE id = ?`,
        [archiveId, snap.id],
      );
    }

    await db.execute(
      `INSERT INTO messages
         (id, conversation_id, role, content, timestamp, agent_internal, agent_type, compacted, compaction_id, context_summary)
       VALUES (?, ?, ?, ?, ?, 0, '', 0, ?, 1)`,
      [summaryId, req.conversationId, 'user', summaryContent, summaryMessage.timestamp, archiveId],
    );
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    // 补偿回滚：不留半成品
    try {
      if (persistedArchive) {
        await db.execute(`DELETE FROM context_archive_messages WHERE archive_id = ?`, [archiveId]);
        await db.execute(`DELETE FROM context_archives WHERE id = ?`, [archiveId]);
      }
      await db.execute(
        `UPDATE messages SET compacted = 0, compaction_id = NULL WHERE compaction_id = ?`,
        [archiveId],
      );
      await db.execute(`DELETE FROM messages WHERE id = ?`, [summaryId]);
    } catch { /* 回滚失败只记日志，不掩盖原始错误 */ }
    return { ok: false, compacted: false, error: `归档写入失败：${err}` };
  }

  // 重写 store：持有 historyBeforeCurrent 快照的调用方必须重新读 get().messages
  const { useChatStore } = await import('@/stores/chat/index');
  useChatStore.setState({ messages: [summaryMessage, ...kept] });

  const afterTokens = estimateTokensOf(
    buildLLMHistory([summaryMessage, ...kept], { includeInternal: true }),
  );

  return {
    ok: true,
    compacted: true,
    archiveId,
    summaryMessage,
    foldedCount: folded.length,
    keptCount: kept.length,
    beforeTokens,
    afterTokens,
  };
}

/**
 * 恢复某次压缩：原文行复位（或从快照补插），删掉摘要行。
 * 多次压缩的恢复是 last-wins，v1 不做恢复栈。
 */
export async function restoreContextArchive(archiveId: string): Promise<boolean> {
  const db = await getDB();
  const archives = await db.query<{ id: string; conversation_id: string; summary_message_id: string }>(
    `SELECT id, conversation_id, summary_message_id FROM context_archives WHERE id = ?`,
    [archiveId],
  );
  if (!archives.length) return false;
  const archive = archives[0];

  const rows = await db.query<{ message_id: string; snapshot_json: string }>(
    `SELECT message_id, snapshot_json FROM context_archive_messages WHERE archive_id = ? ORDER BY seq ASC`,
    [archiveId],
  );

  for (const row of rows) {
    let snap: MessageRow;
    try { snap = JSON.parse(row.snapshot_json) as MessageRow; } catch { continue; }

    const existing = await db.query<{ id: string }>(`SELECT id FROM messages WHERE id = ?`, [snap.id]);
    if (existing.length) {
      await db.execute(
        `UPDATE messages SET compacted = 0, compaction_id = NULL WHERE id = ?`,
        [snap.id],
      );
    } else {
      await db.execute(
        `INSERT INTO messages
           (id, conversation_id, role, content, timestamp, reasoning_content, tool_calls, tool_call_id, agent_internal, agent_type, compacted, compaction_id, context_summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 0)`,
        [
          snap.id, snap.conversation_id, snap.role, snap.content, snap.timestamp,
          snap.reasoning_content ?? null, snap.tool_calls ?? null, snap.tool_call_id ?? null,
          snap.agent_internal ?? 0, snap.agent_type ?? '',
        ],
      );
    }
  }

  await db.execute(`DELETE FROM messages WHERE id = ? AND context_summary = 1`, [archive.summary_message_id]);
  await db.execute(`UPDATE context_archives SET restored_at = ? WHERE id = ?`, [new Date().toISOString(), archiveId]);

  // 重载会话，让 UI 反映还原后的转写
  const { useChatStore } = await import('@/stores/chat/index');
  const st = useChatStore.getState();
  if (st.activeConversation?.id === archive.conversation_id) {
    await st.loadMessages(archive.conversation_id);
  }
  return true;
}

/**
 * 删除某会话的全部上下文归档（会话删除时级联，防 context_archives / context_archive_messages 孤儿）。
 * 归档表没有外键级联，删会话时若不顺手清，会永远堆在库里。
 */
export async function deleteConversationArchives(conversationId: string): Promise<void> {
  const db = await getDB();
  await db.execute(
    `DELETE FROM context_archive_messages
      WHERE archive_id IN (SELECT id FROM context_archives WHERE conversation_id = ?)`,
    [conversationId],
  );
  await db.execute(`DELETE FROM context_archives WHERE conversation_id = ?`, [conversationId]);
}
