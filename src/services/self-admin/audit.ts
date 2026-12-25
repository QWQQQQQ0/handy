// 自控审计（STEP 1 地基）— app_audit 表读写。
// 所有经 runSelfAdmin 的写操作自动落库；audit_query 工具供 LLM 自查。

import { getDB } from '@/db';
import type { AppAuditRow } from '@/db/types';

export interface AuditEntry {
  tool: string;
  /** read | write | dangerous | self-modify */
  level: string;
  params?: unknown;
  resultSummary?: string;
  /** 1 = 经用户确认 */
  confirmed?: boolean;
  sessionId?: string;
}

/** 敏感字段脱敏：apiKey/password/token 等一律打码后再入审计 */
function redactParams(params: unknown): string | null {
  if (params === undefined || params === null) return null;
  const SENSITIVE = /api[_-]?key|password|passwd|token|secret|authorization/i;
  const seen = new WeakSet<object>();
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string' && v.length > 2000) return v.substring(0, 2000) + '...';
    if (v && typeof v === 'object') {
      if (seen.has(v as object)) return '[circular]';
      seen.add(v as object);
      if (Array.isArray(v)) return v.map(walk);
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        out[k] = SENSITIVE.test(k) ? '***' : walk(val);
      }
      return out;
    }
    return v;
  };
  try {
    return JSON.stringify(walk(params));
  } catch {
    return null;
  }
}

/** 记录一条审计。审计失败不阻断业务，仅告警。 */
export async function recordAudit(entry: AuditEntry): Promise<void> {
  const ts = Math.floor(Date.now() / 1000);
  const summary = (entry.resultSummary ?? '').substring(0, 1000) || null;
  try {
    const db = await getDB();
    await db.execute(
      `INSERT INTO app_audit (ts, tool_name, danger_level, params_json, result_summary, confirmed, session_id)
       VALUES (?,?,?,?,?,?,?)`,
      [
        ts,
        entry.tool,
        entry.level,
        redactParams(entry.params),
        summary,
        entry.confirmed ? 1 : 0,
        entry.sessionId ?? null,
      ],
    );
  } catch (e) {
    console.warn('[self-admin] recordAudit failed:', e);
  }
  // 同步一条 app_logs（log_query 可见的工具调用流），app_audit 仍是唯一权威
  try {
    const { storeAppLog } = await import('@/services/cache-service');
    await storeAppLog({
      source: 'app',
      source_id: 'self-admin',
      source_name: entry.tool,
      level: summary?.startsWith('ERROR') || summary?.startsWith('FAIL') ? 'warn' : 'info',
      event: 'tool_call',
      message: `${entry.tool} [${entry.level}]${entry.confirmed ? ' [confirmed]' : ''}${summary ? `: ${summary}` : ''}`,
      detail: redactParams(entry.params),
      snapshot_path: null,
      timestamp: ts,
    });
  } catch { /* 日志流写入失败不影响审计 */ }
}

export interface AuditFilter {
  tool?: string;
  level?: string;
  /** unix 秒，只查该时间之后的记录 */
  since?: number;
  limit?: number;
}

/** 查询审计记录（新→旧）。read 级操作默认不落库，因此查不到只读工具的记录。 */
export async function queryAudit(filter: AuditFilter = {}): Promise<AppAuditRow[]> {
  const db = await getDB();
  const cond: string[] = [];
  const args: unknown[] = [];
  if (filter.tool) {
    cond.push('tool_name = ?');
    args.push(filter.tool);
  }
  if (filter.level) {
    cond.push('danger_level = ?');
    args.push(filter.level);
  }
  if (filter.since && filter.since > 0) {
    cond.push('ts >= ?');
    args.push(filter.since);
  }
  const where = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(filter.limit) || 50, 1), 200);
  args.push(limit);
  return db.query<AppAuditRow>(
    `SELECT * FROM app_audit ${where} ORDER BY ts DESC, id DESC LIMIT ?`,
    args,
  );
}
