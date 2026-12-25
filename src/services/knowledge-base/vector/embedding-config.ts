// 向量子模块 — 嵌入配置常量（独立文件，保证 embedding-engine 纯懒加载）

/** 默认模型：bge-small-zh-v1.5 q8（512 维，约 24MB，中文效果好） */
export const DEFAULT_MODEL = 'Xenova/bge-small-zh-v1.5';
/** 钉死 revision（模型升级=换此值+全量重建，向量空间不互通） */
export const DEFAULT_REVISION = '75c43b069aac4d136ba6bc1122f995fedcfd2781';
/** 国内镜像（HuggingFace 官方直连不通） */
export const DEFAULT_REMOTE_HOST = 'https://hf-mirror.com';

export interface EngineConfig {
  model?: string;
  revision?: string;
  remoteHost?: string;
  /** webgpu 优先（快），wasm/cpu 兜底（稳）。'auto'=尝试 webgpu 后降级 */
  device?: 'auto' | 'webgpu' | 'wasm';
}

/** 模型标识（存 kb_chunks.model_id，变更检测用） */
export function modelIdOf(cfg: EngineConfig = {}): string {
  return `${cfg.model ?? DEFAULT_MODEL}@${(cfg.revision ?? DEFAULT_REVISION).slice(0, 12)}`;
}
