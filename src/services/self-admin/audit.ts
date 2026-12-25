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

/**
 * 敏感字段脱敏后再入审计。三条规则，缺一不可：
 *   1. 键名命中 SENSITIVE → 值打码（apiKey / password / token …）
 *   2. 值本身长得像机密 → 打码，与键名无关（PEM 私钥块、sk-/ghp_/AKIA/xox 令牌）
 *   3. 整文件正文（content / new_content / code…）→ 换成长度+指纹，不落原文
 *      （code_propose_change 的 files[].new_content 是整文件全文，落审计等于把
 *       被改文件里的一切——包括里面可能存在的密钥——复制一份进 app_audit/app_logs）
 *
 * 另外 settings_set 这类 {key, value} 结构，敏感性取决于 key 的**值**（设置名），
 * 而不是参数名 "key" —— 只做键名匹配会整个漏掉。
 */
function redactParams(params: unknown): string | null {
  if (params === undefined || params === null) return null;
  const SENSITIVE_NAME = /api[_-]?key|password|passwd|token|secret|authorization|private[_-]?key|credential/i;
  /** 长正文字段：换指纹，不落原文 */
  const BULK_CONTENT = /^(content|new_content|newContent|text|code|source|body|diff|prompt)$/i;
  /** 值形态像机密：与键名无关 */
  const SENSITIVE_VALUE = [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*-----END [A-Z ]*PRIVATE KEY-----/,
    // 带分隔符的令牌（sk- / ghp_ / xoxb- …）
    /\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{16,}\b/,
    // AWS Access Key ID：AKIA/ASIA + 16 位大写字母数字，**没有**分隔符
    /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
    /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/i,
  ];

  const looksSecret = (s: string): boolean => SENSITIVE_VALUE.some((re) => re.test(s));
  const fingerprint = (s: string): string =>
    `<len=${s.length} sha256=${((): string => {
      // 简易非密码学指纹（审计只做比对/去重，不需要抗碰撞）
      let h = 0x811c9dc5;
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
      return (h >>> 0).toString(16).padStart(8, '0');
    })()}>`;

  const seen = new WeakSet<object>();
  const walk = (v: unknown, keyHint?: string): unknown => {
    if (typeof v === 'string') {
      if (looksSecret(v)) return '***';
      if ((keyHint && BULK_CONTENT.test(keyHint)) || v.length > 2000) return fingerprint(v);
      return v;
    }
    if (v && typeof v === 'object') {
      if (seen.has(v as object)) return '[circular]';
      seen.add(v as object);
      if (Array.isArray(v)) return v.map((x) => walk(x, keyHint));
      const src = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      // settings_set({key, value})：敏感性看 settings 名字（key 的值）
      const settingName = typeof src['key'] === 'string' ? (src['key'] as string) : '';
      for (const [k, val] of Object.entries(src)) {
        if (SENSITIVE_NAME.test(k)) { out[k] = '***'; continue; }
        if (k === 'value' && SENSITIVE_NAME.test(settingName)) { out[k] = '***'; continue; }
        out[k] = walk(val, k);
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
