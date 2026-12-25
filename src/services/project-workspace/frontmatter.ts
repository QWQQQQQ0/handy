// project.md / session-xxx.md 的 YAML frontmatter 解析与生成。
// 与 SKILL.md 复用同一个 js-yaml 解析器，但字段 schema 不同（更宽松，允许无 frontmatter）。

import { load as parseYaml, dump as dumpYaml } from 'js-yaml';

// ---------------------------------------------------------------------------
// project.md
// ---------------------------------------------------------------------------

export interface ProjectManifest {
  /** 项目类型（自由文本：写作/研究/自动化/软件/知识整理…） */
  kind: string;
  /** 目标摘要（一句话） */
  goal: string;
  /** 工具白名单（只读兜底：权威源是 tools.json，生成时不再写入 frontmatter） */
  tools: string[];
  /** 状态：active / archived */
  status: string;
  /** 正文 = 自然语言 system prompt */
  body: string;
}

/**
 * 解析 project.md。宽容策略：无 frontmatter 时整个文件即正文；
 * frontmatter 存在但解析失败时回退默认值，绝不抛错。
 */
export function parseProjectMd(md: string): ProjectManifest {
  const fmMatch = /^---\s*\n([\s\S]*?)\n---\s*\n?/.exec(md);
  let body = md;
  let fm: Record<string, unknown> = {};
  if (fmMatch) {
    try {
      fm = (parseYaml(fmMatch[1]) as Record<string, unknown>) ?? {};
    } catch { fm = {}; }
    body = md.substring(fmMatch[0].length).trim();
  }
  return {
    kind: typeof fm.kind === 'string' ? fm.kind : 'generic',
    goal: typeof fm.goal === 'string' ? fm.goal : '',
    tools: Array.isArray(fm.tools) ? fm.tools.filter((t): t is string => typeof t === 'string') : [],
    status: typeof fm.status === 'string' ? fm.status : 'active',
    body,
  };
}

/**
 * 生成 project.md（YAML frontmatter + 正文）。js-yaml 会正确转义冒号等特殊字符。
 * 注意：不写 tools —— 工具白名单的权威源是 tools.json（见 writeProjectTools），
 * frontmatter 的 tools 仅在 tools.json 缺失时作只读兜底（parseProjectMd 仍解析）。
 */
export function generateProjectMd(m: ProjectManifest): string {
  const fm = dumpYaml(
    { kind: m.kind, goal: m.goal, status: m.status },
    { lineWidth: -1 },
  );
  return `---\n${fm}---\n\n${m.body}`.replace(/\n{3,}/g, '\n\n');
}

// ---------------------------------------------------------------------------
// session-xxx.md
// ---------------------------------------------------------------------------

export interface SessionManifest {
  /** 会话标题（阶段名） */
  title: string;
  /** 本阶段目标 */
  goal: string;
  /** 正文 = 会话级 system prompt（可编辑） */
  body: string;
}

export function parseSessionMd(md: string): SessionManifest {
  const fmMatch = /^---\s*\n([\s\S]*?)\n---\s*\n?/.exec(md);
  let body = md;
  let fm: Record<string, unknown> = {};
  if (fmMatch) {
    try {
      fm = (parseYaml(fmMatch[1]) as Record<string, unknown>) ?? {};
    } catch { fm = {}; }
    body = md.substring(fmMatch[0].length).trim();
  }
  return {
    title: typeof fm.title === 'string' ? fm.title : '未命名会话',
    goal: typeof fm.goal === 'string' ? fm.goal : '',
    body,
  };
}

export function generateSessionMd(m: SessionManifest): string {
  const fm = dumpYaml({ title: m.title, goal: m.goal }, { lineWidth: -1 });
  return `---\n${fm}---\n\n${m.body}`.replace(/\n{3,}/g, '\n\n');
}
