// 项目会话索引（project_sessions 表）的 CRUD + 与 sessions/ 目录的同步。
// project_sessions 是 sessions/*.md 文件的 DB 索引：id 作为 conversation_id 关联 messages。
// generated/imported 项目不建会话记录，聊天直接用 projectId 作为 conversation_id（保持现状）。

import { getDB } from '@/db';
import type { ProjectSessionRow } from '@/db';
import { readTextFile, writeTextFile, listDir, removeFile, safeSessionFileName } from './fs';
import { parseSessionMd, generateSessionMd } from './frontmatter';

export interface ProjectSession {
  id: string;
  projectId: string;
  title: string;
  promptPath: string;
  status: string;
  sortOrder: number;
}

function rowToSession(r: ProjectSessionRow): ProjectSession {
  return {
    id: r.id,
    projectId: r.project_id,
    title: r.title,
    promptPath: r.prompt_path,
    status: r.status,
    sortOrder: r.sort_order,
  };
}

export async function listProjectSessions(projectId: string): Promise<ProjectSession[]> {
  const db = await getDB();
  const rows = await db.query<ProjectSessionRow>(
    'SELECT * FROM project_sessions WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC',
    [projectId],
  );
  return rows.map(rowToSession);
}

export async function createProjectSession(input: {
  projectId: string;
  title: string;
  promptPath?: string;
  sortOrder?: number;
}): Promise<ProjectSession> {
  const db = await getDB();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const promptPath = input.promptPath ?? '';
  const sortOrder = input.sortOrder ?? 0;
  await db.execute(
    'INSERT INTO project_sessions (id, project_id, title, prompt_path, status, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [id, input.projectId, input.title, promptPath, 'active', sortOrder, now, now],
  );
  return { id, projectId: input.projectId, title: input.title, promptPath, status: 'active', sortOrder };
}

export async function renameProjectSession(id: string, title: string): Promise<void> {
  const db = await getDB();
  await db.execute('UPDATE project_sessions SET title = ?, updated_at = ? WHERE id = ?', [
    title,
    new Date().toISOString(),
    id,
  ]);
}

export async function deleteProjectSession(id: string): Promise<void> {
  const db = await getDB();
  await db.execute('DELETE FROM project_sessions WHERE id = ?', [id]);
}

/** 更新会话状态（active / archived）——归档/恢复用。 */
export async function setProjectSessionStatus(id: string, status: 'active' | 'archived'): Promise<void> {
  const db = await getDB();
  await db.execute('UPDATE project_sessions SET status = ?, updated_at = ? WHERE id = ?', [
    status,
    new Date().toISOString(),
    id,
  ]);
}

/** 删除会话 prompt 文件（sessions/ 目录下）。文件不存在不报错；非法路径名直接拒绝（不删任何东西）。 */
export async function deleteSessionFile(projectDir: string, promptPath: string): Promise<void> {
  const safePath = safeSessionFileName(promptPath);
  await removeFile(`${projectDir.replace(/[\\/]+$/, '')}/sessions/${safePath}`);
}

/**
 * 深度删除会话：删 project_sessions 记录 + messages（conversation_id = sessionId，防孤儿）+ session-xxx.md 文件。
 * projectDir / promptPath 缺省时跳过文件删除（尽力而为）。
 */
export async function deleteProjectSessionDeep(input: {
  sessionId: string;
  projectDir?: string;
  promptPath?: string;
}): Promise<void> {
  const db = await getDB();
  await db.execute('DELETE FROM messages WHERE conversation_id = ?', [input.sessionId]);
  await db.execute('DELETE FROM project_sessions WHERE id = ?', [input.sessionId]);
  // 上下文归档一并清（context_archives 无外键级联，不清就成孤儿）
  const { deleteConversationArchives } = await import('@/services/context-compaction');
  await deleteConversationArchives(input.sessionId);
  if (input.projectDir && input.promptPath) {
    try {
      await deleteSessionFile(input.projectDir, input.promptPath);
    } catch { /* 文件删除失败不阻塞 DB 清理 */ }
  }
}

/**
 * 删除某项目的所有会话记录 + 各会话的 messages（删除项目时清理，防孤儿消息）。
 * 只清理 workspace 会话自己的 conversation_id；generated/imported 项目无会话记录，不受影响。
 */
export async function deleteProjectSessions(projectId: string): Promise<void> {
  const db = await getDB();
  const rows = await db.query<{ id: string }>('SELECT id FROM project_sessions WHERE project_id = ?', [projectId]);
  for (const r of rows) {
    await db.execute('DELETE FROM messages WHERE conversation_id = ?', [r.id]);
  }
  await db.execute('DELETE FROM project_sessions WHERE project_id = ?', [projectId]);
}

/**
 * 确保项目至少有一个会话记录：表有记录直接返回；否则扫描 sessions/ 目录幂等补建。
 * 返回该项目的会话列表（可能为空，调用方兜底用 projectId 作为默认会话）。
 */
export async function ensureProjectSessions(
  projectId: string,
  projectDir?: string,
): Promise<ProjectSession[]> {
  const existing = await listProjectSessions(projectId);
  if (existing.length > 0 || !projectDir) return existing;

  const sessionsDir = `${projectDir.replace(/[\\/]+$/, '')}/sessions`;
  const files = (await listDir(sessionsDir)).filter((f) => f.endsWith('.md'));
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    let title = `会话 ${i + 1}`;
    try {
      title = parseSessionMd(await readTextFile(`${sessionsDir}/${file}`)).title || title;
    } catch { /* 无法读取时用默认标题 */ }
    await createProjectSession({ projectId, title, promptPath: `sessions/${file}`, sortOrder: i });
  }
  return listProjectSessions(projectId);
}

/**
 * 在 sessions/ 目录新建一个会话文件（文件名按现有 session-NNN.md 最大序号 +1）。
 * 只写文件、不建表记录，返回文件名与标题。
 */
export async function createSessionFile(
  projectDir: string,
  title: string,
  goal?: string,
): Promise<{ fileName: string; title: string }> {
  const sessionsDir = `${projectDir.replace(/[\\/]+$/, '')}/sessions`;
  const files = (await listDir(sessionsDir)).filter((f) => /^session-\d+\.md$/.test(f));
  let max = -1;
  for (const f of files) {
    const m = /^session-(\d+)\.md$/.exec(f);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  const fileName = `session-${String(max + 1).padStart(3, '0')}.md`;
  await writeTextFile(`${sessionsDir}/${fileName}`, generateSessionMd({ title, goal: goal ?? '', body: '' }));
  return { fileName, title };
}

/** 更新 session 文件的 frontmatter title（会话改名联动写文件）。 */
export async function renameSessionFile(
  projectDir: string,
  promptPath: string,
  newTitle: string,
): Promise<void> {
  const safePath = safeSessionFileName(promptPath);
  const filePath = `${projectDir.replace(/[\\/]+$/, '')}/sessions/${safePath}`;
  const manifest = parseSessionMd(await readTextFile(filePath));
  manifest.title = newTitle;
  await writeTextFile(filePath, generateSessionMd(manifest));
}
