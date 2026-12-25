// 知识库 — KnowledgeBaseService 对外接口
// 检索（knowledge_search）/ 记录（knowledge_remember）/ 刷新（knowledge_refresh）
// 设计文档: docs/KNOWLEDGE_BASE_DESIGN.md

import { getDB } from '@/db';
import type { SQLiteAdapter } from '@/db/adapter';
import type { KbItemRow, KbAliasRow, KbScanRootRow } from '@/db/types';
import type {
  KbIngestInput, KbItem, KbSearchQuery, KbSearchResult,
} from './types';
import { searchKb, bumpUsage, isFtsAvailable } from './query';
import { ingest, markMissing, syncFts, rebuildFts, ftsRemove } from './indexer';
import { remember } from './adapters/manual';
import { recordAgentTask } from './adapters/agent-artifact';
import {
  scanRoot, scanAllRoots, ensureDefaultRoots, DEFAULT_EXCLUDES,
  type ScanResult, type ScanProgress,
} from './adapters/file-scanner';
import {
  indexItemContent, indexPending, reindexAll,
  type IndexProgress, type IndexResult,
} from './content-indexer';
import {
  getEmbeddingProvider, countChunks, staleChunkStats, deleteItemChunks,
  type EmbeddingProvider, type EmbeddingProgress,
} from './vector';

export class KnowledgeBaseService {
  private db(): Promise<SQLiteAdapter> {
    return getDB();
  }

  // ── 检索 ──

  async search(q: KbSearchQuery): Promise<{ results: KbSearchResult[]; total: number }> {
    const db = await this.db();
    const out = await searchKb(db, q);
    await bumpUsage(db, out.results.map(r => r.id));
    return out;
  }

  // ── 摄取 ──

  async ingestItem(input: KbIngestInput): Promise<number | null> {
    const db = await this.db();
    const id = await ingest(db, input);
    if (id != null) await syncFts(db, [id]);
    return id;
  }

  async remember(input: { content: string; title?: string; type?: string; path?: string; tags?: string[] }): Promise<number | null> {
    const db = await this.db();
    const id = await remember(db, input);
    if (id != null) {
      await syncFts(db, [id]);
      // 后台顺手建内容索引（笔记类是文本，直接分块嵌入；失败不影响记录本身）
      void this.indexContent(id).catch(() => { /* 嵌入未就绪等，下次批处理补 */ });
    }
    return id;
  }

  async recordAgentTask(input: {
    taskId: string; goal: string; summary?: string; artifactPath?: string | null; agentType?: string;
  }): Promise<number | null> {
    const db = await this.db();
    const id = await recordAgentTask(db, input);
    if (id != null) await syncFts(db, [id]);
    return id;
  }

  /**
   * 文件使用信号：agent/用户用到某文件时 upsert + 热度。
   * 已存在 → use_count++；不存在 → 以 usage 来源补一条（路径可反查）。
   */
  async touchFile(path: string, name?: string): Promise<void> {
    const db = await this.db();
    try {
      const existing = await db.get<KbItemRow>(
        "SELECT * FROM kb_items WHERE dedup_key = ?", [`file:${path.toLowerCase()}`],
      );
      const now = new Date().toISOString();
      if (existing) {
        await db.execute(
          "UPDATE kb_items SET use_count = use_count + 1, last_used_at = ? WHERE id = ?",
          [now, existing.id],
        );
      } else {
        const fileName = name ?? path.split(/[\\/]/).pop() ?? path;
        const id = await ingest(db, {
          type: 'file',
          title: fileName,
          path,
          source: 'file_scan',
          sourceRef: 'usage',
          importance: 5,
          dedupKey: `file:${path.toLowerCase()}`,
        });
        if (id != null) await syncFts(db, [id]);
      }
    } catch { /* ignore */ }
  }

  // ── 扫描/刷新 ──

