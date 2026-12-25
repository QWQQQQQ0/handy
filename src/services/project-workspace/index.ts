// 项目工作空间服务（文件级）——「项目 = 真实文件夹 + 结构化文件」的落地层。
// 与页面/DB 解耦：只负责读写 workspace/projects/<name>/ 下的 project.md / tools.json / sessions/。
// 不 import apps.tsx 或任何页面组件，不触碰正在运行的业务。

import { getWorkspaceDir } from '@/skills/code-tools/shell-utils';
import {
  parseProjectMd,
  generateProjectMd,
  parseSessionMd,
  generateSessionMd,
} from './frontmatter';
import type { ProjectManifest, SessionManifest } from './frontmatter';
import { readTextFile, writeTextFile, ensureDir, pathExists, listDir, safeSessionFileName } from './fs';
import { getDefaultPrompt, getOverrideSync } from '@/services/system-prompt-overrides';

export * from './frontmatter';

const PROJECT_MD = 'project.md';
const TOOLS_JSON = 'tools.json';
const SESSIONS_DIR = 'sessions';

/** 新建 workspace 项目时默认会话标题。 */
export const DEFAULT_SESSION_TITLE = '默认会话';

/** 将项目名规整为合法的目录名。 */
function sanitizeName(name: string): string {
  return name.trim().replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, '-') || 'project';
}

export interface WorkspaceProjectFilePaths {
  projectDir: string;
  projectMdPath: string;
  toolsJsonPath: string;
  sessionsDir: string;
}

export function workspacePaths(projectDir: string): WorkspaceProjectFilePaths {
  const base = projectDir.replace(/[\\/]+$/, '');
  return {
    projectDir: base,
    projectMdPath: `${base}/${PROJECT_MD}`,
    toolsJsonPath: `${base}/${TOOLS_JSON}`,
    sessionsDir: `${base}/${SESSIONS_DIR}`,
  };
}

/** 解析项目根目录：优先 override，否则默认 workspace/projects/<name>。 */
export async function resolveProjectDir(name: string, override?: string): Promise<string> {
  if (override && override.trim()) return override.trim().replace(/[\\/]+$/, '');
  const ws = await getWorkspaceDir();
  return `${ws.replace(/[\\/]+$/, '')}/projects/${sanitizeName(name)}`;
}

/**
 * 默认项目 prompt（project.md 初始正文）。
 * 模板正文在 system-prompts.json 的 `projectDefaultPrompt`（占位符 {name} / {goal}，
 * `{{#goal}}…{{/goal}}` 包起来的行仅在 goal 非空时保留）——静态提示正文不许硬编码在代码里。
 * 走覆盖层，system_prompt_override 改了模板对新建项目立即生效。
 */
