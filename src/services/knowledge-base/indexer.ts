// 知识库 — 摄取/索引维护：去重 upsert、文件批量写入、失效处理、FTS 索引维护
//
// FTS5 注意事项（kb_items_fts 是 content='kb_items' 的外部内容表）：
// - 判断某行是否已索引必须查影子表 kb_items_fts_docsize，
//   不能用 `SELECT rowid FROM kb_items_fts WHERE rowid=?` —— 外部内容表会回退到
//   内容表查询、恒有结果，拿它做 NOT IN 会导致增量同步永远不插入（历史 bug）。
// - 全量重建：`INSERT INTO kb_items_fts(kb_items_fts) VALUES('rebuild')`。
// - 摘除单条：'delete' 命令，传入值必须与建索引时的旧值完全一致（NULL 保持 NULL）。

import type { SQLiteAdapter } from '@/db/adapter';
import type { KbItemRow } from '@/db/types';
import type { KbIngestInput, KbFileMeta } from './types';

// ── FTS5 可用性探测（一次） ──

let _ftsAvailable: boolean | null = null;

export async function isFtsAvailable(db: SQLiteAdapter): Promise<boolean> {
  if (_ftsAvailable !== null) return _ftsAvailable;
  try {
    await db.execute(
      "CREATE VIRTUAL TABLE IF NOT EXISTS kb_items_fts USING fts5(title, content, tags, path, content='kb_items', content_rowid='id', tokenize='trigram')"
    );
    _ftsAvailable = true;
  } catch {
    _ftsAvailable = false;
  }
  return _ftsAvailable;
}

/** 仅供测试/迁移重置 */
export function resetFtsProbe(): void {
  _ftsAvailable = null;
}

// ── FTS 同步/修复 ──

/** 全量重建 FTS 索引（外部内容表从 kb_items 回填）。批量删除后、索引漂移自愈用 */
export async function rebuildFts(db: SQLiteAdapter): Promise<void> {
  if (!(await isFtsAvailable(db))) return;
  try {
    await db.execute("INSERT INTO kb_items_fts(kb_items_fts) VALUES('rebuild')");
  } catch { /* ignore */ }
}

/**
 * FTS 增量同步：把指定 id 补进索引（已索引的自动跳过，幂等）。
 * 一条语句批量完成，避免逐条 IPC。
 */
export async function syncFts(db: SQLiteAdapter, ids: number[]): Promise<void> {
  if (!(await isFtsAvailable(db)) || ids.length === 0) return;
  try {
    const ph = ids.map(() => '?').join(',');
    await db.execute(
      `INSERT INTO kb_items_fts(rowid, title, content, tags, path)
       SELECT k.id, k.title, k.content, k.tags, k.path FROM kb_items k
       LEFT JOIN kb_items_fts_docsize d ON d.id = k.id
       WHERE k.id IN (${ph}) AND d.id IS NULL`,
      ids,
    );
  } catch { /* ignore */ }
}

/** 从索引摘除单条（FTS5 'delete' 命令，旧值须与建索引时一致） */
export async function ftsRemove(
  db: SQLiteAdapter,
  row: Pick<KbItemRow, 'id' | 'title' | 'content' | 'tags' | 'path'>,
): Promise<void> {
  if (!(await isFtsAvailable(db))) return;
  try {
    await db.execute(
      `INSERT INTO kb_items_fts(kb_items_fts, rowid, title, content, tags, path) VALUES('delete', ?, ?, ?, ?, ?)`,
      [row.id, row.title, row.content, row.tags, row.path],
    );
  } catch { /* 未索引过/值不匹配则忽略 */ }
}

/** 索引漂移自愈：索引条数与 kb_items 不一致 → 全量重建（每会话只检查一次） */
let _ftsFresh = false;

export async function ensureFtsFresh(db: SQLiteAdapter): Promise<void> {
  if (_ftsFresh) return;
  if (!(await isFtsAvailable(db))) return;
  try {
    const total = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM kb_items');
    const indexed = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM kb_items_fts_docsize');
    if ((total?.n ?? 0) !== (indexed?.n ?? 0)) await rebuildFts(db);
    _ftsFresh = true;
  } catch { /* 检查失败下次查询重试 */ }
}

// ── 摄取 ──

/** 推导去重键 */
function dedupKeyOf(input: KbIngestInput): string {
  if (input.dedupKey) return input.dedupKey;
  if (input.type === 'file' && input.path) return `file:${input.path.toLowerCase()}`;
  return `${input.source}:${input.type}:${input.title}:${input.sourceRef ?? ''}`;
}

