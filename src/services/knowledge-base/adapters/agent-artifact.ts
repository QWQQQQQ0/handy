// 知识库 adapter — agent 任务产出（task-memory 收口处挂钩）
// 任务完成时把"做了什么、结论、产出物在哪"写成 work_record 知识条目。

import type { SQLiteAdapter } from '@/db/adapter';
import { ingest } from '../indexer';

/**
 * agent 任务完成 → work_record。
 * @param taskId   任务 ID（去重键的一部分，重复收口幂等）
 * @param goal     任务目标/标题
 * @param summary  任务结论摘要
 * @param artifactPath 产出物路径（可选）
 */
export async function recordAgentTask(
  db: SQLiteAdapter,
  input: {
    taskId: string;
    goal: string;
    summary?: string;
    artifactPath?: string | null;
    agentType?: string;
  },
): Promise<number | null> {
  return ingest(db, {
    type: 'work_record',
    title: input.goal.slice(0, 60),
    content: input.summary ?? null,
    path: input.artifactPath ?? null,
    source: 'agent',
    sourceRef: input.taskId,
    tags: input.agentType ? [input.agentType] : [],
    happenedAt: new Date().toISOString(),
    importance: 6,
    dedupKey: `agent:work_record:${input.taskId}`,
  });
}
