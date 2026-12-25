// 向量子模块 — 入库质量体检（纯函数，零依赖，可独立测试）
//
// 语义准确性四道防线之二（垃圾不进库）：
// - 纯噪声/碎片/截断块当场处置，不产生向量
// - quality 分 0~1 随块入库，检索打分乘入权重（低质块沉底而非删除）
// - 文件级黑名单：生成物/压缩产物整个跳过，不浪费嵌入算力

import type { Chunk, Lang } from './types';

// ── 文件级黑名单 ──

/** 扩展名黑名单：二进制/生成物/压缩产物 */
const BLACKLIST_EXT = new Set([
  // 二进制媒体
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'ico', 'webp', 'svg', 'mp3', 'mp4', 'avi', 'mov', 'wav', 'flac',
  // 打包/编译产物
  'zip', '7z', 'rar', 'tar', 'gz', 'exe', 'dll', 'so', 'dylib', 'bin', 'dat', 'db', 'sqlite',
  'wasm', 'pyc', 'pyo', 'class', 'o', 'a', 'lib', 'msi', 'apk', 'ipa',
  // 锁文件/映射
  'lock', 'map', 'min', 'woff', 'woff2', 'ttf', 'eot', 'otf',
  // 文档二进制（一期不抽取）
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
]);

/** 文件名黑名单（精确/后缀匹配） */
const BLACKLIST_NAME = [
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'cargo.lock', 'go.sum',
  '.ds_store', 'thumbs.db', 'desktop.ini',
];

/** 路径片段黑名单：node_modules/.git/dist 等 */
const BLACKLIST_DIRS = [
  'node_modules/', '.git/', 'dist/', 'build/', 'target/', '__pycache__/',
  '.next/', 'out/', 'vendor/', '.venv/', 'venv/', '.cache/',
];

/** 文件级黑名单判定（path 大小写不敏感） */
export function isBlacklistedFile(path: string): boolean {
  const p = path.toLowerCase().replace(/\\/g, '/');
  const name = p.split('/').pop() ?? '';
  if (BLACKLIST_NAME.includes(name)) return true;
  if (BLACKLIST_DIRS.some(d => p.includes(d))) return true;
  if (name.endsWith('.min.js') || name.endsWith('.min.css')) return true;
  const ext = name.includes('.') ? name.split('.').pop() ?? '' : '';
  return BLACKLIST_EXT.has(ext);
}

/** 该扩展名是否值得抽取内容（文本类 + office） */
export function isExtractableExt(ext: string | null | undefined, lang?: Lang): boolean {
  if (lang) return true;
  if (!ext) return false;
  if (isBlacklistedFile(`x.${ext}`)) return false;
  return true;
}

// ── 块级质量体检 ──

export interface QualityResult {
  /** 0~1，检索打分乘入权重 */
  score: number;
  /** true=拒收（并入邻块或丢弃），不产生向量 */
  reject: boolean;
  /** 拒收原因（日志/调试） */
  reason?: string;
}

/**
 * 入库质量体检。
 * reject=true 的块调用方应并入邻块（能并则并）或丢弃。
 */
export function assessChunk(chunk: Chunk): QualityResult {
  const text = chunk.content.trim();

  // ① 空/超短：碎片噪声主力
  if (text.length < 20) {
    return { score: 0, reject: true, reason: 'too_short' };
  }

  // ② 纯噪声：符号/数字/空白占绝对多数，无实质内容
  const alnum = text.replace(/[^\p{L}\p{N}]/gu, '');
  if (alnum.length < 10 || alnum.length / text.length < 0.15) {
    return { score: 0, reject: true, reason: 'noise' };
  }

  // ③ 超短且无完整语义（无句读、无括号闭合、无完整标识符）→ 碎片
  if (text.length < 50 && !/[。！？.!?）)】\]」"']/.test(text) && !/\w{3,}/.test(text)) {
    return { score: 0, reject: true, reason: 'fragment' };
  }

  // ④ 启发式截断检测：块首是残句（小写英文开头的续行）
  let score = 1;
  const head = text.slice(0, 30);
  if (/^[a-z]/.test(head) && chunk.index > 0) score -= 0.15;
  // 块尾无终止符且很长 → 可能被硬切
  if (!/[。！？.!?;；）)】\]」"'\s]$/.test(text) && text.length > 200) score -= 0.1;

  // ⑤ 重复内容惩罚：同一行重复 >5 次（日志/样板）
  const lines = text.split('\n');
  const uniq = new Set(lines);
  if (lines.length > 10 && uniq.size / lines.length < 0.3) score -= 0.3;

  return { score: Math.max(0.1, score), reject: false };
}

/** 块级批量体检，返回应保留的块（reject 的已剔除） */
export function filterChunks(chunks: Chunk[]): { kept: Chunk[]; rejected: number } {
  const kept: Chunk[] = [];
  let rejected = 0;
  for (const c of chunks) {
    if (assessChunk(c).reject) rejected++;
    else kept.push(c);
  }
  return { kept, rejected };
}

/** 取块的 quality 分（0~1） */
export function chunkQuality(chunk: Chunk): number {
  return assessChunk(chunk).score;
}