  async refresh(opts: {
    scope?: 'files' | 'content' | 'chat' | 'all';
    root?: string;
    onProgress?: (root: string, p: ScanProgress) => void;
  } = {}): Promise<ScanResult> {
    const db = await this.db();
    const scope = opts.scope ?? 'files';
    if (scope === 'chat') return { ok: true, total: 0, missing: 0, archived: 0 }; // chat 二期：由 memory-compressor 驱动
    if (scope === 'content') return { ok: true, total: 0, missing: 0, archived: 0 }; // 内容索引走 indexContent*
    if (opts.root) {
      return scanRoot(db, opts.root, DEFAULT_EXCLUDES, p => opts.onProgress?.(opts.root!, p));
    }
    await ensureDefaultRoots(db);
    return scanAllRoots(db, opts.onProgress);
  }

  // ── 内容索引（向量库） ──

  /** 索引单条目（含增量跳过） */
  async indexContent(itemId: number, provider?: EmbeddingProvider): Promise<{ status: string; chunks: number; reason?: string }> {
    const db = await this.db();
    const row = await db.get<KbItemRow>('SELECT * FROM kb_items WHERE id = ?', [itemId]);
    if (!row) return { status: 'failed', chunks: 0, reason: 'item not found' };
    return indexItemContent(db, row, provider ?? getEmbeddingProvider());
  }

  /** 批量索引 pending 条目（未索引/变更/模型过期） */
  async indexContentBatch(opts: {
    limit?: number;
    provider?: EmbeddingProvider;
    onProgress?: (p: IndexProgress) => void;
    onEmbeddingProgress?: (p: EmbeddingProgress) => void;
  } = {}): Promise<IndexResult> {
    const db = await this.db();
    const provider = opts.provider ?? getEmbeddingProvider();
    if (opts.onEmbeddingProgress) await provider.load(opts.onEmbeddingProgress);
    return indexPending(db, provider, { limit: opts.limit, onProgress: opts.onProgress });
  }

  /** 全量重建（模型升级/损坏恢复） */
  async reindexContent(opts: {
    provider?: EmbeddingProvider;
    onProgress?: (p: IndexProgress) => void;
    onEmbeddingProgress?: (p: EmbeddingProgress) => void;
  } = {}): Promise<IndexResult> {
    const db = await this.db();
    const provider = opts.provider ?? getEmbeddingProvider();
    if (opts.onEmbeddingProgress) await provider.load(opts.onEmbeddingProgress);
    return reindexAll(db, provider, opts.onProgress);
  }