/**
 * 摄取一条知识（幂等 upsert）：
 * - 不存在 → 插入
 * - 已存在 → 更新 content/importance/happened_at/ext/size（不降 importance）
 * - type='file' 且 mtime+size+ext 均未变且 status='active' → fast-path 直接返回，不写库不动 FTS
 *   （增量监听/重复重扫的关键：避免对未变化文件逐行盲写）
 * 注意：FTS 同步由调用方负责（单条 syncFts([id])，批量场景攒 ids 一次同步）。
 */
export async function ingest(db: SQLiteAdapter, input: KbIngestInput): Promise<number | null> {
  const key = dedupKeyOf(input);
  try {
    const existing = await db.get<KbItemRow>('SELECT * FROM kb_items WHERE dedup_key = ?', [key]);
    const tags = JSON.stringify(input.tags ?? []);
    if (existing) {
      // fast-path：元数据没变就不写库。input 侧字段为 null 视为"未知"，不参与比对（保守放行）
      if (
        input.type === 'file' && existing.status === 'active' &&
        input.happenedAt != null && input.happenedAt === existing.happened_at &&
        (input.size == null || input.size === existing.size) &&
        (input.ext == null || input.ext === existing.ext)
      ) {
        return existing.id;
      }
      await db.execute(
        `UPDATE kb_items SET content = COALESCE(?, content),
          importance = MAX(importance, ?),
          happened_at = COALESCE(?, happened_at),
          ext = COALESCE(?, ext),
          size = COALESCE(?, size),
          tags = CASE WHEN ? = '[]' THEN tags ELSE ? END,
          status = 'active'
         WHERE id = ?`,
        [
          input.content ?? null, input.importance ?? 5, input.happenedAt ?? null,
          input.ext ?? null, input.size ?? null,
          tags, tags, existing.id,
        ],
      );
      // 索引字段（content/tags）变化时重索引：先按旧值摘除，再插回新值
      const contentChanged = input.content != null && input.content !== existing.content;
      const tagsChanged = input.tags != null && input.tags.length > 0 && tags !== existing.tags;
      if (contentChanged || tagsChanged) {
        await ftsRemove(db, existing);
        await syncFts(db, [existing.id]);
      }
      return existing.id;
    }
    await db.execute(
      `INSERT INTO kb_items (type, title, content, path, source, source_ref, tags, happened_at, importance, dedup_key, ext, size)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.type,
        input.title,
        input.content ?? null,
        input.path ?? null,
        input.source,
        input.sourceRef ?? null,
        tags,
        input.happenedAt ?? new Date().toISOString(),
        input.importance ?? 5,
        key,
        input.ext ?? null,
        input.size ?? null,
      ],
    );
    const row = await db.get<{ id: number }>('SELECT id FROM kb_items WHERE dedup_key = ?', [key]);
    return row?.id ?? null;
  } catch {
    return null;
  }
}

/** 文件元数据批量 upsert（file-scanner / file-watcher 用）。返回处理条数 */
export async function ingestFiles(db: SQLiteAdapter, files: KbFileMeta[], sourceRef?: string): Promise<number> {
  let count = 0;
  const ids: number[] = [];
  for (const f of files) {
    const id = await ingest(db, {
      type: 'file',
      title: f.name,
      path: f.path,
      source: 'file_scan',
      sourceRef: sourceRef ?? f.dir,
      happenedAt: f.mtime,
      importance: f.isDir ? 3 : 5,
      ext: f.ext,
      size: f.size,
      dedupKey: `file:${f.path.toLowerCase()}`,
    });
    if (id != null) { count++; ids.push(id); }
  }
  await syncFts(db, ids);
  return count;
}

/**
 * 失效处理：扫描完成后调用。
 * source='file_scan' 且 path 在 scannedRoots 下、但不在 presentPaths 中 → missing。
 * 已 missing 的仍缺席 → archived。
 */
export async function markMissing(
  db: SQLiteAdapter,
  scannedRoots: string[],
  presentPaths: Set<string>,
): Promise<{ missing: number; archived: number }> {
  let missing = 0;
  let archived = 0;
  if (scannedRoots.length === 0) return { missing, archived };
  try {
    const rows = await db.query<KbItemRow>(
      "SELECT * FROM kb_items WHERE type = 'file' AND source = 'file_scan' AND status != 'archived'",
    );
    for (const row of rows) {
      if (!row.path) continue;
      const underRoot = scannedRoots.some(r => row.path!.toLowerCase().startsWith(r.toLowerCase()));
      if (!underRoot) continue;
      if (presentPaths.has(row.path.toLowerCase())) continue;
      if (row.status === 'missing') {
        await db.execute("UPDATE kb_items SET status = 'archived' WHERE id = ?", [row.id]);
        archived++;
      } else {
        await db.execute("UPDATE kb_items SET status = 'missing' WHERE id = ?", [row.id]);
        missing++;
      }
    }
  } catch { /* ignore */ }
  return { missing, archived };
}
