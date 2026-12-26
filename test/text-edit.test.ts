// applyTextEdit 边界用例 —— edit_file 的替换语义。
// 运行: npx tsx test/text-edit.test.ts
//
// 覆盖：唯一替换、0 处/多处报错、replace_all 全量、换行符归一、
//       空 old_string、新旧相同、错误信息带定位线索。

import { applyTextEdit } from '../src/skills/code-tools/text-edit';

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`  ✗ ${name}\n      实际: ${JSON.stringify(actual)}\n      期望: ${JSON.stringify(expected)}`);
  } else {
    console.log(`  ✓ ${name}`);
  }
}

const base = 'line1\nline2\nline3\nline2 again\n';

// 1. 唯一匹配 → 替换成功
const r1 = applyTextEdit('a\nb\nc\n', 'b', 'B');
check('唯一匹配替换', r1.ok && (r1 as { content: string }).content, 'a\nB\nc\n');

// 2. 0 处匹配 → 报错 + 未找到
check('0 处匹配 → ok:false', applyTextEdit(base, 'nope', 'x').ok, false);
const r2 = applyTextEdit(base, 'nope', 'x');
check('0 处匹配 → 含"未找到"', r2.ok === false && /未找到/.test(r2.message), true);

// 3. 多处匹配（不带 replace_all）→ 报错 + 行号线索
const r3 = applyTextEdit(base, 'line2', 'X');
check('多处匹配 → ok:false', r3.ok, false);
check('多处匹配 → 含"2 处"', r3.ok === false && /2 处/.test(r3.message), true);
check('多处匹配 → 含行号 2/4', r3.ok === false && /2, 4/.test(r3.message), true);

// 4. replace_all → 全量替换
const r4 = applyTextEdit(base, 'line2', 'X', true);
check('replace_all 全量', r4.ok && (r4 as { content: string }).content, 'line1\nX\nline3\nX again\n');
check('replace_all 计数', r4.ok && (r4 as { count: number }).count, 2);

// 5. 换行符归一：LF old_string 匹配 CRLF 文件
const crlfFile = 'a\r\nb\r\nc\r\n';
const r5 = applyTextEdit(crlfFile, 'a\nb', 'a\nB');
check('CRLF 文件 + LF old_string → 归一匹配', r5.ok && (r5 as { content: string }).content, 'a\r\nB\r\nc\r\n');
check('归一后 new_string 也转 CRLF', r5.ok && (r5 as { content: string }).content.includes('B\r\n'), true);
check('归一有 note', r5.ok && typeof (r5 as { note?: string }).note === 'string', true);

// 6. 空 old_string → 报错
check('空 old_string → ok:false', applyTextEdit('abc', '', 'x').ok, false);

// 7. 新旧相同 → 报错
check('old==new → ok:false', applyTextEdit('abc', 'b', 'b').ok, false);

// 8. 定位线索：首行存在但整体不匹配（缩进不对）→ 提示行号
const r8 = applyTextEdit('def foo():\n    return 1\n', 'def foo():\n  return 1', 'X');
check('缩进不一致 → ok:false', r8.ok, false);
check('缩进不一致 → 提示第 1 行', r8.ok === false && /第 1 行/.test(r8.message), true);

// 9. replace_all 但 0 处匹配 → 仍报错（不能假装成功）
check('replace_all 0 处 → ok:false', applyTextEdit(base, 'zzz', 'x', true).ok, false);

if (failures > 0) {
  console.log(`\n${failures} 个用例失败`);
  process.exit(1);
}
console.log('\n全部通过');
