// Handlers for write_file / edit_file / read_file tools.

import type { SkillResult } from '@/types/skill';
import { SkillOk, SkillFail } from '../skill';
import { tryWriteFile, tryReadFile } from './helpers';
import { applyTextEdit } from './text-edit';

/** 文件使用信号 → 知识库热度回写（异步非致命） */
function touchKb(filePath: string): void {
  import('@/services/knowledge-base')
    .then(({ getKnowledgeBase }) => getKnowledgeBase().touchFile(filePath))
    .catch(() => { /* 非致命 */ });
}

export async function handleWriteFile(params: Record<string, unknown>): Promise<SkillResult> {
  const filePath = params['file_path'] as string;
  const content = params['content'] as string;
  const mode = params['mode'] === 'append' ? 'append' : 'overwrite';

  if (!filePath) return SkillFail('file_path is required');
  if (content === undefined) return SkillFail('content is required');

  const result = await tryWriteFile(filePath, content, mode);
  if (result.ok) touchKb(result.path ?? filePath);

  if (result.method === 'memory-cache') {
    return SkillOk(`File written to memory cache: ${filePath}`, {
      file_path: filePath,
      method: result.method,
      note: 'Tauri file-system plugin is not available. Content is cached in memory only.',
    });
  }

  return SkillOk(`File ${mode === 'append' ? 'appended' : 'written'} successfully: ${filePath} (via ${result.method})`, {
    file_path: filePath,
    method: result.method,
    mode,
  });
}

export async function handleEditFile(params: Record<string, unknown>): Promise<SkillResult> {
  const filePath = params['file_path'] as string;
  const oldString = params['old_string'] as string;
  const newString = params['new_string'] as string;
  const replaceAll = params['replace_all'] === true;

  if (!filePath) return SkillFail('file_path is required');
  if (oldString === undefined || oldString === null) return SkillFail('old_string is required');
  if (newString === undefined || newString === null) return SkillFail('new_string is required');

  const read = await tryReadFile(filePath);
  if (!read.ok) return SkillFail(read.error || `File not found: ${filePath}`, { file_path: filePath });

  const edit = applyTextEdit(read.content, oldString, newString, replaceAll);
  if (!edit.ok) return SkillFail(edit.message, { file_path: filePath });

  const result = await tryWriteFile(filePath, edit.content);
  if (result.ok) touchKb(result.path ?? filePath);

  const summary = `File edited successfully: ${filePath} (${edit.count} replacement${edit.count > 1 ? 's' : ''}${edit.note ? `, ${edit.note}` : ''})`;
  if (result.method === 'memory-cache') {
    return SkillOk(summary, {
      file_path: filePath,
      replacements: edit.count,
      method: result.method,
      note: 'Tauri file-system plugin is not available. Content is cached in memory only.',
    });
  }
  return SkillOk(summary, {
    file_path: filePath,
    replacements: edit.count,
    method: result.method,
  });
}

export async function handleReadFile(params: Record<string, unknown>): Promise<SkillResult> {
  const filePath = params['file_path'] as string;
  if (!filePath) return SkillFail('file_path is required');

  const offset = (params['offset'] as number) ?? 0;
  const limit = (params['limit'] as number) ?? 2000;

  const result = await tryReadFile(filePath);
  if (!result.ok) {
    return SkillFail(result.error || `File not found: ${filePath}`, { file_path: filePath });
  }
  touchKb(filePath);

  const lines = result.content.split('\n');
  const totalLines = lines.length;
  const sliced = lines.slice(offset, offset + limit);

  return SkillOk(`File read: ${filePath} (lines ${offset}-${offset + sliced.length} of ${totalLines})`, {
    file_path: filePath,
    content: sliced.join('\n'),
    total_line_count: totalLines,
    offset,
    limit,
    method: result.method,
  });
}
