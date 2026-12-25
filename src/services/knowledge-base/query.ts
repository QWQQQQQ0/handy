// 知识库 — 查询管线：关键词三路召回（别名/FTS/模糊）+ 向量召回 → RRF 双路融合 → 紧凑结果
// FTS5 在 sql.js (Web) 不可用，运行时探测：可用则 MATCH 加速，不可用走 LIKE 兜底。
// trigram 分词器只能匹配 ≥3 字符子串，短 token 与 FTS 未命中的 token 一律 LIKE 兜底。
// 向量路：query 嵌入 → 余弦 top-K → 与关键词路 RRF 融合；模型未就绪自动退化纯关键词。
// FTS 维护（探测/增量同步/全量重建/漂移自愈）见 indexer.ts。

import type { SQLiteAdapter } from '@/db/adapter';
import type { KbItemRow, KbAliasRow } from '@/db/types';
import type { KbSearchQuery, KbSearchResult, KbType } from './types';
import { isFtsAvailable, ensureFtsFresh } from './indexer';
import { vectorSearch, getItemChunks } from './vector/vector-store';
import { getEmbeddingProvider } from './vector/embedding';
import type { VectorHit } from './vector/types';

// 向后兼容再导出（FTS 维护已移至 indexer.ts）
export { isFtsAvailable, resetFtsProbe } from './indexer';

// ── 查询归一化 ──

export function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[\s,，、。;；:：/\\|"'“”‘’()（）\[\]【】]+/)
    .map(t => t.trim())
    .filter(t => t.length > 0);
}

interface Candidate {
  row: KbItemRow;
  /** 各路召回的标签，用于打分 */
  titleHit: 'exact' | 'prefix' | 'contains' | null;
  aliasHit: boolean;
  ftsHit: boolean;
  tagHit: boolean;
  dirHit: boolean;
}

// ── 主查询 ──