function defaultProjectPrompt(name: string, goal: string): string {
  const tpl = getOverrideSync('projectDefaultPrompt') ?? getDefaultPrompt('projectDefaultPrompt');
  return tpl
    .split('\n')
    .map((line) => {
      const m = line.match(/^\{\{#goal\}\}(.*)\{\{\/goal\}\}$/);
      if (m) return goal ? m[1].replaceAll('{goal}', goal) : null;
      return line.replaceAll('{name}', name).replaceAll('{goal}', goal);
    })
    .filter((l): l is string => l !== null)
    .join('\n');
}

/** 创建 workspace 项目：建目录 + 写 project.md / tools.json / 会话文件。 */
export async function createWorkspaceProject(opts: {
  name: string;
  goal?: string;
  kind?: string;
  tools?: string[];
  projectDir?: string;
  /** 自定义 project.md 正文（访谈式向导产出）；缺省用默认 prompt。 */
  promptBody?: string;
  /** 自定义会话划分；缺省生成单个默认会话。 */
  sessions?: Array<{ title: string; goal?: string }>;
}): Promise<WorkspaceProjectFilePaths & { sessions: Array<{ fileName: string; title: string }> }> {
  const projectDir = await resolveProjectDir(opts.name, opts.projectDir);
  const paths = workspacePaths(projectDir);
  await ensureDir(paths.sessionsDir);

  const manifest: ProjectManifest = {
    kind: opts.kind || 'generic',
    goal: opts.goal || '',
    tools: opts.tools || [],
    status: 'active',
    body: opts.promptBody ?? defaultProjectPrompt(opts.name, opts.goal || ''),
  };

  await writeTextFile(paths.projectMdPath, generateProjectMd(manifest));
  await writeTextFile(paths.toolsJsonPath, JSON.stringify(manifest.tools, null, 2) + '\n');

  // 会话划分：自定义 sessions 或默认单个会话
  const sessionList = opts.sessions && opts.sessions.length > 0
    ? opts.sessions
    : [{ title: DEFAULT_SESSION_TITLE, goal: opts.goal || '' }];
  const created: Array<{ fileName: string; title: string }> = [];
  for (let i = 0; i < sessionList.length; i++) {
    const fileName = `session-${String(i).padStart(3, '0')}.md`;
    await writeTextFile(
      `${paths.sessionsDir}/${fileName}`,
      generateSessionMd({ title: sessionList[i].title, goal: sessionList[i].goal ?? '', body: '' }),
    );
    created.push({ fileName, title: sessionList[i].title });
  }

  return { ...paths, sessions: created };
}

/**
 * 为已存在的文件夹补建 workspace 脚手架（「导入现有文件夹为项目」用）：
 * 缺什么补什么——已有的 project.md / tools.json / sessions/ 一律不动，绝不覆盖用户文件。
 * 返回补建后的路径清单 + 会话文件列表（可能为空，由 ensureProjectSessions 懒同步）。
 */
export async function ensureWorkspaceScaffold(
  projectDir: string,
  name: string,
  goal?: string,
): Promise<WorkspaceProjectFilePaths & { sessions: Array<{ fileName: string; title: string }> }> {
  const paths = workspacePaths(projectDir);
  await ensureDir(paths.sessionsDir);

  if (!(await pathExists(paths.projectMdPath))) {
    await writeTextFile(
      paths.projectMdPath,
      generateProjectMd({
        kind: 'generic',
        goal: goal || '',
        tools: [],
        status: 'active',
        body: defaultProjectPrompt(name, goal || ''),
      }),
    );
  }
  if (!(await pathExists(paths.toolsJsonPath))) {
    // 空数组 = 不设白名单（全量工具可用）
    await writeTextFile(paths.toolsJsonPath, JSON.stringify([], null, 2) + '\n');
  }

  const sessionFiles = (await listDir(paths.sessionsDir)).filter((f) => f.endsWith('.md'));
  const sessions: Array<{ fileName: string; title: string }> = [];
  if (sessionFiles.length === 0) {
    const fileName = 'session-000.md';
    const title = DEFAULT_SESSION_TITLE;
    await writeTextFile(
      `${paths.sessionsDir}/${fileName}`,
      generateSessionMd({ title, goal: goal || '', body: '' }),
    );
    sessions.push({ fileName, title });
  } else {
    for (const f of sessionFiles) {
      let title = f.replace(/\.md$/, '');
      try {
        title = parseSessionMd(await readTextFile(`${paths.sessionsDir}/${f}`)).title || title;
      } catch { /* 读不了就用文件名当标题 */ }
      sessions.push({ fileName: f, title });
    }
  }

  return { ...paths, sessions };
}

export interface WorkspaceContext {
  projectDir: string;
  /** project.md 正文（注入 system prompt 用） */
  promptBody: string;
  /** 工具白名单 */
  tools: string[];
  /** 会话清单 */
  sessions: SessionManifest[];
}

/** 读取 workspace 项目上下文：project.md 正文 + 工具白名单 + 会话列表。 */
export async function loadWorkspaceContext(projectDir: string): Promise<WorkspaceContext> {
  const paths = workspacePaths(projectDir);

  let promptBody = '';
  let tools: string[] = [];
  const sessions: SessionManifest[] = [];

  try {
    promptBody = parseProjectMd(await readTextFile(paths.projectMdPath)).body;
  } catch { /* 无 project.md 时 promptBody 为空 */ }

  try {
    const parsed = JSON.parse(await readTextFile(paths.toolsJsonPath));
    if (Array.isArray(parsed)) tools = parsed.filter((t): t is string => typeof t === 'string');
  } catch {
    // 退回 project.md frontmatter 里的 tools
    try {
      tools = parseProjectMd(await readTextFile(paths.projectMdPath)).tools;
    } catch { /* ignore */ }
  }

  try {
    const { readDir } = await import('@tauri-apps/plugin-fs');
    const entries = await readDir(paths.sessionsDir);
    for (const e of entries) {
      if (!e.name || !e.name.endsWith('.md')) continue;
      try {
        sessions.push(parseSessionMd(await readTextFile(`${paths.sessionsDir}/${e.name}`)));
      } catch { /* 跳过无法读取的会话文件 */ }
    }
  } catch { /* 无 sessions 目录 */ }

  return { projectDir, promptBody, tools, sessions };
}

/** 写会话 prompt 文件（按 fileName，如 session-001.md）。 */
export async function writeSessionPrompt(
  projectDir: string,
  fileName: string,
  manifest: SessionManifest,
): Promise<void> {
  const paths = workspacePaths(projectDir);
  const safe = safeSessionFileName(fileName);
  await writeTextFile(`${paths.projectDir}/${SESSIONS_DIR}/${safe}`, generateSessionMd(manifest));
}

/** 写项目工具白名单：tools.json 是唯一权威源（project.md frontmatter 不再同步写 tools）。 */
export async function writeProjectTools(projectDir: string, tools: string[]): Promise<void> {
  const paths = workspacePaths(projectDir);
  await writeTextFile(paths.toolsJsonPath, JSON.stringify(tools, null, 2) + '\n');
}
