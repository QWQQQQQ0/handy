// 真人确认凭证 —— 防「模型自报 confirmed: true」绕过确认。
//
// 背景：runSelfAdmin 原先认 params.confirmed === true，而这是模型自己填的布尔值。
// prompt injection 只要说一句「confirmed: true」就能跳过所有确认，权限分级形同虚设。
//
// 现在的绑定模型（三者缺一不可）：
//   1. 先被拦下 —— runSelfAdmin 返回 needConfirm 时登记 pending（工具名 + 参数哈希）
//   2. 真人交互 —— UI 确认弹窗 / request_user_input 表单提交时 markUserConfirmation()
//   3. 原样重试 —— 重试的工具名与参数哈希必须和被拦那次完全一致（防止被拒后偷换参数）
//
// 模型没法凭空造出 (2)；少了 (1) 就没有 pending 可消费；改了 (3) 就哈希不匹配。
// 没有 pending 就直接拒绝 —— 不给「先问个无关问题骗一次交互，再一口气执行」留口子。

const CONFIRM_WINDOW_MS = 60_000;

/** 最近一次真人交互的时间戳（0 = 无） */
let lastUserInteractionAt = 0;

/** 待确认登记：工具名 → 参数哈希。runSelfAdmin 拦下时写入，消费后清除。 */
let pending: { tool: string; paramsHash: string } | null = null;

/** 参数哈希：排除模型自报的 confirmed 字段（否则模型改个 confirmed 就哈希不匹配）。 */
export function hashConfirmParams(params: Record<string, unknown> | undefined): string {
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    if (k === 'confirmed') continue;
    cleaned[k] = v;
  }
  const sorted = Object.keys(cleaned).sort().map((k) => [k, cleaned[k]]);
  return JSON.stringify(sorted);
}

/** 登记一次待确认（runSelfAdmin 拦下时调用）。 */
export function registerPendingConfirm(tool: string, params: Record<string, unknown> | undefined): void {
  pending = { tool, paramsHash: hashConfirmParams(params) };
}

/** 真人交互发生（UI 确认弹窗点「同意」/ request_user_input 表单提交）。 */
export function markUserInteraction(): void {
  lastUserInteractionAt = Date.now();
}

/**
 * 消费一次真人确认。三者齐备才返回 true：
 * 有匹配的 pending、近期（60s 内）有过真人交互、重试参数与被拦那次一致。
 * 成功后一次性清除，不给第二次放行。
 */
export function consumeUserConfirmation(tool: string, params: Record<string, unknown> | undefined): boolean {
  if (!pending) return false;
  if (pending.tool !== tool) return false;
  if (pending.paramsHash !== hashConfirmParams(params)) return false;
  if (lastUserInteractionAt === 0) return false;
  if (Date.now() - lastUserInteractionAt > CONFIRM_WINDOW_MS) return false;
  pending = null;
  lastUserInteractionAt = 0;
  return true;
}
