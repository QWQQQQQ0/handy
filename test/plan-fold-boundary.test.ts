// planFoldBoundary 边界用例 —— 折叠边界绝不能切开 tool_use/tool_result 配对。
// 运行: npx tsx test/plan-fold-boundary.test.ts
//
// 覆盖：跨界配对两个方向、并行工具调用、request_agent 非相邻配对、
//       boundary 落在 0、不变量拒绝、正常不跨界的基线。

import { planFoldBoundary, buildPairGroups } from '../src/services/context-compaction';
import type { ChatMessage } from '../src/types/message';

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

function user(content: string, ts = 0): ChatMessage {
  return { id: `u${ts}`, conversationId: 'c', role: 'user', content, timestamp: `t${ts}`, status: 'done' };
}
function assistant(id: string, ts: number, toolCallIds: string[] = []): ChatMessage {
  return {
    id, conversationId: 'c', role: 'assistant', content: `a-${id}`, timestamp: `t${ts}`, status: 'done',
    toolCalls: toolCallIds.map((tcId) => ({ id: tcId, function: { name: `fn_${tcId}`, arguments: '{}' } })),
  };
}
function tool(id: string, toolCallId: string, ts: number): ChatMessage {
  return { id, conversationId: 'c', role: 'tool', content: `r-${id}`, toolCallId, timestamp: `t${ts}`, status: 'done' };
}

/** 校验边界两侧配对完整性（与实现里的不变量同语义，独立实现便于交叉验证） */
function assertNoSplit(name: string, msgs: ChatMessage[], boundary: number) {
  if (boundary <= 0) return;
  const ownerById = new Map<string, number>();
  msgs.forEach((m, i) => {
    if (m.role === 'assistant') (m.toolCalls || []).forEach((tc) => ownerById.set(tc.id, i));
  });
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role !== 'tool' || !m.toolCallId) continue;
    const owner = ownerById.get(m.toolCallId);
    if (owner === undefined) continue;
    const inFoldOwner = owner < boundary;
    const inFoldResult = i < boundary;
    if (inFoldOwner !== inFoldResult) {
      failures++;
      console.log(`  ✗ ${name} —— 切开了配对: assistant@${owner} tool@${i} boundary=${boundary}`);
    }
  }
}

console.log('\n[1] 基线：无跨界，边界就是 n - keepRecent');
{
  // 10 条纯文本
  const msgs = Array.from({ length: 10 }, (_, i) => user(`m${i}`, i));
  check('10 条 keep=4 → boundary 6', planFoldBoundary(msgs, 4), 6);
}

console.log('\n[2] 跨界配对：assistant 在折叠区、tool 结果在保留区 → 吸到 assistant');
{
  // idx: 0..4 user, 5 assistant(tc1), 6 tool(tc1), 7..9 user  → n=10, keep=4 → target=6
  // 组 [5,6]，target=6 时 5 < 6 <= 6 切开 → 吸到 5
  const msgs = [
    user('a', 0), user('b', 1), user('c', 2), user('d', 3), user('e', 4),
    assistant('A1', 5, ['tc1']),
    tool('T1', 'tc1', 6),
    user('f', 7), user('g', 8), user('h', 9),
  ];
  const b = planFoldBoundary(msgs, 4);
  check('boundary 吸到 5（整组留在保留区）', b, 5);
  assertNoSplit('case2', msgs, b);
}

console.log('\n[3] 跨界配对：并行工具调用横跨边界');
{
  // idx 0..3 user, 4 assistant(tc1,tc2,tc3), 5 tool(tc1), 6 tool(tc2), 7 tool(tc3), 8..11 user
  // n=12, keep=4 → target=8；组 [4,7]，4 < 8 <= 7 为假 → 不跨界，boundary=8
  const msgs = [
    user('a', 0), user('b', 1), user('c', 2), user('d', 3),
    assistant('A1', 4, ['tc1', 'tc2', 'tc3']),
    tool('T1', 'tc1', 5), tool('T2', 'tc2', 6), tool('T3', 'tc3', 7),
    user('e', 8), user('f', 9), user('g', 10), user('h', 11),
  ];
  check('组未跨界 → 保持 target 8', planFoldBoundary(msgs, 4), 8);

  // 把 target 卡进组中间：n=12, keep=5 → target=7；组 [4,7]：4 < 7 <= 7 切开 → 吸到 4
  const b2 = planFoldBoundary(msgs, 5);
  check('target 卡进组中间 → 吸到 4', b2, 4);
  assertNoSplit('case3', msgs, b2);
}

