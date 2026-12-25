// 向量子模块 — 结构感知分段器（纯函数，零依赖，可独立测试）
//
// 语义准确性四道防线之一（源头治理）：
// - 按文件类型分派分段器，宁可不切也不切碎
// - 句子/函数/对象完整性优先，绝不在语义单元中间硬切
// - <120 字碎片合并进邻块（碎片向量是噪声主力）
// - embedInput 带标题/路径/标题路径上下文前缀，孤立片段语义锚定

import type { Chunk, ChunkInput, Lang } from './types';

// ── 尺寸规则 ──

const TARGET_MIN = 400;   // 目标块下限（字）
const TARGET_MAX = 600;   // 目标块上限（字）
const FRAG_MERGE = 120;   // 小于则并入邻块
const HARD_MAX = 1200;    // 超过才允许句子边界二分

// ── 语言探测 ──

const CODE_EXT = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'kt', 'c', 'cc', 'cpp',
  'h', 'hpp', 'cs', 'rb', 'php', 'swift', 'scala', 'sh', 'bash', 'ps1', 'bat', 'sql', 'vue', 'svelte',
]);
const JSON_EXT = new Set(['json', 'jsonc', 'json5']);
const CSV_EXT = new Set(['csv', 'tsv']);
const MD_EXT = new Set(['md', 'markdown', 'mdx']);