  /** 内容索引状态（知识库页健康卡片） */
  async contentStats(): Promise<{
    chunks: number;
    stale: number;
    modelId: string;
    modelStatus: string;
    indexedItems: number;
    totalItems: number;
  }> {
    const db = await this.db();
    const provider = getEmbeddingProvider();
    const chunks = await countChunks(db);
    const { stale } = await staleChunkStats(db, provider.modelId);
    // 分子分母口径必须一致：indexPending 只处理 type != 'doc'，这里也两边都排除 doc，
    // 否则有 doc 条目时 indexedItems 会大于 totalItems，进度比值可 >100%。
    const indexed = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM kb_items WHERE content_indexed_at IS NOT NULL AND status = 'active' AND type != 'doc'",
    );
    const total = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM kb_items WHERE status = 'active' AND type != 'doc'",
    );
    return {
      chunks,
      stale,
      modelId: provider.modelId,
      modelStatus: provider.status,
      indexedItems: indexed?.n ?? 0,
      totalItems: total?.n ?? 0,
    };
  }

  /**
   * 添加单个文件进知识库并立即建立内容索引（用户手动加文件入口）。
   * 与全盘扫描解耦：source='manual' 不受 markMissing 影响（扫描失效处理只碰 file_scan 来源）。
   * 文件已存在（如扫描根下）→ 复用现有条目，只补内容索引。
   */
  async addFileToIndex(
    path: string,
    onEmbeddingProgress?: (p: EmbeddingProgress) => void,
  ): Promise<{ id: number | null; chunks: number; status: string; reason?: string }> {
    const db = await this.db();
    // 文件元数据（stat 尽力而为，取不到不阻塞）
    let size: number | null = null;
    let mtime: string | null = null;
    try {
      const fs = await import('@tauri-apps/plugin-fs');
      const st = await fs.stat(path);
      size = typeof st.size === 'number' ? st.size : null;
      const m = (st as { mtime?: string | Date | number }).mtime;
      if (m) mtime = new Date(m).toISOString();
    } catch { /* 非 Tauri / stat 不可用 */ }

    const name = path.split(/[\\/]/).pop() ?? path;
    const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : null;
    const id = await ingest(db, {
      type: 'file',
      title: name,
      path,
      source: 'manual',
      sourceRef: 'user_added',
      happenedAt: mtime,
      ext,
      size,
      dedupKey: `file:${path.toLowerCase()}`,
    });
    if (id == null) return { id: null, chunks: 0, status: 'failed', reason: 'ingest failed' };
    await syncFts(db, [id]);

    const row = await db.get<KbItemRow>('SELECT * FROM kb_items WHERE id = ?', [id]);
    if (!row) return { id, chunks: 0, status: 'failed', reason: 'item not found after ingest' };
    const provider = getEmbeddingProvider();
    if (onEmbeddingProgress) await provider.load(onEmbeddingProgress);
    const r = await indexItemContent(db, row, provider);
    return { id, chunks: r.chunks, status: r.status, reason: r.reason };
  }

  // ── 管理（知识库页用） ──

  async listItems(opts: {
    type?: string; status?: string; keyword?: string;
    limit?: number; offset?: number;
  } = {}): Promise<{ items: KbItem[]; total: number }> {
    const db = await this.db();
    const conds: string[] = [];
    const args: unknown[] = [];
    if (opts.type && opts.type !== 'all') { conds.push('type = ?'); args.push(opts.type); }
    if (opts.status) { conds.push('status = ?'); args.push(opts.status); }
    else conds.push("status != 'archived'");
    if (opts.keyword) {
      conds.push('(title LIKE ? OR content LIKE ? OR path LIKE ?)');
      args.push(`%${opts.keyword}%`, `%${opts.keyword}%`, `%${opts.keyword}%`);
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const totalRow = await db.get<{ n: number }>(`SELECT COUNT(*) as n FROM kb_items ${where}`, args);
    const rows = await db.query<KbItemRow>(
      `SELECT * FROM kb_items ${where} ORDER BY ingested_at DESC LIMIT ? OFFSET ?`,
      [...args, opts.limit ?? 50, opts.offset ?? 0],
    );
    return {
      items: rows.map(rowToItem),
      total: totalRow?.n ?? rows.length,
    };
  }

  async deleteItem(id: number): Promise<void> {
    const db = await this.db();
    const row = await db.get<KbItemRow>('SELECT * FROM kb_items WHERE id = ?', [id]);
    await db.execute('DELETE FROM kb_items WHERE id = ?', [id]);
    await deleteItemChunks(db, id); // 级联删向量分块
    if (row) await ftsRemove(db, row);
  }

  /** 行级更新（app-manage knowledge_update 用）。改 content/title 后同步 FTS。 */
  async updateItem(
    id: number,
    patch: { title?: string; content?: string; tags?: string[]; importance?: number; status?: string; type?: string },
  ): Promise<boolean> {
    const db = await this.db();
    const row = await db.get<KbItemRow>('SELECT * FROM kb_items WHERE id = ?', [id]);
    if (!row) return false;

    const sets: string[] = [];
    const args: unknown[] = [];
    if (patch.title !== undefined) { sets.push('title = ?'); args.push(patch.title); }
    if (patch.content !== undefined) { sets.push('content = ?'); args.push(patch.content); }
    if (patch.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(patch.tags)); }
    if (patch.importance !== undefined) { sets.push('importance = ?'); args.push(patch.importance); }
    if (patch.status !== undefined) { sets.push('status = ?'); args.push(patch.status); }
    if (patch.type !== undefined) { sets.push('type = ?'); args.push(patch.type); }
    if (sets.length === 0) return true;

    args.push(id);
    await db.execute(`UPDATE kb_items SET ${sets.join(', ')} WHERE id = ?`, args);
    // 标题/内容变更 → 维护 FTS 索引
    if (patch.title !== undefined || patch.content !== undefined) {
      try { await syncFts(db, [id]); } catch { /* 非致命 */ }
    }
    return true;
  }

  async clearAll(): Promise<void> {
    const db = await this.db();
    await db.execute('DELETE FROM kb_items');
    await db.execute('DELETE FROM kb_chunks');
    await rebuildFts(db); // 清空后重建即清空索引
  }

  async stats(): Promise<{ total: number; byType: Record<string, number>; fts: boolean }> {
    const db = await this.db();
    const totalRow = await db.get<{ n: number }>("SELECT COUNT(*) as n FROM kb_items WHERE status != 'archived'");
    const typeRows = await db.query<{ type: string; n: number }>(
      "SELECT type, COUNT(*) as n FROM kb_items WHERE status != 'archived' GROUP BY type",
    );
    const byType: Record<string, number> = {};
    for (const r of typeRows) byType[r.type] = r.n;
    return { total: totalRow?.n ?? 0, byType, fts: await isFtsAvailable(db) };
  }

  // ── 扫描范围 ──

  async listRoots(): Promise<KbScanRootRow[]> {
    const db = await this.db();
    return db.query<KbScanRootRow>('SELECT * FROM kb_scan_roots ORDER BY id');
  }

  async addRoot(root: string, excludes: string[] = DEFAULT_EXCLUDES): Promise<void> {
    const db = await this.db();
    await db.execute(
      'INSERT OR IGNORE INTO kb_scan_roots (root, excludes, enabled) VALUES (?, ?, 1)',
      [root, JSON.stringify(excludes)],
    );
  }

  async removeRoot(id: number): Promise<void> {
    const db = await this.db();
    await db.execute('DELETE FROM kb_scan_roots WHERE id = ?', [id]);
  }

  async toggleRoot(id: number, enabled: boolean): Promise<void> {
    const db = await this.db();
    await db.execute('UPDATE kb_scan_roots SET enabled = ? WHERE id = ?', [enabled ? 1 : 0, id]);
  }

  // ── 别名 ──

  async addAlias(alias: string, targetPath?: string, targetItemId?: number): Promise<void> {
    const db = await this.db();
    await db.execute(
      'INSERT OR REPLACE INTO kb_aliases (alias, target_path, target_item_id) VALUES (?, ?, ?)',
      [alias, targetPath ?? null, targetItemId ?? null],
    );
  }

  async listAliases(): Promise<KbAliasRow[]> {
    const db = await this.db();
    return db.query<KbAliasRow>('SELECT * FROM kb_aliases ORDER BY id');
  }

  async removeAlias(id: number): Promise<void> {
    const db = await this.db();
    await db.execute('DELETE FROM kb_aliases WHERE id = ?', [id]);
  }
}

function rowToItem(row: KbItemRow): KbItem {
  let tags: string[] = [];
  try { tags = row.tags ? JSON.parse(row.tags) : []; } catch { /* ignore */ }
  return {
    id: row.id,
    type: row.type as KbItem['type'],
    title: row.title,
    content: row.content,
    path: row.path,
    source: row.source as KbItem['source'],
    sourceRef: row.source_ref,
    tags,
    happenedAt: row.happened_at,
    ingestedAt: row.ingested_at,
    importance: row.importance,
    useCount: row.use_count,
    lastUsedAt: row.last_used_at,
    status: row.status as KbItem['status'],
    ext: row.ext,
    size: row.size,
  };
}

// ── 单例 ──

let _kb: KnowledgeBaseService | null = null;

export function getKnowledgeBase(): KnowledgeBaseService {
  if (!_kb) _kb = new KnowledgeBaseService();
  return _kb;
}

export * from './types';
export type { IndexProgress, IndexResult } from './content-indexer';
export { getEmbeddingProvider, setEmbeddingProvider } from './vector';