export async function searchKb(
  db: SQLiteAdapter,
  q: KbSearchQuery,
): Promise<{ results: KbSearchResult[]; total: number }> {
  const tokens = tokenizeQuery(q.query);
  const limit = Math.min(Math.max(q.limit ?? 8, 1), 30);
  const candidates = new Map<number, Candidate>();

  const typeFilter = q.type && q.type !== 'all' ? q.type : null;
  const cutoff = q.days && q.days > 0
    ? new Date(Date.now() - q.days * 86400000).toISOString()
    : null;

  const addCandidate = (row: KbItemRow) => {
    if (row.status === 'archived') return;
    if (typeFilter && row.type !== typeFilter) return;
    if (cutoff && row.happened_at && row.happened_at < cutoff) return;
    if (!candidates.has(row.id)) {
      candidates.set(row.id, {
        row,
        titleHit: null,
        aliasHit: false,
        ftsHit: false,
        tagHit: false,
        dirHit: false,
      });
    }
  };

  // ① 别名召回
  try {
    const aliasRows = await db.query<KbAliasRow>('SELECT * FROM kb_aliases');
    for (const a of aliasRows) {
      const aliasLower = a.alias.toLowerCase();
      const matched = tokens.some(t => aliasLower.includes(t) || t.includes(aliasLower));
      if (!matched) continue;
      if (a.target_item_id != null) {
        const row = await db.get<KbItemRow>('SELECT * FROM kb_items WHERE id = ?', [a.target_item_id]);
        if (row) {
          addCandidate(row);
          const c = candidates.get(row.id);
          if (c) c.aliasHit = true;
        }
      } else if (a.target_path) {
        const rows = await db.query<KbItemRow>('SELECT * FROM kb_items WHERE path = ? OR path LIKE ?', [a.target_path, `${a.target_path}%`]);
        for (const row of rows) {
          addCandidate(row);
          const c = candidates.get(row.id);
          if (c) c.aliasHit = true;
        }
      }
    }
  } catch { /* kb_aliases 可能为空 */ }

  // ② FTS / LIKE 召回
  await ensureFtsFresh(db); // 存量库索引缺失/漂移时自动补建
  const fts = await isFtsAvailable(db);
  if (fts && tokens.length > 0) {
    // trigram 只能做 ≥3 字符的子串匹配；短 token 直接走 LIKE
    const longTokens = tokens.filter(t => t.length >= 3);
    const shortTokens = tokens.filter(t => t.length < 3);
    const ftsMissed: string[] = [];
    for (const t of longTokens) {
      try {
        const rows = await db.query<KbItemRow>(
          `SELECT k.* FROM kb_items_fts f JOIN kb_items k ON k.id = f.rowid
           WHERE kb_items_fts MATCH ? LIMIT 200`,
          [`"${t.replace(/"/g, '""')}"`],
        );
        if (rows.length === 0) ftsMissed.push(t);
        for (const row of rows) {
          addCandidate(row);
          const c = candidates.get(row.id);
          if (c) c.ftsHit = true;
        }
      } catch { ftsMissed.push(t); } // MATCH 表达式失败 → LIKE 兜底
    }
    // 短 token（trigram 无法匹配）+ FTS 未命中的 token → LIKE 兜底
    for (const t of [...shortTokens, ...ftsMissed]) {
      const rows = await db.query<KbItemRow>(
        `SELECT * FROM kb_items WHERE title LIKE ? OR content LIKE ? OR tags LIKE ? OR path LIKE ? LIMIT 100`,
        [`%${t}%`, `%${t}%`, `%${t}%`, `%${t}%`],
      );
      for (const row of rows) addCandidate(row);
    }
  }
  // LIKE 全量兜底（无 FTS 环境）
  if (!fts) {
    for (const t of tokens) {
      const rows = await db.query<KbItemRow>(
        `SELECT * FROM kb_items WHERE title LIKE ? OR content LIKE ? OR tags LIKE ? OR path LIKE ? LIMIT 100`,
        [`%${t}%`, `%${t}%`, `%${t}%`, `%${t}%`],
      );
      for (const row of rows) addCandidate(row);
    }
  }

  // ③ 关键词路打分
  const queryLower = q.query.toLowerCase();
  const keywordScored: KbSearchResult[] = [];
  for (const c of candidates.values()) {
    const row = c.row;
    const titleLower = (row.title || '').toLowerCase();
    if (titleLower === queryLower) c.titleHit = 'exact';
    else if (!c.titleHit && titleLower.startsWith(queryLower)) c.titleHit = 'prefix';
    else if (!c.titleHit && tokens.some(t => titleLower.includes(t))) c.titleHit = 'contains';

    if (!c.tagHit && row.tags && tokens.some(t => row.tags!.toLowerCase().includes(t))) c.tagHit = true;
    if (!c.dirHit && row.path && tokens.some(t => row.path!.toLowerCase().includes(t))) c.dirHit = true;

    let score = 0;
    if (c.titleHit === 'exact') score += 4;
    else if (c.titleHit === 'prefix') score += 3;
    else if (c.titleHit === 'contains') score += 2;
    if (c.aliasHit) score += 2;
    if (c.tagHit) score += 1;
    if (c.ftsHit) score += 1.5;
    if (c.dirHit) score += 0.3;
    // 时间衰减：happened_at 近 30 天线性加成
    if (row.happened_at) {
      const daysAgo = (Date.now() - new Date(row.happened_at).getTime()) / 86400000;
      if (daysAgo >= 0 && daysAgo <= 30) score += 1 * (1 - daysAgo / 30);
    }
    score += 0.5 * Math.log1p(row.use_count || 0);
    score += 0.5 * (row.importance || 5) / 10;

    keywordScored.push({
      id: row.id,
      type: row.type as KbType,
      title: row.title,
      summary: buildSummary(row),
      path: row.path,
      happenedAt: row.happened_at,
      source: row.source as KbSearchResult['source'],
      score: Math.round(score * 10) / 10,
      status: row.status,
      matchType: 'keyword',
    });
  }
  keywordScored.sort((a, b) => b.score - a.score);

  // ④ 向量路召回（模式/可用性门控）
  const mode = q.mode ?? 'hybrid';
  let vectorHits: VectorHit[] = [];
  if (mode !== 'keyword') {
    vectorHits = await vectorRecall(db, q, typeFilter, cutoff);
    if (vectorHits.length === 0 && mode === 'vector') {
      return { results: [], total: 0 }; // 纯向量模式且无命中
    }
    if (vectorHits.length === 0) {
      // 向量路不可用/无命中 → 退化纯关键词（现有行为零回归）
      return { results: keywordScored.slice(0, limit), total: keywordScored.length };
    }
  } else {
    return { results: keywordScored.slice(0, limit), total: keywordScored.length };
  }

  // ⑤ RRF 双路融合（k=60；双路都命中自然加权）。mode='vector' 时只走向量路
  const RRF_K = 60;
  const fused = new Map<number, {
    kw?: KbSearchResult;
    bestHit?: VectorHit;
    rrf: number;
  }>();
  if (mode !== 'vector') {
    keywordScored.forEach((r, rank) => {
      const e = fused.get(r.id) ?? { rrf: 0 };
      e.kw = r;
      e.rrf += 1 / (RRF_K + rank + 1);
      fused.set(r.id, e);
    });
  }
  // 向量命中按条目折叠（同条目多 chunk 取最高分，防止单文件霸榜）
  const vecByItem = new Map<number, VectorHit>();
  for (const h of vectorHits) {
    const prev = vecByItem.get(h.itemId);
    if (!prev || h.score > prev.score) vecByItem.set(h.itemId, h);
  }
  [...vecByItem.entries()]
    .sort((a, b) => b[1].score - a[1].score)
    .forEach(([itemId, hit], rank) => {
      const e = fused.get(itemId) ?? { rrf: 0 };
      e.bestHit = hit;
      e.rrf += 1 / (RRF_K + rank + 1);
      fused.set(itemId, e);
    });

  // ⑥ 组装结果：RRF 序 + 关键词五因子微调 + 邻块摘录扩展
  const results: KbSearchResult[] = [];
  for (const [itemId, e] of fused) {
    const matchType = e.kw && e.bestHit ? 'both' : e.kw ? 'keyword' : 'vector';
    let score = e.rrf * 100 + (e.kw?.score ?? 0) * 0.1; // RRF 为主，关键词因子微调
    if (e.bestHit) score += 0.5 * e.bestHit.quality;     // 质量加权

    let row: KbItemRow | null = null;
    let snippet: string | undefined;
    if (e.bestHit) {
      row = await db.get<KbItemRow>('SELECT * FROM kb_items WHERE id = ?', [itemId]);
      snippet = await buildSnippet(db, itemId, e.bestHit);
    }
    const base = e.kw ?? {
      id: itemId,
      type: (row?.type ?? 'note') as KbType,
      title: row?.title ?? '',
      summary: row ? buildSummary(row) : '',
      path: row?.path ?? null,
      happenedAt: row?.happened_at ?? null,
      source: (row?.source ?? 'manual') as KbSearchResult['source'],
      score: 0,
      status: row?.status ?? 'active',
      matchType,
    };
    results.push({
      ...base,
      score: Math.round(score * 10) / 10,
      matchType,
      snippet: snippet ?? base.snippet,
    });
  }

  results.sort((a, b) => b.score - a.score);
  return { results: results.slice(0, limit), total: results.length };
}

