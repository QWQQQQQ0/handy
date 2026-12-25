// 来源: lib/models/skill_definition.dart
// 来源: lib/skills/skill.dart

export interface SkillDefinition {
  name: string;
  description: string;
  tools: ToolDefinition[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
  returns?: string;           // Return value description for LLM
  nameCn?: string;
  descriptionCn?: string;
  /** 菜单层级：'inline' = 在 ToolDisclosure 菜单「常驻工具」区逐条列出；缺省 = 折叠进所属 skill 块 */
  menu?: 'inline';
}

export interface SkillResult {
  success: boolean;
  message: string;
  data?: Record<string, unknown>;
}

// Dynamic / user-defined skill config (stored in DB)
export interface UserSkillConfig {
  id: string;
  name: string;
  description: string;
  category: string;
  tools: ToolDefinition[];
  builtin: boolean;
  steps?: AutomationStep[];
  implementation?: string;
  nameCn?: string;
  descriptionCn?: string;
  categoryCn?: string;
  usage?: string;
  usageCn?: string;
  /** Whether this skill's tools are exposed to the AI agent. Defaults to true. */
  exposedToAI?: boolean;
  /** AgentSkills standard: path to skill directory */
  skillDir?: string;
  /** AgentSkills standard: SPDX license identifier */
  license?: string;
  /** AgentSkills standard: compatibility requirements */
  compatibility?: string;
}

export interface AutomationStep {
  toolName: string;
  arguments: Record<string, unknown>;
  description?: string;
}
