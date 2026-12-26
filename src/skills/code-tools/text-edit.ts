// edit_file 的纯文本替换逻辑 —— 无 I/O，可独立测试。
// 语义：精确匹配；replace_all 缺省 false 时要求唯一匹配，0 处/多处都报错并给定位线索。

export type TextEditResult =
  | { ok: true; content: string; count: number; note?: string }
  | { ok: false; message: string };

/** 无重叠出现次数 */
function countOccurrences(content: string, needle: string): number {
  return content.split(needle).length - 1;
}

/** 匹配起始位置所在行号（1-based），最多列 maxList 个 */
function lineNumbersOf(content: string, needle: string, maxList = 10): number[] {
  const lines: number[] = [];
  let idx = content.indexOf(needle);
  while (idx !== -1 && lines.length < maxList) {
    lines.push(content.slice(0, idx).split('\n').length);
    idx = content.indexOf(needle, idx + needle.length);
  }
  return lines;
}

const toLf = (s: string) => s.replace(/\r\n/g, '\n');

/** 把换行符合到目标文件的风格（Windows 文件多为 CRLF，模型常按 \n 写 old_string） */
function matchFileEol(s: string, fileCrlf: boolean): string {
  return fileCrlf ? toLf(s).replace(/\n/g, '\r\n') : toLf(s);
}

export function applyTextEdit(
  content: string,
  oldString: string,
  newString: string,
  replaceAll = false,
): TextEditResult {
  if (!oldString) return { ok: false, message: 'old_string 不能为空' };
  if (oldString === newString) return { ok: false, message: 'old_string 与 new_string 相同，无需编辑' };

  const fileCrlf = content.includes('\r\n');
  let old = oldString;
  let neu = newString;
  let note: string | undefined;

  let count = countOccurrences(content, old);
  // 换行符归一后精确重试（确定性归一，不做模糊匹配）
  if (count === 0) {
    const altOld = matchFileEol(oldString, fileCrlf);
    if (altOld !== oldString) {
      const altCount = countOccurrences(content, altOld);
      if (altCount > 0) {
        old = altOld;
        neu = matchFileEol(newString, fileCrlf);
        count = altCount;
        note = fileCrlf ? '已按文件的 CRLF 换行符归一匹配' : '已按文件的 LF 换行符归一匹配';
      }
    }
  }

  if (count === 0) {
    const totalLines = content.split('\n').length;
    const firstLine = old.split('\n')[0];
    let hint = '';
    if (firstLine.trim()) {
      const hits = lineNumbersOf(content, firstLine);
      hint = hits.length > 0
        ? `old_string 首行 "${firstLine.trim().slice(0, 60)}" 出现在第 ${hits.join(', ')} 行，请核对空白/缩进是否完全一致`
        : `old_string 首行 "${firstLine.trim().slice(0, 60)}" 不在文件中`;
    }
    return {
      ok: false,
      message: `old_string 在文件中未找到（文件共 ${totalLines} 行）。${hint}。请从 read_file 的结果中复制精确文本后重试`,
    };
  }

  if (count > 1 && !replaceAll) {
    const lines = lineNumbersOf(content, old);
    return {
      ok: false,
      message: `old_string 匹配到 ${count} 处（第 ${lines.join(', ')}${count > lines.length ? ' ...' : ''} 行）。`
        + `请加上下文使其唯一，或传 replace_all: true 全量替换`,
    };
  }

  return { ok: true, content: content.split(old).join(neu), count, note };
}
