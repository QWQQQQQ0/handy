// 向量子模块 — 向量存储与余弦检索（kb_chunks 表）
// 只依赖 SQLiteAdapter 接口 + db/types 行类型，不依赖知识库其他模块。
// 向量以 base64(Float32Array) 存 TEXT：tauri-plugin-sql / sql.js 的 BLOB 参数兼容性不可靠。
// 检索走模块级内存向量缓存（惰性构建 + 写失效），≤5 万 chunk 暴力余弦 <50ms。

import type { SQLiteAdapter } from '@/db/adapter';
import type { KbChunkRow } from '@/db/types';
import type { EmbeddingVector, VectorHit } from './types';

// ── base64 ↔ Float32Array ──

export function vecToBase64(v: EmbeddingVector): string {
  const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  let bin = '';
  const CH = 0x8000; // 分段避免大数组爆栈
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CH));
  }
  return btoa(bin);
}

export function base64ToVec(b64: string): EmbeddingVector {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

// ── 内存向量缓存（模块级，写路径失效） ──

interface CacheEntry {
  chunkId: number;
  itemId: number;
  chunkIndex: number;
  content: string;
  quality: number;
  vec: EmbeddingVector;
}

let _cache: CacheEntry[] | null = null;
let _cacheModelId: string | null = null;

/** 写路径调用：让下次检索重建缓存 */
export function invalidateVectorCache(): void {
  _cache = null;
}

/**
 * 构建/获取向量缓存。只装 model_id 与当前模型一致的 chunk（模型变更 → 旧向量自动不参与检索，
 * 前台检索不中断，重建由 content-indexer 排期）。
 */
async function getVectorCache(db: SQLiteAdapter, modelId: string): Promise<CacheEntry[]> {
  if (_cache && _cacheModelId === modelId) return _cache;
  const rows = await db.query<KbChunkRow>(
    'SELECT * FROM kb_chunks WHERE embedding IS NOT NULL AND model_id = ?',
    [modelId],
  );
  _cache = rows.map(r => ({
    chunkId: r.id,
    itemId: r.item_id,
    chunkIndex: r.chunk_index,
    content: r.content,
    quality: r.quality ?? 1,
    vec: base64ToVec(r.embedding!),
  }));
  _cacheModelId = modelId;
  return _cache;
}

// ── 写：分块替换（整条目原子换） ──

export interface ChunkWrite {
  content: string;
  embedInput: string | null;
  embedding: EmbeddingVector | null;
  quality: number;
}

/**
 * 整条目替换分块（先删后插，幂等）。
 * embedding=null 的块也入库（关键词路仍可命中，向量路跳过）。
 */
export async function replaceItemChunks(
  db: SQLiteAdapter,
  itemId: number,
  chunks: ChunkWrite[],
  modelId: string,
): Promise<void> {
  await db.execute('DELETE FROM kb_chunks WHERE item_id = ?', [itemId]);
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    await db.execute(
      `INSERT INTO kb_chunks (item_id, chunk_index, content, embed_input, embedding, dim, model_id, quality)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        itemId, i, c.content, c.embedInput,
        c.embedding ? vecToBase64(c.embedding) : null,
        c.embedding ? c.embedding.length : null,
        modelId, c.quality,
      ],
    );
  }
  invalidateVectorCache();
}

/** 删除条目的全部分块（条目删除时调用） */
export async function deleteItemChunks(db: SQLiteAdapter, itemId: number): Promise<void> {
  await db.execute('DELETE FROM kb_chunks WHERE item_id = ?', [itemId]);
  invalidateVectorCache();
}

// ── 读：分块查询 ──

export async function getItemChunks(db: SQLiteAdapter, itemId: number): Promise<KbChunkRow[]> {
  return db.query<KbChunkRow>(
    'SELECT * FROM kb_chunks WHERE item_id = ? ORDER BY chunk_index',
    [itemId],
  );
}

export async function countChunks(db: SQLiteAdapter): Promise<number> {
  const row = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM kb_chunks');
  return row?.n ?? 0;
}

/** 无向量/模型过期的 chunk 数（content-indexer 排期依据） */
export async function staleChunkStats(db: SQLiteAdapter, modelId: string): Promise<{ stale: number; total: number }> {
  const total = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM kb_chunks');
  const stale = await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM kb_chunks WHERE embedding IS NULL OR model_id != ?',
    [modelId],
  );
  return { stale: stale?.n ?? 0, total: total?.n ?? 0 };
}

// ── 检索：余弦 top-K（已归一化向量 → 点积即余弦） ──

export interface VectorSearchFilter {
  /** 只返回这些 item 的命中（如 type/days 过滤后的 id 集）；缺省全量 */
  itemIds?: Set<number>;
  limit?: number;
}

export async function vectorSearch(
  db: SQLiteAdapter,
  queryVec: EmbeddingVector,
  modelId: string,
  filter: VectorSearchFilter = {},
): Promise<VectorHit[]> {
  const cache = await getVectorCache(db, modelId);
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
  const hits: VectorHit[] = [];

  for (const c of cache) {
    if (filter.itemIds && !filter.itemIds.has(c.itemId)) continue;
    let dot = 0;
    const n = Math.min(queryVec.length, c.vec.length);
    for (let i = 0; i < n; i++) dot += queryVec[i] * c.vec[i];
    // quality 加权：低质块自然沉底（四道防线之二的兑现）
    hits.push({
      chunkId: c.chunkId,
      itemId: c.itemId,
      chunkIndex: c.chunkIndex,
      content: c.content,
      score: dot * (0.5 + 0.5 * c.quality),
      quality: c.quality,
    });
  }

  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit);
}
