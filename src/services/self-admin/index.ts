// 自控统一包装器（STEP 1 地基）— 权限检查 + 用户确认 + 审计，一条龙。
// 之后所有自控工具（app-manage / app-evolve）都走这条管线：
//
//   const r = await runSelfAdmin('update_settings', 'write', params, () => handler(params));
//
// 内部流程：checkPermission → 需确认且未确认则返回 needConfirm（由调用方走
// request_user_input 向用户确认，用户同意后重新调用并附 confirmed: true）→ 执行 → recordAudit。
// read 级不落审计（避免噪音），其余级别执行后一律落审计（含失败/异常）。

import { checkPermission, getTrustMode, type DangerLevel } from './permission';
import { recordAudit } from './audit';
import { consumeUserConfirmation, registerPendingConfirm } from './confirm';

export type { DangerLevel, TrustMode } from './permission';
export { checkPermission, getTrustMode } from './permission';
export { recordAudit, queryAudit, type AuditEntry, type AuditFilter } from './audit';

export interface SelfAdminOutcome<T> {
  ok: boolean;
  /** true = 需要用户确认后重试（未执行任何操作） */
  needConfirm?: boolean;
  /** 本次是否经过用户确认 */
  confirmed?: boolean;
  message?: string;
  data?: T;
}

export interface SelfAdminOptions {
  sessionId?: string;
}

/** 结果摘要：优先取 SkillResult 风格的 message，其次 JSON 截断 */
function summarize(data: unknown): string {
  if (data === null || data === undefined) return '';
  if (typeof data === 'object') {
    const d = data as { success?: unknown; message?: unknown };
    if (typeof d.message === 'string') {
      return `${d.success === false ? 'FAIL' : 'OK'}: ${d.message}`;
    }
    try {
      return JSON.stringify(data);
    } catch {
      return String(data);
    }
  }
  return String(data);
}

/**
 * 自控工具统一包装器。
 *
 * @param tool   工具名（审计标识）
 * @param level  危险等级
 * @param params 工具参数（params.confirmed === true 表示用户已确认）
 * @param exec   实际执行体
 */
export async function runSelfAdmin<T>(
  tool: string,
  level: DangerLevel,
  params: Record<string, unknown> | undefined,
  exec: () => Promise<T>,
  opts?: SelfAdminOptions,
): Promise<SelfAdminOutcome<T>> {
  const mode = getTrustMode();
  const { needConfirm } = checkPermission(level, mode);

  if (needConfirm) {
    // 模型自报的 confirmed 一律不算数 —— 必须凑齐「先被拦下 → 真人交互 → 原样重试」三件事。
    // 见 ./confirm.ts。少了这层，prompt injection 一句 "confirmed": true 就跳过所有确认，
    // 权限分级（含 self-modify）形同虚设。
    if (!consumeUserConfirmation(tool, params)) {
      registerPendingConfirm(tool, params);
      // 不执行、不落审计——被拦下的尝试没有产生副作用
      return {
        ok: false,
        needConfirm: true,
        message:
          `⚠️ 工具 "${tool}"（危险等级 ${level}，当前信任模式 ${mode}）需要用户确认。` +
          `请调用 request_user_input 向用户说明并征得同意；用户在界面上同意后，` +
          `用**完全相同**的参数重新调用 "${tool}"。` +
          `（参数里的 "confirmed": true 只是提示，真正放行的是用户在界面上的操作。）`,
      };
    }
  }

  const confirmed = needConfirm;

  let data: T;
  try {
    data = await exec();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (level !== 'read') {
      await recordAudit({
        tool,
        level,
        params,
        resultSummary: `ERROR: ${msg}`,
        confirmed,
        sessionId: opts?.sessionId,
      });
    }
    throw e;
  }

  if (level !== 'read') {
    await recordAudit({
      tool,
      level,
      params,
      resultSummary: summarize(data),
      confirmed,
      sessionId: opts?.sessionId,
    });
  }

  return { ok: true, confirmed, data };
}
