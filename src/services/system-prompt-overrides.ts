// 系统提示运行时覆盖层（SELF_CONTROL_PLAN STEP 6）。
// 权威存储：system_prompt_overrides 表（DB，不放 localStorage——要审计、要跨窗口一致）。
// 拼装接线：client.ts injectSystemPrompt（async，主链路）+ gateway.buildSystemPrompt（经同步缓存）。
// 只替换正文；{menu}/工具协议等协议段由拼装层强制注入，写入时结构校验兜底。

import { getDB } from '@/db';
import type { SystemPromptOverrideRow } from '@/db/types';
import systemPrompts from '@/config/system-prompts.json';
import { setOverrideCache, replaceOverrideCache, getOverrideSync } from './prompt-override-cache';

export { getOverrideSync };

/** 全部合法场景 key（数量以 system-prompts.json 实际为准，不要在文案里写死数字） */
export function listPromptScenarios(): string[] {
  return Object.keys(systemPrompts);
}

/** 出厂默认正文 */
export function getDefaultPrompt(scenario: string): string {
  return (systemPrompts as Record<string, string>)[scenario] ?? '';
}

export interface PromptOverride {
  text: string;
  updatedAt: number;
}

/** 读取某场景的覆盖（无则 null） */
export async function getPromptOverride(scenario: string): Promise<PromptOverride | null> {
  const db = await getDB();
  const rows = await db.query<SystemPromptOverrideRow>(
    'SELECT * FROM system_prompt_overrides WHERE scenario = ?', [scenario],
  );
  if (rows.length === 0) return null;
  return { text: rows[0].override_text, updatedAt: rows[0].updated_at };
}

/** 列出全部覆盖（scenario + 时间） */
export async function listPromptOverrides(): Promise<Array<{ scenario: string; updatedAt: number }>> {
  const db = await getDB();
  const rows = await db.query<SystemPromptOverrideRow>(
    'SELECT * FROM system_prompt_overrides ORDER BY scenario ASC',
  );
  return rows.map((r) => ({ scenario: r.scenario, updatedAt: r.updated_at }));
}

/** 写覆盖（upsert），同步刷新内存缓存 */
export async function setPromptOverride(scenario: string, text: string): Promise<void> {
  const db = await getDB();
  const now = Math.floor(Date.now() / 1000);
  await db.execute(
    `INSERT INTO system_prompt_overrides (scenario, override_text, updated_at) VALUES (?,?,?)
     ON CONFLICT(scenario) DO UPDATE SET override_text = excluded.override_text, updated_at = excluded.updated_at`,
    [scenario, text, now],
  );
  setOverrideCache(scenario, text);
}

/** 删覆盖（回厂），返回是否有行被删 */
export async function resetPromptOverride(scenario: string): Promise<boolean> {
  const db = await getDB();
  const rows = await db.query<{ scenario: string }>(
    'SELECT scenario FROM system_prompt_overrides WHERE scenario = ?', [scenario],
  );
  if (rows.length === 0) return false;
  await db.execute('DELETE FROM system_prompt_overrides WHERE scenario = ?', [scenario]);
  setOverrideCache(scenario, null);
  return true;
}

/** 从 DB 全量刷新同步缓存（gateway/进程内拼装点用） */
export async function refreshOverrideCache(): Promise<void> {
  try {
    const db = await getDB();
    const rows = await db.query<SystemPromptOverrideRow>('SELECT * FROM system_prompt_overrides');
    replaceOverrideCache(rows.map((r) => ({ scenario: r.scenario, text: r.override_text })));
  } catch { /* 缓存刷新失败不影响默认提示 */ }
}

/** 解析生效提示（覆盖优先）。source 标记来源供工具展示。 */
export async function resolvePrompt(scenario: string): Promise<{ text: string; source: 'default' | 'override'; updatedAt?: number }> {
  const o = await getPromptOverride(scenario);
  if (o) return { text: o.text, source: 'override', updatedAt: o.updatedAt };
  return { text: getDefaultPrompt(scenario), source: 'default' };
}

// ── 结构校验（STEP 6 护栏） ──

/**
 * override 写入前结构校验。返回 null=通过，否则返回拒绝原因。
 * 规则（docs/specs/system-prompt-structure.md §4）：
 *   1. text 非空
 *   2. 原提示的占位符（{menu}/{goal}/{task}/…）必须全部保留
 *   3. 原提示含工具调用协议句时，override 须保留同类语义（关键词命中）
 */
export function validateOverride(original: string, text: string): string | null {
  if (!text || !text.trim()) return '覆盖文本不能为空';

  // 1) 占位符保留
  const placeholders = [...new Set(original.match(/\{[a-z_]+\}/g) ?? [])];
  const missing = placeholders.filter((p) => !text.includes(p));
  if (missing.length > 0) {
    return `结构校验拒绝：原文含占位符 ${missing.join(', ')}，覆盖文本必须保留（协议段禁改）`;
  }

  // 2) 工具协议语义保留
  const protoRe = /function call|工具调用|调用工具|call (?:the )?tool|respond ONLY/i;
  if (protoRe.test(original) && !/(function|工具|tool)/i.test(text)) {
    return '结构校验拒绝：原提示含工具调用协议，覆盖文本必须保留工具调用相关语义（协议段禁改）';
  }

  return null;
}
