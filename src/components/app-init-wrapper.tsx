import { useEffect, useState } from 'react';
import { ThemeProvider } from './theme-provider';
import { useSettingsStore } from '@/stores/settings-store';
import { useModelConfigStore } from '@/stores/model-config-store';
import { setLocale } from '@/i18n/strings';
import { appLogger } from '@/services/app-logger';
import { watcherManager } from '@/services/watcher';
import { getMemoryCompressor } from '@/services/memory-compressor';
import { setApiBaseUrl } from '@/api/client';
import { isTauri } from '@/utils/platform';

export function AppInitWrapper() {
  const loadSettings = useSettingsStore((s) => s.load);
  const loaded = useSettingsStore((s) => s.loaded);
  const loadConfigs = useModelConfigStore((s) => s.load);
  const locale = useSettingsStore((s) => s.locale);
  const [fallbackBanner, setFallbackBanner] = useState(false);

  useEffect(() => {
    const init = async () => {
      // Production Tauri: point API calls to local backend server
      // (Vite dev marks import.meta.env.DEV, so skip there — the Vite middleware handles it)
      if (isTauri() && !(import.meta as any).env?.DEV) {
        setApiBaseUrl('http://localhost:5174');
        // 7-pre 设置迁移：嵌入 origin ↔ 127.0.0.1:5174 origin 的 localStorage 搬运
        await migrateSettingsAcrossOrigins();
      }
      loadSettings();
      await loadConfigs();
      appLogger.start();
      watcherManager.restore().catch(() => {});
      watcherManager.initSync().catch(() => {});

      // ── 长期记忆每日压缩（后台静默执行，不阻塞 UI） ──
      scheduleDailyCompression();

    };
    init();
  }, [loadSettings, loadConfigs]);

  // ── 7-pre 兜底提示：sidecar 起不来 / dist 不可服务时窗口留在内嵌 UI ──
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { getCurrentWebviewWindow } = await import('@tauri-apps/api/webviewWindow');
        const win = getCurrentWebviewWindow();
        unlisten = await win.listen<string>('frontend-source', (e) => {
          if (e.payload === 'embedded-fallback') setFallbackBanner(true);
        });
      } catch { /* ignore */ }
    })();
    return () => { unlisten?.(); };
  }, []);

  useEffect(() => {
    if (loaded) {
      setLocale(locale ? (locale === 'zh' ? 'zh' : 'en') : 'zh');
    }
  }, [loaded, locale]);

  // ── 生产环境 devtools 快捷键：Ctrl+Shift+I 打开 WebView 控制台 ──
  useEffect(() => {
    if (!isTauri()) return;
    const handler = async (e: KeyboardEvent) => {
      // Ctrl+Shift+I (标准 devtools 快捷键) 或 F12
      const isF12 = e.key === 'F12';
      const isCtrlShiftI = e.ctrlKey && e.shiftKey && (e.key === 'I' || e.key === 'i');
      if (isF12 || isCtrlShiftI) {
        e.preventDefault();
        e.stopPropagation();
        try {
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          getCurrentWindow().openDevTools();
        } catch (err) {
          console.warn('[devtools] openDevTools failed:', err);
        }
      }
    };
    // 使用 capture 阶段，在 WebView 拦截之前捕获
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, []);

  return (
    <>
      {fallbackBanner && (
        <div className="flex items-center gap-3 px-4 py-2 bg-amber-50 dark:bg-amber-950 border-b border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-[12px]">
          <span>
            ⚠️ 正在以内置恢复模式运行：新版前端资产未能加载（sidecar 未启动或 dist 缺失）。
            可执行 <code>node scripts/self-build.cjs</code> 修复后重启应用。
          </span>
          <button
            onClick={() => setFallbackBanner(false)}
            className="ml-auto px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900"
          >
            知道了
          </button>
        </div>
      )}
      <ThemeProvider />
    </>
  );
}

