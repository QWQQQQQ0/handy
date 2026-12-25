// 向量子模块 — 嵌入 Worker（模型加载/推理在后台线程，主界面不卡）
// 消息协议（主程 ↔ Worker）：
//   → { id, type: 'embed', texts, config? }
//   → { id, type: 'close' }
//   ← { id, type: 'progress', progress: EmbeddingProgress }
//   ← { id, type: 'result', vectors: Float32Array[] }   （embed 成功）
//   ← { id, type: 'done' }                              （close 成功）
//   ← { id, type: 'error', message }

import { createEngine, type EmbeddingEngine, type EngineConfig } from './embedding-engine';

let engine: EmbeddingEngine | null = null;

interface Req {
  id: number;
  type: 'embed' | 'close';
  texts?: string[];
  config?: EngineConfig;
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const { id, type, texts, config } = e.data;
  try {
    if (type === 'embed') {
      if (!engine) {
        engine = await createEngine(config, p => {
          (self as unknown as Worker).postMessage({ id, type: 'progress', progress: p });
        });
      }
      const vectors = await engine.embed(texts ?? []);
      (self as unknown as Worker).postMessage({ id, type: 'result', vectors });
    } else if (type === 'close') {
      engine?.dispose();
      engine = null;
      (self as unknown as Worker).postMessage({ id, type: 'done' });
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({
      id, type: 'error', message: err instanceof Error ? err.message : String(err),
    });
  }
};
