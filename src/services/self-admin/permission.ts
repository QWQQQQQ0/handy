// 自控权限分级（STEP 1 地基）— 危险等级 + 信任模式的唯一权威定义。
// 危险判定以 runSelfAdmin 调用时传入的 level 为准（旧 FREE_AGENT_TOOLS 白名单已废弃）。

import { useSettingsStore } from '@/stores/settings-store';

/** 工具危险等级（唯一权威枚举） */
export type DangerLevel = 'read' | 'write' | 'dangerous' | 'self-modify';

/** 信任模式（唯一权威枚举），存 settings-store 的 selfControlTrustMode */
export type TrustMode = 'strict' | 'normal' | 'auto';

export const DANGER_LEVELS: DangerLevel[] = ['read', 'write', 'dangerous', 'self-modify'];
export const TRUST_MODES: TrustMode[] = ['strict', 'normal', 'auto'];

/**
 * 权限规则表（见 docs/SELF_CONTROL_PLAN.md 总体架构）：
 *
 * | 等级        | strict | normal | auto |
 * |-------------|--------|--------|------|
 * | read        | 直接执行 | 直接执行 | 直接执行 |
 * | write       | 确认    | 直接执行 | 直接执行 |
 * | dangerous   | 确认    | 确认    | 直接执行 |
 * | self-modify | 确认    | 确认    | 确认（auto 也不放行） |
 */
export function checkPermission(level: DangerLevel, mode: TrustMode): { needConfirm: boolean } {
  switch (level) {
    case 'read':
      return { needConfirm: false };
    case 'write':
      return { needConfirm: mode === 'strict' };
    case 'dangerous':
      return { needConfirm: mode !== 'auto' };
    case 'self-modify':
      // 自我修改永远要人点头
      return { needConfirm: true };
    default:
      // 未知等级一律 fail-closed：JS 运行时传进来的值不受 TS 枚举约束，
      // 没有 default 就会返回 undefined，needConfirm 解构成 falsy 直接放行。
      return { needConfirm: true };
  }
}

/** 读取当前信任模式（默认 normal）。store 未 load 时回退 localStorage。 */
export function getTrustMode(): TrustMode {
  const fromStore = useSettingsStore.getState().selfControlTrustMode;
  if (fromStore) return fromStore;
  try {
    const raw = localStorage.getItem('self_control_trust_mode');
    if (raw === 'strict' || raw === 'normal' || raw === 'auto') return raw;
  } catch { /* ignore */ }
  return 'normal';
}
