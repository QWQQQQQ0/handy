// AppEvolveSkill — 演化技能（app-evolve，自改能力，最高风险档）。
// STEP 6 批：系统提示读/改/重置（system_prompt_*）；STEP 5/7 追加装卸载与自改代码。
// 所有写操作走 runSelfAdmin：override=self-modify（任何模式都要人点头）、reset=dangerous。
// 设计文档: docs/SELF_CONTROL_PLAN.md（STEP 6）；结构规则见 docs/specs/system-prompt-structure.md
// 注意：本技能默认关门（skills 表 enabled=0），开启后才会注册进 executor。

import type { Skill, SkillTool, SkillResult } from './skill';
import { SkillOk, SkillFail } from './skill';
import { resolveSelfPath } from './app-observe';
import type { DangerLevel } from '@/services/self-admin/permission';

export class AppEvolveSkill implements Skill {
  id = 'app_evolve';
  name = 'App Evolve';
  nameCn = '自我演化';
  category = 'System';
  categoryCn = '系统';
  description = 'Self-evolution tools: read / override / reset the app\'s own system prompts (audited, reversible). Overrides are structurally validated to preserve protocol segments; every write keeps the old value in the audit log.';
  descriptionCn = '自我演化工具：读取/覆盖/重置应用自身的系统提示（可审计、可回滚）。覆盖前做结构校验保留协议段；每次写入旧值存入审计日志。';

