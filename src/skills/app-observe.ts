// AppObserveSkill — 自我感知（app-observe，全部只读，read 级）。
// LLM 第一次能「看见」自己的运行状态：版本/技能/模型/DB 概览、引擎连接、
// 日志查询、token 用量、调度任务详情、配置快照（apiKey 脱敏）、审计日志。
// STEP 2.5 认知基建：spec_get（说明书按需加载）+ self_file_read / self_grep（自源码可见）。
// 设计文档: docs/SELF_CONTROL_PLAN.md（STEP 2 / 2.5）
// 注意：本技能默认关门（skills 表 enabled=0），开启后才会注册进 executor。

import type { Skill, SkillTool, SkillResult } from './skill';
import { SkillOk, SkillFail } from './skill';

// ── 说明书内联（L1）：docs/specs/*.md 构建期打进包，运行时零文件读取 ──
const SPEC_MODULES = import.meta.glob<string>(
  '../../docs/specs/*.md',
  { eager: true, query: '?raw', import: 'default' },
);

function specList(): Array<{ name: string; chars: number }> {
  return Object.entries(SPEC_MODULES).map(([path, content]) => {
    const m = /([^/]+)\.md$/.exec(path);
    return { name: m ? m[1] : path, chars: (content as string).length };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function specContent(name: string): string | null {
  for (const [path, content] of Object.entries(SPEC_MODULES)) {
    const m = /([^/]+)\.md$/.exec(path);
    if (m && m[1] === name) return content as string;
  }
  return null;
}

/**
 * 自源码路径解析（L2 作用域校验）——app-observe 自读与 app-evolve 自改共用：
 * 只允许访问应用安装目录（get_project_dir，含 docs/、src/）内部的文件，
 * 归一化 . / .. 后做前缀校验，拒绝一切路径穿越。
 */
export async function resolveSelfPath(path: unknown): Promise<{ ok: true; abs: string; root: string } | { ok: false; error: string }> {
  let root: string;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    root = (await invoke<string>('get_project_dir')).replace(/\\/g, '/').replace(/\/+$/, '');
  } catch {
    return { ok: false, error: 'self_file_read/self_grep 需要 Tauri 运行时（浏览器模式不可用）' };
  }
  let p = String(path ?? '').replace(/\\/g, '/');
  if (!p) return { ok: false, error: 'path is required' };
  // 相对路径 → 相对应用根
  if (!/^[a-zA-Z]:/.test(p) && !p.startsWith('/')) p = `${root}/${p}`;
  // 归一化 . 与 ..
  const parts: string[] = [];
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { parts.pop(); continue; }
    parts.push(seg);
  }
  const normalized = /^[a-zA-Z]:/.test(p) || p.startsWith('/') ? parts.join('/') : '/' + parts.join('/');
  const nl = normalized.toLowerCase();
  const rl = root.toLowerCase();
  if (nl !== rl && !nl.startsWith(rl + '/')) {
    return { ok: false, error: `路径越界：只允许访问应用目录内部（${root}）` };
  }
  return { ok: true, abs: normalized, root };
}

export class AppObserveSkill implements Skill {
  id = 'app_observe';
  name = 'App Observe';
  nameCn = '自我感知';
  category = 'System';
  categoryCn = '系统';
  description = 'Read-only self-observation tools: app status, engine status, log query, token usage, task detail, config dump (API keys redacted), audit log query. Use these to understand the app\'s own running state.';
  descriptionCn = '只读自我感知工具：应用状态、引擎状态、日志查询、token 用量、任务详情、配置快照（apiKey 脱敏）、审计日志查询。用于了解应用自身运行状态。';

  tools: SkillTool[] = [
    {
      name: 'app_status',
      description: 'Get the app\'s own status snapshot: version, enabled skill count, current trust mode, default model, and DB table row counts. Use this FIRST when asked "what is your status / what version are you / what is enabled".',
      nameCn: '应用状态',
      descriptionCn: '获取应用自身状态快照：版本、启用技能数、当前信任模式、默认模型、DB 各表行数概览。当被问"你什么状态/什么版本/启用了什么"时先用它。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'engine_status',
      description: 'Get engine/broker status: Python engine (prewarm result), browser extension connection, Playwright launch state. Use when diagnosing web/desktop automation failures.',
      nameCn: '引擎状态',
      descriptionCn: '获取引擎状态：Python 引擎（prewarm 结果）、浏览器扩展连接、Playwright 启动状态。排查网页/桌面自动化失败时使用。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'log_query',
      description: 'Query the app runtime log (app_logs table). Filter by level, keyword, source, or time range. Use to diagnose what happened recently ("why did X fail").',
      nameCn: '查询日志',
      descriptionCn: '查询应用运行日志（app_logs 表）。可按级别、关键词、来源、时间范围过滤。用于诊断最近发生了什么（"X 为什么失败"）。',
      parameters: {
        type: 'object',
        properties: {
          level: { type: 'string', enum: ['info', 'warn', 'error'], description: '按日志级别过滤' },
          keyword: { type: 'string', description: '按消息内容模糊匹配' },
          source: { type: 'string', description: '按事件来源过滤（如 scheduler / chat / recorder）' },
          since: { type: 'number', description: 'unix 秒，只查该时间之后' },
          limit: { type: 'number', description: '返回条数（默认 30，最大 100）' },
        },
      },
    },
    {
      name: 'token_usage',
      description: 'Aggregate LLM call usage by day and provider: call counts, message counts, estimated tokens. Data from llm_call_cache (cache perspective, tokens are estimates).',
      nameCn: 'Token 用量',
      descriptionCn: '按天/按提供商聚合 LLM 调用用量：调用次数、消息数、估算 token。数据来自 llm_call_cache（缓存视角，token 为估算值）。',
      parameters: {
        type: 'object',
        properties: {
          days: { type: 'number', description: '只统计最近 N 天（默认 7）' },
          group_by: { type: 'string', enum: ['day', 'provider', 'model'], description: '聚合维度（默认 day）' },
        },
      },
    },
    {
      name: 'task_detail',
      description: 'Get scheduled task runtime state: status, trigger count, last trigger time, last error, queue size. Without task_id returns a summary of all tasks.',
      nameCn: '任务详情',
      descriptionCn: '获取调度任务运行时状态：状态、触发次数、最近触发时间、最近错误、队列长度。不传 task_id 则返回全部任务概览。',
      parameters: {
        type: 'object',
        properties: {
          task_id: { type: 'string', description: '任务 ID（来自 list_scheduled_tasks）' },
        },
      },
    },
    {
      name: 'config_dump',
      description: 'Dump a snapshot of app configuration: settings, model providers (API keys redacted to ***), skill enablement. Never returns plaintext secrets.',
      nameCn: '配置快照',
      descriptionCn: '导出应用配置快照：设置、模型提供商（apiKey 脱敏为 ***）、技能启用情况。绝不返回明文密钥。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'audit_query',
      description: 'Query the self-admin audit log (tool calls with danger level, params, result summary, confirmed flag). Write-level and above operations are recorded automatically; read-level operations are not logged.',
      nameCn: '查询审计记录',
      descriptionCn: '查询自控审计日志（工具调用的危险等级、参数、结果摘要、是否经确认）。write 级及以上操作自动落库，read 级不落库。',
      parameters: {
        type: 'object',
        properties: {
          tool: { type: 'string', description: '按工具名过滤（如 "add_model"）' },
          level: { type: 'string', enum: ['read', 'write', 'dangerous', 'self-modify'], description: '按危险等级过滤' },
          since: { type: 'number', description: 'unix 秒，只查该时间之后的记录' },
          limit: { type: 'number', description: '返回条数（默认 50，最大 200）' },
        },
      },
    },
    // ── 认知基建（STEP 2.5）：说明书 + 自源码 ──
    {
      name: 'spec_get',
      description: 'Load one of the bundled spec documents (author manuals for writing valid configs / knowing where to change code). Without name, lists available specs. Available: code-map, build-ops, db-schema, task-config, agent-prompt, feature-bundle, system-prompt-structure. Call this BEFORE writing task configs, agent prompts, feature bundles, or code changes.',
      nameCn: '获取说明书',
      descriptionCn: '加载内置说明书（配置格式/改码地图的权威规格）。不传 name 列出全部。可用：code-map、build-ops、db-schema、task-config、agent-prompt、feature-bundle、system-prompt-structure。写任务配置、Agent 提示词、功能包或改代码前先查。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '说明书名（如 "task-config"）。省略则列出全部说明书清单' },
        },
      },
    },
    {
      name: 'self_file_read',
      description: 'Read a file from the app\'s own installation directory (source code, docs, specs). Scope-limited to the app directory — path traversal is rejected. Use for deep inspection of how the app itself works.',
      nameCn: '读自身文件',
      descriptionCn: '读取应用自身安装目录内的文件（源码、文档、说明书）。作用域限定应用目录内，路径穿越会被拒绝。用于深入查看应用自身实现。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '文件路径（相对应用根，如 "src/skills/system-config.ts"，或应用目录内绝对路径）' },
        },
        required: ['path'],
      },
    },
    {
      name: 'self_grep',
      description: 'Search the app\'s own source/docs by regex pattern (like grep_files but scoped to the app installation directory). Use to locate where a tool/feature is defined before proposing changes.',
      nameCn: '搜索自身源码',
      descriptionCn: '按正则在应用自身源码/文档中搜索（等价于作用域限定在应用目录的 grep_files）。用于在提出修改前定位工具/功能的定义位置。',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: '正则匹配模式' },
          glob: { type: 'string', description: '文件过滤 glob（如 "*.ts"、"src/skills/**"），可选' },
          max_results: { type: 'number', description: '最大匹配数（默认 50）' },
        },
        required: ['pattern'],
      },
    },
  ];

  async execute(toolName: string, params: Record<string, unknown>): Promise<SkillResult> {
    try {
      switch (toolName) {
        case 'app_status': return this.handleAppStatus();
        case 'engine_status': return this.handleEngineStatus();
        case 'log_query': return this.handleLogQuery(params);
        case 'token_usage': return this.handleTokenUsage(params);
        case 'task_detail': return this.handleTaskDetail(params);
        case 'config_dump': return this.handleConfigDump();
        case 'audit_query': return this.handleAuditQuery(params);
        case 'spec_get': return this.handleSpecGet(params);
        case 'self_file_read': return this.handleSelfFileRead(params);
        case 'self_grep': return this.handleSelfGrep(params);
        default: return SkillFail(`Unknown tool: ${toolName}`);
      }
    } catch (e) {
      return SkillFail(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── app_status ──

  private async handleAppStatus(): Promise<SkillResult> {
    // 版本（package.json）
    let version = 'unknown';
    try {
      const pkg = (await import('../../package.json')) as { default?: { version?: string }; version?: string };
      version = pkg.default?.version ?? pkg.version ?? 'unknown';
    } catch { /* 非打包环境忽略 */ }

    // 启用技能数 + 信任模式 + 默认模型
    let enabledSkills = 0;
    let trustMode = 'normal';
    let defaultModel: Record<string, unknown> | null = null;
    try {
      const { useSkillStore } = await import('@/stores/skill-store');
      enabledSkills = useSkillStore.getState().allConfigs.length;
    } catch { /* ignore */ }
    try {
      const { getTrustMode } = await import('@/services/self-admin');
      trustMode = getTrustMode();
    } catch { /* ignore */ }
    try {
      const { useModelConfigStore } = await import('@/stores/model-config-store');
      const p = useModelConfigStore.getState().defaultConfig();
      defaultModel = p ? { name: p.name, model: p.model, type: p.type } : null;
    } catch { /* ignore */ }

    // DB 表行数概览
    const tables = [
      'conversations', 'messages', 'skills', 'savedApps', 'scheduled_tasks',
      'app_logs', 'app_audit', 'kb_items', 'long_term_memory', 'agents',
    ];
    const tableRows: Record<string, number> = {};
    try {
      const { getDB } = await import('@/db');
      const db = await getDB();
      for (const t of tables) {
        try {
          const rows = await db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`);
          tableRows[t] = rows[0]?.n ?? 0;
        } catch { tableRows[t] = -1; }
      }
    } catch { /* ignore */ }

    // build_id（7d 版本记账：自构建轨）
    let buildId: number | string = '';
    try {
      const { tryReadFile } = await import('./code-tools/helpers');
      const r = await tryReadFile('build-id.json');
      if (r.ok) buildId = (JSON.parse(r.content) as { build_id?: number }).build_id ?? '';
    } catch { /* ignore */ }

    return SkillOk('App status snapshot', {
      version,
      build_id: buildId,
      enabled_skills: enabledSkills,
      self_control_trust_mode: trustMode,
      default_model: defaultModel,
      db_table_rows: tableRows,
    });
  }

  // ── engine_status ──

  private async handleEngineStatus(): Promise<SkillResult> {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const result: Record<string, unknown> = {};

      // Python 引擎（prewarm 会拉起/确认引擎进程）
      try {
        result.python_engine = await invoke<string>('prewarm_python_engine');
      } catch (e) {
        result.python_engine = `error: ${e instanceof Error ? e.message : String(e)}`;
      }

      // 浏览器扩展 / Playwright 状态
      try {
        result.browser = await invoke<Record<string, unknown>>('get_extension_status');
      } catch (e) {
        result.browser = { error: e instanceof Error ? e.message : String(e) };
      }

      return SkillOk('Engine status', result);
    } catch {
      return SkillFail('Engine status requires Tauri runtime (not available in browser mode)');
    }
  }

  // ── log_query ──

  private async handleLogQuery(params: Record<string, unknown>): Promise<SkillResult> {
    const level = params.level as string | undefined;
    const keyword = params.keyword as string | undefined;
    const source = params.source as string | undefined;
    const since = params.since as number | undefined;
    const limit = Math.min(Math.max(Number(params.limit) || 30, 1), 100);

    const cond: string[] = [];
    const args: unknown[] = [];
    if (level) { cond.push('level = ?'); args.push(level); }
    if (keyword) { cond.push('message LIKE ?'); args.push(`%${keyword}%`); }
    if (source) { cond.push('source = ?'); args.push(source); }
    if (since && since > 0) { cond.push('timestamp >= ?'); args.push(since); }
    const where = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
    args.push(limit);

    const { getDB } = await import('@/db');
    const db = await getDB();
    const rows = await db.query<{
      id: number; source: string; source_name: string | null; level: string;
      event: string; message: string; detail: string | null; timestamp: number;
    }>(
      `SELECT id, source, source_name, level, event, message, detail, timestamp
       FROM app_logs ${where} ORDER BY timestamp DESC, id DESC LIMIT ?`,
      args,
    );

    if (rows.length === 0) return SkillOk('没有匹配的日志。', { logs: [], total: 0 });

    const logs = rows.map((r) => ({
      id: r.id,
      time: new Date(r.timestamp * 1000).toISOString(),
      source: r.source_name ? `${r.source}:${r.source_name}` : r.source,
      level: r.level,
      event: r.event,
      message: r.message.length > 300 ? r.message.substring(0, 300) + '...' : r.message,
    }));
    return SkillOk(`共 ${logs.length} 条日志`, { logs, total: logs.length });
  }

  // ── token_usage ──

  private async handleTokenUsage(params: Record<string, unknown>): Promise<SkillResult> {
    const days = Math.max(Number(params.days) || 7, 1);
    const groupBy = (params.group_by as string) ?? 'day';
    const col = groupBy === 'provider' ? 'provider_type' : groupBy === 'model' ? 'model' : "date(created_at, 'unixepoch')";
    const since = Math.floor(Date.now() / 1000) - days * 86400;

    const { getDB } = await import('@/db');
    const db = await getDB();
    const rows = await db.query<Record<string, unknown>>(
      `SELECT ${col} AS grp,
              SUM(hit_count) AS calls,
              COUNT(*) AS unique_requests,
              SUM(message_count) AS messages,
              SUM(tool_count) AS tool_calls,
              SUM(LENGTH(response_text)) / 4 AS est_response_tokens
       FROM llm_call_cache
       WHERE created_at >= ?
       GROUP BY grp
       ORDER BY grp DESC`,
      [since],
    );

    if (rows.length === 0) {
      return SkillOk(`最近 ${days} 天没有 LLM 调用记录。`, { groups: [], total_days: days });
    }
    return SkillOk(`最近 ${days} 天 LLM 用量（按 ${groupBy} 聚合，token 为估算）`, {
      groups: rows,
      note: '数据来自 llm_call_cache（缓存视角）；est_response_tokens ≈ 响应字符数/4',
    });
  }

  // ── task_detail ──

  private async handleTaskDetail(params: Record<string, unknown>): Promise<SkillResult> {
    const taskId = params.task_id as string | undefined;
    const { scheduledTaskManager } = await import('@/services/watcher');
    const states = scheduledTaskManager.getStates();

    const matched = taskId
      ? states.filter(({ config }) => config.id === taskId)
      : states;

    if (taskId && matched.length === 0) {
      return SkillFail(`Task not found: ${taskId}`);
    }

    const tasks = matched.map(({ config, state }) => ({
      id: config.id,
      name: config.name,
      trigger_type: config.trigger.type,
      action_type: config.action.type,
      enabled: config.enabled,
      status: state.status,
      trigger_count: state.triggerCount,
      last_trigger_at: state.lastTriggerAt,
      last_check_at: state.lastCheckAt,
      last_error: state.lastError ?? null,
      queue_size: state.queueSize,
      processing: state.processing,
    }));

    return SkillOk(
      tasks.length === 0 ? '当前没有调度任务' : `共 ${tasks.length} 个任务`,
      { tasks },
    );
  }

  // ── config_dump ──

  private async handleConfigDump(): Promise<SkillResult> {
    const out: Record<string, unknown> = {};

    try {
      const { useSettingsStore } = await import('@/stores/settings-store');
      const s = useSettingsStore.getState();
      out.settings = {
        themeMode: s.themeMode,
        locale: s.locale,
        enableGlobalListener: s.enableGlobalListener,
        workspacePath: s.workspacePath,
        selfControlTrustMode: s.selfControlTrustMode ?? 'normal',
        pythonImportWhitelist: s.pythonImportWhitelist,
        disabledTools: [...s.disabledTools],
        favoriteTools: [...s.favoriteTools],
      };
    } catch { out.settings = null; }

    try {
      const { useModelConfigStore } = await import('@/stores/model-config-store');
      out.model_providers = useModelConfigStore.getState().providers.map((p) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        model: p.model,
        baseUrl: p.baseUrl,
        apiKey: '***', // 脱敏
        isDefault: p.isDefault,
        supportsTools: p.supportsTools,
        thinkingMode: p.thinkingMode ?? false,
        supportsMultimodal: p.supportsMultimodal ?? true,
      }));
    } catch { out.model_providers = null; }

    try {
      const { useSkillStore } = await import('@/stores/skill-store');
      out.skills = useSkillStore.getState().allConfigs.map((c) => ({
        id: c.id,
        name: c.name,
        builtin: c.builtin,
        tools: c.tools.length,
        exposedToAI: c.exposedToAI !== false,
      }));
    } catch { out.skills = null; }

    return SkillOk('Config snapshot (secrets redacted)', out);
  }

  // ── audit_query ──

  private async handleAuditQuery(params: Record<string, unknown>): Promise<SkillResult> {
    const { queryAudit } = await import('@/services/self-admin');
    const rows = await queryAudit({
      tool: params.tool as string | undefined,
      level: params.level as string | undefined,
      since: params.since as number | undefined,
      limit: params.limit as number | undefined,
    });
    if (rows.length === 0) {
      return SkillOk('审计记录为空（read 级操作不落库）。', { records: [], total: 0 });
    }
    const records = rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      time: new Date(r.ts * 1000).toISOString(),
      tool_name: r.tool_name,
      danger_level: r.danger_level,
      params: r.params_json ? JSON.parse(r.params_json) : null,
      result_summary: r.result_summary,
      confirmed: r.confirmed === 1,
      session_id: r.session_id,
    }));
    return SkillOk(`共 ${records.length} 条审计记录`, { records, total: records.length });
  }

  // ── spec_get（L1 说明书按需加载） ──

  private async handleSpecGet(params: Record<string, unknown>): Promise<SkillResult> {
    const name = params.name as string | undefined;
    const specs = specList();

    if (!name) {
      return SkillOk(
        `共 ${specs.length} 份说明书：\n` +
          specs.map((s) => `- ${s.name}（${s.chars} 字符）`).join('\n') +
          '\n用 spec_get({name}) 加载全文。',
        { specs },
      );
    }

    const content = specContent(name);
    if (content === null) {
      return SkillFail(`说明书不存在: ${name}。可用：${specs.map((s) => s.name).join(', ')}`);
    }
    return SkillOk(`说明书 ${name}（${content.length} 字符）`, { name, content });
  }

  // ── self_file_read（L2 自源码，只读） ──

  private async handleSelfFileRead(params: Record<string, unknown>): Promise<SkillResult> {
    const resolved = await resolveSelfPath(params.path);
    if (!resolved.ok) return SkillFail(resolved.error);

    try {
      const { tryReadFile } = await import('./code-tools/helpers');
      const result = await tryReadFile(resolved.abs);
      if (!result.ok) return SkillFail(`读取失败: ${result.error ?? resolved.abs}`);
      const MAX = 50000;
      const truncated = result.content.length > MAX;
      return SkillOk(
        `文件 ${resolved.abs}（${result.content.length} 字符${truncated ? `，已截断至 ${MAX}` : ''}）`,
        {
          path: resolved.abs,
          content: truncated ? result.content.substring(0, MAX) : result.content,
          truncated,
          total_chars: result.content.length,
        },
      );
    } catch (e) {
      return SkillFail(`读取失败: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── self_grep（L2 自源码搜索，只读） ──

  private async handleSelfGrep(params: Record<string, unknown>): Promise<SkillResult> {
    const pattern = params.pattern as string;
    if (!pattern) return SkillFail('pattern is required');

    const resolved = await resolveSelfPath('.');
    if (!resolved.ok) return SkillFail(resolved.error);

    try {
      const { trySearchFiles } = await import('./code-tools/shell-utils');
      const maxResults = Math.min(Math.max(Number(params.max_results) || 50, 1), 200);
      const result = await trySearchFiles(pattern, resolved.root, params.glob as string | undefined, false, maxResults, 1);
      if (!result.ok) return SkillFail(`搜索失败: ${result.error ?? 'unknown'}`);
      return SkillOk(`找到 ${result.matches.length} 处匹配（${result.method}）`, {
        matches: result.matches,
        count: result.matches.length,
        scope: resolved.root,
      });
    } catch (e) {
      return SkillFail(`搜索失败: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
