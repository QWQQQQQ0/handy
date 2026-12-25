// 向量子模块 — Barrel 导出
// 自包含：换嵌入后端/分段策略只改本目录，知识库主干不动。

export * from './types';
export { chunkDocument, detectLang } from './chunker';
export { assessChunk, filterChunks, chunkQuality, isBlacklistedFile, isExtractableExt } from './quality';
export {
  TransformersEmbeddingProvider, getEmbeddingProvider, setEmbeddingProvider,
  DEFAULT_MODEL, DEFAULT_REVISION,
} from './embedding';
export type { EngineConfig } from './embedding';
export {
  vectorSearch, replaceItemChunks, deleteItemChunks, getItemChunks,
  countChunks, staleChunkStats, invalidateVectorCache, vecToBase64, base64ToVec,
} from './vector-store';
export type { ChunkWrite, VectorSearchFilter } from './vector-store';
