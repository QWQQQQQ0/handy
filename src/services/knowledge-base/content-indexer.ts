// 知识库 — 内容索引管线：extract → chunk → quality → embed → store
// 语义准确性四道防线的落地层（源头分段 + 入库体检 + 向量入库）。
// 增量策略：content_fp（file=size:mtime，其他=内容哈希）不变则跳过，幂等可重入。
// 嵌入模型变更（model_id 不一致）→ 自动纳入重建队列，前台检索不中断。

import type { SQLiteAdapter } from '@/db/adapter';
import type { KbItemRow } from '@/db/types';
import { chunkDocument } from './vector/chunker';
import { assessChunk } from './vector/quality';
import { isExtractable, extractFileText } from './content/extract';
import {
  replaceItemChunks, invalidateVectorCache,
  type ChunkWrite,
} from './vector/vector-store';
import type { EmbeddingProvider, EmbeddingProgress } from './vector/types';

export interface IndexProgress {
  /** 当前阶段 */
  phase: 'extract' | 'chunk' | 'embed' | 'store';
  /** 已处理条目数 */
  done: number;
  /** 总条目数 */
  total: number;
  /** 当前条目标题 */
  title?: string;
  /** 嵌入进度（模型加载/下载） */
  embedding?: EmbeddingProgress;
}

export interface IndexResult {
  indexed: number;
  skipped: number;
  failed: number;
  chunks: number;
  /** 失败明细（title → 原因） */
  errors: { title: string; reason: string }[];
}

/** 内容指纹：file=size:mtime（元数据变更检测 fast-path 同款）；其他=长度+简单哈希 */
export function contentFp(row: KbItemRow): string {
  if (row.type === 'file') return `f:${row.size ?? 0}:${row.happened_at ?? ''}`;
  const c = row.content ?? '';
  let h = 5381;
  for (let i = 0; i < c.length; i++) h = ((h * 33) ^ c.charCodeAt(i)) >>> 0;
  return `c:${c.length}:${h.toString(36)}`;
}

/**
 * 索引单条目。已索引且指纹未变 → skip（幂等）。
 * 返回 'indexed' | 'skipped' | 'failed'
 */
export async function indexItemContent(
  db: SQLiteAdapter,
  row: KbItemRow,
  provider: EmbeddingProvider,
  onProgress?: (p: IndexProgress) => void,
): Promise<{ status: 'indexed' | 'skipped' | 'failed'; chunks: number; reason?: string }> {
  // 变更检测：指纹未变且向量已是当前模型 → 跳过。
  // chunk_count = 0 同样算「已处理」（不可抽取/内容为空/分块全被拒收）——
  // 否则这些条目每批都重放抽取流程，还会吃掉 indexPending 的 limit 名额、挤掉真正待索引的新条目。
  // 强制重建走 reindexAll（它会把 content_indexed_at 置回 NULL，天然绕过这条跳过）。
  const fp = contentFp(row);
  if (row.content_indexed_at && row.content_fp === fp && row.chunk_count != null) {
    const stale = await db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM kb_chunks WHERE item_id = ? AND (embedding IS NULL OR model_id != ?)',
      [row.id, provider.modelId],
    );
    if ((stale?.n ?? 0) === 0) return { status: 'skipped', chunks: 0 };
  }

  // ① 抽内容
  onProgress?.({ phase: 'extract', done: 0, total: 1, title: row.title });
  let text: string | null = row.content;
  if (row.type === 'file') {
    if (!row.path || !isExtractable(row.path)) {
      await markIndexed(db, row.id, fp, 0); // 不可抽也记账，避免反复重试
      return { status: 'skipped', chunks: 0, reason: 'not extractable' };
    }
    const res = await extractFileText(row.path);
    if (!res.text) {
      await markIndexed(db, row.id, fp, 0);
      return { status: 'skipped', chunks: 0, reason: res.skipped ?? 'empty' };
    }
    text = res.text;
  }
  if (!text || !text.trim()) {
    await markIndexed(db, row.id, fp, 0);
    return { status: 'skipped', chunks: 0, reason: 'empty content' };
  }

  // ② 分段（结构感知，标题/路径上下文前缀）
  onProgress?.({ phase: 'chunk', done: 0, total: 1, title: row.title });
  const chunks = chunkDocument({ text, title: row.title, path: row.path });

  // ③ 质量体检（拒收块不产生向量；能并则并——分段器已做碎片合并，此处直接剔除）
  const writes: ChunkWrite[] = [];
  for (const c of chunks) {
    const q = assessChunk(c);
    if (q.reject) continue;
    writes.push({ content: c.content, embedInput: c.embedInput, embedding: null, quality: q.score });
  }
  if (writes.length === 0) {
    await markIndexed(db, row.id, fp, 0);
    return { status: 'skipped', chunks: 0, reason: 'all chunks rejected' };
  }

  // ④ 嵌入（批量，Worker 后台）
  onProgress?.({ phase: 'embed', done: 0, total: 1, title: row.title });
  try {
    const vectors = await provider.embed(writes.map(w => w.embedInput!));
    for (let i = 0; i < writes.length; i++) writes[i].embedding = vectors[i];
  } catch (e) {
    return { status: 'failed', chunks: 0, reason: e instanceof Error ? e.message : String(e) };
  }

  // ⑤ 入库（整条目原子替换）
  onProgress?.({ phase: 'store', done: 0, total: 1, title: row.title });
  await replaceItemChunks(db, row.id, writes, provider.modelId);
  await markIndexed(db, row.id, fp, writes.length);
  return { status: 'indexed', chunks: writes.length };
}

