// Built-in skill providing system configuration tools for the Chat Agent.
// Allows the AI to manage skills, models, settings, and watchers.
// 写操作统一走 runSelfAdmin（权限分级 + 确认 + 审计），见 src/services/self-admin/。

import type { Skill, SkillTool, SkillResult } from './skill';
import { SkillOk, SkillFail } from './skill';
import type { DangerLevel } from '@/services/self-admin/permission';

export class SystemConfigSkill implements Skill {
  id = 'system_config';
  name = 'System Config';
  nameCn = '系统配置';
  category = 'System';
  categoryCn = '系统';
  description = 'System configuration tools: manage skills, models, settings, and watchers';
  descriptionCn = '系统配置工具：管理技能、模型、设置和屏幕监控';

  tools: SkillTool[] = [
    // ── Skill Management ──
    {
      name: 'list_skills',
      menu: 'inline',
      description: 'List all registered skills (builtin and user-defined) with their status',
      nameCn: '列出技能',
      descriptionCn: '列出所有已注册的技能（内置和用户自定义）及其状态',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'toggle_skill',
      menu: 'inline',
      description: 'Enable or disable a skill by its ID',
      nameCn: '切换技能',
      descriptionCn: '按 ID 启用或禁用技能',
      parameters: {
        type: 'object',
        properties: {
          skill_id: { type: 'string', description: 'The skill ID (e.g. "desktop_screen", "code_tools")' },
          enabled: { type: 'boolean', description: 'true to enable, false to disable' },
        },
        required: ['skill_id', 'enabled'],
      },
    },
    {
      name: 'save_skill',
      description: 'Create or save a user-defined skill from a SKILL.md definition. Provide the full SKILL.md text (YAML frontmatter with name/description/tools, optionally an implementation field) and an optional skill-level implementation (JavaScript function body). The skill becomes immediately available.',
      nameCn: '保存技能',
      descriptionCn: '从 SKILL.md 定义创建或保存用户自定义技能。提供完整 SKILL.md 文本（含 name/description/tools 的 YAML frontmatter，可选 implementation 字段），以及可选的 skill 级 implementation（JavaScript 函数体）。技能保存后立即可用。',
      parameters: {
        type: 'object',
        properties: {
          skill_md: { type: 'string', description: 'Complete SKILL.md content (YAML frontmatter with name/description/tools, optionally implementation).' },
          implementation: { type: 'string', description: 'Optional skill-level JS implementation body, executed via new Function(params, skill, executor). Overrides skill_md implementation if both provided.' },
        },
        required: ['skill_md'],
      },
    },
    // ── Model Management ──
    {
      name: 'list_models',
      description: 'List all configured model providers with their settings',
      nameCn: '列出模型',
      descriptionCn: '列出所有已配置的模型提供商及其设置',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'switch_model',
      description: 'Switch the default model provider',
      nameCn: '切换模型',
      descriptionCn: '切换默认模型提供商',
      parameters: {
        type: 'object',
        properties: {
          provider_id: { type: 'string', description: 'The provider ID to set as default' },
        },
        required: ['provider_id'],
      },
    },
    {
      name: 'add_model',
      description: 'Add a new model provider. The API key will be encrypted and stored securely.',
      nameCn: '添加模型',
      descriptionCn: '添加新的模型提供商，API key 会加密存储',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Display name (e.g. "My GPT-4o")' },
          type: { type: 'string', enum: ['openai', 'anthropic', 'google'], description: 'Provider type' },
          baseUrl: { type: 'string', description: 'API endpoint URL (e.g. "https://api.openai.com/v1")' },
          model: { type: 'string', description: 'Model identifier (e.g. "gpt-4o", "claude-sonnet-4-20250514")' },
          apiKey: { type: 'string', description: 'API key for authentication' },
          isDefault: { type: 'boolean', description: 'Set as default provider (default false)' },
          supportsTools: { type: 'boolean', description: 'Supports tool/function calling (default true)' },
          thinkingMode: { type: 'boolean', description: 'Enable thinking/reasoning mode (default false)' },
          supportsMultimodal: { type: 'boolean', description: 'Supports image+text input (default true)' },
        },
        required: ['name', 'type', 'baseUrl', 'model', 'apiKey'],
      },
    },
    {
      name: 'update_model',
      description: 'Update an existing model provider. Only provided fields will be changed.',
      nameCn: '更新模型',
      descriptionCn: '更新现有模型提供商，只修改提供的字段',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The provider ID to update' },
          name: { type: 'string', description: 'New display name' },
          type: { type: 'string', enum: ['openai', 'anthropic', 'google'], description: 'Provider type' },
          baseUrl: { type: 'string', description: 'New API endpoint URL' },
          model: { type: 'string', description: 'New model identifier' },
          apiKey: { type: 'string', description: 'New API key (leave empty to keep existing)' },
          isDefault: { type: 'boolean', description: 'Set as default provider' },
          supportsTools: { type: 'boolean', description: 'Supports tool/function calling' },
          thinkingMode: { type: 'boolean', description: 'Enable thinking/reasoning mode' },
          supportsMultimodal: { type: 'boolean', description: 'Supports image+text input' },
        },
        required: ['id'],
      },
    },
    // ── Settings ──
    {
      name: 'get_settings',
      description: 'Read current application settings',
      nameCn: '获取设置',
      descriptionCn: '读取当前应用设置',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'update_settings',
      description: 'Update application settings. Only provided fields will be changed.',
      nameCn: '更新设置',
      descriptionCn: '更新应用设置，只修改提供的字段',
      parameters: {
        type: 'object',
        properties: {
          themeMode: { type: 'string', enum: ['system', 'light', 'dark'], description: 'Theme mode' },
          locale: { type: 'string', enum: ['en', 'zh'], description: 'UI language' },
          enableGlobalListener: { type: 'boolean', description: 'Enable global input listener' },
          selfControlTrustMode: { type: 'string', enum: ['strict', 'normal', 'auto'], description: 'Self-control trust mode: strict (confirm all writes), normal (confirm dangerous+), auto (confirm self-modify only)' },
        },
      },
    },
    // ── Scheduled Tasks ──
    // 注意：详细版 list_scheduled_tasks 在 scheduler_tools 技能中，此处只保留简版，避免重名
    {
      name: 'list_tasks_brief',
      description: 'List all scheduled background tasks in brief (id, name, type, enabled only). For detailed task status use list_scheduled_tasks in scheduler_tools.',
      nameCn: '列出后台任务（简版）',
      descriptionCn: '简要列出所有后台任务（仅 id、名称、类型、启用状态）。详细状态请使用 scheduler_tools 的 list_scheduled_tasks。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    // Legacy alias — keep for backward compat
    {
      name: 'list_watchers',
      description: '[Deprecated] List all scheduled background tasks in brief. Use list_tasks_brief instead.',
      nameCn: '[已废弃] 列出后台任务',
      descriptionCn: '已废弃，请使用 list_tasks_brief',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    // ── MCP Management ──
    {
      name: 'add_mcp_server',
      description: 'Dynamically connect an MCP server and immediately expose its tools (no restart). Call this when the user provides an MCP service URL and optional auth token. Provide the service name, its streamable HTTP URL, and optional Bearer token.',
      nameCn: '添加 MCP 服务',
      descriptionCn: '动态连接一个 MCP 服务并立即启用其工具（无需重启）。当用户提供 MCP 服务的 URL 和可选的鉴权 token 时调用此工具。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '服务名称（唯一标识，如 cap-rag）' },
          description: { type: 'string', description: '可选，服务用途描述（如「企业知识库检索」），便于后续理解该服务能做什么' },
          url: { type: 'string', description: 'MCP 服务的 streamable HTTP 地址，如 http://host:18080/mcp' },
          authorization: { type: 'string', description: '可选，Bearer token（可带或不带 "Bearer " 前缀）' },
          headers: { type: 'object', description: '可选，其他需要附加的请求头（对象形式）' },
        },
        required: ['name', 'url'],
      },
    },
    {
      name: 'remove_mcp_server',
      description: 'Disconnect and remove a previously connected MCP server by name',
      nameCn: '移除 MCP 服务',
      descriptionCn: '按名称断开并移除一个已连接的 MCP 服务',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '要移除的 MCP 服务名称' },
        },
        required: ['name'],
      },
    },
    {
      name: 'list_mcp_servers',
      description: 'List all connected MCP services and their enabled status. Use this to see which external MCP services (e.g. RAG / knowledge bases) are available.',
      nameCn: '列出 MCP 服务',
      descriptionCn: '列出所有已连接的 MCP 服务及其启用状态。用于查看有哪些外部 MCP 服务（如 RAG 知识库）可用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'use_mcp_server',
      description: 'Enable or disable a connected MCP service so its tools become available to you. When you need to query external knowledge or documents from a specific MCP service, call this first (enable=true), then that service\'s tools will appear in your tool list.',
      nameCn: '启用 MCP 服务',
      descriptionCn: '启用或停用一个已连接的 MCP 服务，使其工具对你可用。当你需要查询某个 MCP 服务的外部知识/文档时，先调用此工具启用它，之后该服务的工具会出现在你的工具列表中。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'MCP 服务名称（用 list_mcp_servers 查看可用服务）' },
          enable: { type: 'boolean', description: 'true 启用 / false 停用（默认 true）' },
        },
        required: ['name'],
      },
    },
    // audit_query 已移至 app-observe 技能（STEP 2）
  ];

  async execute(toolName: string, params: Record<string, unknown>): Promise<SkillResult> {
    try {
      switch (toolName) {
        case 'list_skills':
          return this.handleListSkills();
        case 'toggle_skill':
          // self-modify：启用/禁用技能改变自身能力
          return this.guard('toggle_skill', 'self-modify', params, () => this.handleToggleSkill(params));
        case 'save_skill':
          // self-modify：创建/修改技能定义
          return this.guard('save_skill', 'self-modify', params, () => this.handleSaveSkill(params));
        case 'list_models':
          return this.handleListModels();
        case 'switch_model':
          return this.guard('switch_model', 'write', params, () => this.handleSwitchModel(params));
        case 'add_model':
          return this.guard('add_model', 'write', params, () => this.handleAddModel(params));
        case 'update_model':
          return this.guard('update_model', 'write', params, () => this.handleUpdateModel(params));
        case 'get_settings':
          return this.handleGetSettings();
        case 'update_settings':
          return this.guard('update_settings', 'write', params, () => this.handleUpdateSettings(params));
        case 'list_tasks_brief':
        case 'list_watchers':  // legacy alias
          return this.handleListScheduledTasks();
        case 'add_mcp_server':
          return this.handleAddMcpServer(params);
        case 'remove_mcp_server':
          return this.handleRemoveMcpServer(params);
        case 'list_mcp_servers':
          return this.handleListMcpServers();
        case 'use_mcp_server':
          return this.handleUseMcpServer(params);
        default:
          return SkillFail(`Unknown tool: ${toolName}`);
      }
    } catch (e) {
      return SkillFail(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── Self-admin guard（权限 + 确认 + 审计统一包装） ──

  /**
   * 包装写操作：runSelfAdmin 检查危险等级/信任模式，需确认时返回 needConfirm
   * （LLM 走 request_user_input 向用户确认，用户同意后带 confirmed:true 重试），
   * 执行后自动写 app_audit 审计。
   */
  private async guard(
    tool: string,
    level: DangerLevel,
    params: Record<string, unknown>,
    exec: () => Promise<SkillResult>,
  ): Promise<SkillResult> {
    const { runSelfAdmin } = await import('@/services/self-admin');
    const r = await runSelfAdmin(tool, level, params, exec);
    if (r.needConfirm) {
      return SkillOk(r.message ?? '需要用户确认', {
        need_confirm: true,
        needs_user_input: true,
        tool,
        level,
        message: r.message,
      });
    }
    return r.data ?? SkillOk('done');
  }

  // ── Skill Management ──

  private async handleListSkills(): Promise<SkillResult> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useSkillStore } = (await import('@/stores/skill-store')) as typeof import('@/stores/skill-store');
    const store = useSkillStore.getState();
    const skills = store.allConfigs.map((c) => ({
      id: c.id,
      name: c.name,
      nameCn: c.nameCn,
      builtin: c.builtin,
      enabled: true, // allConfigs only contains enabled skills
      exposedToAI: c.exposedToAI !== false,
      toolsCount: c.tools.length,
      category: c.category,
    }));
    return SkillOk(`Found ${skills.length} enabled skills`, { skills });
  }

  private async handleToggleSkill(params: Record<string, unknown>): Promise<SkillResult> {
    const skillId = params.skill_id as string;
    const enabled = params.enabled as boolean;
    if (!skillId) return SkillFail('Missing required parameter: skill_id');
    if (typeof enabled !== 'boolean') return SkillFail('Missing required parameter: enabled (boolean)');

    const { useSkillStore } = await import('@/stores/skill-store');
    const store = useSkillStore.getState();
    store.toggleSkill(skillId, enabled);
    return SkillOk(`Skill "${skillId}" ${enabled ? 'enabled' : 'disabled'}`);
  }

  private async handleSaveSkill(params: Record<string, unknown>): Promise<SkillResult> {
    const skillMd = params.skill_md as string;
    if (!skillMd) return SkillFail('Missing required parameter: skill_md');

    const { parseStandardSkillMd } = await import('./standard-md-parser');
    let sc: import('./standard-md-parser').StandardSkillConfig;
    try {
      sc = parseStandardSkillMd(skillMd);
    } catch (e) {
      return SkillFail(`Invalid SKILL.md: ${e instanceof Error ? e.message : String(e)}`);
    }

    const { useSkillStore } = await import('@/stores/skill-store');
    const { UserDefinedSkill } = await import('./user-defined');
    const { getBuiltinExecutor } = await import('./builtin-executor');

    const cfg = {
      id: crypto.randomUUID(),
      name: sc.name,
      description: sc.description,
      category: sc['x-i18n']?.category_cn ?? 'user',
      tools: (sc.tools || []).map((t) => ({
        name: t.name,
        description: t.description,
        parameters: t.parameters ?? { type: 'object', properties: {} },
        returns: t.returns,
        nameCn: t.nameCn,
        descriptionCn: t.descriptionCn,
      })),
      builtin: false,
      nameCn: sc['x-i18n']?.name_cn,
      descriptionCn: sc['x-i18n']?.description_cn,
      categoryCn: sc['x-i18n']?.category_cn,
      usage: sc.usage,
      usageCn: sc['x-i18n']?.usage_cn,
      license: sc.license,
      compatibility: sc.compatibility,
      implementation: (params.implementation as string | undefined) || sc.implementation,
    };

    await useSkillStore.getState().createSkill(cfg);

    // 立即注册到 executor，让新 skill 的工具在后续对话中可用
    const executor = getBuiltinExecutor();
    if (executor.getSkill(cfg.id)) executor.unregister(cfg.id);
    const skill = new UserDefinedSkill(cfg);
    skill.setExecutor(executor);
    executor.register(skill);

    return SkillOk(`Skill "${sc.name}" saved (${cfg.tools.length} tools)`, { id: cfg.id, name: sc.name });
  }

  // ── Model Management ──

  private async handleListModels(): Promise<SkillResult> {
    const { useModelConfigStore } = await import('@/stores/model-config-store');
    const store = useModelConfigStore.getState();
    const providers = store.providers.map((p) => ({
      id: p.id,
      name: p.name,
      type: p.type,
      model: p.model,
      baseUrl: p.baseUrl,
      isDefault: p.isDefault,
      supportsTools: p.supportsTools,
      thinkingMode: p.thinkingMode ?? false,
      supportsMultimodal: p.supportsMultimodal ?? true,
    }));
    const defaultProvider = store.defaultConfig();
    return SkillOk(`Found ${providers.length} model providers`, {
      providers,
      defaultId: defaultProvider?.id ?? null,
    });
  }

  private async handleSwitchModel(params: Record<string, unknown>): Promise<SkillResult> {
    const providerId = params.provider_id as string;
    if (!providerId) return SkillFail('Missing required parameter: provider_id');

    const { useModelConfigStore } = await import('@/stores/model-config-store');
    const store = useModelConfigStore.getState();
    const exists = store.providers.some((p) => p.id === providerId);
    if (!exists) return SkillFail(`Provider not found: ${providerId}`);

    store.setDefault(providerId);
    const newDefault = store.providers.find((p) => p.id === providerId);
    return SkillOk(`Default model switched to "${newDefault?.name}" (${newDefault?.model})`);
  }

  private async handleAddModel(params: Record<string, unknown>): Promise<SkillResult> {
    const name = params.name as string;
    const type = params.type as string;
    const baseUrl = params.baseUrl as string;
    const model = params.model as string;
    const apiKey = params.apiKey as string;

    if (!name || !type || !baseUrl || !model || !apiKey) {
      return SkillFail('Missing required parameters: name, type, baseUrl, model, apiKey');
    }
    if (!['openai', 'anthropic', 'google'].includes(type)) {
      return SkillFail('Invalid type. Must be: openai, anthropic, google');
    }

    const { useModelConfigStore } = await import('@/stores/model-config-store');
    const store = useModelConfigStore.getState();
    store.save({
      name,
      type: type as 'openai' | 'anthropic' | 'google',
      baseUrl,
      model,
      apiKey,
      isDefault: (params.isDefault as boolean) ?? false,
      supportsTools: (params.supportsTools as boolean) ?? true,
      thinkingMode: (params.thinkingMode as boolean) ?? false,
      supportsMultimodal: (params.supportsMultimodal as boolean) ?? true,
      password: '',
    });
    return SkillOk(`Model provider "${name}" (${model}) added successfully`);
  }

  private async handleUpdateModel(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    if (!id) return SkillFail('Missing required parameter: id');

    const { useModelConfigStore } = await import('@/stores/model-config-store');
    const store = useModelConfigStore.getState();
    const existing = store.providers.find((p) => p.id === id);
    if (!existing) return SkillFail(`Provider not found: ${id}`);

    // Only update fields that are provided
    store.save({
      id,
      name: (params.name as string) ?? existing.name,
      type: (params.type as 'openai' | 'anthropic' | 'google') ?? existing.type,
      baseUrl: (params.baseUrl as string) ?? existing.baseUrl,
      model: (params.model as string) ?? existing.model,
      apiKey: (params.apiKey as string) ?? '', // empty = keep existing encrypted key
      isDefault: (params.isDefault as boolean) ?? existing.isDefault,
      supportsTools: (params.supportsTools as boolean) ?? existing.supportsTools,
      thinkingMode: (params.thinkingMode as boolean) ?? existing.thinkingMode ?? false,
      supportsMultimodal: (params.supportsMultimodal as boolean) ?? existing.supportsMultimodal ?? true,
      password: '',
    });
    return SkillOk(`Model provider "${existing.name}" updated`);
  }

  // ── Settings ──

  private async handleGetSettings(): Promise<SkillResult> {
    const { useSettingsStore } = await import('@/stores/settings-store');
    const store = useSettingsStore.getState();
    return SkillOk('Current settings', {
      themeMode: store.themeMode,
      locale: store.locale ?? 'system',
      enableGlobalListener: store.enableGlobalListener,
      selfControlTrustMode: store.selfControlTrustMode ?? 'normal',
      defaultModelProviderId: store.defaultModelProviderId,
      disabledToolsCount: store.disabledTools.size,
      favoriteToolsCount: store.favoriteTools.size,
    });
  }

  private async handleUpdateSettings(params: Record<string, unknown>): Promise<SkillResult> {
    const { useSettingsStore } = await import('@/stores/settings-store');
    const store = useSettingsStore.getState();
    const changes: string[] = [];

    if (params.themeMode !== undefined) {
      const mode = params.themeMode as string;
      if (!['system', 'light', 'dark'].includes(mode)) {
        return SkillFail('Invalid themeMode. Must be: system, light, dark');
      }
      store.setThemeMode(mode as 'system' | 'light' | 'dark');
      changes.push(`theme → ${mode}`);
    }

    if (params.locale !== undefined) {
      const locale = params.locale as string;
      if (!['en', 'zh'].includes(locale)) {
        return SkillFail('Invalid locale. Must be: en, zh');
      }
      store.setLocale(locale);
      changes.push(`locale → ${locale}`);
    }

    if (params.enableGlobalListener !== undefined) {
      const enable = params.enableGlobalListener as boolean;
      store.setEnableGlobalListener(enable);
      changes.push(`globalListener → ${enable}`);
    }

    if (params.selfControlTrustMode !== undefined) {
      const mode = params.selfControlTrustMode as string;
      if (!['strict', 'normal', 'auto'].includes(mode)) {
        return SkillFail('Invalid selfControlTrustMode. Must be: strict, normal, auto');
      }
      store.setSelfControlTrustMode(mode as 'strict' | 'normal' | 'auto');
      changes.push(`selfControlTrustMode → ${mode}`);
    }

    if (changes.length === 0) {
      return SkillFail('No settings to update. Provide: themeMode, locale, enableGlobalListener, or selfControlTrustMode');
    }

    return SkillOk(`Settings updated: ${changes.join(', ')}`);
  }

  // ── Scheduled Tasks ──

  private async handleListScheduledTasks(): Promise<SkillResult> {
    const { getAllScheduledTasks } = await import('@/services/cache-service');
    const configs = await getAllScheduledTasks();
    const tasks = configs.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.trigger.type,
      enabled: c.enabled,
    }));
    return SkillOk(`Found ${tasks.length} scheduled tasks`, { tasks });
  }

  // ── MCP Management ──

  private async handleAddMcpServer(params: Record<string, unknown>): Promise<SkillResult> {
    const name = params.name as string;
    const url = params.url as string;
    if (!name || !url) return SkillFail('缺少参数：name 和 url');

    // 组装请求头：authorization 简写 + headers 对象
    const headers: Record<string, string> = { ...((params.headers as Record<string, string>) ?? {}) };
    const auth = params.authorization as string | undefined;
    if (auth) {
      headers['Authorization'] = auth.startsWith('Bearer ') ? auth : `Bearer ${auth}`;
    }

    const description = params.description as string | undefined;
    const { getApiBaseUrl } = await import('@/api/client');
    const res = await fetch(`${getApiBaseUrl()}/mcp/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ params: { name, description, url, headers } }),
    });
    const json = (await res.json()) as {
      ok: boolean;
      data?: { ok?: boolean; addedTools?: number; error?: string };
      error?: string;
    };
    if (!json.ok) return SkillFail(json.error ?? '添加 MCP 服务失败');
    if (!json.data?.ok) return SkillFail(json.data?.error ?? '添加 MCP 服务失败');

    // 刷新 MCP 工具列表，让新工具在下一次对话立即可用
    const { getBuiltinExecutor } = await import('@/skills/builtin-executor');
    const { refreshMcpTools } = await import('@/mcp/skill');
    await refreshMcpTools(getBuiltinExecutor());

    return SkillOk(`MCP 服务 "${name}" 已连接，新增 ${json.data.addedTools ?? 0} 个工具`, {
      name,
      addedTools: json.data.addedTools ?? 0,
    });
  }

  private async handleRemoveMcpServer(params: Record<string, unknown>): Promise<SkillResult> {
    const name = params.name as string;
    if (!name) return SkillFail('缺少参数：name');

    const { getApiBaseUrl } = await import('@/api/client');
    const res = await fetch(`${getApiBaseUrl()}/mcp/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ params: { name } }),
    });
    const json = (await res.json()) as {
      ok: boolean;
      data?: { ok?: boolean; error?: string };
      error?: string;
    };
    if (!json.ok) return SkillFail(json.error ?? '移除 MCP 服务失败');
    if (!json.data?.ok) return SkillFail(json.data?.error ?? '移除 MCP 服务失败');

    const { getBuiltinExecutor } = await import('@/skills/builtin-executor');
    const { refreshMcpTools } = await import('@/mcp/skill');
    await refreshMcpTools(getBuiltinExecutor());

    return SkillOk(`MCP 服务 "${name}" 已移除`);
  }

  private async handleListMcpServers(): Promise<SkillResult> {
    const { listMcpServers } = await import('@/mcp/skill');
    const servers = listMcpServers();
    if (servers.length === 0) {
      return SkillOk('暂无已连接的 MCP 服务', { servers: [] });
    }
    return SkillOk(`已连接的 MCP 服务（${servers.length} 个）`, { servers });
  }

  private async handleUseMcpServer(params: Record<string, unknown>): Promise<SkillResult> {
    const name = params.name as string;
    if (!name) return SkillFail('缺少参数：name');
    const enable = (params.enable as boolean | undefined) !== false;

    const { listMcpServers, enableMcpServer, disableMcpServer } = await import('@/mcp/skill');
    const servers = listMcpServers();
    const server = servers.find((s) => s.name === name);
    if (!server) {
      return SkillFail(`MCP 服务 "${name}" 不存在。可用服务：${servers.map((s) => s.name).join(', ') || '无'}`);
    }

    if (enable) {
      const tools = enableMcpServer(name);
      return SkillOk(`已启用 MCP 服务 "${name}"（${tools.length} 个工具）：${tools.map((t) => t.name).join(', ')}`, {
        name,
        enabled: true,
        tools: tools.map((t) => t.name),
      });
    }
    disableMcpServer(name);
    return SkillOk(`已停用 MCP 服务 "${name}"`, { name, enabled: false });
  }
}
