// parseToolArgs 边界用例 —— 工具参数被截断/畸形时必须返回错误，不能静默降级成空对象。
// 运行: npx tsx test/tool-args.test.ts

import { parseToolArgs } from '../src/utils/content';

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

// 1. 正常对象参数
const ok1 = parseToolArgs('{"file_path":"a.txt","content":"hello"}');
check('正常 JSON 对象 → ok + args', ok1.ok && ok1.ok === true && (ok1 as { args: unknown }).args, { file_path: 'a.txt', content: 'hello' });

// 2. 空串 = 零参调用，不报错
const ok2 = parseToolArgs('');
check('空串 → ok + 空对象', ok2.ok && (ok2 as { args: unknown }).args, {});

// 3. undefined → 空对象
const ok3 = parseToolArgs(undefined);
check('undefined → ok + 空对象', ok3.ok && (ok3 as { args: unknown }).args, {});

// 4. 截断的 JSON（write_file 典型故障）→ 必须报错，绝不返回 {}
const bad1 = parseToolArgs('{"file_path":"a.txt","content":"very long code');
check('截断 JSON → ok:false', bad1.ok, false);
check('截断 JSON → 错误含"截断"', bad1.ok === false && /截断/.test(bad1.error), true);

// 5. 畸形 JSON → 报错
check('畸形 JSON → ok:false', parseToolArgs('{"a":').ok, false);

// 6. 顶层不是对象 → 报错
check('数组 → ok:false', parseToolArgs('[1,2]').ok, false);
check('字符串 → ok:false', parseToolArgs('"hello"').ok, false);

// 7. 空白串同空串
check('空白串 → ok + 空对象', parseToolArgs('   ').ok && (parseToolArgs('   ') as { args: unknown }).args, {});

if (failures > 0) {
  console.log(`\n${failures} 个用例失败`);
  process.exit(1);
}
console.log('\n全部通过');
