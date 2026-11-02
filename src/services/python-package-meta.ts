// Python 库元数据（用途描述 + app/dep 分类）—— LLM 批量生成 + localStorage 缓存。
//
// 首次加载 / 新库进来时，把「未缓存」的 import 名批量发给 LLM，让它返回
// desc + kind。只有 LLM 成功返回的才缓存；失败/未返回的不缓存，前端用
// 静态映射兜底展示，下次进入会重试。

import { fixUnescapedQuotes } from '@/services/analyzer/llm-client';
import { ChatAgent } from '@/agents/chat-api';

export type PackageKind = 'app' | 'dep';

export interface PackageMeta {
  desc: string;
  kind: PackageKind;
}

const CACHE_KEY = 'python_package_meta';
const CACHE_VERSION = 3; // 缓存结构/逻辑变更时 +1，让旧缓存失效

export function getCachedPackageMeta(): Record<string, PackageMeta> {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { __v?: number } & Record<string, PackageMeta>;
      if (parsed && typeof parsed === 'object' && parsed.__v === CACHE_VERSION) {
        delete parsed.__v;
        return parsed;
      }
      // 版本不匹配 → 主动清除旧缓存
      localStorage.removeItem(CACHE_KEY);
    }
  } catch {
    // 解析失败（坏缓存）→ 主动清除
    try { localStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
  }
  return {};
}

function savePackageMeta(meta: Record<string, PackageMeta>): void {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ...meta, __v: CACHE_VERSION })); } catch { /* ignore */ }
}

/**
 * 确保给定模块都有 meta（desc + kind）。
 * 未缓存的模块批量发给 LLM 生成；失败或未返回的用静态映射兜底。
 * 返回完整 meta（含已缓存 + 本次补充）。
 */
export async function ensurePackageMeta(modules: string[]): Promise<Record<string, PackageMeta>> {
  const meta = getCachedPackageMeta();
  const missing = modules.filter((m) => !meta[m]);
  console.log(`[python-package-meta] 待分类 ${modules.length} 个，未缓存 ${missing.length} 个，已缓存 ${modules.length - missing.length} 个`);

  if (missing.length > 0) {
    const fetched = await fetchMetaFromLLM(missing);
    let changed = false;
    for (const m of missing) {
      if (fetched[m]) {
        meta[m] = fetched[m];
        changed = true;
      }
      // 注意：LLM 失败/未返回的模块不写缓存，只靠前端静态映射兜底展示。
      // 这样下次进入会重试，避免第一次失败后缓存被兜底结果污染、永远不再请求。
    }
    if (changed) savePackageMeta(meta);
  }

  return meta;
}

async function fetchMetaFromLLM(modules: string[]): Promise<Record<string, PackageMeta>> {
  try {
    const { useModelConfigStore } = await import('@/stores/model-config-store');
    const store = useModelConfigStore.getState();
    const provider = store.defaultConfig();
    if (!provider) {
      console.warn('[python-package-meta] 无默认 provider，跳过 LLM');
      return {};
    }
    const apiKey = await store.getApiKey(provider.id, '');
    if (!apiKey) {
      console.warn('[python-package-meta] 无 apiKey（可能未配置或需密码解密），跳过 LLM');
      return {};
    }

    console.log(`[python-package-meta] 发起 chat 无工具请求，${modules.length} 个模块，provider=${provider.name}`);
    // 分类任务不需要思考：临时关 thinking，避免 reasoning 挤占输出空间
    const noThinking = { ...provider, thinkingMode: false };

    // 走 chat 的无工具模式：ChatAgent.chat 不传 tools
    const stream = new ChatAgent().chat({
      messages: [{ role: 'user', content: buildPrompt(modules) }],
      provider: noThinking,
      apiKey,
      noSystemPrompt: true,
    });

    const text = await collectWithTimeout(stream, 120000);
    const parsed = parseMetaJson(text);
    console.log(`[python-package-meta] 返回 ${Object.keys(parsed).length} 个分类`);
    return parsed;
  } catch (e) {
    console.warn('[python-package-meta] 请求失败，回退静态映射:', e);
    return {};
  }
}

/** 遍历流累积文本，带超时；跳过 reasoning，错误直接抛出。 */
async function collectWithTimeout(stream: AsyncGenerator<string>, ms: number): Promise<string> {
  let text = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`LLM 超时（${ms / 1000}s）`)), ms);
  });

  try {
    await Promise.race([
      (async () => {
        for await (const chunk of stream) {
          if (chunk.startsWith('__ERROR__:')) throw new Error(chunk.substring(10));
          if (chunk.startsWith('__REASONING__:')) continue;
          text += chunk;
        }
      })(),
      timeout,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  return text;
}

function buildPrompt(modules: string[]): string {
  return `你是 Python 库分类助手。下面是当前环境里已安装的 Python 库的 import 名（部分可能是其他库的传递依赖）。
对每个 import 名输出：
1. "desc"：一句话中文描述它的用途（10~20 字）。
2. "kind"："app" 表示用户可能主动 import 的应用级库（如 pandas、requests、cv2）；"dep" 表示纯内部依赖/构建工具/底层支撑库，用户一般不会主动 import（如 torchgen、certifi、fsspec、typing_extensions）。

直接输出 JSON 对象本身，不要任何思考过程、解释、前言或结尾，不要 markdown 代码块：
{"模块名": {"desc": "...", "kind": "app"}, ...}

import 名列表：${JSON.stringify(modules)}`;
}

function parseMetaJson(text: string): Record<string, PackageMeta> {
  let jsonStr = text.trim();
  const fence = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) jsonStr = fence[1].trim();
  const brace = jsonStr.match(/\{[\s\S]*\}/);
  if (brace) jsonStr = brace[0];

  const tryParse = (s: string): Record<string, PackageMeta> | null => {
    try {
      const obj = JSON.parse(s) as Record<string, unknown>;
      const result: Record<string, PackageMeta> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (v && typeof v === 'object') {
          const rec = v as { desc?: unknown; kind?: unknown };
          if (typeof rec.desc === 'string') {
            result[k] = { desc: rec.desc, kind: rec.kind === 'dep' ? 'dep' : 'app' };
          }
        }
      }
      return result;
    } catch {
      return null;
    }
  };

  return tryParse(jsonStr) ?? tryParse(fixUnescapedQuotes(jsonStr)) ?? {};
}
