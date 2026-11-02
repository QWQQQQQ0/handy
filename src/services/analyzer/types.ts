// Shared types for the unified analyzer.

import type { PatternType } from '@/types/recording-session';
import type { AutomationTemplate } from '@/types/automation-template';

/**
 * LLM 分析结果
 */
export interface LLMAnalysisResult {
  pattern: {
    type: PatternType;
    confidence: number;
    description: string;
    loopVariable?: string;
    loopSource?: string;
    loopBodyIndices?: number[];
    count?: number;
  };
  dataFlow?: {
    source: { type: string; fields: string[] };
    target: { type: string; fields: string[] };
    mapping: Array<{ source: string; target: string }>;
  };
  parameters: Array<{
    name: string;
    description: string;
    type: string;
    required: boolean;
  }>;
  steps: Array<{
    action: string;
    description: string;
    target?: {
      semantic?: { role: string; name: string };
      path?: string;
      coordinate?: { x: number | string; y: number | string };
    };
    waitBefore?: number;
    params?: Record<string, unknown>;
    control?: { type: string; over?: string; variable?: string; body?: string[] };
  }>;
  /** 用户点名/勾选但注册表中不存在的工具 —— 由前端转告用户 */
  missing_tools?: string[];
  /** 自主添加的流程辅助步骤（wait/scroll/翻页/截图/循环/if 等）—— 由前端转告用户 */
  added_steps?: string[];
  /** 需要提示用户的风险/说明（如坐标可能越界），不产生任何步骤 */
  warnings?: string[];
}

/**
 * 坐标模式 — 从同类操作的坐标序列中提取的数学规律
 */
export interface CoordinatePattern {
  /** 分组标识（action type + window） */
  groupKey: string;
  /** x 轴规律 */
  x: { base: number; step: number };
  /** y 轴规律 */
  y: { base: number; step: number };
  /** 原始坐标样本 */
  samples: Array<{ x: number; y: number }>;
}

/** LLM 返回的模板 payload（宽松结构，解析阶段不校验，由 refine() 映射） */
export interface ParsedTemplatePayload {
  name?: string;
  description?: string;
  parameters: Array<{ name: string; description?: string; type?: string; required?: boolean; label?: string; default?: unknown }>;
  steps: Array<{ action?: string; description?: string; target?: { semantic?: { role: string; name: string }; path?: string; coordinate?: { x: number | string; y: number | string } }; waitBefore?: number; params?: Record<string, unknown>; control?: { type: string; over?: string; variable?: string; body?: string[] } }>;
}

/** parseSimpleTemplateResponse 的规范化输出 */
export interface ParsedRefineResponse {
  intent: 'chat' | 'modify';
  /** 给用户的回答/说明（markdown） */
  reply: string;
  /** 有效模板 payload（intent=modify 且 steps 非空时才有） */
  template?: ParsedTemplatePayload;
  /** 用户点名/勾选但注册表中不存在的工具 */
  missing_tools?: string[];
  /** 自主添加的流程辅助步骤 */
  added_steps?: string[];
  /** 需要提示用户的风险/说明 */
  warnings?: string[];
}

/** refine 微调结果：chat 只有回复，modify 附带新模板 */
export interface RefineResult {
  intent: 'chat' | 'modify';
  /** 给用户看的回复（markdown） */
  reply: string;
  /** 仅当产出有效模板时才有（intent=modify 且 steps 非空） */
  template?: AutomationTemplate;
}