/** 向量路召回：query 嵌入 → 余弦 top-K。模型未就绪/无向量数据返回 []（调用方退化关键词） */
async function vectorRecall(
  db: SQLiteAdapter,
  q: KbSearchQuery,
  typeFilter: string | null,
  cutoff: string | null,
): Promise<VectorHit[]> {
  try {
    const provider = getEmbeddingProvider();
    if (provider.status === 'error') return [];
    // 无向量数据时不触发模型加载（避免检索路径意外触发 24MB 下载）；
    // 有数据时才懒加载（已缓存则秒级，未缓存下载属异常场景，try/catch 兜底）
    const cnt = await db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM kb_chunks WHERE embedding IS NOT NULL AND model_id = ?',
      [provider.modelId],
    );
    if ((cnt?.n ?? 0) === 0) return [];
    const [qvec] = await provider.embed([q.query]);
    if (!qvec) return [];

    // 类型/时间过滤 → 允许的 item 集合（向量路复用同一过滤语义）
    let itemIds: Set<number> | undefined;
    if (typeFilter || cutoff) {
      const conds: string[] = ["status != 'archived'"];
      const args: unknown[] = [];
      if (typeFilter) { conds.push('type = ?'); args.push(typeFilter); }
      // 与关键词路（addCandidate）同语义：happened_at 为 NULL 的条目没有时间可比，一律保留；
      // 只有「有日期且早于 cutoff」才被过滤掉。否则 hybrid 模式两路召回不一致，融合排序随 mode 漂移。
      if (cutoff) { conds.push('(happened_at IS NULL OR happened_at >= ?)'); args.push(cutoff); }
      const rows = await db.query<KbItemRow>(`SELECT id FROM kb_items WHERE ${conds.join(' AND ')}`, args);
      itemIds = new Set(rows.map(r => r.id));
      if (itemIds.size === 0) return [];
    }

    return await vectorSearch(db, qvec, provider.modelId, { itemIds, limit: 50 });
  } catch {
    return []; // 嵌入失败（模型下载中/Worker 异常）→ 关键词兜底
  }
}

/**
 * 邻块扩展摘录：命中 chunk ± 1 带出上下文（语义准确性四道防线之三），
 * 不给 LLM 看孤块。
 */
async function buildSnippet(db: SQLiteAdapter, itemId: number, hit: VectorHit): Promise<string> {
  try {
    const chunks = await getItemChunks(db, itemId);
    const idx = chunks.findIndex(c => c.id === hit.chunkId);
    if (idx < 0) return truncate(hit.content, 160);
    const from = Math.max(0, idx - 1);
    const to = Math.min(chunks.length, idx + 2);
    const parts = chunks.slice(from, to).map(c => c.content.trim()).filter(Boolean);
    return truncate(parts.join(' … '), 300);
  } catch {
    return truncate(hit.content, 160);
  }
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/** 一行摘要：file 类给路径，其他给内容截断 */
function buildSummary(row: KbItemRow): string {
  const parts: string[] = [];
  if (row.type === 'file' && row.path) {
    parts.push(row.path);
    if (row.happened_at) parts.push(`(${row.happened_at.slice(0, 10)} 更新)`);
    return parts.join(' ');
  }
  if (row.content) parts.push(row.content.length > 120 ? row.content.slice(0, 120) + '…' : row.content);
  else if (row.path) parts.push(row.path);
  if (row.happened_at) parts.push(`(${row.happened_at.slice(0, 10)})`);
  return parts.join(' ');
}

/** 命中热度回写（use_count++ / last_used_at） */
export async function bumpUsage(db: SQLiteAdapter, ids: number[]): Promise<void> {
  if (ids.length === 0) return;
  const now = new Date().toISOString();
  for (const id of ids) {
    try {
      await db.execute(
        'UPDATE kb_items SET use_count = use_count + 1, last_used_at = ? WHERE id = ?',
        [now, id],
      );
    } catch { /* ignore */ }
  }
}