/**
 * 7-pre 设置迁移：window origin 从 tauri.localhost 切到 127.0.0.1:5174 后，
 * localStorage（主题/工作区/工具开关等）按 origin 隔离会「丢失」。
 * 这里做一次性搬运：嵌入 origin 每次启动导出快照到 sidecar；
 * 外部 origin 首启（localStorage 为空）时导入快照。
 */
async function migrateSettingsAcrossOrigins(): Promise<void> {
  const MARKER = '__settings_origin_migrated';
  try {
    const isExternal = location.port === '5174';
    if (isExternal) {
      if (localStorage.getItem(MARKER)) return;
      const hasAny = Object.keys(localStorage).some((k) => k !== MARKER);
      if (hasAny) { localStorage.setItem(MARKER, '1'); return; } // 已有自己的数据，不覆盖
      const r = await fetch('http://127.0.0.1:5174/settings-dump');
      const dump = (await r.json()) as Record<string, unknown>;
      let n = 0;
      for (const [k, v] of Object.entries(dump ?? {})) {
        if (typeof v === 'string') { localStorage.setItem(k, v); n++; }
      }
      localStorage.setItem(MARKER, '1');
      if (n > 0) console.log(`[settings-migrate] imported ${n} entries from embedded origin`);
    } else {
      const dump: Record<string, string> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k !== MARKER) dump[k] = localStorage.getItem(k) ?? '';
      }
      fetch('http://127.0.0.1:5174/settings-dump', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(dump),
      }).catch(() => { /* 后端不可用（兜底模式）时忽略 */ });
    }
  } catch { /* 迁移失败不阻塞启动 */ }
}

/**
 * 检查是否需要执行每日记忆压缩，如果需要则在后台静默执行。
 * 延迟 3 秒启动，避免与应用初始化竞速。
 * 内置重试机制：如果首次检查失败（DB 未就绪等瞬态错误），会延迟重试最多 3 次。
 */
async function scheduleDailyCompression(retryCount = 0) {
  const MAX_RETRIES = 3;
  const RETRY_DELAY_MS = 5000; // 重试间隔 5 秒

  try {
    const compressor = getMemoryCompressor();
    const needs = await compressor.needsCompression();
    if (!needs) {
      // 如果是重试阶段，输出更详细的信息
      if (retryCount > 0) {
        console.log(`[MemoryCompressor] Retry #${retryCount}: compression still not needed, giving up.`);
      } else {
        console.log('[MemoryCompressor] No compression needed today — ' +
          `(already done, or < 3 unsummarized messages)`);
      }
      return;
    }

    console.log('[MemoryCompressor] Daily compression needed, starting...');

    // 延迟执行，让 UI 先渲染完毕
    setTimeout(async () => {
      try {
        const modelStore = useModelConfigStore.getState();
        const provider = modelStore.defaultConfig();
        if (!provider) {
          console.log('[MemoryCompressor] No model provider configured, skipping daily compression');
          return;
        }
        // 尝试解密 API key（后台静默执行，无密码时传空字符串）
        const apiKey = await modelStore.getApiKey(provider.id, '');
        if (!apiKey) {
          console.log('[MemoryCompressor] No API key available (可能需要密码解密), skipping daily compression');
          return;
        }
        console.log('[MemoryCompressor] Executing compression with provider:', provider.id);
        await compressor.compress(provider, apiKey);
        console.log('[MemoryCompressor] Daily compression completed successfully');
      } catch (err) {
        console.warn('[MemoryCompressor] Daily compression failed:', err);
      }
    }, 3000);
  } catch (err) {
    console.warn(`[MemoryCompressor] needsCompression check failed (attempt ${retryCount + 1}/${MAX_RETRIES + 1}):`, err);
    // 瞬态错误（如 DB 未就绪）时延迟重试
    if (retryCount < MAX_RETRIES) {
      console.log(`[MemoryCompressor] Will retry in ${RETRY_DELAY_MS / 1000}s...`);
      setTimeout(() => scheduleDailyCompression(retryCount + 1), RETRY_DELAY_MS);
    }
  }
}
