// MCP 客户端管理器 — 运行在 Node 后端 sidecar（非浏览器）。
// 连接外部 MCP server（本地 stdio + 远程 streamable HTTP），
// 聚合所有 server 的工具，供前端通过 /mcp/* 访问。
//
// 支持运行时动态添加/移除（用户可在聊天里发配置直接连接），并持久化到
// ~/.handy/mcp.json，重启后自动恢复。
//
// 为什么放后端：MCP client 是有状态长驻组件，需要 spawn 子进程（stdio）、
// 完整网络栈、无 CORS 限制。前端 WebView（浏览器）做不了这些，而后端
// sidecar 是 Node 运行时（server-entry.ts），等价于 workbuddy 的主进程。

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ProviderConfig } from '@/types/provider';

// ── 配置类型 ──

interface McpServerConfig {
  name: string;
  description?: string; // 服务用途描述（供 LLM 理解这个服务是干嘛的）
  transport: 'stdio' | 'http';
  command?: string; // stdio：可执行文件
  args?: string[]; // stdio：命令行参数
  cwd?: string; // stdio：工作目录
  env?: Record<string, string>; // stdio：环境变量
  url?: string; // http：streamable HTTP 地址
  headers?: Record<string, string>; // http：额外请求头（鉴权等）
  enabled?: boolean;
}

interface McpToolEntry {
  fullName: string; // mcp__<server>__<tool>
  serverName: string;
  toolName: string;
  description: string;
  parameters: Record<string, unknown>;
  client: Client;
}

function configPath(): string {
  return join(homedir(), '.handy', 'mcp.json');
}

function sanitize(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_');
}

// ── 配置加载（兼容两种格式） ──

function loadMcpConfig(): McpServerConfig[] {
  try {
    const raw = readFileSync(configPath(), 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    // 格式 A：{ "servers": [{ name, transport, url, headers, ... }] }
    if (Array.isArray(parsed?.servers)) {
      return (parsed.servers as McpServerConfig[]).filter((s) => s && s.name && s.enabled !== false);
    }

    // 格式 B：{ "serverName": { url, headers, disabled, command, args } }
    const out: McpServerConfig[] = [];
    for (const [name, cfg] of Object.entries(parsed)) {
      if (!cfg || typeof cfg !== 'object') continue;
      const c = cfg as Record<string, unknown>;
      if (c.disabled === true) continue;
      out.push({
        name,
        description: typeof c.description === 'string' ? c.description : undefined,
        transport: c.command ? 'stdio' : 'http',
        url: typeof c.url === 'string' ? c.url : undefined,
        command: typeof c.command === 'string' ? c.command : undefined,
        args: Array.isArray(c.args) ? (c.args as string[]) : undefined,
        headers: c.headers as Record<string, string> | undefined,
      });
    }
    return out;
  } catch {
    // 无配置 / 读取失败 / 解析失败 → 空列表（零影响）
    return [];
  }
}

// ── 管理器（单例，幂等 init） ──

class McpClientManager {
  private _inited = false;
  private _servers: McpServerConfig[] = [];
  private _tools: McpToolEntry[] = [];
  private _clients = new Map<string, Client>();
  /** 启动时连接失败的 server（配置保留，按需重试——机器回来无需重启） */
  private _failed = new Map<string, { config: McpServerConfig; lastAttempt: number }>();

  get tools(): McpToolEntry[] {
    return this._tools;
  }

  get servers(): McpServerConfig[] {
    return this._servers;
  }

  async init(): Promise<void> {
    if (this._inited) return;
    this._inited = true;

    this._servers = loadMcpConfig();
    for (const server of this._servers) {
      await this.tryConnect(server);
    }
  }

  /** 尝试连接（成功清失败记录，失败进 _failed 待重试）。返回工具数，失败返回 null */
  private async tryConnect(server: McpServerConfig): Promise<number | null> {
    try {
      const n = await this.connectServer(server);
      this._failed.delete(server.name);
      console.log(`[McpClientManager] connected "${server.name}" (${server.transport}) — ${n} tools`);
      return n;
    } catch (e) {
      this._failed.set(server.name, { config: server, lastAttempt: Date.now() });
      // 单个 server 连接失败不阻塞其余（最小影响）
      console.warn(`[McpClientManager] failed to connect "${server.name}":`, e instanceof Error ? e.message : e);
      return null;
    }
  }

  /**
   * 按需重连失败的 server（列工具/调工具时触发）。
   * 60s 冷却防死机器反复超时拖慢请求；重试成功自动并入工具列表。
   */
  async retryFailed(): Promise<void> {
    if (this._failed.size === 0) return;
    const now = Date.now();
    for (const [name, entry] of [...this._failed]) {
      if (now - entry.lastAttempt < 60_000) continue;
      await this.disconnectServer(name); // 清可能残留的半连接状态
      await this.tryConnect(entry.config);
    }
  }

  /** 动态添加（或更新）一个 server，连接成功才持久化。返回新增工具数。 */
  async addServer(config: McpServerConfig): Promise<number> {
    await this.init();
    // 同名已存在 → 先断开旧连接
    await this.disconnectServer(config.name);

    const n = await this.connectServer(config);
    this._failed.delete(config.name);

    this._servers = this._servers.filter((s) => s.name !== config.name);
    this._servers.push(config);
    this.saveConfig();
    return n;
  }

  async removeServer(name: string): Promise<void> {
    await this.init();
    await this.disconnectServer(name);
    this._failed.delete(name);
    this._servers = this._servers.filter((s) => s.name !== name);
    this.saveConfig();
  }

  private async connectServer(config: McpServerConfig): Promise<number> {
    const client = new Client({ name: 'handy', version: '0.1.0' });
    const transport = this.buildTransport(config);
    await client.connect(transport);
    this._clients.set(config.name, client);

    const { tools } = await client.listTools();
    const entries: McpToolEntry[] = tools.map((tool) => ({
      fullName: `mcp__${sanitize(config.name)}__${sanitize(tool.name)}`,
      serverName: config.name,
      toolName: tool.name,
      description: tool.description ?? '',
      parameters: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
      client,
    }));
    this._tools.push(...entries);
    return entries.length;
  }

  private async disconnectServer(name: string): Promise<void> {
    this._tools = this._tools.filter((t) => t.serverName !== name);
    const client = this._clients.get(name);
    if (client) {
      try { await client.close(); } catch { /* ignore */ }
      this._clients.delete(name);
    }
  }

  private buildTransport(server: McpServerConfig) {
    if (server.transport === 'stdio') {
      if (!server.command) throw new Error('stdio server requires "command"');
      return new StdioClientTransport({
        command: server.command,
        args: server.args,
        cwd: server.cwd,
        env: server.env,
      });
    }
    if (server.transport === 'http') {
      if (!server.url) throw new Error('http server requires "url"');
      return new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: server.headers ? { headers: server.headers } : undefined,
      });
    }
    throw new Error(`unknown transport: ${(server as { transport?: string }).transport}`);
  }

  private saveConfig(): void {
    try {
      const path = configPath();
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify({ servers: this._servers }, null, 2), 'utf-8');
    } catch (e) {
      console.warn('[McpClientManager] save config failed:', e instanceof Error ? e.message : e);
    }
  }

  findTool(fullName: string): McpToolEntry | undefined {
    return this._tools.find((t) => t.fullName === fullName);
  }
}