console.log('\n[4] request_agent 非相邻配对（中间插内部 assistant）');
{
  // idx 0..2 user, 3 assistant(tc1), 4 assistant(内部,无toolCalls), 5 tool(tc1), 6..9 user
  // n=10, keep=4 → target=6；组 [3,5]：3 < 6 <= 5 为假 → 不跨界
  const msgs = [
    user('a', 0), user('b', 1), user('c', 2),
    assistant('CALL', 3, ['tc1']),
    { ...assistant('FOLDED', 4), _agentInternal: true, content: '内部折叠摘要' },
    tool('RES', 'tc1', 5),
    user('d', 6), user('e', 7), user('f', 8), user('g', 9),
  ];
  check('组未跨界 → target 6', planFoldBoundary(msgs, 4), 6);

  // keep=5 → target=5；组 [3,5]：3 < 5 <= 5 切开 → 必须吸到 3（不能留在 5 切开）
  const b2 = planFoldBoundary(msgs, 5);
  check('target 落在非相邻组中间 → 吸到 3', b2, 3);
  assertNoSplit('case4', msgs, b2);
}

console.log('\n[5] 太短 → 无可折');
{
  const msgs = [user('a', 0), user('b', 1), user('c', 2)];
  check('3 条 keep=20 → 0（无可折）', planFoldBoundary(msgs, 20), 0);
  check('空数组 → 0', planFoldBoundary([], 20), 0);
}

console.log('\n[6] 绝不折掉最近 MIN_KEEP_RECENT(4) 条');
{
  // 6 条，keep=20 会被钳到 6 → target=0
  const msgs = Array.from({ length: 6 }, (_, i) => user(`m${i}`, i));
  check('6 条 keep=20 → 0', planFoldBoundary(msgs, 20), 0);
  // 12 条 keep=4 → target=8
  const msgs2 = Array.from({ length: 12 }, (_, i) => user(`m${i}`, i));
  check('12 条 keep=4 → 8', planFoldBoundary(msgs2, 4), 8);
  // 12 条 keep=2（被钳到 4）→ target=8
  check('12 条 keep=2（钳到4）→ 8', planFoldBoundary(msgs2, 2), 8);
}

console.log('\n[7] 兜底：巨组从头跨过 target');
{
  // 7a) 组一直延伸到末尾附近 → 整组折掉会吃掉当前轮，此时**正确行为是返回 0 拒绝**
  //     idx 0 assistant(tc1)，1..8 user，9 tool(tc1) → 组 [0,9]，n=10
  const msgsTail: ChatMessage[] = [
    assistant('A1', 0, ['tc1']),
    ...Array.from({ length: 8 }, (_, i) => user(`m${i + 1}`, i + 1)),
    tool('T1', 'tc1', 9),
  ];
  check('7a 组延伸到末尾 → 拒绝(0)，不吃掉当前轮', planFoldBoundary(msgsTail, 4), 0);

  // 7b) 组跨度大但尾部还留得下工作集 → 兜底应整组折掉，返回 hi+1
  //     n=20, keep=10 → target=10；组 [0,12]：0 < 10 <= 12 切开 → 主规则吸到 0
  //     兜底：hi=12 < n-MIN_KEEP=16 成立 → boundary=13
  const msgsMid: ChatMessage[] = [
    assistant('A1', 0, ['tc1']),
    ...Array.from({ length: 11 }, (_, i) => user(`m${i + 1}`, i + 1)),
    tool('T1', 'tc1', 12),
    ...Array.from({ length: 7 }, (_, i) => user(`n${i + 13}`, i + 13)),
  ];
  const b = planFoldBoundary(msgsMid, 10);
  check('7b 兜底整组折掉 → 13', b, 13);
  assertNoSplit('case7b', msgsMid, b);
}

console.log('\n[8] buildPairGroups：按 id 而非相邻');
{
  const msgs = [
    assistant('A1', 0, ['tc1']),
    { ...assistant('INNER', 1), toolCalls: undefined },
    tool('T1', 'tc1', 2),
  ];
  const groups = buildPairGroups(msgs);
  check('非相邻配对 → 组 [0,2]', groups, [{ lo: 0, hi: 2 }]);
}

console.log(failures === 0 ? '\n全部通过 ✅' : `\n${failures} 项失败 ❌`);
process.exit(failures === 0 ? 0 : 1);