/** 记账：content_indexed_at / content_fp / chunk_count */
async function markIndexed(db: SQLiteAdapter, id: number, fp: string, chunkCount: number): Promise<void> {
  await db.execute(
    'UPDATE kb_items SET content_indexed_at = ?, content_fp = ?, chunk_count = ? WHERE id = ?',
    [new Date().toISOString(), fp, chunkCount, id],
  );
}

/**
 * 批量索引：扫 pending 条目（未索引/指纹变/模型过期）逐条处理。
 * limit 限流（知识库页"重建"传大值；remember 后台顺手索引传 1）。
 */
export async function indexPending(
  db: SQLiteAdapter,
  provider: EmbeddingProvider,
  opts: { limit?: number; onProgress?: (p: IndexProgress) => void } = {},
): Promise<IndexResult> {
  const limit = opts.limit ?? 200;
  const rows = await db.query<KbItemRow>(
    "SELECT * FROM kb_items WHERE status = 'active' AND type != 'doc' ORDER BY id LIMIT ?",
    [limit * 3], // 候选池放大：skip 的会占名额
  );

  const result: IndexResult = { indexed: 0, skipped: 0, failed: 0, chunks: 0, errors: [] };
  let done = 0;
  for (const row of rows) {
    if (done >= limit) break;
    try {
      const r = await indexItemContent(db, row, provider, p =>
        opts.onProgress?.({ ...p, done, total: limit }),
      );
      done++;
      if (r.status === 'indexed') {
        result.indexed++;
        result.chunks += r.chunks;
      } else if (r.status === 'failed') {
        result.failed++;
        result.errors.push({ title: row.title, reason: r.reason ?? 'unknown' });
      } else {
        result.skipped++;
      }
      opts.onProgress?.({ phase: 'store', done, total: limit, title: row.title });
    } catch (e) {
      done++;
      result.failed++;
      result.errors.push({ title: row.title, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  invalidateVectorCache();
  return result;
}

/** 全量重建：清索引状态后重新跑（模型升级用） */
export async function reindexAll(
  db: SQLiteAdapter,
  provider: EmbeddingProvider,
  onProgress?: (p: IndexProgress) => void,
): Promise<IndexResult> {
  await db.execute('UPDATE kb_items SET content_indexed_at = NULL, content_fp = NULL');
  invalidateVectorCache();
  return indexPending(db, provider, { limit: 100000, onProgress });
}
