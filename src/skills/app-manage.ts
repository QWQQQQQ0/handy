// AppManageSkill — 运行时管理（app-manage，写运行时状态，STEP 3 第一批）。
// 设置全字段 / 调度全生命周期 / 会话管理 / 删除对称 / UI 与窗口控制。
// 所有写操作走 runSelfAdmin（权限分级 + 确认 + 审计）；read 级只读不落审计。
// 设计文档: docs/SELF_CONTROL_PLAN.md（STEP 3）
// 注意：本技能默认关门（skills 表 enabled=0），开启后才会注册进 executor。

import type { Skill, SkillTool, SkillResult } from './skill';
import { SkillOk, SkillFail } from './skill';
import type { DangerLevel } from '@/services/self-admin/permission';

export class AppManageSkill implements Skill {
  id = 'app_manage';
  name = 'App Manage';
  nameCn = '运行时管理';
  category = 'System';
  categoryCn = '系统';
  description = 'Runtime management tools: settings read/write, scheduled task lifecycle (update/pause/resume/run-now/log), conversation management, and symmetric deletes (skill/model/knowledge). Write operations are audited and gated by trust mode.';
  descriptionCn = '运行时管理工具：设置读写、调度任务生命周期（改/暂停/恢复/立即执行/日志）、会话管理、删除对称（技能/模型/知识条目）。写操作会审计并受信任模式门控。';