  tools: SkillTool[] = [
    {
      name: 'system_prompt_list',
      description: 'List all system prompt scenarios with whether an override is active and its update time.',
      nameCn: '列出系统提示',
      descriptionCn: '列出全部系统提示场景及是否有覆盖、覆盖时间。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'system_prompt_get',
      description: 'Get the effective system prompt for a scenario (override if present, else factory default), with source marker and recent override history from the audit log.',
      nameCn: '读取系统提示',
      descriptionCn: '获取某场景生效中的系统提示（有覆盖返回覆盖文本，否则出厂默认），含来源标记与近期覆盖历史（来自审计日志）。',
      parameters: {
        type: 'object',
        properties: {
          scenario: { type: 'string', description: '场景 key（如 "chat"、"freeAgent"，system_prompt_list 可查）' },
          include_history: { type: 'boolean', description: '是否附带覆盖历史（默认 true）' },
        },
        required: ['scenario'],
      },
    },
    {
      name: 'system_prompt_override',
      description: 'Override a scenario\'s system prompt body at runtime (new sessions take effect immediately). Structural validation REJECTS text that drops placeholders ({menu}/{goal}/...) or tool-call protocol language. Old value is stored in the audit log for rollback.',
      nameCn: '覆盖系统提示',
      descriptionCn: '运行时覆盖某场景系统提示正文（新会话立即生效）。结构校验会拒绝丢失占位符（{menu}/{goal}/…）或工具调用协议语义的文本。旧值存入审计日志可回滚。',
      parameters: {
        type: 'object',
        properties: {
          scenario: { type: 'string', description: '场景 key（system_prompt_list 可查）' },
          text: { type: 'string', description: '覆盖正文（须保留原文占位符与工具协议语义）' },
        },
        required: ['scenario', 'text'],
      },
    },
    {
      name: 'system_prompt_reset',
      description: 'Remove the override for a scenario, falling back to the factory default prompt. The previous override stays in the audit log.',
      nameCn: '重置系统提示',
      descriptionCn: '删除某场景的覆盖，回落到出厂默认提示。之前的覆盖文本仍存于审计日志。',
      parameters: {
        type: 'object',
        properties: {
          scenario: { type: 'string', description: '场景 key' },
        },
        required: ['scenario'],
      },
    },
    // ── STEP 5：插件装卸载 ──
    {
      name: 'plugin_list',
      description: 'List currently loaded runtime plugins (id, name, version, tool names).',
      nameCn: '列出插件',
      descriptionCn: '列出当前已加载的运行时插件（id、名称、版本、工具名）。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'plugin_load',
      description: 'Load a plugin at runtime from a module path (or an inline config with tool implementations). Code is scanned for dangerous APIs (eval/Function/fetch/invoke/require) — findings are returned as warnings and require an explicit danger_ack retry before loading.',
      nameCn: '加载插件',
      descriptionCn: '运行时加载插件（模块路径或内联工具配置）。加载前扫描危险 API（eval/Function/fetch/invoke/require），命中会在结果中警告并要求 danger_ack 确认后才真正加载。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '插件模块路径（与 config 二选一）' },
          config: {
            type: 'object',
            description: '内联插件配置（与 path 二选一）',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              description: { type: 'string' },
              tools: { type: 'array', items: { type: 'object' } },
            },
          },
          danger_ack: { type: 'boolean', description: '确认危险 API 风险后重试时设为 true' },
        },
      },
    },
    {
      name: 'plugin_unload',
      description: 'Unload a runtime plugin by id. Its tools disappear from the tool list immediately.',
      nameCn: '卸载插件',
      descriptionCn: '按 id 卸载运行时插件，其工具立即从工具列表消失。',
      parameters: {
        type: 'object',
        properties: {
          plugin_id: { type: 'string', description: '插件 ID（plugin_list 可查）' },
        },
        required: ['plugin_id'],
      },
    },
    // ── STEP 5：功能包安装/卸载 ──
    {
      name: 'feature_install',
      description: 'Install a feature bundle (a directory with feature.json listing skills / promptOverrides / tasks). Idempotent — same name+version returns already_installed. See spec_get("feature-bundle") for the manifest format.',
      nameCn: '安装功能包',
      descriptionCn: '安装功能包（含 feature.json 的目录，声明 skills/promptOverrides/tasks）。幂等：同 name+version 二次安装返回 already_installed。清单格式见 spec_get("feature-bundle")。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '功能包目录路径（或 feature.json 文件路径）' },
        },
        required: ['path'],
      },
    },
    {
      name: 'feature_uninstall',
      description: 'Uninstall a feature bundle by name (reverse order: tasks → prompt overrides → skills). Built-in skills are protected (use toggle_skill); if custom Agents reference the feature\'s tools, the reference list is returned and you must update those Agents first.',
      nameCn: '卸载功能包',
      descriptionCn: '按名称卸载功能包（逆序：任务 → 提示覆盖 → 技能）。内置技能受保护（改用 toggle_skill）；若自定义 Agent 引用了其工具，返回引用清单需先改 Agent。格式见 spec_get("feature-bundle")。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '功能包名称（feature_list 可查）' },
        },
        required: ['name'],
      },
    },
    {
      name: 'feature_list',
      description: 'List installed feature bundles (name, version, installed_at, component counts).',
      nameCn: '列出功能包',
      descriptionCn: '列出已安装的功能包（名称、版本、安装时间、组件数）。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    // ── STEP 5：技能生命周期补齐 ──
    {
      name: 'skill_update',
      description: 'Update an existing user-defined skill from a new SKILL.md definition (same name/id), then re-register it. Format — see the SKILL.md files under src/skills/definitions/ as reference.',
      nameCn: '更新技能',
      descriptionCn: '用新的 SKILL.md 定义更新现有用户自定义技能（同 id），并重新注册。格式参照 src/skills/definitions/ 下的 SKILL.md。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '技能 ID' },
          skill_md: { type: 'string', description: '完整 SKILL.md 内容（YAML frontmatter）' },
          implementation: { type: 'string', description: '可选 skill 级 JS 实现体' },
        },
        required: ['id', 'skill_md'],
      },
    },
    {
      name: 'skill_rollback',
      description: 'Roll a user-defined skill back to a previous version from the code history (every skill_update snapshots the old version). Without to_version, undoes the LAST update. The rollback itself is recorded — it can be rolled back too.',
      nameCn: '技能回滚',
      descriptionCn: '把用户自定义技能回滚到历史版本（每次 skill_update 自动快照旧版本）。不传 to_version 则撤销最近一次更新。回滚本身也会入历史，可再反悔。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '技能 ID' },
          to_version: { type: 'number', description: '目标版本号（缺省=撤销最近一次更新）' },
        },
        required: ['id'],
      },
    },
    // ── 7c：源码级受控自更新（两段式：propose 只写不生效 → apply 构建生效） ──
    {
      name: 'code_propose_change',
      description: 'Propose a source code change WITHOUT applying it. Writes the diff to workspace/patches/<id>/ for review. Whitelist: src/skills/**, src/config/**, src/backend/**, src/{pages,components,services,stores}/**, python-engine/**. Changes under src-tauri/** must go through the release track (update tools). Requires dev mode or allowSelfCodeEdit setting.',
      nameCn: '提案代码变更',
      descriptionCn: '提案源码变更但不生效。diff 写入 workspace/patches/<id>/ 供审阅。白名单：src/skills/**、src/config/**、src/backend/**、src/{pages,components,services,stores}/**、python-engine/**。src-tauri/** 须走发布轨（update 工具）。需 dev 模式或开启 allowSelfCodeEdit。',
      parameters: {
        type: 'object',
        properties: {
          files: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: '文件路径（相对应用根）' },
                new_content: { type: 'string', description: '文件新全文内容' },
              },
              required: ['path', 'new_content'],
            },
            description: '要修改的文件列表（new_content 为修改后全文）',
          },
          reason: { type: 'string', description: '变更原因（审计/记录用）' },
        },
        required: ['files', 'reason'],
      },
    },
    {
      name: 'code_apply_change',
      description: 'Apply a proposed patch: backup originals → write files → run the build for the affected layers (python-engine no build / src/backend build-backend / src/** self-build or dev reload) → take effect via engine-restart / sidecar-restart / webview-reload. Build failure auto-restores the backup. Effects are deferred while a stream/recording/task is running (idle protection). ALWAYS requires user confirmation.',
      nameCn: '应用代码变更',
      descriptionCn: '应用提案的补丁：备份原文件 → 写入 → 按变更层构建（python-engine 免构建 / src/backend 走 build-backend / src/** 走 self-build 或 dev 热更）→ 分级生效（引擎重启 / sidecar 重启 / webview 刷新）。构建失败自动还原备份。有流式对话/录制/任务运行时生效段自动排队（空闲保护）。任何模式都需用户确认。',
      parameters: {
        type: 'object',
        properties: {
          patch_id: { type: 'string', description: '提案 ID（code_propose_change 返回）' },
        },
        required: ['patch_id'],
      },
    },
    {
      name: 'code_rollback',
      description: 'Roll back an applied patch: restore the backed-up originals → rebuild affected layers → same effect routing. As a last resort, self-build --revert restores the previous dist.',
      nameCn: '回滚代码变更',
      descriptionCn: '回滚已应用的补丁：还原备份原文件 → 重建受影响层 → 同款分级生效。极端情况下 self-build --revert 可恢复上一版 dist。',
      parameters: {
        type: 'object',
        properties: {
          patch_id: { type: 'string', description: '提案 ID' },
        },
        required: ['patch_id'],
      },
    },
    // ── 7d：发布轨自升级 ──
    {
      name: 'update_check',
      description: 'Check the release channel for updates: fetch the signed update-manifest and compare versions (package.json version + build_id). Configure the source first via settings_set updateManifestUrl.',
      nameCn: '检查更新',
      descriptionCn: '检查发布轨更新：拉取签名的 update-manifest 并比对版本（package.json version + build_id）。先用 settings_set updateManifestUrl 配置更新源。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'update_apply',
      description: 'Download and apply an update: sha256 + ed25519 signature verification, extract to update-staging, then a sidecar helper swaps directories after the app exits (old version → app-previous/) and relaunches. The app WILL restart into the new version. Built for native-layer (src-tauri) changes that cannot hot-patch.',
      nameCn: '应用更新',
      descriptionCn: '下载并应用升级包：sha256 + ed25519 验签 → 解压 update-staging → 旁路 helper 在应用退出后原子换目录（旧版入 app-previous/）并拉起新版。应用会重启到新版本。用于无法热更的原生层（src-tauri）变更。',
      parameters: {
        type: 'object',
        properties: {
          version: { type: 'string', description: '目标版本号（update_check 返回的 latest_version）' },
        },
        required: ['version'],
      },
    },
    {
      name: 'update_rollback',
      description: 'Roll back to the previous version kept in app-previous/ (created by update_apply). Swaps directories back via the sidecar helper and relaunches. The app WILL restart.',
      nameCn: '回滚版本',
      descriptionCn: '回滚到 app-previous/ 保留的上一版本（update_apply 留下的）。经旁路 helper 换回目录并重启。应用会重启。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  ];

  async execute(toolName: string, params: Record<string, unknown>): Promise<SkillResult> {
    try {
      switch (toolName) {
        case 'system_prompt_list':
          return this.guard('system_prompt_list', 'read', params, () => this.handleList());
        case 'system_prompt_get':
          return this.guard('system_prompt_get', 'read', params, () => this.handleGet(params));
        case 'system_prompt_override':
          return this.guard('system_prompt_override', 'self-modify', params, () => this.handleOverride(params));
        case 'system_prompt_reset':
          return this.guard('system_prompt_reset', 'dangerous', params, () => this.handleReset(params));
        // ── STEP 5：插件 ──
        case 'plugin_list':
          return this.guard('plugin_list', 'read', params, () => this.handlePluginList());
        case 'plugin_load':
          return this.guard('plugin_load', 'self-modify', params, () => this.handlePluginLoad(params));
        case 'plugin_unload':
          return this.guard('plugin_unload', 'self-modify', params, () => this.handlePluginUnload(params));
        // ── STEP 5：功能包 ──
        case 'feature_install':
          return this.guard('feature_install', 'self-modify', params, () => this.handleFeatureInstall(params));
        case 'feature_uninstall':
          return this.guard('feature_uninstall', 'dangerous', params, () => this.handleFeatureUninstall(params));
        case 'feature_list':
          return this.guard('feature_list', 'read', params, () => this.handleFeatureList());
        // ── STEP 5：技能生命周期 ──
        case 'skill_update':
          return this.guard('skill_update', 'self-modify', params, () => this.handleSkillUpdate(params));
        // ── 7a：技能代码版本化回滚 ──
        case 'skill_rollback':
          return this.guard('skill_rollback', 'self-modify', params, () => this.handleSkillRollback(params));
        // ── 7c：源码级受控自更新 ──
        case 'code_propose_change':
          return this.guard('code_propose_change', 'self-modify', params, () => this.handleCodePropose(params));
        case 'code_apply_change':
          return this.guard('code_apply_change', 'self-modify', params, () => this.handleCodeApply(params));
        case 'code_rollback':
          return this.guard('code_rollback', 'dangerous', params, () => this.handleCodeRollback(params));
        // ── 7d：发布轨自升级 ──
        case 'update_check':
          return this.guard('update_check', 'read', params, () => this.handleUpdateCheck());
        case 'update_apply':
          return this.guard('update_apply', 'self-modify', params, () => this.handleUpdateApply(params));
        case 'update_rollback':
          return this.guard('update_rollback', 'dangerous', params, () => this.handleUpdateRollback());
        default:
          return SkillFail(`Unknown tool: ${toolName}`);
      }
    } catch (e) {
      return SkillFail(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── Self-admin guard（同 system-config / app-manage 样板） ──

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

  // ── Handlers ──

  private async handleList(): Promise<SkillResult> {
    const {
      listPromptScenarios, listPromptOverrides, getDefaultPrompt,
    } = await import('@/services/system-prompt-overrides');
    const overrides = await listPromptOverrides();
    const byName = new Map(overrides.map((o) => [o.scenario, o]));
    const scenarios = listPromptScenarios().map((k) => ({
      scenario: k,
      default_chars: getDefaultPrompt(k).length,
      has_override: byName.has(k),
      override_updated_at: byName.get(k)?.updatedAt ?? null,
    }));
    return SkillOk(`共 ${scenarios.length} 个场景，${overrides.length} 个有覆盖`, {
      scenarios,
      override_count: overrides.length,
    });
  }

  private async handleGet(params: Record<string, unknown>): Promise<SkillResult> {
    const scenario = params.scenario as string;
    const includeHistory = params.include_history !== false;
    if (!scenario) return SkillFail('scenario is required');

    const {
      listPromptScenarios, resolvePrompt,
    } = await import('@/services/system-prompt-overrides');
    if (!listPromptScenarios().includes(scenario)) {
      return SkillFail(`未知场景: ${scenario}。用 system_prompt_list 查看全部`);
    }

    const eff = await resolvePrompt(scenario);
    const out: Record<string, unknown> = {
      scenario,
      source: eff.source,
      updated_at: eff.updatedAt ?? null,
      chars: eff.text.length,
      text: eff.text,
    };

    if (includeHistory) {
      try {
        const { queryAudit } = await import('@/services/self-admin');
        const rows = await queryAudit({ tool: 'system_prompt_override', limit: 20 });
        const history = rows
          .filter((r) => {
            try { return JSON.parse(r.params_json ?? '{}').scenario === scenario; } catch { return false; }
          })
          .map((r) => ({
            ts: r.ts,
            time: new Date(r.ts * 1000).toISOString(),
            confirmed: r.confirmed === 1,
            old_text: (() => {
              try { return JSON.parse(r.params_json ?? '{}').old_text ?? null; } catch { return null; }
            })(),
          }));
        out.history = history;
      } catch { out.history = []; }
    }

    return SkillOk(`系统提示 ${scenario}（来源=${eff.source}）`, out);
  }

  private async handleOverride(params: Record<string, unknown>): Promise<SkillResult> {
    const scenario = params.scenario as string;
    const text = params.text as string;
    if (!scenario || !text) return SkillFail('scenario 和 text 均必填');

    const {
      listPromptScenarios, getDefaultPrompt, getPromptOverride,
      setPromptOverride, validateOverride,
    } = await import('@/services/system-prompt-overrides');
    if (!listPromptScenarios().includes(scenario)) {
      return SkillFail(`未知场景: ${scenario}。用 system_prompt_list 查看全部`);
    }

    const original = getDefaultPrompt(scenario);
    const err = validateOverride(original, text);
    if (err) return SkillFail(err);

    const before = await getPromptOverride(scenario);
    // 旧值挂进 params → runSelfAdmin 落审计（天然版本历史）
    params.old_text = before?.text ?? null;

    await setPromptOverride(scenario, text);
    return SkillOk(
      `系统提示 ${scenario} 已覆盖（${text.length} 字符），新会话生效。旧值已入审计，可 audit_query({tool:"system_prompt_override"}) 回滚。`,
      {
        scenario,
        source: 'override',
        previous_source: before ? 'override' : 'default',
        chars: text.length,
      },
    );
  }

  private async handleReset(params: Record<string, unknown>): Promise<SkillResult> {
    const scenario = params.scenario as string;
    if (!scenario) return SkillFail('scenario is required');

    const { listPromptScenarios, getPromptOverride, resetPromptOverride } =
      await import('@/services/system-prompt-overrides');
    if (!listPromptScenarios().includes(scenario)) {
      return SkillFail(`未知场景: ${scenario}`);
    }

    const before = await getPromptOverride(scenario);
    if (!before) return SkillOk(`场景 ${scenario} 无覆盖，本就是出厂默认`, { scenario, changed: false });

    params.old_text = before.text; // 旧值进审计
    await resetPromptOverride(scenario);
    return SkillOk(`系统提示 ${scenario} 已重置为出厂默认（覆盖文本仍存审计日志）`, {
      scenario,
      changed: true,
      removed_chars: before.text.length,
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // STEP 5：插件装卸载
  // ══════════════════════════════════════════════════════════════════

  /** 危险 API 扫描（eval/Function/fetch/invoke/require） */
  private scanDangerousApis(code: string): string[] {
    const patterns: Array<{ re: RegExp; api: string }> = [
      { re: /\beval\s*\(/, api: 'eval' },
      { re: /new\s+Function\s*\(|[^.\w]Function\s*\(/, api: 'Function' },
      { re: /\bfetch\s*\(/, api: 'fetch' },
      { re: /\binvoke\s*\(/, api: 'invoke' },
      { re: /\brequire\s*\(/, api: 'require' },
    ];
    const hits: string[] = [];
    for (const { re, api } of patterns) {
      if (re.test(code) && !hits.includes(api)) hits.push(api);
    }
    return hits;
  }

  private async handlePluginList(): Promise<SkillResult> {
    const { getPluginLoader } = await import('./builtin-executor');
    const loader = getPluginLoader();
    const plugins = loader ? loader.getAllLoaded() : [];
    return SkillOk(`已加载 ${plugins.length} 个插件`, {
      plugins: plugins.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        tools: p.tools.map((t) => t.name),
      })),
    });
  }

  private async handlePluginLoad(params: Record<string, unknown>): Promise<SkillResult> {
    const path = params.path as string | undefined;
    const config = params.config as Record<string, unknown> | undefined;
    const dangerAck = params.danger_ack === true;
    if (!path && !config) return SkillFail('path 或 config 二选一必填');

    // ── 危险 API 扫描（load 前） ──
    let codeToScan = '';
    if (config) {
      const tools = (config.tools as Array<{ implementation?: string }>) ?? [];
      codeToScan = tools.map((t) => t.implementation ?? '').join('\n');
    } else if (path) {
      try {
        const { tryReadFile } = await import('./code-tools/helpers');
        const r = await tryReadFile(path);
        codeToScan = r.ok ? r.content : '';
      } catch { codeToScan = ''; }
    }
    const dangerous = codeToScan ? this.scanDangerousApis(codeToScan) : [];
    if (dangerous.length > 0 && !dangerAck) {
      return SkillOk(
        `⚠️ 插件代码扫描到危险 API：${dangerous.join(', ')}。` +
        `请向用户说明风险并确认；用户同意后重新调用并附加 danger_ack: true。`,
        {
          need_confirm: true,
          needs_user_input: true,
          dangerous_apis: dangerous,
          tool: 'plugin_load',
          message: `插件包含危险 API（${dangerous.join(', ')}），确认后加载`,
        },
      );
    }

    const { loadPluginFromPath, loadPluginFromConfig } = await import('./builtin-executor');
    let skill;
    if (path) {
      skill = await loadPluginFromPath(path);
    } else {
      skill = await loadPluginFromConfig(config as never);
    }
    return SkillOk(`插件已加载: ${skill.name}（${skill.tools.length} 个工具）`, {
      id: skill.id,
      name: skill.name,
      tools: skill.tools.map((t) => t.name),
      dangerous_apis: dangerous.length > 0 ? dangerous : undefined,
      warning: dangerous.length > 0 ? `已按 danger_ack 加载，含危险 API（${dangerous.join(', ')}）` : undefined,
    });
  }

  private async handlePluginUnload(params: Record<string, unknown>): Promise<SkillResult> {
    const pluginId = params.plugin_id as string;
    if (!pluginId) return SkillFail('plugin_id is required');

    const { getPluginLoader, unloadPlugin } = await import('./builtin-executor');
    const loader = getPluginLoader();
    const existing = loader?.getLoaded(pluginId);
    if (!existing) return SkillFail(`插件未加载: ${pluginId}`);
    const removed = { id: existing.id, name: existing.name, tools: existing.tools.map((t) => t.name) };

    await unloadPlugin(pluginId);
    return SkillOk(`插件已卸载: ${removed.name}（${removed.tools.length} 个工具已移除）`, { removed });
  }

  // ══════════════════════════════════════════════════════════════════
  // STEP 5：功能包（feature bundle）
  // ══════════════════════════════════════════════════════════════════

  private async handleFeatureInstall(params: Record<string, unknown>): Promise<SkillResult> {
    const pathIn = params.path as string;
    if (!pathIn) return SkillFail('path is required');

    // 解析 manifest 路径（支持目录或 feature.json 文件路径）
    const norm = pathIn.replace(/\\/g, '/').replace(/\/+$/, '');
    const manifestPath = norm.toLowerCase().endsWith('.json') ? norm : `${norm}/feature.json`;

    let raw: string;
    try {
      const { tryReadFile } = await import('./code-tools/helpers');
      const r = await tryReadFile(manifestPath);
      if (!r.ok) return SkillFail(`读取 feature.json 失败: ${r.error ?? manifestPath}`);
      raw = r.content;
    } catch (e) {
      return SkillFail(`读取 feature.json 失败: ${e instanceof Error ? e.message : String(e)}`);
    }

    let manifest: {
      name?: string; version?: string; description?: string;
      skills?: Array<{ md: string; js?: string }>;
      promptOverrides?: Record<string, string>;
      tasks?: Array<Record<string, unknown>>;
    };
    try {
      manifest = JSON.parse(raw);
    } catch (e) {
      return SkillFail(`feature.json 不是合法 JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!manifest.name || !manifest.version) return SkillFail('feature.json 必须含 name 与 version');

    const name = manifest.name;
    const version = manifest.version;

    // ── 幂等：同 name+version 已装 ──
    const { getDB } = await import('@/db');
    const db = await getDB();
    const existing = await db.query<{ name: string }>(
      'SELECT name FROM feature_installs WHERE name = ? AND version = ?', [name, version],
    );
    if (existing.length > 0) {
      return SkillOk(`功能包已安装（already_installed）: ${name}@${version}`, {
        status: 'already_installed', name, version,
      });
    }

    // ── 校验 skills 的 md 合法性（先全量解析，任一失败整包拒装） ──
    const { parseStandardSkillMd } = await import('./standard-md-parser');
    const bundleDir = manifestPath.replace(/\/[^/]+$/, '');
    const parsedSkills: Array<{ cfg: import('@/types/skill').UserSkillConfig; mdPath: string }> = [];
    for (const s of manifest.skills ?? []) {
      if (!s?.md) return SkillFail('skills[].md 必填');
      let mdContent: string;
      try {
        const { tryReadFile } = await import('./code-tools/helpers');
        const r = await tryReadFile(`${bundleDir}/${s.md}`.replace(/\/+/g, '/'));
        if (!r.ok) return SkillFail(`读取技能文件失败: ${s.md}`);
        mdContent = r.content;
      } catch (e) {
        return SkillFail(`读取技能文件失败 (${s.md}): ${e instanceof Error ? e.message : String(e)}`);
      }
      let sc;
      try {
        sc = parseStandardSkillMd(mdContent);
      } catch (e) {
        return SkillFail(`SKILL.md 解析失败 (${s.md})，整包拒装: ${e instanceof Error ? e.message : String(e)}`);
      }
      // 内置技能名保护：禁止功能包覆盖内置 id
      const { standardNameToLegacyId } = await import('./standard-md-parser');
      const legacyId = standardNameToLegacyId(sc.name);
      const isBuiltinId = ['code_tools','desktop_screen','desktop_uia','web_screen','phone_screen',
        'app_builder','office_doc','system_config','chat_tools','scheduler_tools','knowledge_tools',
        'app_observe','app_manage','app_evolve'].includes(legacyId);
      if (isBuiltinId) return SkillFail(`技能 "${sc.name}" 与内置技能冲突，整包拒装`);

      let jsImpl: string | undefined;
      if (s.js) {
        try {
          const { tryReadFile } = await import('./code-tools/helpers');
          const r = await tryReadFile(`${bundleDir}/${s.js}`.replace(/\/+/g, '/'));
          jsImpl = r.ok ? r.content : undefined;
        } catch { /* 无 js 实现 */ }
      }
      parsedSkills.push({
        mdPath: s.md,
        cfg: {
          id: crypto.randomUUID(),
          name: sc.name,
          description: sc.description,
          category: sc['x-i18n']?.category_cn ?? 'feature',
          tools: (sc.tools ?? []).map((t) => ({
            name: t.name, description: t.description,
            parameters: t.parameters ?? { type: 'object', properties: {} },
            returns: t.returns, nameCn: t.nameCn, descriptionCn: t.descriptionCn,
          })),
          builtin: false,
          nameCn: sc['x-i18n']?.name_cn,
          descriptionCn: sc['x-i18n']?.description_cn,
          categoryCn: sc['x-i18n']?.category_cn,
          usage: sc.usage,
          usageCn: sc['x-i18n']?.usage_cn,
          license: sc.license,
          compatibility: sc.compatibility,
          implementation: jsImpl ?? sc.implementation,
        },
      });
    }

    // ── 逐组件安装 ──
    const installed = {
      skills: [] as Array<{ id: string; name: string }>,
      tasks: [] as Array<{ id: string; name: string }>,
      prompt_overrides: [] as Array<{ scenario: string; old_override: string | null }>,
    };

    // 1) skills → createSkill + executor 注册
    for (const { cfg } of parsedSkills) {
      const { useSkillStore } = await import('@/stores/skill-store');
      await useSkillStore.getState().createSkill(cfg);
      try {
        const { getBuiltinExecutor } = await import('./builtin-executor');
        const { UserDefinedSkill } = await import('./user-defined');
        const executor = getBuiltinExecutor();
        if (executor.getSkill(cfg.id)) executor.unregister(cfg.id);
        const skill = new UserDefinedSkill(cfg);
        skill.setExecutor(executor);
        executor.register(skill);
      } catch { /* 注册失败不阻断记账 */ }
      installed.skills.push({ id: cfg.id, name: cfg.name });
    }

    // 2) promptOverrides（STEP 6 能力）
    const { listPromptScenarios, getPromptOverride, setPromptOverride, validateOverride, getDefaultPrompt } =
      await import('@/services/system-prompt-overrides');
    for (const [scenario, text] of Object.entries(manifest.promptOverrides ?? {})) {
      if (!listPromptScenarios().includes(scenario)) {
        console.warn(`[feature_install] 未知场景 ${scenario}，跳过 promptOverrides`);
        continue;
      }
      const err = validateOverride(getDefaultPrompt(scenario), text);
      if (err) {
        console.warn(`[feature_install] promptOverrides[${scenario}] 校验失败，跳过: ${err}`);
        continue;
      }
      const before = await getPromptOverride(scenario);
      await setPromptOverride(scenario, text);
      installed.prompt_overrides.push({ scenario, old_override: before?.text ?? null });
    }

    // 3) tasks → scheduledTaskManager.create
    for (const t of manifest.tasks ?? []) {
      try {
        const { scheduledTaskManager } = await import('@/services/watcher');
        const now = Math.floor(Date.now() / 1000);
        const taskId = crypto.randomUUID();
        await scheduledTaskManager.create({
          id: taskId,
          name: String(t.name ?? `${name} task`),
          enabled: t.enabled !== false,
          trigger: t.trigger as never,
          action: t.action as never,
          createdAt: now,
          updatedAt: now,
        });
        installed.tasks.push({ id: taskId, name: String(t.name ?? taskId) });
      } catch (e) {
        console.warn(`[feature_install] task 创建失败，跳过: ${e}`);
      }
    }

    // ── 记账 ──
    await db.execute(
      'INSERT INTO feature_installs (name, version, installed_at, manifest_json) VALUES (?,?,?,?)',
      [name, version, Math.floor(Date.now() / 1000), JSON.stringify({ manifest, installed })],
    );

    return SkillOk(
      `功能包已安装: ${name}@${version}（技能 ${installed.skills.length}、任务 ${installed.tasks.length}、提示覆盖 ${installed.prompt_overrides.length}）`,
      { status: 'installed', name, version, installed },
    );
  }

  private async handleFeatureUninstall(params: Record<string, unknown>): Promise<SkillResult> {
    const name = params.name as string;
    if (!name) return SkillFail('name is required');

    const { getDB } = await import('@/db');
    const db = await getDB();
    const rows = await db.query<{ name: string; version: string; manifest_json: string | null }>(
      'SELECT name, version, manifest_json FROM feature_installs WHERE name = ? ORDER BY installed_at DESC', [name],
    );
    if (rows.length === 0) return SkillFail(`功能包未安装: ${name}（feature_list 可查）`);

    type InstalledShape = {
      skills: Array<{ id: string; name: string }>;
      tasks: Array<{ id: string; name: string }>;
      prompt_overrides: Array<{ scenario: string; old_override: string | null }>;
    };
    const emptyInstalled: InstalledShape = { skills: [], tasks: [], prompt_overrides: [] };
    const records: Array<{ installed?: InstalledShape }> = rows.map((r) => {
      try { return JSON.parse(r.manifest_json ?? '{}') as { installed?: InstalledShape }; }
      catch { return {}; }
    });

    // ── 保护 1：内置技能拒绝卸载 ──
    for (const rec of records) {
      for (const s of rec.installed?.skills ?? []) {
        const builtin = await db.query<{ builtin: number }>('SELECT builtin FROM skills WHERE id = ?', [s.id]);
        if (builtin[0]?.builtin === 1) {
          return SkillFail(
            `拒绝卸载：技能 "${s.name}"（${s.id}）是内置技能。内置能力只能用 toggle_skill 禁用，不允许卸载。`,
          );
        }
      }
    }

    // ── 保护 2：自定义 Agent 引用检查 ──
    const toolNames = new Set<string>();
    for (const rec of records) {
      for (const s of rec.installed?.skills ?? []) {
        const row = await db.query<{ schema_json: string }>('SELECT schema_json FROM skills WHERE id = ?', [s.id]);
        try {
          const tools = JSON.parse(row[0]?.schema_json ?? '[]') as Array<{ name: string }>;
          for (const t of tools) toolNames.add(t.name);
        } catch { /* ignore */ }
      }
    }
    try {
      const { useAgentStore } = await import('@/stores/agent-store');
      await useAgentStore.getState().load();
      const agents = useAgentStore.getState().agents;
      const referrers: Array<{ agent: string; tools: string[] }> = [];
      for (const a of agents) {
        const hits = (a.toolNames ?? []).filter((t) => toolNames.has(t));
        if (hits.length > 0) referrers.push({ agent: a.name, tools: hits });
      }
      if (referrers.length > 0) {
        return SkillFail(
          `拒绝卸载：自定义 Agent 仍在引用本功能包的工具。请先用 agent_update 修改这些 Agent：\n` +
          referrers.map((r) => `- ${r.agent}: ${r.tools.join(', ')}`).join('\n'),
        );
      }
    } catch { /* agent-store 不可用则跳过引用检查 */ }

    // ── 逆序卸载：tasks → prompt_overrides → skills ──
    const removed = { tasks: 0, prompt_overrides: 0, skills: 0 };
    const { scheduledTaskManager } = await import('@/services/watcher');
    const { resetPromptOverride, setPromptOverride } = await import('@/services/system-prompt-overrides');
    const { useSkillStore } = await import('@/stores/skill-store');
    const { getBuiltinExecutor } = await import('./builtin-executor');

    for (const rec of records) {
      const inst = rec.installed ?? emptyInstalled;
      // tasks
      for (const t of [...inst.tasks].reverse()) {
        try { await scheduledTaskManager.remove(t.id); removed.tasks++; } catch { /* ignore */ }
      }
      // prompt_overrides：恢复旧覆盖（或回厂）
      for (const p of [...inst.prompt_overrides].reverse()) {
        try {
          if (p.old_override != null) await setPromptOverride(p.scenario, p.old_override);
          else await resetPromptOverride(p.scenario);
          removed.prompt_overrides++;
        } catch { /* ignore */ }
      }
      // skills
      for (const s of [...inst.skills].reverse()) {
        try {
          await useSkillStore.getState().deleteSkill(s.id);
          try { getBuiltinExecutor().unregister(s.id); } catch { /* ignore */ }
          removed.skills++;
        } catch { /* ignore */ }
      }
    }
    await db.execute('DELETE FROM feature_installs WHERE name = ?', [name]);

    return SkillOk(
      `功能包已卸载: ${name}（技能 ${removed.skills}、任务 ${removed.tasks}、提示覆盖 ${removed.prompt_overrides}）`,
      { name, removed, versions: rows.map((r) => r.version) },
    );
  }

  private async handleFeatureList(): Promise<SkillResult> {
    const { getDB } = await import('@/db');
    const db = await getDB();
    const rows = await db.query<{ name: string; version: string; installed_at: number; manifest_json: string | null }>(
      'SELECT name, version, installed_at, manifest_json FROM feature_installs ORDER BY installed_at DESC',
    );
    const features = rows.map((r) => {
      let counts = { skills: 0, tasks: 0, prompt_overrides: 0 };
      try {
        const parsed = JSON.parse(r.manifest_json ?? '{}') as { installed?: Record<string, unknown[]> };
        counts = {
          skills: parsed.installed?.skills?.length ?? 0,
          tasks: parsed.installed?.tasks?.length ?? 0,
          prompt_overrides: parsed.installed?.prompt_overrides?.length ?? 0,
        };
      } catch { /* ignore */ }
      return {
        name: r.name,
        version: r.version,
        installed_at: r.installed_at,
        installed_time: new Date(r.installed_at * 1000).toISOString(),
        components: counts,
      };
    });
    return SkillOk(`已安装 ${features.length} 个功能包`, { features });
  }

  // ══════════════════════════════════════════════════════════════════
  // STEP 5：技能生命周期补齐
  // ══════════════════════════════════════════════════════════════════

  private async handleSkillUpdate(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    const skillMd = params.skill_md as string;
    if (!id || !skillMd) return SkillFail('id 和 skill_md 均必填');

    const { useSkillStore } = await import('@/stores/skill-store');
    const store = useSkillStore.getState();
    const existing = store.allConfigs.find((c) => c.id === id);
    if (!existing) return SkillFail(`技能不存在或未启用: ${id}`);
    if (existing.builtin) return SkillFail(`内置技能 "${id}" 不允许 skill_update（只支持用户自定义技能）`);

    const { parseStandardSkillMd } = await import('./standard-md-parser');
    let sc;
    try {
      sc = parseStandardSkillMd(skillMd);
    } catch (e) {
      return SkillFail(`SKILL.md 解析失败: ${e instanceof Error ? e.message : String(e)}`);
    }

    const updated = {
      ...existing,
      name: sc.name,
      description: sc.description,
      tools: (sc.tools ?? []).map((t) => ({
        name: t.name, description: t.description,
        parameters: t.parameters ?? { type: 'object', properties: {} },
        returns: t.returns, nameCn: t.nameCn, descriptionCn: t.descriptionCn,
      })),
      implementation: (params.implementation as string | undefined) ?? sc.implementation,
      usage: sc.usage ?? existing.usage,
    };
    await store.updateSkill(updated);

    // executor 重注册（新工具定义立即生效）
    try {
      const { getBuiltinExecutor } = await import('./builtin-executor');
      const { UserDefinedSkill } = await import('./user-defined');
      const executor = getBuiltinExecutor();
      if (executor.getSkill(id)) executor.unregister(id);
      const skill = new UserDefinedSkill(updated);
      skill.setExecutor(executor);
      executor.register(skill);
    } catch { /* ignore */ }

    return SkillOk(
      `技能已更新: ${updated.name}（${updated.tools.length} 个工具），executor 已重注册`,
      { id, name: updated.name, tools: updated.tools.map((t) => t.name), previous_tools: existing.tools.map((t) => t.name) },
    );
  }

  // ── 7a：技能代码版本化回滚 ──

  private async handleSkillRollback(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    const toVersion = params.to_version as number | undefined;
    if (!id) return SkillFail('id is required');

    const { useSkillStore } = await import('@/stores/skill-store');
    const store = useSkillStore.getState();
    const existing = store.allConfigs.find((c) => c.id === id);
    if (!existing) return SkillFail(`技能不存在或未启用: ${id}`);
    if (existing.builtin) return SkillFail(`内置技能 "${id}" 无版本历史（只支持用户自定义技能）`);

    const { getDB } = await import('@/db');
    const db = await getDB();
    const all = await db.query<{ id: number; version: number; code: string; saved_at: number }>(
      'SELECT id, version, code, saved_at FROM skill_code_history WHERE skill_id = ? ORDER BY version DESC', [id],
    );
    const available = all.map((r) => r.version);
    if (all.length === 0) {
      return SkillFail(`技能 "${id}" 没有版本历史（只有经历过 skill_update 的技能才有快照）`);
    }

    const target = toVersion !== undefined ? all.find((r) => r.version === toVersion) : all[0];
    if (!target) {
      return SkillFail(`版本 ${toVersion} 不存在。可用版本：${available.join(', ')}`);
    }

    let snapshot: typeof existing;
    try {
      snapshot = JSON.parse(target.code) as typeof existing;
    } catch (e) {
      return SkillFail(`历史快照损坏: ${e instanceof Error ? e.message : String(e)}`);
    }

    // 回滚 = 用历史快照走 updateSkill（当前状态会自动再存历史——回滚可反悔）
    const restored = { ...snapshot, id };
    await store.updateSkill(restored);

    // executor 重注册（工具行为立即回到旧版）
    try {
      const { getBuiltinExecutor } = await import('./builtin-executor');
      const { UserDefinedSkill } = await import('./user-defined');
      const executor = getBuiltinExecutor();
      if (executor.getSkill(id)) executor.unregister(id);
      const skill = new UserDefinedSkill(restored);
      skill.setExecutor(executor);
      executor.register(skill);
    } catch { /* ignore */ }

    return SkillOk(
      `技能已回滚: ${restored.name} → v${target.version}（${restored.tools?.length ?? 0} 个工具，executor 已重注册）`,
      {
        id,
        name: restored.name,
        rolled_to_version: target.version,
        current_tools: (restored.tools ?? []).map((t) => t.name),
        available_versions: available,
        note: '回滚前的当前状态已存历史，可再次 skill_rollback 反悔',
      },
    );
  }

  // ══════════════════════════════════════════════════════════════════
  // 7c：源码级受控自更新（两段式：propose 只写不生效 → apply 构建生效）
  // ══════════════════════════════════════════════════════════════════

  private async handleCodePropose(params: Record<string, unknown>): Promise<SkillResult> {
    const gate = await selfCodeEditGate();
    if (gate) return SkillFail(gate);

    const files = params.files as Array<{ path?: string; new_content?: string }> | undefined;
    const reason = (params.reason as string) ?? '';
    if (!Array.isArray(files) || files.length === 0) return SkillFail('files 必须是非空数组');

    const resolved: Array<{ rel: string; abs: string; newContent: string; oldContent: string; created: boolean }> = [];
    for (const f of files) {
      const rawPath = String(f.path ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!rawPath) return SkillFail('files[].path 必填');
      if (typeof f.new_content !== 'string') return SkillFail(`files[].new_content 必填: ${rawPath}`);

      if (rawPath.startsWith('src-tauri/') || rawPath.includes('/src-tauri/')) {
        return SkillFail('原生层（src-tauri/**）不走自改通道——请走 7d 发布轨（update_check / update_apply 出签名升级包）。');
      }
      if (!PATCH_WHITELIST.some((re) => re.test(rawPath))) {
        return SkillFail(
          `路径不在自改白名单: ${rawPath}。允许：src/skills/**, src/config/**, src/backend/**, src/{pages,components,services,stores}/**, python-engine/**`,
        );
      }
      const rp = await resolveSelfPath(rawPath);
      if (!rp.ok) return SkillFail(rp.error);
      const rel = rp.abs.substring(rp.root.length + 1).replace(/\\/g, '/');

      let oldContent = '';
      let created = true;
      try {
        const { tryReadFile } = await import('./code-tools/helpers');
        const r = await tryReadFile(rp.abs);
        if (r.ok) { oldContent = r.content; created = false; }
      } catch { /* 新文件 */ }
      resolved.push({ rel, abs: rp.abs, newContent: String(f.new_content), oldContent, created });
    }

    const patchId = makePatchId();
    const layers = classifyLayers(resolved.map((f) => f.rel));
    const patch: PatchRecord = {
      id: patchId,
      reason,
      createdAt: Math.floor(Date.now() / 1000),
      files: resolved.map((f) => ({ path: f.rel, newContent: f.newContent })),
      createdFiles: resolved.filter((f) => f.created).map((f) => f.rel),
      layers,
      effects: layersToEffects(layers),
      status: 'proposed',
    };
    await savePatch(patch);

    const diffText = resolved.map((f) => makeDiff(f.rel, f.oldContent, f.newContent)).join('\n\n');
    return SkillOk(
      `提案已存档: ${patchId}（${resolved.length} 个文件，仅记录未生效）。确认 diff 无误后调用 code_apply_change({patch_id:"${patchId}"}) 生效。`,
      {
        patch_id: patchId,
        files: resolved.map((f) => f.rel),
        layers,
        planned_effects: patch.effects,
        diff: diffText.length > 6000 ? diffText.substring(0, 6000) + '\n...(截断)' : diffText,
      },
    );
  }

  private async handleCodeApply(params: Record<string, unknown>): Promise<SkillResult> {
    const gate = await selfCodeEditGate();
    if (gate) return SkillFail(gate);

    const patchId = params.patch_id as string;
    if (!patchId) return SkillFail('patch_id is required');
    const patch = await loadPatch(patchId);
    if (!patch) return SkillFail(`提案不存在: ${patchId}（code_propose_change 返回的 patch_id）`);
    if (patch.status === 'applied' || patch.status === 'pending-apply') {
      return SkillFail(`提案 ${patchId} 已应用过（状态 ${patch.status}）。先 code_rollback 才能重新应用。`);
    }

    // ── Apply 段：备份 → 写文件 ──
    const { wsRoot, backupDir } = await patchDirs(patchId);
    const { writeTextFile, readTextFile } = await import('@/services/project-workspace/fs');
    try {
      for (const f of patch.files) {
        const rp = await resolveSelfPath(f.path);
        if (!rp.ok) return SkillFail(`${f.path}: ${rp.error}`);
        let old = '';
        try { old = await readTextFile(rp.abs); } catch { /* 新文件，备份空串 */ }
        await writeTextFile(`${backupDir}/${f.path}`, old);
        await writeTextFile(rp.abs, f.newContent);
      }
    } catch (e) {
      // 写到一半失败：立刻还原已改的文件，绝不能把半成品留在盘上。
      // 否则 patch.status 仍是 'proposed'，回滚通道会以「未应用过」拒绝，半改文件就此锁死。
      await restoreBackups(patch, backupDir, readTextFile, writeTextFile);
      return SkillFail(
        `写文件中途失败，已还原已改动的文件：${e instanceof Error ? e.message : String(e)}`,
      );
    }

    // ── 构建（失败 → 自动还原备份）──
    const build = await runLayerBuilds(patch.layers);
    if (build.failed) {
      await restoreBackups(patch, backupDir, readTextFile, writeTextFile);
      return SkillFail(
        `构建失败，已自动还原备份（应用恢复可运行状态）。\n构建日志尾部：\n${build.errorTail}`,
      );
    }

    // ── Effect 段：分级生效（空闲保护）──
    patch.appliedAt = Math.floor(Date.now() / 1000);
    if (await isAppIdle()) {
      const effects = await runEffects(patch.effects);
      patch.status = 'applied';
      await savePatch(patch);
      return SkillOk(
        `补丁 ${patchId} 已应用并生效（${effects.join(', ')}）。webview-reload 将在本条结果送达后自动刷新。`,
        { patch_id: patchId, layers: patch.layers, build_logs: build.logs, effects, status: patch.status },
      );
    }
    patch.status = 'pending-apply';
    await savePatch(patch);
    scheduleEffectRetry(patchId, patch.effects);
    return SkillOk(
      `补丁 ${patchId} 已应用并构建完成；当前有会话/录制/任务在执行，生效操作已排队（空闲后自动执行，或下次启动自然生效）。`,
      { patch_id: patchId, layers: patch.layers, build_logs: build.logs, effects: patch.effects, status: 'pending-apply', queued: true },
    );
  }

  private async handleCodeRollback(params: Record<string, unknown>): Promise<SkillResult> {
    // 回滚是逃生通道：不做 dev/开关门控
    const patchId = params.patch_id as string;
    if (!patchId) return SkillFail('patch_id is required');
    const patch = await loadPatch(patchId);
    if (!patch) return SkillFail(`提案不存在: ${patchId}`);

    const { backupDir } = await patchDirs(patchId);
    const { writeTextFile, readTextFile, removeFile, pathExists } = await import('@/services/project-workspace/fs');
    // 'proposed' 通常是真没应用过；但写文件中途失败且自动还原也部分失败时，
    // 备份已在盘上而 status 仍是 'proposed' —— 逃生通道必须放行，不能把半改文件锁死。
    if (patch.status === 'proposed' && !(await pathExists(backupDir))) {
      return SkillFail(`提案 ${patchId} 未应用过，无需回滚`);
    }
    const restored: string[] = [];
    for (const f of patch.files) {
      const rp = await resolveSelfPath(f.path);
      if (!rp.ok) continue;
      if (patch.createdFiles?.includes(f.path)) {
        try { await removeFile(rp.abs); restored.push(`${f.path} (删除新建文件)`); } catch { /* ignore */ }
        continue;
      }
      try {
        const old = await readTextFile(`${backupDir}/${f.path}`);
        await writeTextFile(rp.abs, old);
        restored.push(f.path);
      } catch (e) {
        return SkillFail(`备份读取失败，回滚中止: ${f.path} — ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    const build = await runLayerBuilds(patch.layers);
    patch.status = 'rolled-back';
    await savePatch(patch);
    const effects = build.failed ? [] : await runEffects(patch.effects);
    return SkillOk(
      `补丁 ${patchId} 已回滚（还原 ${restored.length} 个文件）${build.failed ? '，但重建失败——请检查日志' : ''}。`,
      {
        patch_id: patchId,
        restored,
        build_logs: build.logs,
        error_tail: build.failed ? build.errorTail : undefined,
        effects,
        status: patch.status,
      },
    );
  }

  // ══════════════════════════════════════════════════════════════════
  // 7d：发布轨自升级（原生层/整包）
  // ══════════════════════════════════════════════════════════════════

  private async handleUpdateCheck(): Promise<SkillResult> {
    const { checkForUpdate } = await import('@/services/self-update');
    const r = await checkForUpdate();
    return SkillOk(
      r.upgradable
        ? `发现新版本 ${r.latest_version}（当前 ${r.current_version}${r.notes ? `，变更：${r.notes}` : ''}）`
        : `已是最新版本（${r.current_version}）`,
      r,
    );
  }

  private async handleUpdateApply(params: Record<string, unknown>): Promise<SkillResult> {
    const version = params.version as string;
    if (!version) return SkillFail('version is required');

    const { prepareUpgrade, exitAppForUpdate } = await import('@/services/self-update');
    const { message, plan } = await prepareUpgrade(version);
    // 退出主程序让 helper 换目录（延迟留出审计写入与响应送达时间）
    setTimeout(() => { exitAppForUpdate().catch(() => { /* ignore */ }); }, 800);
    return SkillOk(
      `${message}。应用将在约 1 秒后退出并重启到 ${version}。`,
      { version, mode: plan.mode, entries: plan.entries, note: 'helper 负责验签+换目录；篡改的包会被 sha256/签名校验拒绝' },
    );
  }

  private async handleUpdateRollback(): Promise<SkillResult> {
    const { prepareRollback, exitAppForUpdate } = await import('@/services/self-update');
    const { message, plan } = await prepareRollback();
    setTimeout(() => { exitAppForUpdate().catch(() => { /* ignore */ }); }, 800);
    return SkillOk(
      `${message}。应用将在约 1 秒后退出并回滚重启。`,
      { mode: plan.mode, entries: plan.entries },
    );
  }
}

// ══════════════════════════════════════════════════════════════════
// 7c 模块级工具（diff / 补丁存取 / 变更矩阵 / 构建 / 生效 / 空闲保护）
// ══════════════════════════════════════════════════════════════════

/** 自改路径白名单（相对应用根） */
const PATCH_WHITELIST = [
  /^src\/skills\//,
  /^src\/config\//,
  /^src\/backend\//,
  /^src\/pages\//,
  /^src\/components\//,
  /^src\/services\//,
  /^src\/stores\//,
  /^python-engine\//,
];

interface PatchRecord {
  id: string;
  reason: string;
  createdAt: number;
  files: Array<{ path: string; newContent: string }>;
  createdFiles?: string[];
  layers: string[];
  effects: string[];
  status: 'proposed' | 'applied' | 'pending-apply' | 'rolled-back';
  appliedAt?: number;
}

/** 7c 门控：dev 恒可用；正式版需 allowSelfCodeEdit 开关（默认关）。返回 null=放行 */
async function selfCodeEditGate(): Promise<string | null> {
  const isDev = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
  if (isDev) return null;
  try {
    const { useSettingsStore } = await import('@/stores/settings-store');
    if (useSettingsStore.getState().allowSelfCodeEdit) return null;
  } catch { /* fallthrough */ }
  return '自改代码通道默认关闭：需 dev 环境，或 settings_set({key:"allowSelfCodeEdit", value:true}) 开启后使用。';
}

function makePatchId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  // 秒级时间戳 + 随机后缀：同秒内两次 code_propose_change 不能撞 ID（撞了会覆盖同一个 patch.json）
  const rand = Math.random().toString(36).slice(2, 8);
  return `p-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${rand}`;
}

/** 变更层分类（矩阵核心） */
function classifyLayers(relPaths: string[]): string[] {
  const layers = new Set<string>();
  for (const p of relPaths) {
    if (p.startsWith('python-engine/')) layers.add('python-engine');
    else if (p.startsWith('src/backend/')) layers.add('backend');
    else layers.add('frontend');
  }
  return [...layers];
}

function layersToEffects(layers: string[]): string[] {
  const effects: string[] = [];
  if (layers.includes('python-engine')) effects.push('engine-restart');
  if (layers.includes('backend')) effects.push('sidecar-restart');
  if (layers.includes('frontend')) effects.push('webview-reload');
  return effects;
}

/** 前缀/后缀裁剪的最小 diff（典型单点修改输出干净 hunk） */
function makeDiff(rel: string, oldText: string, newText: string): string {
  if (oldText === newText) return `--- ${rel}\n(内容无变化)`;
  const a = oldText.split('\n');
  const b = newText.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const removed = a.slice(start, endA);
  const added = b.slice(start, endB);
  return [
    `--- a/${rel}`,
    `+++ b/${rel}`,
    `@@ -${start + 1},${removed.length} +${start + 1},${added.length} @@`,
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
  ].join('\n');
}

async function patchDirs(patchId: string): Promise<{ wsRoot: string; patchDir: string; backupDir: string }> {
  const { getWorkspaceDir } = await import('./code-tools/shell-utils');
  const wsRoot = (await getWorkspaceDir()).replace(/\\/g, '/').replace(/\/+$/, '');
  const patchDir = `${wsRoot}/patches/${patchId}`;
  return { wsRoot, patchDir, backupDir: `${patchDir}/backup` };
}

async function savePatch(patch: PatchRecord): Promise<void> {
  const { patchDir } = await patchDirs(patch.id);
  const { writeTextFile } = await import('@/services/project-workspace/fs');
  await writeTextFile(`${patchDir}/patch.json`, JSON.stringify(patch, null, 2));
}

async function loadPatch(patchId: string): Promise<PatchRecord | null> {
  try {
    const { patchDir } = await patchDirs(patchId);
    const { readTextFile } = await import('@/services/project-workspace/fs');
    return JSON.parse(await readTextFile(`${patchDir}/patch.json`)) as PatchRecord;
  } catch {
    return null;
  }
}

function tail(s: string, n = 800): string {
  return s.length > n ? '...' + s.slice(-n) : s;
}

/** 按变更层跑构建（矩阵）。dev 前端免构建（Vite 按需编译）；失败返回错误日志尾部 */
async function runLayerBuilds(layers: string[]): Promise<{ failed: boolean; errorTail?: string; logs: string[] }> {
  const logs: string[] = [];
  const rp = await resolveSelfPath('.');
  const root = rp.ok ? rp.root : '.';

  if (layers.includes('backend')) {
    const r = await (await import('./code-tools/shell-utils')).tryRunCommand(
      'node scripts/build-backend.cjs', root, 120000,
    );
    logs.push(`build-backend: exit=${r.exitCode}`);
    if (!r.ok || r.exitCode !== 0) return { failed: true, errorTail: tail(r.stderr || r.stdout || '(no output)'), logs };
  }
  if (layers.includes('frontend')) {
    const isDev = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;
    if (isDev) {
      logs.push('frontend: dev 模式（Vite 按需编译，免构建）');
    } else {
      const r = await (await import('./code-tools/shell-utils')).tryRunCommand(
        'node scripts/self-build.cjs --frontend-only', root, 300000,
      );
      logs.push(`self-build --frontend-only: exit=${r.exitCode}`);
      if (!r.ok || r.exitCode !== 0) return { failed: true, errorTail: tail(r.stderr || r.stdout || '(no output)'), logs };
    }
  }
  if (layers.includes('python-engine')) logs.push('python-engine: 免构建（engine-restart 生效）');
  return { failed: false, logs };
}

/** 构建失败还原：新建的文件删掉，改过的写回备份 */
async function restoreBackups(
  patch: PatchRecord,
  backupDir: string,
  readTextFile: (p: string) => Promise<string>,
  writeTextFile: (p: string, c: string) => Promise<void>,
): Promise<void> {
  const { removeFile } = await import('@/services/project-workspace/fs');
  for (const f of patch.files) {
    const rp = await resolveSelfPath(f.path);
    if (!rp.ok) continue;
    try {
      if (patch.createdFiles?.includes(f.path)) {
        await removeFile(rp.abs);
      } else {
        await writeTextFile(rp.abs, await readTextFile(`${backupDir}/${f.path}`));
      }
    } catch { /* 尽力还原 */ }
  }
}

/** Effect 段：engine-restart / sidecar-restart / webview-reload（延迟到结果送达后刷新） */
async function runEffects(effects: string[]): Promise<string[]> {
  const done: string[] = [];
  for (const e of effects) {
    try {
      if (e === 'engine-restart') {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('restart_python_engine');
        done.push('engine-restart ✓');
      } else if (e === 'sidecar-restart') {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('restart_backend_server');
        done.push('sidecar-restart ✓');
      } else if (e === 'webview-reload') {
        setTimeout(() => { try { location.reload(); } catch { /* ignore */ } }, 400);
        done.push('webview-reload(已排定)');
      }
    } catch (err) {
      done.push(`${e} ✗ (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return done;
}

/** 空闲判定：无流式对话 / 无录制 / 无调度任务执行 */
async function isAppIdle(): Promise<boolean> {
  try {
    const { useChatStore } = await import('@/stores/chat');
    const s = useChatStore.getState() as { _abortController?: AbortController | null };
    if (s._abortController) return false;
  } catch { /* 拿不到就当空闲 */ }
  try {
    const { unifiedRecorder } = await import('@/services/unified-recorder');
    if (unifiedRecorder.isRecording() && !unifiedRecorder.isPaused()) return false;
  } catch { /* ignore */ }
  try {
    const { scheduledTaskManager } = await import('@/services/watcher');
    if (scheduledTaskManager.getStates().some((x) => x.state.processing || x.state.status === 'triggered')) return false;
  } catch { /* ignore */ }
  return true;
}

/** 空闲保护：effect 排队，空闲后自动执行；约 10 分钟后放弃（下次启动自然生效） */
function scheduleEffectRetry(patchId: string, effects: string[], attempt = 0): void {
  if (attempt > 30) return;
  setTimeout(async () => {
    if (await isAppIdle()) {
      const done = await runEffects(effects);
      try {
        const patch = await loadPatch(patchId);
        if (patch && patch.status === 'pending-apply') {
          patch.status = 'applied';
          await savePatch(patch);
        }
      } catch { /* ignore */ }
      console.log(`[self-code] pending effects applied for ${patchId}:`, done);
    } else {
      scheduleEffectRetry(patchId, effects, attempt + 1);
    }
  }, 20000);
}
