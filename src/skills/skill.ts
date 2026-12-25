// 来源: lib/skills/skill.dart

import type { SkillResult, ToolDefinition } from '@/types/skill';

export { type SkillResult, type ToolDefinition } from '@/types/skill';

export interface SkillTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  returns?: string;           // Return value description for LLM
  nameCn?: string;
  descriptionCn?: string;
  /** 菜单层级：'inline' = ToolDisclosure 菜单逐条列出；缺省 = 折叠进所属 skill 块 */
  menu?: 'inline';
}

export interface Skill {
  id: string;
  name: string;
  category: string;
  description: string;
  tools: SkillTool[];
  nameCn?: string;
  descriptionCn?: string;
  categoryCn?: string;
  usage?: string;
  usageCn?: string;

  execute(toolName: string, params: Record<string, unknown>): Promise<SkillResult>;
  onLoad?(): Promise<void>;
  onDispose?(): Promise<void>;
}

export function toolToOpenAI(tool: SkillTool): Record<string, unknown> {
  const desc = tool.returns
    ? `${tool.description}\n\nReturn value: ${tool.returns}`
    : tool.description;
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: desc,
      parameters: tool.parameters,
    },
  };
}

export function makeResult(success: boolean, message: string, data?: Record<string, unknown>): SkillResult {
  return { success, message, data };
}

export const SkillOk = (message: string, data?: Record<string, unknown>) =>
  makeResult(true, message, data);

export const SkillFail = (message: string, data?: Record<string, unknown>) =>
  makeResult(false, message, data);

/**
 * 工具执行上下文 — 按任务维护，按次调用传递。
 * 包含当前截图压缩比例等坐标还原所需信息。
 */
export interface ToolContext {
  /** 当前截图的压缩比例（null/undefined = 无缩放，坐标视为原始空间）。已由 VisualFrame 中间件接管，保留仅为兼容旧调用方 */
  scale?: { scaleX: number; scaleY: number } | null;
  /** 目标窗口句柄（用于避免浮窗遮挡） */
  targetWindowHwnd?: number | null;
  /**
   * true = 参数已是屏幕绝对坐标（程序化调用：工作流回放、缓存回放、恢复链等），
   * 跳过 VisualFrame 坐标换算。LLM 工具调用不要设置此项 —— LLM 坐标
   * 是截图图片空间，需要 executor 自动换算。
   */
  screenCoords?: boolean;
}
