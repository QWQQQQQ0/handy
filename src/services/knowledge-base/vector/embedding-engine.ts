// 向量子模块 — 嵌入引擎（Transformers.js 封装核心）
// Worker 与内联降级共用本模块。只在此文件 import transformers.js（代码分割成独立 chunk）。
// 设计：本地推理、零 LLM、不出网（模型缓存后）；国内走 hf-mirror 镜像；revision 钉死保证可复现。

import type { EmbeddingProgress, EmbeddingVector } from './types';
import {
  DEFAULT_MODEL, DEFAULT_REVISION, DEFAULT_REMOTE_HOST,
  modelIdOf, type EngineConfig,
} from './embedding-config';

export type { EngineConfig } from './embedding-config';
export { modelIdOf } from './embedding-config';

export interface EmbeddingEngine {
  readonly modelId: string;
  readonly dim: number;
  embed(texts: string[]): Promise<EmbeddingVector[]>;
  dispose(): void;
}

/**
 * 创建嵌入引擎（加载模型，含首次下载）。
 * onProgress 上报下载/加载进度。
 */
export async function createEngine(
  cfg: EngineConfig = {},
  onProgress?: (p: EmbeddingProgress) => void,
): Promise<EmbeddingEngine> {
  const { pipeline, env } = await import('@huggingface/transformers');

  // 国内镜像 + 浏览器 Cache API 持久缓存（下载一次后零联网）
  env.remoteHost = cfg.remoteHost ?? DEFAULT_REMOTE_HOST;
  // 浏览器/Tauri webview 用 Cache API；Node（测试）没有 caches 对象，走默认文件缓存
  env.useBrowserCache = typeof caches !== 'undefined';

  const model = cfg.model ?? DEFAULT_MODEL;
  const revision = cfg.revision ?? DEFAULT_REVISION;
  const modelId = modelIdOf(cfg);

  const progressCb = (p: { status: string; file?: string; progress?: number; loaded?: number; total?: number }) => {
    onProgress?.({
      status: 'loading',
      progress: typeof p.progress === 'number' ? p.progress / 100 : null,
      message: p.file ? `${p.status}: ${p.file}` : p.status,
    });
  };

  // webgpu 优先（快），失败降级。设备名按环境：浏览器(onnxruntime-web)=wasm，Node(onnxruntime-node)=cpu/dml
  const fallbackDevice = typeof window === 'undefined' ? 'cpu' : 'wasm';
  const device = cfg.device ?? 'auto';
  let extractor: Awaited<ReturnType<typeof pipeline>> | null = null;
  let usedDevice = fallbackDevice;

  if (device === 'auto' || device === 'webgpu') {
    try {
      extractor = await pipeline('feature-extraction', model, {
        dtype: 'q8', revision, progress_callback: progressCb, device: 'webgpu',
      } as never);
      usedDevice = 'webgpu';
    } catch { extractor = null; }
  }
  if (!extractor) {
    extractor = await pipeline('feature-extraction', model, {
      dtype: 'q8', revision, progress_callback: progressCb, device: fallbackDevice,
    } as never);
    usedDevice = fallbackDevice;
  }
  onProgress?.({ status: 'ready', progress: 1, message: `model ready (${usedDevice})` });

  let dim = 0;

  return {
    modelId,
    get dim() { return dim; },
    async embed(texts: string[]): Promise<EmbeddingVector[]> {
      if (texts.length === 0) return [];
      const out = await extractor!(texts, { pooling: 'mean', normalize: true });
      const data = out.data as Float32Array;
      const n = out.dims[0] as number;
      dim = out.dims[1] as number;
      // [n, dim] 扁平存储 → 拆成 n 个向量（已归一化，余弦=点积）
      const vectors: EmbeddingVector[] = [];
      for (let i = 0; i < n; i++) {
        vectors.push(data.slice(i * dim, (i + 1) * dim));
      }
      return vectors;
    },
    dispose() {
      try { (extractor as unknown as { dispose?: () => void })?.dispose?.(); } catch { /* ignore */ }
    },
  };
}