  tools: SkillTool[] = [
    // ── Settings ──
    {
      name: 'settings_get',
      description: 'Read application settings (all fields, or filter by keys). Includes themeMode, locale, enableGlobalListener, workspacePath, disabledTools, favoriteTools, pythonImportWhitelist, imageHdMode, selfControlTrustMode.',
      nameCn: '读取设置',
      descriptionCn: '读取应用设置（全字段或按 keys 过滤）：主题、语言、全局监听、工作区、禁用/收藏工具、Python 白名单、高清图像模式、自控信任模式。',
      parameters: {
        type: 'object',
        properties: {
          keys: { type: 'array', items: { type: 'string' }, description: '只读取指定字段（省略返回全部）' },
        },
      },
    },
    {
      name: 'settings_set',
      description: 'Update one application setting by key. Supported keys: themeMode (system/light/dark), locale (en/zh), enableGlobalListener (bool), workspacePath (string|null), disabledTools (string[]), favoriteTools (string[]), pythonImportWhitelist (string[]), imageHdMode (bool), selfControlTrustMode (strict/normal/auto). Superset of update_settings. Note: selfControlTrustMode changes are permission changes and always require confirmation.',
      nameCn: '写入设置',
      descriptionCn: '按键更新一项应用设置。支持：themeMode、locale、enableGlobalListener、workspacePath、disabledTools、favoriteTools、pythonImportWhitelist、imageHdMode、selfControlTrustMode。是 update_settings 的超集。注意：改 selfControlTrustMode 属权限变更，任何模式都需确认。',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', description: '设置键名（见 description 列表）' },
          value: { description: '新值（类型随 key 而定）' },
        },
        required: ['key', 'value'],
      },
    },
    // ── Scheduler ──
    {
      name: 'task_update',
      description: 'Update a scheduled task by patch (name, enabled, trigger, action, context). Only provided fields change. Config format: spec_get("task-config").',
      nameCn: '更新任务',
      descriptionCn: '按 patch 更新调度任务（name/enabled/trigger/action/context），只改提供的字段。配置格式见 spec_get("task-config")。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '任务 ID' },
          patch: {
            type: 'object',
            description: '要修改的字段子集（TaskConfig 结构，见 task-config 说明书）',
            properties: {
              name: { type: 'string' },
              enabled: { type: 'boolean' },
              trigger: { type: 'object' },
              action: { type: 'object' },
              context: { type: 'string' },
            },
          },
        },
        required: ['id', 'patch'],
      },
    },
    {
      name: 'task_pause',
      description: 'Pause a running scheduled task (stops polling/triggering, keeps it in the list). Use task_resume to continue.',
      nameCn: '暂停任务',
      descriptionCn: '暂停一个调度任务（停止轮询/触发，仍保留）。用 task_resume 恢复。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '任务 ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'task_resume',
      description: 'Resume a paused scheduled task.',
      nameCn: '恢复任务',
      descriptionCn: '恢复一个已暂停的调度任务。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '任务 ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'task_run_now',
      description: 'Immediately execute a scheduled task\'s action once (bypasses trigger/cooldown). For agent_execute tasks this starts a real agent run — use only when the user explicitly asks.',
      nameCn: '立即执行任务',
      descriptionCn: '立即执行一次任务动作（跳过触发条件/冷却）。agent_execute 类任务会真实起一个 Agent——仅在用户明确要求时使用。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '任务 ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'task_log',
      description: 'Get recent execution/event log entries for a scheduled task.',
      nameCn: '任务日志',
      descriptionCn: '获取调度任务最近的执行/事件日志。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '任务 ID' },
          limit: { type: 'number', description: '返回条数（默认 20，最大 100）' },
        },
        required: ['id'],
      },
    },
    // ── Conversations ──
    {
      name: 'conversation_list',
      description: 'List conversations with message counts and last update time.',
      nameCn: '列出会话',
      descriptionCn: '列出会话（消息数、最近更新时间）。',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '返回条数（默认 50，最大 200）' },
        },
      },
    },
    {
      name: 'conversation_create',
      description: 'Create a new empty conversation. Returns its id (usable as conversation_id in other tools).',
      nameCn: '新建会话',
      descriptionCn: '新建一个空会话，返回 id（可作为其他工具的 conversation_id）。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '会话标题（可选）' },
        },
      },
    },
    {
      name: 'conversation_rename',
      description: 'Rename a conversation.',
      nameCn: '重命名会话',
      descriptionCn: '重命名会话。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '会话 ID' },
          title: { type: 'string', description: '新标题' },
        },
        required: ['id', 'title'],
      },
    },
    {
      name: 'conversation_delete',
      description: 'Delete a conversation and ALL its messages. Irreversible. Returns the deleted content summary.',
      nameCn: '删除会话',
      descriptionCn: '删除会话及其全部消息。不可逆。返回被删内容清单。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '会话 ID' },
        },
        required: ['id'],
      },
    },
    // ── Symmetric deletes ──
    {
      name: 'skill_delete',
      description: 'Permanently delete a user-defined skill. Built-in skills are protected — use toggle_skill to disable them instead.',
      nameCn: '删除技能',
      descriptionCn: '永久删除用户自定义技能。内置技能受保护——请改用 toggle_skill 禁用。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '技能 ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'model_delete',
      description: 'Delete a model provider by id. Returns the deleted provider summary.',
      nameCn: '删除模型',
      descriptionCn: '按 id 删除模型提供商。返回被删提供商清单。',
      parameters: {
        type: 'object',
        properties: {
          provider_id: { type: 'string', description: '模型提供商 ID（list_models 可查）' },
        },
        required: ['provider_id'],
      },
    },
    {
      name: 'knowledge_update',
      description: 'Update a knowledge base item (title/content/tags/importance/status/type). Only provided fields change.',
      nameCn: '更新知识条目',
      descriptionCn: '更新知识库条目（title/content/tags/importance/status/type），只改提供的字段。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: '知识条目 ID' },
          patch: {
            type: 'object',
            description: '要修改的字段子集',
            properties: {
              title: { type: 'string' },
              content: { type: 'string' },
              tags: { type: 'array', items: { type: 'string' } },
              importance: { type: 'number' },
              status: { type: 'string' },
              type: { type: 'string' },
            },
          },
        },
        required: ['id', 'patch'],
      },
    },
    {
      name: 'knowledge_delete',
      description: 'Delete a knowledge base item and its vector chunks. Returns the deleted item summary.',
      nameCn: '删除知识条目',
      descriptionCn: '删除知识库条目及其向量分块。返回被删条目清单。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: '知识条目 ID' },
        },
        required: ['id'],
      },
    },
    // ── UI / Window ──
    {
      name: 'ui_navigate',
      description: 'Navigate the main window to an app page. Pages: chat, desktop, web, phone, models, skills, settings, apps, scheduled-tasks, knowledge, page-knowledge, agents, tasks, free-agent.',
      nameCn: '页面导航',
      descriptionCn: '主窗口跳转到指定页面。页面：chat、desktop、web、phone、models、skills、settings、apps、scheduled-tasks、knowledge、page-knowledge、agents、tasks、free-agent。',
      parameters: {
        type: 'object',
        properties: {
          page: { type: 'string', description: '页面名或路径（如 "skills" 或 "/skills"）' },
        },
        required: ['page'],
      },
    },
    {
      name: 'app_window_control',
      description: 'Control the main or float window. Actions: show, hide, toggle, focus, close. Float window is the floating assistant panel.',
      nameCn: '窗口控制',
      descriptionCn: '控制主窗口或浮窗。动作：show、hide、toggle、focus、close。浮窗是悬浮助手面板。',
      parameters: {
        type: 'object',
        properties: {
          window: { type: 'string', enum: ['main', 'float'], description: '目标窗口' },
          action: { type: 'string', enum: ['show', 'hide', 'toggle', 'focus', 'close'], description: '动作' },
        },
        required: ['window', 'action'],
      },
    },
    // ── STEP 4：项目子系统 ──
    {
      name: 'project_create',
      description: 'Create a workspace project (real folder with project.md / tools.json / sessions/). Persists to the app library so the Projects page shows it. Prompt writing guide: spec_get("agent-prompt").',
      nameCn: '创建项目',
      descriptionCn: '创建 workspace 项目（真实文件夹：project.md / tools.json / sessions/），落库后项目页可见。prompt 写法见 spec_get("agent-prompt")。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '项目名（成为目录名）' },
          goal: { type: 'string', description: '一句话目标摘要' },
          kind: { type: 'string', description: '项目类型（自由文本：写作/研究/自动化/软件/知识整理…，默认 generic）' },
          project_prompt: { type: 'string', description: '项目级 system prompt 正文（缺省自动生成模板）' },
          tools: { type: 'array', items: { type: 'string' }, description: '工具白名单（空数组=不限制）' },
          sessions: { type: 'array', items: { type: 'object' }, description: '会话划分 [{title, goal?}]（缺省单个默认会话）' },
        },
        required: ['name'],
      },
    },
    {
      name: 'project_list',
      description: 'List workspace projects (id, name, goal, kind, project_dir, session counts).',
      nameCn: '列出项目',
      descriptionCn: '列出 workspace 项目（id、名称、目标、类型、目录、会话数）。',
      parameters: {
        type: 'object',
        properties: {
          limit: { type: 'number', description: '返回条数（默认 50）' },
        },
      },
    },
    {
      name: 'project_activate',
      description: 'Set a project as the active project (UI state — the Projects page and project-scoped chat follow it).',
      nameCn: '激活项目',
      descriptionCn: '把某项目设为当前活跃项目（UI 状态——项目页与项目会话随之切换）。',
      parameters: {
        type: 'object',
        properties: {
          project_id: { type: 'string', description: '项目 ID' },
        },
        required: ['project_id'],
      },
    },
    {
      name: 'project_session_manage',
      description: 'Manage a project\'s sessions. Actions: create / rename / archive / delete. delete is irreversible (removes session record + its messages + prompt file).',
      nameCn: '管理项目会话',
      descriptionCn: '管理项目会话。动作：create / rename / archive / delete。delete 不可逆（会话记录 + 消息 + prompt 文件三级删除）。',
      parameters: {
        type: 'object',
        properties: {
          project_id: { type: 'string', description: '项目 ID' },
          action: { type: 'string', enum: ['create', 'rename', 'archive', 'delete'], description: '动作' },
          session_id: { type: 'string', description: '会话 ID（rename/archive/delete 必填）' },
          title: { type: 'string', description: '标题（create/rename 用）' },
        },
        required: ['project_id', 'action'],
      },
    },
    // ── STEP 4：录制器子系统 ──
    {
      name: 'recorder_control',
      description: 'Control the automation recorder. Actions: start (optional description), pause, resume, stop (returns the recorded session summary), cancel. After stop, use analyze_recording to get a reusable template.',
      nameCn: '录制器控制',
      descriptionCn: '控制自动化录制器。动作：start（可带描述）、pause、resume、stop（返回会话摘要）、cancel。stop 后用 analyze_recording 生成可复用模板。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'pause', 'resume', 'stop', 'cancel'], description: '动作' },
          description: { type: 'string', description: '录制描述（start 用）' },
          task_type: { type: 'string', enum: ['temporary', 'reusable'], description: '任务类型（start 用，默认 reusable）' },
        },
        required: ['action'],
      },
    },
    {
      name: 'recorder_status',
      description: 'Get recorder state: recording/paused flags, event count, duration, session id, available adapters.',
      nameCn: '录制器状态',
      descriptionCn: '获取录制器状态：录制中/暂停、事件数、时长、会话 id、可用适配器。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'analyze_recording',
      description: 'Analyze the recorded session into an automation template. mode=llm uses AI abstraction (needs model config), mode=local replays raw actions (instant, no AI). Returns the template JSON.',
      nameCn: '分析录制',
      descriptionCn: '把录制会话分析成自动化模板。mode=llm 智能泛化（需模型配置），mode=local 原样重放（秒出无 AI）。返回模板 JSON。',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['llm', 'local'], description: '分析模式（默认 llm）' },
          session_id: { type: 'string', description: '会话 ID（可选，缺省用最近一次录制的会话）' },
        },
      },
    },
    // ── STEP 4：能力学习器子系统 ──
    {
      name: 'capability_learn',
      description: 'Control the capability learner (learns UI element capabilities of a desktop app). Actions: start (needs hwnd + app_name), pause, resume, stop, auto (full-auto exploration, needs hwnd). Get hwnd via desktop_list_windows first.',
      nameCn: '能力学习',
      descriptionCn: '控制能力学习器（学习桌面应用 UI 元素能力）。动作：start（需 hwnd + app_name）、pause、resume、stop、auto（全自动探索，需 hwnd）。hwnd 先用 desktop_list_windows 获取。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'pause', 'resume', 'stop', 'auto'], description: '动作' },
          hwnd: { type: 'number', description: '目标窗口句柄（start/auto 必填）' },
          app_name: { type: 'string', description: '应用名（start 用）' },
        },
        required: ['action'],
      },
    },
    {
      name: 'capability_learn_status',
      description: 'Get capability learner status (idle/learning/paused), progress, and session info.',
      nameCn: '学习状态',
      descriptionCn: '获取能力学习器状态（空闲/学习中/暂停）、进度、会话信息。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'capability_list_discovered',
      description: 'List capabilities discovered in the current learning session (element automation id, role, capability, bounds).',
      nameCn: '已发现能力',
      descriptionCn: '列出当前学习会话已发现的元素能力（automation id、角色、能力、位置）。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    // ── STEP 4：自定义 Agent 子系统 ──
    {
      name: 'agent_create',
      description: 'Create a custom @agent (name, description, systemPrompt, toolNames). Writing guide: spec_get("agent-prompt"). Reserved names (computeruse/web/document/code/free) are rejected.',
      nameCn: '创建 Agent',
      descriptionCn: '创建自定义 @agent（名称、描述、systemPrompt、工具白名单）。写法见 spec_get("agent-prompt")。保留名（computeruse/web/document/code/free）不可用。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Agent 名（唯一，不能用保留名）' },
          description: { type: 'string', description: '简短用途描述' },
          system_prompt: { type: 'string', description: 'system prompt 正文（见 agent-prompt 说明书）' },
          tool_names: { type: 'array', items: { type: 'string' }, description: '工具白名单（缺省空=最小工具集）' },
        },
        required: ['name', 'system_prompt'],
      },
    },
    {
      name: 'agent_update',
      description: 'Update a custom agent (only provided fields change). systemPrompt changes are self-modification — audited.',
      nameCn: '更新 Agent',
      descriptionCn: '更新自定义 Agent（只改提供的字段）。systemPrompt 变更属自我修改——会被审计。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Agent ID' },
          name: { type: 'string' },
          description: { type: 'string' },
          system_prompt: { type: 'string' },
          tool_names: { type: 'array', items: { type: 'string' } },
        },
        required: ['id'],
      },
    },
    {
      name: 'agent_delete',
      description: 'Permanently delete a custom agent. Returns the deleted agent summary.',
      nameCn: '删除 Agent',
      descriptionCn: '永久删除自定义 Agent。返回被删 Agent 清单。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Agent ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'agent_list',
      description: 'List custom agents (id, name, description, enabled, tool count). Built-in @agents are not included.',
      nameCn: '列出 Agent',
      descriptionCn: '列出自定义 Agent（id、名称、描述、启用状态、工具数）。不含内置 @agent。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'agent_toggle',
      description: 'Enable or disable a custom agent. Disabled agents are not mentionable with @.',
      nameCn: '切换 Agent',
      descriptionCn: '启用/禁用自定义 Agent。禁用后不能被 @ 提及。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Agent ID' },
          enabled: { type: 'boolean', description: 'true 启用 / false 禁用' },
        },
        required: ['id', 'enabled'],
      },
    },
    // ── STEP 4：多 Agent 协作子系统 ──
    {
      name: 'multi_agent_start_project',
      description: 'Start a multi-agent collaboration project (4-phase pipeline: orchestrate → architect → develop → review/integrate). Long-running. modules optionally hints the module breakdown.',
      nameCn: '启动多 Agent 项目',
      descriptionCn: '启动多 Agent 协作项目（四阶段流水线：编排→架构→开发→评审/集成）。长时间运行。modules 可给出模块划分提示。',
      parameters: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: '项目需求/目标（完整描述）' },
          project_name: { type: 'string', description: '项目名（缺省从 goal 生成）' },
          modules: { type: 'array', items: { type: 'string' }, description: '模块划分提示（可选）' },
        },
        required: ['goal'],
      },
    },
    {
      name: 'multi_agent_task_tree',
      description: 'Get the task tree of a multi-agent project (modules, status, contracts, outputs).',
      nameCn: '多 Agent 任务树',
      descriptionCn: '获取多 Agent 项目的任务树（模块、状态、契约、产出）。',
      parameters: {
        type: 'object',
        properties: {
          project_name: { type: 'string', description: '项目名' },
        },
        required: ['project_name'],
      },
    },
    {
      name: 'multi_agent_resume',
      description: 'Resume a previously started multi-agent project (completed phases/tasks are skipped). Long-running.',
      nameCn: '恢复多 Agent 项目',
      descriptionCn: '恢复之前启动的多 Agent 项目（已完成阶段/任务自动跳过）。长时间运行。',
      parameters: {
        type: 'object',
        properties: {
          project_name: { type: 'string', description: '项目名' },
        },
        required: ['project_name'],
      },
    },
  ];

  async execute(toolName: string, params: Record<string, unknown>): Promise<SkillResult> {
    try {
      switch (toolName) {
        // ── Settings ──
        case 'settings_get':
          return this.guard('settings_get', 'read', params, () => this.handleSettingsGet(params));
        case 'settings_set': {
          // 以下键改的是「权限/信任系统本身」，任何信任模式都按 self-modify 把关：
          // - selfControlTrustMode：改权限系统本身
          // - updatePublicKey / updateManifestUrl：改自更新信任锚。若只给 write 级，
          //   normal 模式下无确认即可换掉公钥和 manifest 源，ed25519 验签整个被绕过
          //   （换公钥 → 换 manifest → update_apply → 用攻击者公钥"验签通过"）。
          // - allowSelfCodeEdit：给自己解锁自改代码这条危险通道。
          const SELF_MODIFY_KEYS = new Set([
            'selfControlTrustMode', 'updatePublicKey', 'updateManifestUrl', 'allowSelfCodeEdit',
          ]);
          const level: DangerLevel = SELF_MODIFY_KEYS.has(String(params.key)) ? 'self-modify' : 'write';
          return this.guard('settings_set', level, params, () => this.handleSettingsSet(params));
        }
        // ── Scheduler ──
        case 'task_update':
          return this.guard('task_update', 'write', params, () => this.handleTaskUpdate(params));
        case 'task_pause':
          return this.guard('task_pause', 'write', params, () => this.handleTaskPauseResume(params, true));
        case 'task_resume':
          return this.guard('task_resume', 'write', params, () => this.handleTaskPauseResume(params, false));
        case 'task_run_now':
          return this.guard('task_run_now', 'dangerous', params, () => this.handleTaskRunNow(params));
        case 'task_log':
          return this.guard('task_log', 'read', params, () => this.handleTaskLog(params));
        // ── Conversations ──
        case 'conversation_list':
          return this.guard('conversation_list', 'read', params, () => this.handleConversationList(params));
        case 'conversation_create':
          return this.guard('conversation_create', 'write', params, () => this.handleConversationCreate(params));
        case 'conversation_rename':
          return this.guard('conversation_rename', 'write', params, () => this.handleConversationRename(params));
        case 'conversation_delete':
          return this.guard('conversation_delete', 'dangerous', params, () => this.handleConversationDelete(params));
        // ── Symmetric deletes ──
        case 'skill_delete':
          return this.guard('skill_delete', 'dangerous', params, () => this.handleSkillDelete(params));
        case 'model_delete':
          return this.guard('model_delete', 'dangerous', params, () => this.handleModelDelete(params));
        case 'knowledge_update':
          return this.guard('knowledge_update', 'dangerous', params, () => this.handleKnowledgeUpdate(params));
        case 'knowledge_delete':
          return this.guard('knowledge_delete', 'dangerous', params, () => this.handleKnowledgeDelete(params));
        // ── UI / Window ──
        case 'ui_navigate':
          return this.guard('ui_navigate', 'write', params, () => this.handleUiNavigate(params));
        case 'app_window_control':
          return this.guard('app_window_control', 'write', params, () => this.handleWindowControl(params));
        // ── STEP 4：项目 ──
        case 'project_create':
          return this.guard('project_create', 'write', params, () => this.handleProjectCreate(params));
        case 'project_list':
          return this.guard('project_list', 'read', params, () => this.handleProjectList(params));
        case 'project_activate':
          return this.guard('project_activate', 'write', params, () => this.handleProjectActivate(params));
        case 'project_session_manage': {
          // 删除会话为 dangerous 级，其余 write
          const level: DangerLevel = params.action === 'delete' ? 'dangerous' : 'write';
          return this.guard('project_session_manage', level, params, () => this.handleProjectSessionManage(params));
        }
        // ── STEP 4：录制器 ──
        case 'recorder_control':
          return this.guard('recorder_control', 'write', params, () => this.handleRecorderControl(params));
        case 'recorder_status':
          return this.guard('recorder_status', 'read', params, () => this.handleRecorderStatus());
        case 'analyze_recording':
          return this.guard('analyze_recording', 'write', params, () => this.handleAnalyzeRecording(params));
        // ── STEP 4：能力学习器 ──
        case 'capability_learn':
          return this.guard('capability_learn', 'write', params, () => this.handleCapabilityLearn(params));
        case 'capability_learn_status':
          return this.guard('capability_learn_status', 'read', params, () => this.handleCapabilityStatus());
        case 'capability_list_discovered':
          return this.guard('capability_list_discovered', 'read', params, () => this.handleCapabilityDiscovered());
        // ── STEP 4：自定义 Agent ──
        case 'agent_create':
          return this.guard('agent_create', 'self-modify', params, () => this.handleAgentCreate(params));
        case 'agent_update':
          return this.guard('agent_update', 'self-modify', params, () => this.handleAgentUpdate(params));
        case 'agent_delete':
          return this.guard('agent_delete', 'self-modify', params, () => this.handleAgentDelete(params));
        case 'agent_list':
          return this.guard('agent_list', 'read', params, () => this.handleAgentList());
        case 'agent_toggle':
          return this.guard('agent_toggle', 'write', params, () => this.handleAgentToggle(params));
        // ── STEP 4：多 Agent 协作 ──
        case 'multi_agent_start_project':
          return this.guard('multi_agent_start_project', 'write', params, () => this.handleMultiAgentStart(params));
        case 'multi_agent_task_tree':
          return this.guard('multi_agent_task_tree', 'read', params, () => this.handleMultiAgentTree(params));
        case 'multi_agent_resume':
          return this.guard('multi_agent_resume', 'write', params, () => this.handleMultiAgentResume(params));
        default:
          return SkillFail(`Unknown tool: ${toolName}`);
      }
    } catch (e) {
      return SkillFail(`Error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── Self-admin guard（与 system-config 同款） ──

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

  // ── Settings ──

  private async handleSettingsGet(params: Record<string, unknown>): Promise<SkillResult> {
    const { useSettingsStore } = await import('@/stores/settings-store');
    const s = useSettingsStore.getState();
    let imageHdMode = false;
    try {
      const { isHdImageMode } = await import('@/utils/image');
      imageHdMode = isHdImageMode();
    } catch { /* ignore */ }

    const all: Record<string, unknown> = {
      themeMode: s.themeMode,
      locale: s.locale,
      enableGlobalListener: s.enableGlobalListener,
      workspacePath: s.workspacePath,
      disabledTools: [...s.disabledTools],
      favoriteTools: [...s.favoriteTools],
      pythonImportWhitelist: s.pythonImportWhitelist,
      imageHdMode,
      selfControlTrustMode: s.selfControlTrustMode ?? 'normal',
      allowSelfCodeEdit: s.allowSelfCodeEdit ?? false,
      updateManifestUrl: s.updateManifestUrl ?? '',
      updatePublicKey: s.updatePublicKey ? '***' : '',
      defaultModelProviderId: s.defaultModelProviderId,
    };

    const keys = params.keys as string[] | undefined;
    if (keys && keys.length > 0) {
      const filtered: Record<string, unknown> = {};
      for (const k of keys) {
        if (k in all) filtered[k] = all[k];
        else return SkillFail(`未知设置键: ${k}。可用：${Object.keys(all).join(', ')}`);
      }
      return SkillOk('Settings (filtered)', filtered);
    }
    return SkillOk('Current settings', all);
  }

  private async handleSettingsSet(params: Record<string, unknown>): Promise<SkillResult> {
    const key = params.key as string;
    const value = params.value;
    if (!key) return SkillFail('key is required');

    const { useSettingsStore } = await import('@/stores/settings-store');
    const store = useSettingsStore.getState();

    switch (key) {
      case 'themeMode': {
        if (!['system', 'light', 'dark'].includes(value as string)) return SkillFail('themeMode 必须是 system/light/dark');
        store.setThemeMode(value as 'system' | 'light' | 'dark');
        break;
      }
      case 'locale': {
        if (value !== null && !['en', 'zh'].includes(value as string)) return SkillFail('locale 必须是 en/zh/null');
        store.setLocale(value as string | null);
        break;
      }
      case 'enableGlobalListener': {
        store.setEnableGlobalListener(Boolean(value));
        break;
      }
      case 'workspacePath': {
        store.setWorkspacePath((value as string) ?? null);
        // 同步刷新工具描述中的工作区路径
        try {
          const { updateWorkspacePath } = await import('@/skills/builtin-executor');
          await updateWorkspacePath();
        } catch { /* ignore */ }
        break;
      }
      case 'disabledTools': {
        if (!Array.isArray(value)) return SkillFail('disabledTools 必须是字符串数组');
        const want = new Set(value as string[]);
        for (const t of [...store.disabledTools]) if (!want.has(t)) store.enableTool(t);
        for (const t of want) store.disableTool(t);
        break;
      }
      case 'favoriteTools': {
        if (!Array.isArray(value)) return SkillFail('favoriteTools 必须是字符串数组');
        store.setFavoriteTools(new Set(value as string[]));
        break;
      }
      case 'pythonImportWhitelist': {
        if (!Array.isArray(value)) return SkillFail('pythonImportWhitelist 必须是字符串数组');
        store.setPythonImportWhitelist(value as string[]);
        break;
      }
      case 'imageHdMode': {
        const { setHdImageMode } = await import('@/utils/image');
        setHdImageMode(Boolean(value));
        break;
      }
      case 'selfControlTrustMode': {
        if (!['strict', 'normal', 'auto'].includes(value as string)) return SkillFail('selfControlTrustMode 必须是 strict/normal/auto');
        store.setSelfControlTrustMode(value as 'strict' | 'normal' | 'auto');
        break;
      }
      case 'allowSelfCodeEdit': {
        // 自改代码开关（7c）：开启本身是给自己解锁危险通道，按权限变更把关
        store.setAllowSelfCodeEdit(Boolean(value));
        break;
      }
      case 'updateManifestUrl': {
        store.setUpdateManifestUrl(String(value ?? ''));
        break;
      }
      case 'updatePublicKey': {
        store.setUpdatePublicKey(String(value ?? ''));
        break;
      }
      default:
        return SkillFail(`未知设置键: ${key}。支持：themeMode, locale, enableGlobalListener, workspacePath, disabledTools, favoriteTools, pythonImportWhitelist, imageHdMode, selfControlTrustMode, allowSelfCodeEdit, updateManifestUrl, updatePublicKey`);
    }
    return SkillOk(`设置已更新: ${key} → ${JSON.stringify(value)}`, { key, value });
  }

  // ── Scheduler ──

  private async handleTaskUpdate(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    const patch = params.patch as Record<string, unknown> | undefined;
    if (!id) return SkillFail('id is required');
    if (!patch || typeof patch !== 'object') return SkillFail('patch is required (object)');

    const { scheduledTaskManager } = await import('@/services/watcher');
    const states = scheduledTaskManager.getStates();
    const target = states.find((t) => t.config.id === id);
    if (!target) {
      // 可能未加载进 loop（如 enabled=0 的任务）——update 内部会从 DB 找
    }

    const before = target ? { name: target.config.name, enabled: target.config.enabled, trigger: target.config.trigger, action_type: target.config.action.type } : null;
    await scheduledTaskManager.update(id, patch as never);
    return SkillOk(`任务已更新: ${id}`, {
      id,
      before,
      patch_fields: Object.keys(patch),
    });
  }

  private async handleTaskPauseResume(params: Record<string, unknown>, pause: boolean): Promise<SkillResult> {
    const id = params.id as string;
    if (!id) return SkillFail('id is required');

    const { scheduledTaskManager } = await import('@/services/watcher');
    // 持久化 enabled 标志 + 运行态开关（update 的 enabled 分支会 start/stop）
    await scheduledTaskManager.update(id, { enabled: !pause } as never);
    return SkillOk(`任务已${pause ? '暂停' : '恢复'}: ${id}`, { id, enabled: !pause });
  }

  private async handleTaskRunNow(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    if (!id) return SkillFail('id is required');

    const { scheduledTaskManager } = await import('@/services/watcher');
    const states = scheduledTaskManager.getStates();
    const target = states.find((t) => t.config.id === id);
    if (!target) return SkillFail(`任务不存在或未加载: ${id}`);

    const config = target.config;
    const action = config.action;

    // 构造与 base-watcher 相同的 ActionContext（无 triggerResult、无 signal）
    let toolFilter: Set<string> | undefined;
    if (action.type === 'agent_execute') {
      const mode = action.toolMode;
      if (mode === 'none') toolFilter = new Set();
      else if (mode === 'favorites') {
        const { useSettingsStore } = await import('@/stores/settings-store');
        toolFilter = useSettingsStore.getState().favoriteTools;
      } else if (mode === 'custom' && action.customTools) toolFilter = new Set(action.customTools);
    }

    const { executeAction } = await import('@/services/scheduler/action-executor');
    const result = await executeAction(action, {
      taskId: config.id,
      taskName: config.name,
      goalTemplate: action.type === 'agent_execute' ? action.goalTemplate : undefined,
      notifyTemplate: action.type === 'notify' ? action.notifyTemplate : undefined,
      context: config.context,
      variables: {},
      toolFilter,
    });

    return SkillOk(
      `任务 ${config.name} 立即执行${result.success ? '成功' : '失败'}（${result.duration}ms）: ${result.executionSummary ?? result.detail ?? ''}`,
      {
        task_id: id,
        name: config.name,
        action_type: action.type,
        success: result.success,
        duration: result.duration,
        summary: result.executionSummary ?? null,
        detail: result.detail ?? null,
      },
    );
  }

  private async handleTaskLog(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    if (!id) return SkillFail('id is required');
    const limit = Math.min(Math.max(Number(params.limit) || 20, 1), 100);

    const { getDB } = await import('@/db');
    const db = await getDB();
    const rows = await db.query<{
      id: number; level: string; event: string; message: string; timestamp: number;
    }>(
      `SELECT id, level, event, message, timestamp FROM app_logs
       WHERE source = 'watcher' AND source_id = ?
       ORDER BY timestamp DESC, id DESC LIMIT ?`,
      [id, limit],
    );
    const logs = rows.map((r) => ({
      id: r.id,
      time: new Date(r.timestamp * 1000).toISOString(),
      level: r.level,
      event: r.event,
      message: r.message.length > 200 ? r.message.substring(0, 200) + '...' : r.message,
    }));
    return SkillOk(logs.length === 0 ? '该任务暂无日志' : `共 ${logs.length} 条日志`, { logs, total: logs.length });
  }

  // ── Conversations ──

  private async handleConversationList(params: Record<string, unknown>): Promise<SkillResult> {
    const limit = Math.min(Math.max(Number(params.limit) || 50, 1), 200);
    const { getDB } = await import('@/db');
    const db = await getDB();
    const rows = await db.query<{
      id: string; title: string; updated_at: string; msg_count: number;
    }>(
      `SELECT c.id, c.title, c.updated_at,
              (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS msg_count
       FROM conversations c ORDER BY c.updated_at DESC LIMIT ?`,
      [limit],
    );
    return SkillOk(`共 ${rows.length} 个会话`, {
      conversations: rows.map((r) => ({
        id: r.id,
        title: r.title,
        updated_at: r.updated_at,
        message_count: r.msg_count,
      })),
    });
  }

  private async handleConversationCreate(params: Record<string, unknown>): Promise<SkillResult> {
    const title = (params.title as string) ?? '新会话';
    const { getDB } = await import('@/db');
    const db = await getDB();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.execute(
      'INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      [id, title, now, now],
    );
    return SkillOk(`会话已创建: ${title}`, { id, title, created_at: now });
  }

  private async handleConversationRename(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    const title = params.title as string;
    if (!id || !title) return SkillFail('id 和 title 均必填');
    const { getDB } = await import('@/db');
    const db = await getDB();
    const rows = await db.query<{ id: string; title: string }>('SELECT id, title FROM conversations WHERE id = ?', [id]);
    if (rows.length === 0) return SkillFail(`会话不存在: ${id}`);
    await db.execute('UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?', [title, new Date().toISOString(), id]);
    return SkillOk(`会话已重命名: "${rows[0].title}" → "${title}"`, { id, old_title: rows[0].title, new_title: title });
  }

  private async handleConversationDelete(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    if (!id) return SkillFail('id is required');
    const { getDB } = await import('@/db');
    const db = await getDB();

    // 先查后删：返回将删内容清单
    const convs = await db.query<{ id: string; title: string }>('SELECT id, title FROM conversations WHERE id = ?', [id]);
    const countRow = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', [id]);
    if (convs.length === 0 && (countRow[0]?.n ?? 0) === 0) return SkillFail(`会话不存在: ${id}`);

    const msgCount = countRow[0]?.n ?? 0;

    // workspace 项目会话（conversation_id = project_sessions.id）必须走深度删除：
    // 只删 messages/conversations 会让 project_sessions 行、sessions/*.md 留成孤儿。
    const ps = await db.query<{ project_id: string; prompt_path: string }>(
      'SELECT project_id, prompt_path FROM project_sessions WHERE id = ?', [id],
    );
    let projectSession = false;
    if (ps.length > 0) {
      projectSession = true;
      const { deleteProjectSessionDeep } = await import('@/services/project-workspace/sessions');
      const proj = await db.query<{ project_dir: string }>(
        'SELECT project_dir FROM savedApps WHERE id = ?', [ps[0].project_id],
      );
      await deleteProjectSessionDeep({
        sessionId: id,
        projectDir: proj[0]?.project_dir || undefined,
        promptPath: ps[0].prompt_path || undefined,
      });
    } else {
      await db.execute('DELETE FROM messages WHERE conversation_id = ?', [id]);
      await db.execute('DELETE FROM conversations WHERE id = ?', [id]);
    }

    // 上下文归档两条路都要清（context_archives 无外键级联，不清就永远堆在库里）
    const { deleteConversationArchives } = await import('@/services/context-compaction');
    await deleteConversationArchives(id);

    return SkillOk(`会话已删除: "${convs[0]?.title ?? id}"（含 ${msgCount} 条消息${projectSession ? '，含项目会话记录与 prompt 文件' : ''}）`, {
      id,
      deleted_title: convs[0]?.title ?? null,
      deleted_messages: msgCount,
      project_session: projectSession,
    });
  }

  // ── Symmetric deletes ──

  private async handleSkillDelete(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    if (!id) return SkillFail('id is required');

    const { useSkillStore } = await import('@/stores/skill-store');
    const store = useSkillStore.getState();
    const cfg = store.allConfigs.find((c) => c.id === id);
    if (!cfg) return SkillFail(`技能不存在或未启用: ${id}`);
    if (cfg.builtin) return SkillFail(`内置技能 "${id}" 受保护，不允许删除。请改用 toggle_skill 禁用。`);

    // 先查后删：返回将删内容清单
    const summary = { id: cfg.id, name: cfg.name, tools: cfg.tools.map((t) => t.name) };
    await store.deleteSkill(id);
    try {
      const { getBuiltinExecutor } = await import('@/skills/builtin-executor');
      getBuiltinExecutor().unregister(id);
    } catch { /* ignore */ }
    return SkillOk(`技能已删除: ${cfg.name}（${summary.tools.length} 个工具）`, { deleted: summary });
  }

  private async handleModelDelete(params: Record<string, unknown>): Promise<SkillResult> {
    const providerId = params.provider_id as string;
    if (!providerId) return SkillFail('provider_id is required');

    const { useModelConfigStore } = await import('@/stores/model-config-store');
    const store = useModelConfigStore.getState();
    const provider = store.providers.find((p) => p.id === providerId);
    if (!provider) return SkillFail(`模型提供商不存在: ${providerId}`);

    // 先查后删
    const summary = { id: provider.id, name: provider.name, model: provider.model, isDefault: provider.isDefault };
    await store.remove(providerId);
    return SkillOk(`模型提供商已删除: ${provider.name}（${provider.model}）`, { deleted: summary });
  }

  private async handleKnowledgeUpdate(params: Record<string, unknown>): Promise<SkillResult> {
    const id = Number(params.id);
    const patch = params.patch as Record<string, unknown> | undefined;
    if (!Number.isFinite(id)) return SkillFail('id is required (number)');
    if (!patch || typeof patch !== 'object') return SkillFail('patch is required (object)');

    const { getKnowledgeBase } = await import('@/services/knowledge-base');
    const kb = getKnowledgeBase();
    const ok = await kb.updateItem(id, patch as never);
    if (!ok) return SkillFail(`知识条目不存在: ${id}`);
    return SkillOk(`知识条目已更新: ${id}`, { id, patch_fields: Object.keys(patch) });
  }

  private async handleKnowledgeDelete(params: Record<string, unknown>): Promise<SkillResult> {
    const id = Number(params.id);
    if (!Number.isFinite(id)) return SkillFail('id is required (number)');

    const { getKnowledgeBase } = await import('@/services/knowledge-base');
    const kb = getKnowledgeBase();
    // 先查后删：拿到条目摘要
    const { items } = await kb.listItems({ keyword: undefined, limit: 200, offset: 0, status: 'active' });
    const target = items.find((it) => it.id === id);
    if (!target) {
      // 可能 archived 或超出窗口——直接删（deleteItem 幂等），但摘要未知
      await kb.deleteItem(id);
      return SkillOk(`知识条目已删除: ${id}（条目摘要未命中，已直接删除）`, { id });
    }
    await kb.deleteItem(id);
    return SkillOk(`知识条目已删除: "${target.title}"`, {
      deleted: { id: target.id, type: target.type, title: target.title, path: target.path ?? null },
    });
  }

  // ── UI / Window ──

  private async handleUiNavigate(params: Record<string, unknown>): Promise<SkillResult> {
    const page = String(params.page ?? '').replace(/^\//, '');
    const PAGE_MAP: Record<string, string> = {
      chat: '/', desktop: '/desktop', web: '/web', phone: '/phone',
      models: '/models', skills: '/skills', settings: '/settings', apps: '/apps',
      'scheduled-tasks': '/scheduled-tasks', knowledge: '/knowledge',
      'page-knowledge': '/page-knowledge', agents: '/agents', tasks: '/tasks',
      'free-agent': '/free-agent',
    };
    const path = PAGE_MAP[page] ?? (page ? `/${page}` : null);
    if (!path) return SkillFail(`未知页面: ${page}。可用：${Object.keys(PAGE_MAP).join(', ')}`);

    const { router } = await import('@/router');
    await router.navigate(path);
    return SkillOk(`已跳转到 ${path}`, { path });
  }

  private async handleWindowControl(params: Record<string, unknown>): Promise<SkillResult> {
    const which = params.window as string;
    const action = params.action as string;
    if (!['main', 'float'].includes(which)) return SkillFail('window 必须是 main/float');
    if (!['show', 'hide', 'toggle', 'focus', 'close'].includes(action)) return SkillFail('action 必须是 show/hide/toggle/focus/close');

    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const win = await WebviewWindow.getByLabel(which).catch(() => null);
    if (!win) return SkillFail(`窗口不存在: ${which}${which === 'float' ? '（浮窗未创建）' : ''}`);

    const visible = await win.isVisible().catch(() => true);
    switch (action) {
      case 'show': await win.show(); break;
      case 'hide': await win.hide(); break;
      case 'toggle': visible ? await win.hide() : await win.show(); break;
      case 'focus': await win.show(); await win.setFocus(); break;
      case 'close': await win.close(); break;
    }
    return SkillOk(`窗口 ${which} ${action} 完成`, { window: which, action, was_visible: visible });
  }

  // ══════════════════════════════════════════════════════════════════
  // STEP 4：项目子系统
  // ══════════════════════════════════════════════════════════════════

  private async handleProjectCreate(params: Record<string, unknown>): Promise<SkillResult> {
    const name = params.name as string;
    if (!name) return SkillFail('name is required');

    const { createWorkspaceProject } = await import('@/services/project-workspace');
    const { createProjectSession } = await import('@/services/project-workspace/sessions');
    const goal = (params.goal as string) ?? '';
    const kind = (params.kind as string) ?? 'generic';
    const tools = (params.tools as string[]) ?? [];
    const sessions = params.sessions as Array<{ title: string; goal?: string }> | undefined;

    const paths = await createWorkspaceProject({
      name, goal: goal || undefined, kind, tools,
      promptBody: params.project_prompt as string | undefined,
      sessions,
    });

    // 落库 savedApps（项目页可见）——与 apps.tsx persistWorkspaceProject 同构
    const { getDB } = await import('@/db');
    const db = await getDB();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await db.execute(
      `INSERT INTO savedApps (id, name, code, source_type, local_path, project_dir, prompt_path, goal, kind, tools_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, name, '', 'workspace', '', paths.projectDir, 'project.md', goal, kind, JSON.stringify(tools), now],
    );
    const sessionIds: Array<{ id: string; title: string }> = [];
    for (let i = 0; i < paths.sessions.length; i++) {
      const s = await createProjectSession({
        projectId: id,
        title: paths.sessions[i].title,
        promptPath: `sessions/${paths.sessions[i].fileName}`,
        sortOrder: i,
      });
      sessionIds.push({ id: s.id, title: s.title });
    }

    return SkillOk(`项目已创建: ${name}（${paths.sessions.length} 个会话，项目页可见）`, {
      project_id: id,
      name,
      project_dir: paths.projectDir,
      kind,
      tools,
      sessions: sessionIds,
    });
  }

  private async handleProjectList(params: Record<string, unknown>): Promise<SkillResult> {
    const limit = Math.min(Math.max(Number(params.limit) || 50, 1), 200);
    const { getDB } = await import('@/db');
    const db = await getDB();
    const rows = await db.query<{
      id: string; name: string; goal: string | null; kind: string | null;
      project_dir: string | null; source_type: string | null; created_at: string;
    }>(
      `SELECT id, name, goal, kind, project_dir, source_type, created_at FROM savedApps
       WHERE source_type = 'workspace' OR (project_dir IS NOT NULL AND project_dir != '')
       ORDER BY created_at DESC LIMIT ?`,
      [limit],
    );
    const projects = [];
    for (const r of rows) {
      const sess = await db.query<{ n: number }>(
        'SELECT COUNT(*) AS n FROM project_sessions WHERE project_id = ?', [r.id],
      );
      projects.push({
        project_id: r.id,
        name: r.name,
        goal: r.goal,
        kind: r.kind,
        project_dir: r.project_dir,
        source_type: r.source_type,
        session_count: sess[0]?.n ?? 0,
        created_at: r.created_at,
      });
    }
    return SkillOk(`共 ${projects.length} 个项目`, { projects });
  }

  private async handleProjectActivate(params: Record<string, unknown>): Promise<SkillResult> {
    const projectId = params.project_id as string;
    if (!projectId) return SkillFail('project_id is required');

    const { getDB } = await import('@/db');
    const db = await getDB();
    const rows = await db.query<{
      id: string; name: string; source_type: string | null; local_path: string | null;
      project_dir: string | null; goal: string | null; kind: string | null; tools_json: string | null;
    }>('SELECT * FROM savedApps WHERE id = ?', [projectId]);
    if (rows.length === 0) return SkillFail(`项目不存在: ${projectId}`);
    const r = rows[0];

    const { useProjectStore } = await import('@/stores/project-store');
    useProjectStore.getState().setActiveProject({
      id: r.id,
      name: r.name,
      sourceType: (r.source_type as 'workspace' | 'generated' | 'imported') ?? 'workspace',
      localPath: r.local_path ?? '',
      projectDir: r.project_dir ?? '',
      goal: r.goal ?? '',
      kind: r.kind ?? 'generic',
      tools: (() => { try { return JSON.parse(r.tools_json ?? '[]'); } catch { return []; } })(),
    });
    return SkillOk(`项目已激活: ${r.name}`, { project_id: r.id, name: r.name });
  }

  private async handleProjectSessionManage(params: Record<string, unknown>): Promise<SkillResult> {
    const projectId = params.project_id as string;
    const action = params.action as string;
    const sessionId = params.session_id as string | undefined;
    const title = params.title as string | undefined;
    if (!projectId || !action) return SkillFail('project_id 和 action 均必填');

    const sessions = await import('@/services/project-workspace/sessions');
    const { getDB } = await import('@/db');
    const db = await getDB();

    switch (action) {
      case 'create': {
        const t = title ?? '新会话';
        // 文件 + DB 同步：先建文件再建记录（promptPath 对齐 UI 行为）
        const rows = await db.query<{ project_dir: string }>('SELECT project_dir FROM savedApps WHERE id = ?', [projectId]);
        if (rows.length === 0) return SkillFail(`项目不存在: ${projectId}`);
        const created = await sessions.createSessionFile(rows[0].project_dir, t);
        const s = await sessions.createProjectSession({
          projectId, title: t, promptPath: `sessions/${created.fileName}`,
        });
        return SkillOk(`会话已创建: ${t}`, { session_id: s.id, title: t, prompt_path: s.promptPath });
      }
      case 'rename': {
        if (!sessionId || !title) return SkillFail('rename 需要 session_id 和 title');
        const list = await sessions.listProjectSessions(projectId);
        const target = list.find((x) => x.id === sessionId);
        if (!target) return SkillFail(`会话不存在: ${sessionId}`);
        await sessions.renameProjectSession(sessionId, title);
        if (target.promptPath) {
          const rows = await db.query<{ project_dir: string }>('SELECT project_dir FROM savedApps WHERE id = ?', [projectId]);
          try { await sessions.renameSessionFile(rows[0]?.project_dir ?? '', target.promptPath, title); } catch { /* 文件同步失败不阻塞 */ }
        }
        return SkillOk(`会话已重命名: ${target.title} → ${title}`, { session_id: sessionId, old_title: target.title, new_title: title });
      }
      case 'archive': {
        if (!sessionId) return SkillFail('archive 需要 session_id');
        await sessions.setProjectSessionStatus(sessionId, 'archived');
        return SkillOk(`会话已归档: ${sessionId}`, { session_id: sessionId, status: 'archived' });
      }
      case 'delete': {
        if (!sessionId) return SkillFail('delete 需要 session_id');
        const list = await sessions.listProjectSessions(projectId);
        const target = list.find((x) => x.id === sessionId);
        if (!target) return SkillFail(`会话不存在: ${sessionId}`);
        const rows = await db.query<{ project_dir: string }>('SELECT project_dir FROM savedApps WHERE id = ?', [projectId]);
        const countRow = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', [sessionId]);
        await sessions.deleteProjectSessionDeep({
          sessionId,
          projectDir: rows[0]?.project_dir,
          promptPath: target.promptPath || undefined,
        });
        return SkillOk(`会话已删除: "${target.title}"（含 ${countRow[0]?.n ?? 0} 条消息）`, {
          deleted: { session_id: sessionId, title: target.title, messages: countRow[0]?.n ?? 0 },
        });
      }
      default:
        return SkillFail(`未知 action: ${action}。支持 create/rename/archive/delete`);
    }
  }

  // ══════════════════════════════════════════════════════════════════
  // STEP 4：录制器子系统
  // ══════════════════════════════════════════════════════════════════

  private async handleRecorderControl(params: Record<string, unknown>): Promise<SkillResult> {
    const action = params.action as string;
    const { unifiedRecorder } = await import('@/services/unified-recorder');

    switch (action) {
      case 'start': {
        const session = await unifiedRecorder.startRecording({
          description: params.description as string | undefined,
          taskType: (params.task_type as 'temporary' | 'reusable') ?? 'reusable',
        });
        return SkillOk(`录制已开始（session: ${session.id}）`, {
          session_id: session.id, action: 'start',
        });
      }
      case 'pause':
        await unifiedRecorder.pauseRecording();
        return SkillOk('录制已暂停', { action: 'pause', event_count: unifiedRecorder.getEventCount() });
      case 'resume':
        await unifiedRecorder.resumeRecording();
        return SkillOk('录制已恢复', { action: 'resume', event_count: unifiedRecorder.getEventCount() });
      case 'stop': {
        const session = await unifiedRecorder.stopRecording();
        return SkillOk(`录制已停止（${session.events?.length ?? unifiedRecorder.getEventCount()} 个事件）`, {
          action: 'stop',
          session_id: session.id,
          event_count: session.events?.length ?? unifiedRecorder.getEventCount(),
          hint: '用 analyze_recording 生成可复用模板',
        });
      }
      case 'cancel':
        await unifiedRecorder.cancelRecording();
        return SkillOk('录制已取消（数据丢弃）', { action: 'cancel' });
      default:
        return SkillFail(`未知 action: ${action}。支持 start/pause/resume/stop/cancel`);
    }
  }

  private async handleRecorderStatus(): Promise<SkillResult> {
    const { unifiedRecorder } = await import('@/services/unified-recorder');
    const state = unifiedRecorder.getState();
    return SkillOk('Recorder status', {
      is_recording: state.isRecording,
      is_paused: state.isPaused,
      event_count: state.eventCount,
      duration_ms: state.duration,
      session_id: state.session?.id ?? null,
      adapters: unifiedRecorder.getAvailableAdapters(),
    });
  }

  private async handleAnalyzeRecording(params: Record<string, unknown>): Promise<SkillResult> {
    const mode = (params.mode as string) ?? 'llm';
    const { unifiedRecorder } = await import('@/services/unified-recorder');
    const session = unifiedRecorder.getSession();
    if (!session) {
      return SkillFail('没有可用的录制会话。先用 recorder_control start 录制，stop 后再分析。');
    }
    const sessionId = params.session_id as string | undefined;
    if (sessionId && session.id !== sessionId) {
      return SkillFail(`会话 ${sessionId} 不是最近录制的会话（最近：${session.id}）。历史模板请用 list_recorded_workflows 查看。`);
    }

    const { unifiedAnalyzer } = await import('@/services/unified-analyzer');

    if (mode === 'local') {
      const { template, pattern } = unifiedAnalyzer.analyzeLocal(session);
      return SkillOk(`本地分析完成（原样重放，${template.steps?.length ?? 0} 步）`, { mode: 'local', template, pattern });
    }

    // llm 模式：先配置模型（复用 recorder-mode 的解析路径）
    const llm = await this.resolveLlm();
    if (!llm) return SkillFail('未配置 LLM（缺默认模型或 apiKey）。可改用 mode:"local"。');
    unifiedAnalyzer.configure(llm.modelService, llm.config, llm.apiKey);
    const result = await unifiedAnalyzer.analyze(session);
    return SkillOk(`LLM 分析完成（${(result as { template?: { steps?: unknown[] } }).template?.steps?.length ?? 0} 步）`, {
      mode: 'llm',
      ...(result as Record<string, unknown>),
    });
  }

  // ══════════════════════════════════════════════════════════════════
  // STEP 4：能力学习器子系统
  // ══════════════════════════════════════════════════════════════════

  private async handleCapabilityLearn(params: Record<string, unknown>): Promise<SkillResult> {
    const action = params.action as string;
    const learner = await import('@/services/capability-learner');

    switch (action) {
      case 'start': {
        const hwnd = Number(params.hwnd ?? 0);
        const appName = (params.app_name as string) ?? '';
        if (!hwnd) return SkillFail('start 需要 hwnd（先用 desktop_list_windows 获取）');
        await learner.startLearning(hwnd, appName);
        return SkillOk(`能力学习已开始（hwnd: ${hwnd}${appName ? `，${appName}` : ''}）`, { action: 'start', hwnd });
      }
      case 'pause':
        learner.pauseLearning();
        return SkillOk('能力学习已暂停', { action: 'pause' });
      case 'resume':
        learner.resumeLearning();
        return SkillOk('能力学习已恢复', { action: 'resume' });
      case 'stop': {
        const count = await learner.stopLearning();
        return SkillOk(`能力学习已停止（本次发现 ${count} 个能力）`, { action: 'stop', discovered: count });
      }
      case 'auto': {
        const hwnd = Number(params.hwnd ?? 0);
        if (!hwnd) return SkillFail('auto 需要 hwnd（先用 desktop_list_windows 获取）');
        const llm = await this.resolveLlm();
        if (!llm) return SkillFail('未配置 LLM，无法全自动学习');
        const result = await learner.autoLearn(hwnd, llm.config, llm.apiKey);
        return SkillOk('全自动学习完成', { action: 'auto', ...(result as Record<string, unknown>) });
      }
      default:
        return SkillFail(`未知 action: ${action}。支持 start/pause/resume/stop/auto`);
    }
  }

  private async handleCapabilityStatus(): Promise<SkillResult> {
    const state = await import('@/services/capability-learner/state');
    const status = state.getStatus();
    const progress = state.getProgress();
    const session = state.getSession();
    return SkillOk('Capability learner status', {
      status,
      progress,
      session_active: session != null,
    });
  }

  private async handleCapabilityDiscovered(): Promise<SkillResult> {
    const learner = await import('@/services/capability-learner');
    const list = learner.getDiscoveredList();
    return SkillOk(
      list.length === 0 ? '当前学习会话还没有发现能力（先 capability_learn start）' : `共发现 ${list.length} 个能力`,
      { capabilities: list, total: list.length },
    );
  }

  // ══════════════════════════════════════════════════════════════════
  // STEP 4：自定义 Agent 子系统
  // ══════════════════════════════════════════════════════════════════

  private async handleAgentCreate(params: Record<string, unknown>): Promise<SkillResult> {
    const name = params.name as string;
    const systemPrompt = params.system_prompt as string;
    if (!name || !systemPrompt) return SkillFail('name 和 system_prompt 均必填');

    const { RESERVED_AGENT_NAMES } = await import('@/types/agent');
    if (RESERVED_AGENT_NAMES.includes(name.trim().toLowerCase())) {
      return SkillFail(`"${name}" 是保留名（${RESERVED_AGENT_NAMES.join('/')}），换一个`);
    }

    const { useAgentStore } = await import('@/stores/agent-store');
    const store = useAgentStore.getState();
    await store.load();
    if (store.agents.some((a) => a.name === name)) return SkillFail(`Agent 名已存在: ${name}`);

    const config = {
      id: crypto.randomUUID(),
      name: name.trim(),
      description: (params.description as string) ?? '',
      systemPrompt,
      toolNames: (params.tool_names as string[]) ?? [],
      enabled: true,
    };
    await store.createAgent(config);
    return SkillOk(`Agent 已创建: ${config.name}（@${config.name} 可提及）`, {
      id: config.id, name: config.name, tool_names: config.toolNames,
    });
  }

  private async handleAgentUpdate(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    if (!id) return SkillFail('id is required');

    const { useAgentStore } = await import('@/stores/agent-store');
    const store = useAgentStore.getState();
    await store.load();
    const existing = store.agents.find((a) => a.id === id);
    if (!existing) return SkillFail(`Agent 不存在: ${id}`);

    const updated = {
      ...existing,
      name: (params.name as string) ?? existing.name,
      description: (params.description as string) ?? existing.description,
      systemPrompt: (params.system_prompt as string) ?? existing.systemPrompt,
      toolNames: (params.tool_names as string[]) ?? existing.toolNames,
    };
    await store.updateAgent(updated);
    return SkillOk(`Agent 已更新: ${updated.name}`, {
      id, name: updated.name,
      changed_fields: ['name', 'description', 'system_prompt', 'tool_names'].filter((k) => params[k] !== undefined),
    });
  }

  private async handleAgentDelete(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    if (!id) return SkillFail('id is required');

    const { useAgentStore } = await import('@/stores/agent-store');
    const store = useAgentStore.getState();
    await store.load();
    const existing = store.agents.find((a) => a.id === id);
    if (!existing) return SkillFail(`Agent 不存在: ${id}`);

    // 先查后删
    const summary = { id: existing.id, name: existing.name, tools: existing.toolNames };
    await store.deleteAgent(id);
    return SkillOk(`Agent 已删除: ${existing.name}`, { deleted: summary });
  }

  private async handleAgentList(): Promise<SkillResult> {
    const { useAgentStore } = await import('@/stores/agent-store');
    const store = useAgentStore.getState();
    await store.load();
    return SkillOk(`共 ${store.agents.length} 个自定义 Agent`, {
      agents: store.agents.map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        enabled: a.enabled,
        tool_count: a.toolNames?.length ?? 0,
      })),
    });
  }

  private async handleAgentToggle(params: Record<string, unknown>): Promise<SkillResult> {
    const id = params.id as string;
    const enabled = params.enabled as boolean;
    if (!id || typeof enabled !== 'boolean') return SkillFail('id 和 enabled 均必填');

    const { useAgentStore } = await import('@/stores/agent-store');
    const store = useAgentStore.getState();
    await store.load();
    const existing = store.agents.find((a) => a.id === id);
    if (!existing) return SkillFail(`Agent 不存在: ${id}`);

    await store.toggleAgent(id, enabled);
    return SkillOk(`Agent "${existing.name}" 已${enabled ? '启用' : '禁用'}`, { id, name: existing.name, enabled });
  }

  // ══════════════════════════════════════════════════════════════════
  // STEP 4：多 Agent 协作子系统
  // ══════════════════════════════════════════════════════════════════

  private async handleMultiAgentStart(params: Record<string, unknown>): Promise<SkillResult> {
    const goal = params.goal as string;
    if (!goal) return SkillFail('goal is required');
    const projectName = (params.project_name as string) ?? goal.substring(0, 30).replace(/\s+/g, '-');
    const modules = params.modules as string[] | undefined;

    const llm = await this.resolveLlm();
    if (!llm) return SkillFail('未配置 LLM，无法启动多 Agent 项目');

    const { Orchestrator } = await import('@/services/multi-agent/orchestrator');
    const orchestrator = new Orchestrator();
    orchestrator.setModelService(llm.modelService, llm.config, llm.apiKey);

    const requirement = modules && modules.length > 0
      ? `${goal}\n\n模块划分提示（供架构阶段参考）：\n${modules.map((m) => `- ${m}`).join('\n')}`
      : goal;

    const result = await orchestrator.startProject({ projectName, requirement });
    return SkillOk(
      `多 Agent 项目 ${projectName} 执行${result.success ? '完成' : '失败'}${result.error ? `：${result.error}` : ''}`,
      { project_name: projectName, ...(result as unknown as Record<string, unknown>) },
    );
  }

  private async handleMultiAgentTree(params: Record<string, unknown>): Promise<SkillResult> {
    const projectName = params.project_name as string;
    if (!projectName) return SkillFail('project_name is required');

    const { TaskTreeDB } = await import('@/services/multi-agent/task-tree-db');
    const db = new TaskTreeDB();
    const tasks = await db.getByProject(projectName);
    if (tasks.length === 0) return SkillFail(`项目不存在或无任务: ${projectName}`);

    return SkillOk(`项目 ${projectName} 共 ${tasks.length} 个任务节点`, {
      project_name: projectName,
      tasks: tasks.map((t) => ({
        id: t.id,
        module_name: t.module_name,
        module_path: t.module_path,
        parent_module_id: t.parent_module_id,
        agent_type: t.agent_type,
        status: t.status,
        depth: t.depth,
        has_contract: !!t.contract_json,
        output_files: t.output_files_json ? JSON.parse(t.output_files_json) : null,
        error_info: t.error_info,
      })),
    });
  }

  private async handleMultiAgentResume(params: Record<string, unknown>): Promise<SkillResult> {
    const projectName = params.project_name as string;
    if (!projectName) return SkillFail('project_name is required');

    const llm = await this.resolveLlm();
    if (!llm) return SkillFail('未配置 LLM，无法恢复多 Agent 项目');

    const { Orchestrator } = await import('@/services/multi-agent/orchestrator');
    const orchestrator = new Orchestrator();
    orchestrator.setModelService(llm.modelService, llm.config, llm.apiKey);

    const result = await orchestrator.resumeProject(projectName);
    return SkillOk(
      `多 Agent 项目 ${projectName} 恢复执行${result.success ? '完成' : '失败'}${result.error ? `：${result.error}` : ''}`,
      { project_name: projectName, ...(result as unknown as Record<string, unknown>) },
    );
  }

  // ── LLM 解析辅助（analyze/autoLearn/multi-agent 共用，同 recorder-mode 的路径） ──

  private async resolveLlm(): Promise<{
    modelService: import('@/interfaces/model-service').IModelService;
    config: import('@/types/provider').ProviderConfig;
    apiKey: string;
  } | null> {
    try {
      const { useModelConfigStore } = await import('@/stores/model-config-store');
      await useModelConfigStore.getState().load();
      const config = useModelConfigStore.getState().defaultConfig();
      if (!config) return null;
      const apiKey = await useModelConfigStore.getState().getApiKey(config.id, '');
      if (!apiKey) return null;
      const { getModelService } = await import('@/services/model-service-singleton');
      return { modelService: getModelService(), config, apiKey };
    } catch {
      return null;
    }
  }
}
