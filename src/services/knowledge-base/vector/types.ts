// 向量子模块 — 共享类型
// 自包含设计：只依赖 SQLiteAdapter 接口，不依赖 knowledge-base 其他部分。
// 换嵌入后端/分段策略只需改本子目录，主干（query/indexer/service）不动。

/** 嵌入向量（归一化后的 Float32Array） */
export type EmbeddingVector = Float32Array;

/** 嵌入后端状态 */
export type EmbeddingStatus = 'idle' | 'loading' | 'ready' | 'error';

/** 嵌入进度事件 */
export interface EmbeddingProgress {
  status: EmbeddingStatus;
  /** 模型文件下载/加载进度 0~1；未知为 null */
  progress: number | null;
  message?: string;
}

/**
 * 嵌入提供者接口 — vector 模块唯一依赖的抽象。
 * 现实现为 Transformers.js（Worker 内跑），将来换 Rust/Python 后端只换实现。
 */
export interface EmbeddingProvider {
  /** 模型标识（含 revision），存入 kb_chunks.model_id 做变更检测 */
  readonly modelId: string;
  /** 向量维度 */
  readonly dim: number;
  /** 当前状态 */
  readonly status: EmbeddingStatus;
  /** 预热/加载模型（含首次下载）。幂等 */
  load(onProgress?: (p: EmbeddingProgress) => void): Promise<void>;
  /** 批量嵌入。自动触发 load；返回与输入等长的归一化向量 */
  embed(texts: string[], onProgress?: (p: EmbeddingProgress) => void): Promise<EmbeddingVector[]>;
  /** 释放资源（Worker 终止等） */
  dispose(): void;
}

/** 分段产物 */
export interface Chunk {
  /** 分块原文（存库、摘录用） */
  content: string;
  /** 实际嵌入文本（带结构上下文前缀） */
  embedInput: string;
  /** 在文档内的序号（从 0 起） */
  index: number;
  /** 结构上下文（标题路径等），用于摘录时还原归属 */
  context?: string;
}

/** 分块入参 */
export interface ChunkInput {
  /** 文档正文 */
  text: string;
  /** 条目标题（文件名/知识标题），做上下文前缀 */
  title?: string | null;
  /** 关联路径（file 类），拼进上下文 */
  path?: string | null;
  /** 强制语言类型；缺省按扩展名/内容探测 */
  lang?: Lang;
}

/** 分段器语言分支 */
export type Lang = 'markdown' | 'code' | 'json' | 'csv' | 'text';

/** 向量检索命中（未融合前） */
export interface VectorHit {
  chunkId: number;
  itemId: number;
  chunkIndex: number;
  content: string;
  score: number;
  quality: number;
}
