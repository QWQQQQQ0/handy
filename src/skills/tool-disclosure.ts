/**
 * ToolDisclosure — 渐进式工具披露（Progressive Disclosure）
 *
 * 核心思想：
 *   1. "菜单" — 只给 LLM 工具名 + 一句话描述（极轻量，~30 tokens/工具）
 *   2. "门卫" — 唯一的始终在上下文中的工具，LLM 调用它来加载完整定义
 *   3. "按需加载" — LLM 判断需要哪个工具后，调用 tool_detail 获取完整参数 schema
 *
 * 使用方式：
 *   const disclosure = new ToolDisclosure({ executor, tools: myToolSet });
 *
 *   // 第一轮
 *   const systemPrompt = basePrompt + disclosure.buildMenuText();
 *   const tools = [disclosure.buildGatekeeperTool()];
 *
 *   // LLM 调用 tool_detail → 注入下一轮
 *   if (toolCall.name === 'tool_detail') {
 *     disclosure.loadDetails(toolCall.args.tools);
 *   }
 *
 *   // 后续轮次
 *   const tools = disclosure.buildActiveTools();
 */

import type { SkillExecutor } from './executor';
import type { Skill, SkillTool } from './skill';

// ── 类型定义 ──

export interface ToolMenuItem {
  /** 工具名（与注册的工具名一致） */
  name: string;
  /** 一句话描述（~20-50 tokens），用于菜单展示 */
  description: string;
  /** 所属 skill id（菜单分组单位 = skill） */
  category?: string;
}

export interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToolDisclosureConfig {
  /** SkillExecutor 实例，用于获取完整工具定义 */
  executor: SkillExecutor;
  /** 哪些工具进入菜单。默认 executor.enabledToolNames */
  tools?: Set<string>;
  /** 自定义菜单描述覆盖（优先级高于自动截取 tool.description 首句） */
  descriptions?: Record<string, string>;
  /** 门卫工具名（默认 'tool_detail'） */
  gatekeeperName?: string;
}

// ── 内部条目 ──

interface LoadedEntry {
  tool: OpenAITool;
  loadedAt: number;   // Date.now()
  lastUsedAt: number; // Date.now()，每次 buildActiveTools 时更新
}

// 旧 FREE_AGENT_TOOLS 工具白名单已废弃删除。
// 危险判定现在以 runSelfAdmin 的 danger level 为准（见 src/services/self-admin/）：
// read / write / dangerous / self-modify 四级 + trustMode 三档，工具属于哪一级
// 由注册包装器时传入的 level 决定，不再维护手工白名单。

// ── 门卫工具定义 ──

const GATEKEEPER_TOOL: Omit<OpenAITool, 'function'> & { function: { name: string; description: string; parameters: Record<string, unknown> } } = {
  type: 'function',
  function: {
    name: 'tool_detail', // 会被 config.gatekeeperName 覆盖
    description:
      '加载指定工具的完整参数定义。工具菜单分「常驻工具」与「技能分组」两层：除已在工具列表中的外，调用前请先用本工具加载完整参数（支持整组 `skill:<技能id>` 或指定工具名，可一次多个）。加载后本次任务持续可用，无需重复加载。',
    parameters: {
      type: 'object',
      properties: {
        tools: {
          type: 'array',
          items: { type: 'string' },
          description: '需要加载详情的工具名或技能组，如 ["execute_code", "skill:desktop_screen"]',
        },
      },
      required: ['tools'],
    },
  },
};

// ── 工具类 ──

export class ToolDisclosure {
  private executor: SkillExecutor;
  private menuTools: Set<string>;
  private descriptions: Record<string, string>;
  private gatekeeperName: string;
  private loaded: Map<string, LoadedEntry> = new Map();
  /** tools 白名单是否由调用方显式指定（Task 场景 toolFilter 不可绕过；否则按需加载不受菜单限制） */
  private restricted: boolean;

