// 项目工作空间的最小文件 I/O 辅助层（绝对路径优先）。
// 优先走 Tauri 后端 write_file / read_file（自动建父目录、绝对路径处理可靠），
// 失败时回退到 @tauri-apps/plugin-fs。非 Tauri（Web）环境下会抛错，由调用方捕获。

/** 读取文本文件内容。 */
export async function readTextFile(path: string): Promise<string> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<string>('read_file', { path });
  } catch {
    const fs = await import('@tauri-apps/plugin-fs');
    return await fs.readTextFile(path);
  }
}

/** 写入文本文件（自动创建父目录）。 */
export async function writeTextFile(path: string, content: string): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('write_file', { path, content });
    return;
  } catch {
    const fs = await import('@tauri-apps/plugin-fs');
    await fs.writeTextFile(path, content);
  }
}

/** 删除文件（尽力而为，文件不存在不报错）。 */
export async function removeFile(path: string): Promise<void> {
  try {
    const fs = await import('@tauri-apps/plugin-fs');
    await fs.remove(path);
  } catch { /* 文件不存在或删除失败不致命 */ }
}

/** 确保目录存在（尽力而为，失败不致命——write_file 会自动建父目录）。 */
export async function ensureDir(path: string): Promise<void> {
  try {
    const fs = await import('@tauri-apps/plugin-fs');
    await fs.mkdir(path, { recursive: true });
  } catch { /* 忽略：写入文件时会兜底建目录 */ }
}

/** 判断路径是否存在。 */
export async function pathExists(path: string): Promise<boolean> {
  try {
    const fs = await import('@tauri-apps/plugin-fs');
    return await fs.exists(path);
  } catch {
    try {
      await readTextFile(path);
      return true;
    } catch {
      return false;
    }
  }
}

/** 列出目录内的文件名（不含隐藏文件，已按名称排序）。目录不存在时返回空数组。 */
export async function listDir(path: string): Promise<string[]> {
  try {
    const { readDir } = await import('@tauri-apps/plugin-fs');
    const entries = await readDir(path);
    return entries
      .filter((e) => e.name && !e.name.startsWith('.'))
      .map((e) => e.name as string)
      .sort();
  } catch {
    return [];
  }
}
