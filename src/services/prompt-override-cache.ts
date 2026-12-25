// 系统提示覆盖的同步内存缓存（零依赖，可安全打进 sidecar 包）。
// DB 权威在 system-prompt-overrides.ts；本模块只做同步读，
// 供 gateway.buildSystemPrompt（同步函数）使用。缓存未加载/边车进程内为空 → 返回 null 用默认提示，零影响。

const _cache = new Map<string, string>();

export function setOverrideCache(scenario: string, text: string | null): void {
  if (text === null) _cache.delete(scenario);
  else _cache.set(scenario, text);
}

export function getOverrideSync(scenario: string): string | null {
  return _cache.get(scenario) ?? null;
}

export function replaceOverrideCache(entries: Array<{ scenario: string; text: string }>): void {
  _cache.clear();
  for (const e of entries) _cache.set(e.scenario, e.text);
}