const manager = new McpClientManager();

// ── Handler（middleware 路由表引用） ──

/** 工具列表：返回前端可转成 SkillTool[] 的定义。 */
export async function handleMcpListTools(
  _provider: ProviderConfig,
  _apiKey: string,
  _params: unknown,
): Promise<unknown> {
  await manager.init();
  await manager.retryFailed();
  return {
    tools: manager.tools.map((t) => ({
      name: t.fullName,
      serverName: t.serverName,
      description: t.description,
      parameters: t.parameters,
    })),
  };
}

/** 服务列表：返回已连接服务的 name + description（供 LLM 理解每个服务是干嘛的）。 */
export async function handleMcpListServers(
  _provider: ProviderConfig,
  _apiKey: string,
  _params: unknown,
): Promise<unknown> {
  await manager.init();
  await manager.retryFailed();
  return {
    servers: manager.servers.map((s) => ({
      name: s.name,
      description: s.description ?? '',
    })),
  };
}

/** 动态添加 server：连接成功即持久化，返回新增工具数。 */
export async function handleMcpAddServer(
  _provider: ProviderConfig,
  _apiKey: string,
  rawParams: unknown,
): Promise<unknown> {
  const p = (rawParams ?? {}) as {
    name?: string;
    description?: string;
    url?: string;
    command?: string;
    args?: string[];
    headers?: Record<string, string>;
  };
  if (!p.name) return { ok: false, error: 'name is required' };
  if (!p.url && !p.command) return { ok: false, error: 'url (http) or command (stdio) is required' };

  try {
    const config: McpServerConfig = {
      name: p.name,
      description: p.description,
      transport: p.command ? 'stdio' : 'http',
      url: p.url,
      command: p.command,
      args: p.args,
      headers: p.headers,
    };
    const addedTools = await manager.addServer(config);
    return { ok: true, addedTools, message: `connected "${p.name}" — ${addedTools} tools` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 移除 server。 */
export async function handleMcpRemoveServer(
  _provider: ProviderConfig,
  _apiKey: string,
  rawParams: unknown,
): Promise<unknown> {
  const { name } = (rawParams ?? {}) as { name?: string };
  if (!name) return { ok: false, error: 'name is required' };
  try {
    await manager.removeServer(name);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/** 调用工具：反解 fullName → 对应 client.callTool → 返回 content + isError。 */
export async function handleMcpCallTool(
  _provider: ProviderConfig,
  _apiKey: string,
  rawParams: unknown,
): Promise<unknown> {
  await manager.init();
  await manager.retryFailed();
  const { name, arguments: args } = (rawParams ?? {}) as {
    name?: string;
    arguments?: Record<string, unknown>;
  };

  const fail = (text: string) => ({ content: [{ type: 'text', text }], isError: true });

  if (!name) return fail('name is required');
  const entry = manager.findTool(name);
  if (!entry) return fail(`unknown MCP tool: ${name}`);

  try {
    const result = await entry.client.callTool({ name: entry.toolName, arguments: args ?? {} });
    return { content: result.content, isError: result.isError ?? false };
  } catch (e) {
    return fail(`MCP tool error: ${e instanceof Error ? e.message : String(e)}`);
  }
}