/** 按扩展名/内容探测语言分支 */
export function detectLang(path?: string | null, text?: string): Lang {
  const ext = (path ?? '').toLowerCase().split('.').pop() ?? '';
  if (MD_EXT.has(ext)) return 'markdown';
  if (JSON_EXT.has(ext)) return 'json';
  if (CSV_EXT.has(ext)) return 'csv';
  if (CODE_EXT.has(ext)) return 'code';
  if (ext === 'txt' || ext === 'log') return 'text';
  // 无扩展名/未知：按内容嗅探
  const head = (text ?? '').slice(0, 2000);
  if (/^\s*[{[]/.test(head)) {
    try { JSON.parse(text ?? ''); return 'json'; } catch { /* fallthrough */ }
  }
  if (/^#{1,6}\s/m.test(head)) return 'markdown';
  return 'text';
}

// ── 主入口 ──

/**
 * 结构感知分段。
 * 产出 Chunk[]：content=原文块（摘录用），embedInput=上下文前缀+原文块（嵌入用）。
 */
export function chunkDocument(input: ChunkInput): Chunk[] {
  const text = (input.text ?? '').replace(/\r\n/g, '\n');
  if (!text.trim()) return [];
  // 探测：path 优先，无 path 时用 title（knowledge_remember 场景 title 常是文件名）
  const lang = input.lang ?? detectLang(input.path ?? input.title, text);
  const sections = splitByLang(lang, text);
  const packed = packSections(sections);
  const prefix = buildPrefix(input);
  return packed.map((c, i) => ({
    content: c.body,
    embedInput: prefix ? `${prefix}\n${c.body}` : c.body,
    index: i,
    context: c.context || prefix || undefined,
  }));
}

/** 结构上下文前缀：「标题 › 路径 › 标题路径」 */
function buildPrefix(input: ChunkInput): string {
  const parts: string[] = [];
  if (input.title) parts.push(input.title);
  if (input.path) parts.push(input.path);
  return parts.join(' › ');
}

// ── 中间结构：带上下文的段 ──

interface Section {
  body: string;
  /** 结构归属（Markdown 标题路径 / 函数签名），拼进块前缀 */
  context?: string;
}

// ── 按语言分派 ──

function splitByLang(lang: Lang, text: string): Section[] {
  switch (lang) {
    case 'markdown': return splitMarkdown(text);
    case 'code': return splitCode(text);
    case 'json': return splitJson(text);
    case 'csv': return splitCsv(text);
    default: return splitText(text);
  }
}

// ── Markdown：标题树切章节 ──

function splitMarkdown(text: string): Section[] {
  const lines = text.split('\n');
  const sections: Section[] = [];
  const headingStack: string[] = [];
  let buf: string[] = [];
  let ctx = '';

  const flush = () => {
    const body = buf.join('\n').trim();
    if (body) sections.push({ body, context: ctx || undefined });
    buf = [];
  };

  for (const line of lines) {
    const m = /^(#{1,6})\s+(.*)$/.exec(line);
    if (m) {
      flush();
      const level = m[1].length;
      headingStack.length = level - 1;
      headingStack[level - 1] = m[2].trim();
      ctx = headingStack.filter(Boolean).join(' › ');
    }
    buf.push(line);
  }
  flush();
  return sections;
}

// ── 代码：函数/类为单位（启发式识别） ──

/** 函数/类声明行的启发式：签名 + 块起始 */
const CODE_DECL_RE = new RegExp(
  [
    '^\\s*(export\\s+)?(default\\s+)?(async\\s+)?function\\*?\\s+\\w',       // JS/TS function
    '^\\s*(export\\s+)?(abstract\\s+)?class\\s+\\w',                          // JS/TS class
    '^\\s*(export\\s+)?(const|let|var)\\s+\\w+\\s*=\\s*(async\\s*)?(\\(|function)', // JS/TS arrow/fn 表达式
    '^\\s*(def|class)\\s+\\w',                                                // Python
    '^\\s*(pub\\s+)?(async\\s+)?fn\\s+\\w',                                   // Rust
    '^\\s*func\\s+\\w',                                                        // Go
    '^\\s*(public|private|protected|static|final|abstract|async)\\s+.*\\w+\\s*\\(', // Java/C# 方法
    '^\\s*(public|private|protected)\\s+(class|interface|record|enum)\\s+\\w', // Java/C# 类型
  ].join('|'),
);

/**
 * 代码分段：缩进/空行聚合成"语义块"，识别出的函数/类声明作为块起点。
 * 超长块按语句块二分，每块带签名做上下文。
 */
function splitCode(text: string): Section[] {
  const lines = text.split('\n');
  const blocks: { lines: string[]; decl: string }[] = [];
  let buf: string[] = [];
  let currentDecl = '';
  let lastDecl = '';

  const flush = () => {
    const body = buf.join('\n').trim();
    if (body) blocks.push({ lines: body.split('\n'), decl: currentDecl || lastDecl });
    buf = [];
  };

  for (const line of lines) {
    const isDecl = CODE_DECL_RE.test(line);
    if (isDecl && buf.length > 0 && buf.join('\n').trim()) {
      flush();
    }
    if (isDecl) {
      currentDecl = line.trim().slice(0, 120);
      lastDecl = currentDecl;
    }
    buf.push(line);
    // 空行收束一个块（函数间分隔）
    if (!line.trim() && buf.filter(l => l.trim()).length > 0 && buf.length > 2) {
      flush();
    }
  }
  flush();

  // 合并碎片（短 helper 并入邻块），超长块拆分
  const sections: Section[] = [];
  for (const b of blocks) {
    const body = b.lines.join('\n');
    if (body.length > HARD_MAX && b.decl) {
      for (const part of splitLong(body, b.decl)) {
        sections.push({ body: part, context: b.decl });
      }
    } else {
      sections.push({ body, context: b.decl || undefined });
    }
  }
  return sections;
}

// ── JSON：按顶层 key 切，值整体保留 ──

function splitJson(text: string): Section[] {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return Object.entries(parsed).map(([k, v]) => ({
        body: `${k}: ${safeJson(v)}`,
        context: k,
      }));
    }
    if (Array.isArray(parsed)) {
      return parsed.map((v, i) => ({ body: safeJson(v), context: `[${i}]` }));
    }
    return [{ body: text }];
  } catch {
    return splitText(text); // 非法 JSON 当纯文本
  }
}

function safeJson(v: unknown): string {
  try {
    const s = JSON.stringify(v, null, 2);
    return s.length > HARD_MAX ? s.slice(0, HARD_MAX) + '…' : s;
  } catch {
    return String(v);
  }
}

// ── CSV：行组 + 表头重复 ──

function splitCsv(text: string): Section[] {
  const lines = text.split('\n').filter(l => l.trim());
  if (lines.length === 0) return [];
  const header = lines[0];
  const rows = lines.slice(1);
  const sections: Section[] = [];
  let buf: string[] = [];
  let size = header.length;

  const flush = () => {
    if (buf.length) sections.push({ body: [header, ...buf].join('\n'), context: header.slice(0, 80) });
    buf = [];
    size = header.length;
  };

  for (const row of rows) {
    buf.push(row);
    size += row.length + 1;
    if (size >= TARGET_MAX) flush();
  }
  flush();
  return sections;
}

// ── 纯文本：段落 → 句子 → 行 四级边界 ──

function splitText(text: string): Section[] {
  const paragraphs = text.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const sections: Section[] = [];
  for (const para of paragraphs) {
    if (para.length <= HARD_MAX) {
      sections.push({ body: para });
    } else {
      for (const part of splitLong(para)) sections.push({ body: part });
    }
  }
  return sections;
}

/** 超长文本按句子边界二分（绝不句子中间切） */
function splitLong(text: string, context?: string): string[] {
  const sentences = text.match(/[^。！？.!?;；\n]+[。！？.!?;；\n]*/g) ?? [text];
  const out: string[] = [];
  let buf = '';
  for (const s of sentences) {
    if (buf.length + s.length > TARGET_MAX && buf) {
      out.push(buf.trim());
      buf = context ? `${context}\n` : ''; // 重复签名/上下文做前缀
    }
    buf += s;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

// ── 打包：合并碎片到目标尺寸 ──

/** 上下文兼容判定：两侧都无上下文、或完全一致才允许合并（JSON key/函数签名不跨上下文合并） */
function ctxCompatible(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return true;
  return a === b;
}

function packSections(sections: Section[]): { body: string; context?: string }[] {
  const out: { body: string; context?: string }[] = [];
  let buf = '';
  let bufCtx: string | undefined;

  for (const s of sections) {
    const text = s.body.trim();
    if (!text) continue;

    // 碎片：并入当前缓冲（不单独成块）；但不跨上下文（JSON 小 key 保持独立语义）
    if (text.length < FRAG_MERGE && ctxCompatible(bufCtx, s.context)) {
      buf = buf ? `${buf}\n${text}` : text;
      bufCtx = bufCtx ?? s.context;
      continue;
    }

    // 当前缓冲 + 新块 在目标尺寸内 → 合并
    if (buf && buf.length + text.length <= TARGET_MAX && bufCtx === s.context) {
      buf = `${buf}\n${text}`;
      continue;
    }

    // 冲刷缓冲
    if (buf) {
      out.push({ body: buf, context: bufCtx });
      buf = '';
      bufCtx = undefined;
    }

    // 新块自身超硬上限 → 再拆
    if (text.length > HARD_MAX) {
      for (const part of splitLong(text, s.context)) out.push({ body: part, context: s.context });
    } else {
      buf = text;
      bufCtx = s.context;
    }
  }
  if (buf) out.push({ body: buf, context: bufCtx });

  // 尾块碎片回并：最后一块 <FRAG_MERGE 且上下文兼容 → 并入
  if (out.length >= 2) {
    const last = out[out.length - 1];
    const prev = out[out.length - 2];
    if (
      last.body.length < FRAG_MERGE &&
      prev.body.length + last.body.length <= HARD_MAX &&
      ctxCompatible(prev.context, last.context)
    ) {
      prev.body = `${prev.body}\n${last.body}`;
      out.pop();
    }
  }
  return out;
}