  constructor(config: ToolDisclosureConfig) {
    this.executor = config.executor;
    this.restricted = config.tools !== undefined;
    this.menuTools = config.tools ?? new Set(config.executor.enabledToolNames);
    this.descriptions = config.descriptions ?? {};
    this.gatekeeperName = config.gatekeeperName ?? 'tool_detail';
  }

  // ── 菜单 ──

  /** 工具是否可见（未被用户级开关禁用、非 stub、在允许集合内） */
  private isVisible(t: SkillTool): boolean {
    return (
      this.menuTools.has(t.name) &&
      !this.executor.disabledTools.has(t.name) &&
      // 跳过标记为「(未实现)」的 stub 工具，不进菜单
      !(t.description ?? '').includes('(未实现)') &&
      !(t.descriptionCn ?? '').includes('(未实现)')
    );
  }

  /** 构建菜单项列表（轻量：name + 一句话描述）。category = 所属 skill id */
  buildMenu(): ToolMenuItem[] {
    const items: ToolMenuItem[] = [];
    for (const skill of this.executor.allSkills) {
      for (const t of skill.tools) {
        if (!this.isVisible(t)) continue;
        items.push({
          name: t.name,
          description: this.descriptions[t.name] ?? this.extractOneLiner(t),
          category: skill.id,
        });
      }
    }
    return items;
  }

  /**
   * 构建两级菜单文本（注入 system prompt）：
   *   1. 「常驻工具」— SKILL.md 标记 menu: inline 的高频工具，逐条列出；
   *   2. 技能分组块 — 其余工具按所属 skill 折叠为一行摘要 + 代表工具 + 加载方式。
   * 顺序完全由 executor 注册顺序与工具声明顺序决定，保证 prompt-cache 稳定。
   */
  buildMenuText(): string {
    const skills = this.executor.allSkills;
    const inlineItems: ToolMenuItem[] = [];
    const skillBlocks: Array<{ skill: Skill; tools: SkillTool[] }> = [];

    for (const skill of skills) {
      const visible = skill.tools.filter((t) => this.isVisible(t));
      if (visible.length === 0) continue;
      for (const t of visible) {
        if (t.menu === 'inline') {
          inlineItems.push({
            name: t.name,
            description: this.descriptions[t.name] ?? this.extractOneLiner(t),
            category: skill.id,
          });
        }
      }
      // 全部工具都逐条列出的 skill 不需要折叠块
      const folded = visible.filter((t) => t.menu !== 'inline');
      if (folded.length > 0) {
        skillBlocks.push({ skill, tools: visible });
      }
    }

    if (inlineItems.length === 0 && skillBlocks.length === 0) return '';

    const lines: string[] = [];
    lines.push(
      '工具分两层：「常驻工具」为高频工具，其余按技能折叠。除已在工具列表中的外，调用前先用 `tool_detail` 加载完整参数（整组 `skill:<技能id>` 或指定工具名，可多个）。加载后本次任务持续可用。',
    );
    lines.push('');

    if (inlineItems.length > 0) {
      lines.push('### 常驻工具');
      for (const item of inlineItems) {
        lines.push(`- **${item.name}** — ${item.description}`);
      }
      lines.push('');
    }

    for (const { skill, tools } of skillBlocks) {
      const label = skill.nameCn || skill.name;
      const oneLiner = this.extractOneLiner({ description: skill.description, descriptionCn: skill.descriptionCn });
      lines.push(`### ${label} ${skill.id}（${tools.length} 个工具）— ${oneLiner}`);
      lines.push(`代表：${tools.slice(0, 3).map((t) => t.name).join(', ')}。加载：tool_detail(["skill:${skill.id}"])`);
      lines.push('');
    }

    return lines.join('\n');
  }

  // ── 门卫 ──

  /** 构建门卫工具定义 */
  buildGatekeeperTool(): OpenAITool {
    return {
      ...GATEKEEPER_TOOL,
      function: {
        ...GATEKEEPER_TOOL.function,
        name: this.gatekeeperName,
      },
    };
  }

