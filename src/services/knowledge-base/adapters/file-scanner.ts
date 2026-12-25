// 知识库 adapter — 文件系统扫描（Rust kb_scan 流式枚举 → 批量 upsert）

import type { SQLiteAdapter } from '@/db/adapter';
import type { KbFileMeta } from '../types';
import { ingestFiles, markMissing } from '../indexer';
import { isTauri } from '@/utils/platform';

/** 默认排除目录（glob 片段，大小写不敏感） */
export const DEFAULT_EXCLUDES = [
  'node_modules', '.git', 'AppData', '$Recycle.Bin', 'System Volume Information',
  '.cache', '.npm', '.vscode', 'target', 'dist', 'build', '__pycache__',
];

export interface ScanProgress {
  scanned: number;
  lastDir: string;
}

export interface ScanResult {
  ok: boolean;
  total: number;
  missing: number;
  archived: number;
  error?: string;
}

/**
 * 扫描一个根目录并写入知识库。
 * Rust kb_scan 返回全部元数据（上限由 Rust 侧控制），前端分批入库。
 */
export async function scanRoot(
  db: SQLiteAdapter,
  root: string,
  excludes: string[] = DEFAULT_EXCLUDES,
  onProgress?: (p: ScanProgress) => void,
): Promise<ScanResult> {
  if (!isTauri()) {
    return { ok: false, total: 0, missing: 0, archived: 0, error: 'file scan requires Tauri desktop' };
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const files = await invoke<KbFileMeta[]>('kb_scan', { root, excludes });
    let total = 0;
    const presentPaths = new Set<string>();
    const BATCH = 500;
    for (let i = 0; i < files.length; i += BATCH) {
      const batch = files.slice(i, i + BATCH);
      total += await ingestFiles(db, batch, root);
      for (const f of batch) presentPaths.add(f.path.toLowerCase());
      onProgress?.({ scanned: i + batch.length, lastDir: batch[batch.length - 1]?.dir ?? root });
    }
    const { missing, archived } = await markMissing(db, [root], presentPaths);
    await markRootScanned(db, root);
    return { ok: true, total, missing, archived };
  } catch (e) {
    return { ok: false, total: 0, missing: 0, archived: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 扫描所有启用的 kb_scan_roots */
export async function scanAllRoots(
  db: SQLiteAdapter,
  onProgress?: (root: string, p: ScanProgress) => void,
): Promise<ScanResult> {
  let total = 0, missing = 0, archived = 0;
  const roots = await db.query<{ root: string; excludes: string | null }>(
    'SELECT root, excludes FROM kb_scan_roots WHERE enabled = 1',
  );
  for (const r of roots) {
    let excludes = DEFAULT_EXCLUDES;
    try {
      if (r.excludes) {
        const parsed = JSON.parse(r.excludes) as string[];
        if (Array.isArray(parsed) && parsed.length > 0) excludes = parsed;
      }
    } catch { /* 用默认 */ }
    const res = await scanRoot(db, r.root, excludes, p => onProgress?.(r.root, p));
    total += res.total;
    missing += res.missing;
    archived += res.archived;
  }
  return { ok: true, total, missing, archived };
}

/** 记录扫描时间 */
export async function markRootScanned(db: SQLiteAdapter, root: string): Promise<void> {
  try {
    await db.execute(
      "UPDATE kb_scan_roots SET last_scanned_at = ? WHERE root = ?",
      [new Date().toISOString(), root],
    );
  } catch { /* ignore */ }
}

/** 默认扫描根：Desktop/Documents/Downloads（存在才加）+ <app_root>/docs（说明书，SELF_CONTROL_PLAN 2.5） */
export async function ensureDefaultRoots(db: SQLiteAdapter): Promise<string[]> {
  const added: string[] = [];
  if (!isTauri()) return added;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const home = await invoke<string>('get_app_data_dir'); // 仅探测 Tauri 可用；主目录另取
    void home;
    const candidates = await invoke<string[]>('kb_default_roots');
    for (const root of candidates) {
      try {
        await db.execute(
          "INSERT OR IGNORE INTO kb_scan_roots (root, excludes, enabled) VALUES (?, ?, 1)",
          [root, JSON.stringify(DEFAULT_EXCLUDES)],
        );
        added.push(root);
      } catch { /* ignore */ }
    }
    // 应用目录/docs：说明书与设计文档进知识库（默认扫描根不含应用目录，需显式添加）
    try {
      const projectRoot = (await invoke<string>('get_project_dir')).replace(/\\/g, '/').replace(/\/+$/, '');
      const docsRoot = `${projectRoot}/docs`;
      await db.execute(
        "INSERT OR IGNORE INTO kb_scan_roots (root, excludes, enabled) VALUES (?, ?, 1)",
        [docsRoot, JSON.stringify(DEFAULT_EXCLUDES)],
      );
      added.push(docsRoot);
    } catch { /* ignore */ }
  } catch { /* ignore */ }
  return added;
}
