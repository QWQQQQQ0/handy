// 知识库 adapter — 手动记录（knowledge_remember tool 写入）

import type { SQLiteAdapter } from '@/db/adapter';
import type { KbIngestInput, KbType } from '../types';
import { ingest } from '../indexer';

const VALID_TYPES: KbType[] = ['fact', 'work_record', 'decision', 'file', 'doc', 'note'];

/**
 * 记一条手动知识。title 缺省从 content 提炼（首行/前 40 字）。
 * path 传入且 type 未指定时自动判为 file 型。
 */
export async function remember(
  db: SQLiteAdapter,
  input: {
    content: string;
    title?: string;
    type?: string;
    path?: string;
    tags?: string[];
  },
): Promise<number | null> {
  const type: KbType = (VALID_TYPES as string[]).includes(input.type ?? '')
    ? (input.type as KbType)
    : input.path && !input.type ? 'file' : 'note';
  const title = input.title?.trim() || deriveTitle(input.content);
  return ingest(db, {
    type,
    title,
    content: input.content,
    path: input.path ?? null,
    source: 'manual',
    sourceRef: 'knowledge_remember',
    tags: input.tags ?? [],
    importance: 7,
  } satisfies KbIngestInput);
}

function deriveTitle(content: string): string {
  const firstLine = content.split(/\r?\n/).find(l => l.trim().length > 0) ?? content;
  return firstLine.trim().slice(0, 40);
}
