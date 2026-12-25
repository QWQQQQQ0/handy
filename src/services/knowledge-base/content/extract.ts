// 内容抽取 — 分派器：按文件类型选抽取路径
// 文本类（txt/md/json/csv/代码）直读；Office 走 python 桥；黑名单/二进制跳过。
// 语义准确性四道防线之二的入口：垃圾内容在抽取层就不进管线。

import { isBlacklistedFile } from '../vector/quality';

/** 文本类扩展名（直接读） */
const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'mdx', 'json', 'jsonc', 'json5', 'csv', 'tsv', 'log', 'yaml', 'yml', 'toml', 'ini', 'cfg',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'kt', 'c', 'cc', 'cpp', 'h', 'hpp',
  'cs', 'rb', 'php', 'swift', 'scala', 'sh', 'bash', 'ps1', 'bat', 'sql', 'vue', 'svelte', 'html', 'css', 'xml',
]);

/** Office 扩展名（python 桥抽取） */
const OFFICE_EXT = new Set(['docx', 'xlsx', 'pptx']);

/** 单文件抽取上限（字符），防日志大文件撑爆 */
const MAX_TEXT_CHARS = 500_000;

export interface ExtractResult {
  text: string | null;
  /** 跳过原因（null=成功抽取） */
  skipped?: 'blacklist' | 'unsupported' | 'empty' | 'read_error' | 'office_unavailable';
  /** 补充说明（日志/调试） */
  reason?: string;
}

/** 该文件是否值得抽内容 */
export function isExtractable(path: string): boolean {
  if (isBlacklistedFile(path)) return false;
  const ext = path.toLowerCase().split('.').pop() ?? '';
  return TEXT_EXT.has(ext) || OFFICE_EXT.has(ext);
}

/**
 * 抽取文件纯文本。路径来自 kb_items.path（绝对路径）。
 * 文件读取优先 Tauri read_file（与 project-workspace 同款通道），Web 模式走 plugin-fs 兜底。
 */
export async function extractFileText(path: string): Promise<ExtractResult> {
  if (isBlacklistedFile(path)) return { text: null, skipped: 'blacklist' };
  const ext = (path.toLowerCase().split('.').pop() ?? '').replace(/[^a-z0-9]/g, '');

  if (OFFICE_EXT.has(ext)) {
    const { extractOfficeText } = await import('./office-extract');
    const text = await extractOfficeText(path, ext);
    if (text == null) return { text: null, skipped: 'office_unavailable', reason: 'python bridge unavailable' };
    return text.trim() ? { text } : { text: null, skipped: 'empty' };
  }

  if (!TEXT_EXT.has(ext)) return { text: null, skipped: 'unsupported', reason: `ext .${ext}` };

  try {
    const raw = await readTextFile(path);
    const text = raw.length > MAX_TEXT_CHARS ? raw.slice(0, MAX_TEXT_CHARS) : raw;
    return text.trim() ? { text } : { text: null, skipped: 'empty' };
  } catch (e) {
    return { text: null, skipped: 'read_error', reason: e instanceof Error ? e.message : String(e) };
  }
}

/** 文本文件读取（Tauri 优先，plugin-fs 兜底） */
async function readTextFile(path: string): Promise<string> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<string>('read_file', { path });
  } catch {
    const fs = await import('@tauri-apps/plugin-fs');
    return await fs.readTextFile(path);
  }
}