  /** 门卫工具名（用于判断 LLM 是否调用了它） */
  get gatekeeperToolName(): string {
    return this.gatekeeperName;
  }

  // ── 加载 ──

  /** `skill:<id>` → 该 skill 全部工具名；其余按原样返回 */
  private expandToken(token: string): string[] {
    if (!token.startsWith('skill:')) return [token];
    const skill = this.executor.getSkill(token.slice('skill:'.length));
    return skill ? skill.tools.map((t) => t.name) : [];
  }

  /**
   * 按需加载工具完整定义。返回 OpenAI function schema 数组。
   * 支持 `skill:<id>` 整组加载或具体工具名；折叠进技能块的工具同样可达（折叠 ≠ 不可达）。
   */
  loadDetails(toolNames: string[]): OpenAITool[] {
    const allTools = this.executor.allTools;
    const result: OpenAITool[] = [];

    for (const name of toolNames.flatMap((t) => this.expandToken(t))) {
      // 跳过已加载的
      if (this.loaded.has(name)) {
        const entry = this.loaded.get(name)!;
        entry.lastUsedAt = Date.now();
        result.push(entry.tool);
        continue;
      }

      // 跳过门卫自身
      if (name === this.gatekeeperName) continue;

      // 用户级禁用的工具不加载
      if (this.executor.disabledTools.has(name)) continue;

      // config.tools 显式传入时作为白名单（Task 场景的 toolFilter 不能被绕过）
      if (this.restricted && !this.menuTools.has(name)) continue;

      const tool = allTools.find((t) => t.name === name);
      if (!tool) continue;

      const openai = this.skillToolToOpenAI(tool);
      const now = Date.now();
      this.loaded.set(name, { tool: openai, loadedAt: now, lastUsedAt: now });
      result.push(openai);
    }

    return result;
  }

  // ── 活跃工具 ──

  /** 构建当前轮次应发给 LLM 的完整 tools 数组（门卫 + 已加载详情） */
  buildActiveTools(): OpenAITool[] {
    const tools: OpenAITool[] = [this.buildGatekeeperTool()];

    const now = Date.now();
    for (const [name, entry] of this.loaded) {
      entry.lastUsedAt = now;
      tools.push(entry.tool);
    }

    return tools;
  }

  /** 判断某个工具是否已加载详情 */
  isLoaded(toolName: string): boolean {
    return this.loaded.has(toolName);
  }

  /** 已加载工具数量 */
  get loadedCount(): number {
    return this.loaded.size;
  }

  /** 已加载的工具名列表 */
  get loadedToolNames(): string[] {
    return [...this.loaded.keys()];
  }

  // ── 淘汰 ──

  /** 淘汰最久未使用的 N 个已加载工具 */
  evict(count: number): void {
    if (count <= 0) return;

    const sorted = [...this.loaded.entries()]
      .sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);

    for (let i = 0; i < Math.min(count, sorted.length); i++) {
      this.loaded.delete(sorted[i][0]);
    }
  }

  /** 淘汰超过 maxIdleMs 未使用的工具 */
  evictIdle(maxIdleMs: number): number {
    const now = Date.now();
    let evicted = 0;
    for (const [name, entry] of this.loaded) {
      if (now - entry.lastUsedAt > maxIdleMs) {
        this.loaded.delete(name);
        evicted++;
      }
    }
    return evicted;
  }

  /** 清空所有已加载工具 */
  reset(): void {
    this.loaded.clear();
  }

  // ── 内部工具 ──

  /** 从描述中提取一句话（取第一个句号前的内容，截断到 80 字符） */
  private extractOneLiner(tool: { description: string; descriptionCn?: string }): string {
    const raw = tool.descriptionCn || tool.description;
    const firstSentence = raw.split(/[。.]/)[0].trim();
    return firstSentence.length > 80
      ? firstSentence.substring(0, 77) + '...'
      : firstSentence;
  }

  /** SkillTool → OpenAI function schema */
  private skillToolToOpenAI(tool: SkillTool): OpenAITool {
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
}
