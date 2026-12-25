// MCP Skill — 前端薄桥接。零 MCP SDK 依赖。
// 工具定义与执行全部委托给 Node 后端 sidecar（/mcp/*），前端只负责桥接。
//
// 关键设计：MCP 工具**按服务分组、默认不启用**。连接成功只是「可用」，
// 不会自动注入 LLM 工具列表；只有当 LLM 判断需要时，通过 use_mcp_server
// 启用某个服务，该服务的工具才进入 buildToolsForLLM。避免服务专用工具
// 污染通用工具列表、浪费 token。

import type { Skill, SkillTool } from '@/skills/skill';
import type { SkillResult } from '@/types/skill';
import type { SkillExecutor } from '@/skills/executor';
import { getApiBaseUrl } from '@/api/client';

// ── 后端接口类型 ──

interface McpToolDef {
  name: string;
  serverName?: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface McpContentBlock {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

interface McpCallResponse {
  content?: McpContentBlock[];
  isError?: boolean;
}

// ── 后端接口封装 ──

async function mcpFetch<T>(path: string, params: Record<string, unknown>): Promise<T | null> {
  try {
    const url = `${getApiBaseUrl()}${path}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ params }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { ok: boolean; data?: T; error?: string };
    if (!json.ok) return null;
    return (json.data as T) ?? null;
  } catch (e) {
    console.warn(`[McpSkill] fetch ${path} failed:`, e instanceof Error ? e.message : e);
    return null;
  }
}

// ── Skill 实现 ──

export class McpSkill implements Skill {
  id = 'mcp';
  name = 'MCP';
  category = 'integration';
  description = '外部 MCP 服务提供的工具（按需启用）';

  /** 全部工具，按 serverName 分组（后端已连接的所有服务）。 */
  private _allTools = new Map<string, SkillTool[]>();
  /** 服务名 → 用途描述。 */
  private _serverDesc = new Map<string, string>();
  /** 已启用（注入 LLM 工具列表）的服务名。默认空 = 全部未启用。 */
  private _enabled = new Set<string>();

  /** 只暴露「已启用」服务的工具 —— 未启用的不进 LLM 工具列表。 */
  get tools(): SkillTool[] {
    const out: SkillTool[] = [];
    for (const name of this._enabled) {
      out.push(...(this._allTools.get(name) ?? []));
    }
    return out;
  }

  /** 从后端拉取全部工具 + 服务描述，按服务分组；清理已失效的启用状态。 */
  async loadTools(): Promise<void> {
    const data = await mcpFetch<{ tools: McpToolDef[] }>('/mcp/tools', {});
    this._allTools.clear();
    if (data?.tools?.length) {
      for (const t of data.tools) {
        const serverName = t.serverName ?? 'default';
        const list = this._allTools.get(serverName) ?? [];
        list.push({
          name: t.name,
          description: t.description || `MCP tool ${t.name}`,
          parameters: t.parameters ?? { type: 'object', properties: {} },
        });
        this._allTools.set(serverName, list);
      }
    }

    // 拉取服务用途描述
    const serversData = await mcpFetch<{ servers: Array<{ name: string; description: string }> }>('/mcp/servers', {});
    this._serverDesc.clear();
    if (serversData?.servers?.length) {
      for (const s of serversData.servers) {
        this._serverDesc.set(s.name, s.description ?? '');
      }
    }

    for (const name of [...this._enabled]) {
      if (!this._allTools.has(name)) this._enabled.delete(name);
    }
  }

  listServers(): Array<{ name: string; description: string; toolCount: number; enabled: boolean }> {
    return [...this._serverDesc.entries()].map(([name, description]) => ({
      name,
      description,
      toolCount: this._allTools.get(name)?.length ?? 0,
      enabled: this._enabled.has(name),
    }));
  }

  enableServer(name: string): SkillTool[] {
    this._enabled.add(name);
    return this._allTools.get(name) ?? [];
  }

  disableServer(name: string): void {
    this._enabled.delete(name);
  }

  async execute(toolName: string, params: Record<string, unknown>): Promise<SkillResult> {
    const data = await mcpFetch<McpCallResponse>('/mcp/call', { name: toolName, arguments: params });
    if (!data) {
      return { success: false, message: 'MCP 后端不可用或调用失败' };
    }

    const text = (data.content ?? [])
      .map((block) => {
        if (block.type === 'text') return block.text ?? '';
        if (block.type === 'image') return `[图片: ${block.mimeType ?? 'image'}, base64 ${block.data?.length ?? 0} 字符]`;
        if (block.type === 'resource') return '[资源内容]';
        return JSON.stringify(block);
      })
      .filter((s) => s.length > 0)
      .join('\n');

    return {
      success: !data.isError,
      message: text || (data.isError ? '工具执行出错（无输出）' : '（空结果）'),
    };
  }
}

// ── 单例 + 注册入口（幂等） ──

let _skill: McpSkill | null = null;
let _registered = false;

function ensureSkill(): McpSkill {
  if (!_skill) _skill = new McpSkill();
  return _skill;
}

/** 初始化时调用：创建 McpSkill 并注册（tools 是 getter，默认空；启用后自动生效）。 */
export async function registerMcpSkill(executor: SkillExecutor): Promise<void> {
  const skill = ensureSkill();
  await skill.loadTools();
  if (_registered) return;
  executor.register(skill);
  _registered = true;
  const servers = skill.listServers();
  console.log(`[McpSkill] registered — ${servers.length} MCP servers (${servers.filter((s) => s.enabled).length} enabled)`);
}

/** 动态添加/移除 MCP server 后刷新工具分组。 */
export async function refreshMcpTools(executor: SkillExecutor): Promise<void> {
  const skill = ensureSkill();
  await skill.loadTools();
  if (!_registered) {
    executor.register(skill);
    _registered = true;
  }
  console.log(`[McpSkill] refreshed — ${skill.listServers().length} MCP servers`);
}

/** 列出已连接的 MCP 服务及其启用状态。 */
export function listMcpServers(): Array<{ name: string; toolCount: number; enabled: boolean }> {
  return ensureSkill().listServers();
}

/** 启用某个 MCP 服务，返回该服务的工具列表。 */
export function enableMcpServer(name: string): SkillTool[] {
  return ensureSkill().enableServer(name);
}

/** 停用某个 MCP 服务。 */
export function disableMcpServer(name: string): void {
  ensureSkill().disableServer(name);
}
