// 知识库 — 类型定义
// 设计文档: docs/KNOWLEDGE_BASE_DESIGN.md

/** 知识类型 */
export type KbType = 'fact' | 'work_record' | 'decision' | 'file' | 'doc' | 'note';

export const KB_TYPES: KbType[] = ['fact', 'work_record', 'decision', 'file', 'doc', 'note'];

/** 知识来源 */
export type KbSource = 'chat' | 'agent' | 'file_scan' | 'doc' | 'manual';

/** 知识条目（服务层形态） */
export interface KbItem {
  id: number;
  type: KbType;
  title: string;
  content: string | null;
  path: string | null;
  source: KbSource;
  sourceRef: string | null;
  tags: string[];
  happenedAt: string | null;
  ingestedAt: string;
  importance: number;
  useCount: number;
  lastUsedAt: string | null;
  status: 'active' | 'missing' | 'archived';
  /** 文件扩展名（无点小写），仅 type='file' */
  ext?: string | null;
  /** 文件字节数（目录为 0），仅 type='file' */
  size?: number | null;
}

/** 摄取入参（adapter → indexer） */
export interface KbIngestInput {
  type: KbType;
  title: string;
  content?: string | null;
  path?: string | null;
  source: KbSource;
  sourceRef?: string | null;
  tags?: string[];
  happenedAt?: string | null;
  importance?: number;
  /** 文件扩展名（无点小写），仅 type='file' */
  ext?: string | null;
  /** 文件字节数，仅 type='file' */
  size?: number | null;
  /** 去重键：同 key 只保留一条（upsert）。不传由 (source, type, title) 推导 */
  dedupKey?: string;
}

/** 检索结果条目 */
export interface KbSearchResult {
  id: number;
  type: KbType;
  title: string;
  summary: string;
  path: string | null;
  happenedAt: string | null;
  source: KbSource;
  score: number;
  status: string;
  /** 内容摘录（向量命中 chunk ± 邻块扩展；关键词命中为内容截断） */
  snippet?: string;
  /** 双路命中标注 */
  matchType?: 'keyword' | 'vector' | 'both';
}

/** 检索模式：hybrid=双路融合（默认），keyword=纯关键词，vector=纯向量 */
export type KbSearchMode = 'hybrid' | 'keyword' | 'vector';

/** 检索入参 */
export interface KbSearchQuery {
  query: string;
  type?: KbType | 'all';
  days?: number;
  limit?: number;
  mode?: KbSearchMode;
}

/** file-scanner 扫描产出的文件元数据 */
export interface KbFileMeta {
  path: string;
  name: string;
  ext: string | null;
  dir: string;
  size: number;
  mtime: string | null;
  isDir: boolean;
}
