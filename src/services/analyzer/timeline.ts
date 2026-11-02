// Merged timeline — 录制事件 + 手动插入步骤排成一个统一有序清单（单一事实源）。
//
// 本地模板生成和 LLM 提示构建都从这份清单出发：
//   - 本地路径：按清单顺序一次性转换为模板步骤
//   - LLM 路径：把清单作为「操作序列」发给 LLM，[手动] 条目已落在最终位置，LLM 无需自行编排插入点

import type { SemanticEvent, ManualStep } from '@/types/semantic-event';

/** 合并时间线条目：录制事件 / 手动插入步骤（二选一） */
export type TimelineEntry =
  | { kind: 'event'; event: SemanticEvent; manual?: undefined }
  | { kind: 'manual'; manual: ManualStep; event?: undefined };

/**
 * 把录制事件和手动插入步骤排成一个统一的有序清单。
 *
 * 手动步骤落位规则（与 ManualStep.afterEventId 语义一致）：
 *   - afterEventId 指向某录制事件 → 排在该事件之后
 *   - 无锚点 → 排在最前面
 *   - 锚点不在录制事件中 → 追加到末尾
 * 同一锚点的多个手动步骤保持原有先后顺序。
 */
export function buildMergedTimeline(session: {
  events?: SemanticEvent[];
  manualSteps?: ManualStep[];
}): TimelineEntry[] {
  const events = session.events ?? [];
  const manualSteps = session.manualSteps ?? [];

  // 按锚点分组（保序）
  const byAnchor = new Map<string, ManualStep[]>();
  const head: ManualStep[] = [];
  const tail: ManualStep[] = [];
  const eventIds = new Set(events.map(e => e.id));

  for (const ms of manualSteps) {
    if (!ms.afterEventId) {
      head.push(ms);
    } else if (eventIds.has(ms.afterEventId)) {
      const group = byAnchor.get(ms.afterEventId);
      if (group) group.push(ms);
      else byAnchor.set(ms.afterEventId, [ms]);
    } else {
      tail.push(ms);
    }
  }

  const out: TimelineEntry[] = [];
  for (const ms of head) out.push({ kind: 'manual', manual: ms });
  for (const e of events) {
    out.push({ kind: 'event', event: e });
    const anchored = byAnchor.get(e.id);
    if (anchored) for (const ms of anchored) out.push({ kind: 'manual', manual: ms });
  }
  for (const ms of tail) out.push({ kind: 'manual', manual: ms });

  return out;
}
