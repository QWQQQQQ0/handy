// 向量子模块 — EmbeddingProvider 实现（Worker 后台嵌入 + 内联降级）
// 对外只暴露 EmbeddingProvider 接口（types.ts），主干不感知实现细节。
// Worker 不可用（SSR/异常环境）时自动降级内联引擎，功能不减只慢。

import type { EmbeddingProgress, EmbeddingProvider, EmbeddingStatus, EmbeddingVector } from './types';
import { modelIdOf, type EngineConfig } from './embedding-config';

export { DEFAULT_MODEL, DEFAULT_REVISION, modelIdOf } from './embedding-config';
export type { EngineConfig } from './embedding-config';

/** 批量嵌入的每批条数（384~512 维 × 16 条 ≈ 一次 IPC 往返的甜点位） */
const EMBED_BATCH = 16;

export class TransformersEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string;
  readonly dim = 512; // bge-small-zh-v1.5

  private worker: Worker | null = null;
  private workerBroken = false;
  private inlineEngine: import('./embedding-engine').EmbeddingEngine | null = null;
  private inlineLoading: Promise<void> | null = null;
  private seq = 0;
  private pending = new Map<number, {
    resolve: (v: EmbeddingVector[]) => void;
    reject: (e: Error) => void;
    onProgress?: (p: EmbeddingProgress) => void;
  }>();
  private _status: EmbeddingStatus = 'idle';

  constructor(private config: EngineConfig = {}) {
    this.modelId = modelIdOf(config);
  }

  get status(): EmbeddingStatus { return this._status; }

  async load(onProgress?: (p: EmbeddingProgress) => void): Promise<void> {
    // load = 空批量 embed，触发 Worker 内引擎初始化
    await this.embed([], onProgress);
  }

  async embed(texts: string[], onProgress?: (p: EmbeddingProgress) => void): Promise<EmbeddingVector[]> {
    if (texts.length === 0) {
      // 空批量 = 只要引擎就绪。Worker 路径无法单独探测，用 1 条短文本兜底成本 4ms
      if (this._status === 'ready') return [];
      await this.embed(['.'], onProgress);
      return [];
    }
    const all: EmbeddingVector[] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      const vecs = this.workerBroken
        ? await this.embedInline(batch, onProgress)
        : await this.embedViaWorker(batch, onProgress);
      all.push(...vecs);
    }
    this._status = 'ready';
    return all;
  }

  dispose(): void {
    if (this.worker && !this.workerBroken) {
      try {
        this.worker.postMessage({ id: ++this.seq, type: 'close' });
        this.worker.terminate();
      } catch { /* ignore */ }
      this.worker = null;
    }
    this.inlineEngine?.dispose();
    this.inlineEngine = null;
    for (const p of this.pending.values()) p.reject(new Error('embedding provider disposed'));
    this.pending.clear();
    this._status = 'idle';
  }

  // ── Worker 路径 ──

  private async embedViaWorker(texts: string[], onProgress?: (p: EmbeddingProgress) => void): Promise<EmbeddingVector[]> {
    try {
      const worker = this.ensureWorker();
      const id = ++this.seq;
      return await new Promise<EmbeddingVector[]>((resolve, reject) => {
        this.pending.set(id, { resolve, reject, onProgress });
        worker.postMessage({ id, type: 'embed', texts, config: this.config });
      });
    } catch (e) {
      // Worker 构建/通信失败 → 标记降级，走内联
      this.workerBroken = true;
      this._status = 'idle';
      return this.embedInline(texts, onProgress);
    }
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    this._status = 'loading';
    const worker = new Worker(new URL('./embedding-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent) => {
      const d = e.data as { id: number; type: string; vectors?: EmbeddingVector[]; progress?: EmbeddingProgress; message?: string };
      const p = this.pending.get(d.id);
      if (!p) return;
      if (d.type === 'progress' && d.progress) {
        p.onProgress?.(d.progress);
        if (d.progress.status === 'ready') this._status = 'ready';
      } else if (d.type === 'result') {
        this.pending.delete(d.id);
        p.resolve(d.vectors ?? []);
      } else if (d.type === 'error') {
        this.pending.delete(d.id);
        p.reject(new Error(d.message ?? 'embedding worker error'));
      }
    };
    worker.onerror = () => {
      // 全部挂起请求放行到内联重试
      this.workerBroken = true;
      for (const [, p] of this.pending) p.reject(new Error('embedding worker crashed'));
      this.pending.clear();
    };
    this.worker = worker;
    return worker;
  }

  // ── 内联降级路径 ──

  private async embedInline(texts: string[], onProgress?: (p: EmbeddingProgress) => void): Promise<EmbeddingVector[]> {
    if (!this.inlineEngine) {
      if (!this.inlineLoading) {
        this._status = 'loading';
        this.inlineLoading = import('./embedding-engine')
          .then(({ createEngine }) => createEngine(this.config, onProgress))
          .then(e => { this.inlineEngine = e; })
          .finally(() => { this.inlineLoading = null; });
      }
      await this.inlineLoading;
    }
    return this.inlineEngine!.embed(texts);
  }
}

// ── 单例 ──

let _provider: EmbeddingProvider | null = null;

export function getEmbeddingProvider(): EmbeddingProvider {
  if (!_provider) _provider = new TransformersEmbeddingProvider();
  return _provider;
}

/** 测试/换模型用：替换全局 provider */
export function setEmbeddingProvider(p: EmbeddingProvider | null): void {
  _provider?.dispose();
  _provider = p;
}
