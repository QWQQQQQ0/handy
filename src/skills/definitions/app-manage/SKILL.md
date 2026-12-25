---
name: app-manage
description: >-
  Runtime management tools for the AI agent: read/write application settings,
  scheduled task lifecycle (update / pause / resume / run-now / log),
  conversation management (list / create / rename / delete), symmetric deletes
  (skill / model / knowledge item), and UI navigation / window control. All
  write operations are audited and gated by the self-control trust mode.
license: MIT
compatibility: Requires Tauri v2+
usage: |-
  ## Quick Start

  - **Settings**: settings_get({keys?}) / settings_set({key, value}) — all fields
  - **Tasks**: task_update({id, patch}) / task_pause({id}) / task_resume({id}) / task_run_now({id}) / task_log({id})
  - **Conversations**: conversation_list / conversation_create / conversation_rename / conversation_delete
  - **Deletes**: skill_delete({id}) / model_delete({provider_id}) / knowledge_update({id, patch}) / knowledge_delete({id})
  - **UI**: ui_navigate({page}) / app_window_control({window, action})
  - **Projects**: project_create / project_list / project_activate / project_session_manage
  - **Recorder**: recorder_control({action}) / recorder_status / analyze_recording({mode})
  - **Capability learner**: capability_learn({action, hwnd?}) / capability_learn_status / capability_list_discovered
  - **Agents**: agent_create / agent_update / agent_delete / agent_list / agent_toggle
  - **Multi-agent**: multi_agent_start_project({goal}) / multi_agent_task_tree / multi_agent_resume

  ## Notes

  - Write ops are gated by trust mode (strict/normal/auto) and audited to app_audit.
  - Deletes are dangerous level: they confirm in strict/normal and return the deleted content summary.
  - Built-in skills cannot be deleted — use toggle_skill instead.
  - Task config format: spec_get("task-config").

tools:
  - name: settings_get
    description: >-
      Read application settings (all fields or filter by keys). Includes
      themeMode, locale, enableGlobalListener, workspacePath, disabledTools,
      favoriteTools, pythonImportWhitelist, imageHdMode, selfControlTrustMode.
    parameters:
      type: object
      properties:
        keys:
          type: array
          items:
            type: string
          description: Only read these fields (omit for all)

  - name: settings_set
    description: >-
      Update one application setting by key. Supported keys — themeMode
      (system/light/dark), locale (en/zh), enableGlobalListener (bool),
      workspacePath (string/null), disabledTools (string[]), favoriteTools
      (string[]), pythonImportWhitelist (string[]), imageHdMode (bool),
      selfControlTrustMode (strict/normal/auto). Superset of update_settings.
      Changing selfControlTrustMode always requires confirmation.
    parameters:
      type: object
      properties:
        key:
          type: string
          description: Setting key name
        value:
          description: New value (type depends on key)
      required: [key, value]

  - name: task_update
    description: >-
      Update a scheduled task by patch (name, enabled, trigger, action,
      context). Only provided fields change. Config format —
      spec_get("task-config").
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Task ID
        patch:
          type: object
          description: 'Subset of TaskConfig fields to change'
          properties:
            name: { type: string }
            enabled: { type: boolean }
            trigger: { type: object }
            action: { type: object }
            context: { type: string }
      required: [id, patch]

  - name: task_pause
    description: >-
      Pause a running scheduled task (stops polling/triggering, keeps it in
      the list). Use task_resume to continue.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Task ID
      required: [id]

  - name: task_resume
    description: Resume a paused scheduled task.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Task ID
      required: [id]

  - name: task_run_now
    description: >-
      Immediately execute a scheduled task's action once (bypasses trigger and
      cooldown). agent_execute tasks start a real agent run — only use when the
      user explicitly asks.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Task ID
      required: [id]

  - name: task_log
    description: Get recent execution/event log entries for a scheduled task.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Task ID
        limit:
          type: number
          description: Max results (default 20, max 100)
      required: [id]

  - name: conversation_list
    description: List conversations with message counts and last update time.
    parameters:
      type: object
      properties:
        limit:
          type: number
          description: Max results (default 50, max 200)

  - name: conversation_create
    description: >-
      Create a new empty conversation. Returns its id (usable as
      conversation_id in other tools).
    parameters:
      type: object
      properties:
        title:
          type: string
          description: Conversation title (optional)

  - name: conversation_rename
    description: Rename a conversation.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Conversation ID
        title:
          type: string
          description: New title
      required: [id, title]

  - name: conversation_delete
    description: >-
      Delete a conversation and ALL its messages. Irreversible. Returns the
      deleted content summary.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Conversation ID
      required: [id]

  - name: skill_delete
    description: >-
      Permanently delete a user-defined skill. Built-in skills are protected —
      use toggle_skill to disable them instead.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Skill ID
      required: [id]

  - name: model_delete
    description: >-
      Delete a model provider by id. Returns the deleted provider summary.
    parameters:
      type: object
      properties:
        provider_id:
          type: string
          description: Model provider ID (from list_models)
      required: [provider_id]

  - name: knowledge_update
    description: >-
      Update a knowledge base item (title/content/tags/importance/status/type).
      Only provided fields change.
    parameters:
      type: object
      properties:
        id:
          type: number
          description: Knowledge item ID
        patch:
          type: object
          description: Fields to change
          properties:
            title: { type: string }
            content: { type: string }
            tags: { type: array, items: { type: string } }
            importance: { type: number }
            status: { type: string }
            type: { type: string }
      required: [id, patch]

  - name: knowledge_delete
    description: >-
      Delete a knowledge base item and its vector chunks. Returns the deleted
      item summary.
    parameters:
      type: object
      properties:
        id:
          type: number
          description: Knowledge item ID
      required: [id]

  - name: ui_navigate
    description: >-
      Navigate the main window to an app page. Pages — chat, desktop, web,
      phone, models, skills, settings, apps, scheduled-tasks, knowledge,
      page-knowledge, agents, tasks, free-agent.
    parameters:
      type: object
      properties:
        page:
          type: string
          description: 'Page name or path (e.g. "skills" or "/skills")'
      required: [page]

  - name: app_window_control
    description: >-
      Control the main or float window. Actions — show, hide, toggle, focus,
      close. Float window is the floating assistant panel.
    parameters:
      type: object
      properties:
        window:
          type: string
          enum: [main, float]
          description: Target window
        action:
          type: string
          enum: [show, hide, toggle, focus, close]
          description: Action
      required: [window, action]

  - name: project_create
    description: >-
      Create a workspace project (real folder with project.md / tools.json /
      sessions/). Persists to the app library so the Projects page shows it.
      Prompt guide — spec_get("agent-prompt").
    parameters:
      type: object
      properties:
        name:
          type: string
          description: Project name (becomes directory name)
        goal:
          type: string
          description: One-line goal summary
        kind:
          type: string
          description: 'Project kind (free text, default "generic")'
        project_prompt:
          type: string
          description: Project-level system prompt body (auto template if omitted)
        tools:
          type: array
          items:
            type: string
          description: Tool whitelist (empty = no restriction)
        sessions:
          type: array
          items:
            type: object
          description: 'Session breakdown [{title, goal?}] (default single session)'
      required: [name]

  - name: project_list
    description: List workspace projects (id, name, goal, kind, project_dir, session counts).
    parameters:
      type: object
      properties:
        limit:
          type: number
          description: Max results (default 50)

  - name: project_activate
    description: >-
      Set a project as the active project (UI state — the Projects page and
      project-scoped chat follow it).
    parameters:
      type: object
      properties:
        project_id:
          type: string
          description: Project ID
      required: [project_id]

  - name: project_session_manage
    description: >-
      Manage a project's sessions. Actions — create / rename / archive /
      delete. delete is irreversible (session record + messages + prompt file).
    parameters:
      type: object
      properties:
        project_id:
          type: string
          description: Project ID
        action:
          type: string
          enum: [create, rename, archive, delete]
          description: Action
        session_id:
          type: string
          description: Session ID (required for rename/archive/delete)
        title:
          type: string
          description: Title (for create/rename)
      required: [project_id, action]

  - name: recorder_control
    description: >-
      Control the automation recorder. Actions — start (optional description),
      pause, resume, stop (returns session summary), cancel. After stop use
      analyze_recording to get a reusable template.
    parameters:
      type: object
      properties:
        action:
          type: string
          enum: [start, pause, resume, stop, cancel]
          description: Action
        description:
          type: string
          description: Recording description (for start)
        task_type:
          type: string
          enum: [temporary, reusable]
          description: Task type (for start, default reusable)
      required: [action]

  - name: recorder_status
    description: >-
      Get recorder state (recording/paused flags, event count, duration,
      session id, adapters).
    parameters:
      type: object
      properties: {}
      required: []

  - name: analyze_recording
    description: >-
      Analyze the recorded session into an automation template. mode=llm uses
      AI abstraction; mode=local replays raw actions (instant, no AI). Returns
      the template JSON.
    parameters:
      type: object
      properties:
        mode:
          type: string
          enum: [llm, local]
          description: Analysis mode (default llm)
        session_id:
          type: string
          description: Session ID (optional, defaults to the latest recording)

  - name: capability_learn
    description: >-
      Control the capability learner (learns UI element capabilities of a
      desktop app). Actions — start (needs hwnd + app_name), pause, resume,
      stop, auto (full-auto, needs hwnd). Get hwnd via desktop_list_windows.
    parameters:
      type: object
      properties:
        action:
          type: string
          enum: [start, pause, resume, stop, auto]
          description: Action
        hwnd:
          type: number
          description: Target window handle (required for start/auto)
        app_name:
          type: string
          description: Application name (for start)
      required: [action]

  - name: capability_learn_status
    description: Get capability learner status (idle/learning/paused) and progress.
    parameters:
      type: object
      properties: {}
      required: []

  - name: capability_list_discovered
    description: >-
      List capabilities discovered in the current learning session (automation
      id, role, capability, bounds).
    parameters:
      type: object
      properties: {}
      required: []

  - name: agent_create
    description: >-
      Create a custom @agent (name, description, systemPrompt, toolNames).
      Guide — spec_get("agent-prompt"). Reserved names (computeruse, web,
      document, code, free) are rejected.
    parameters:
      type: object
      properties:
        name:
          type: string
          description: Agent name (unique, not a reserved name)
        description:
          type: string
          description: Short purpose description
        system_prompt:
          type: string
          description: System prompt body
        tool_names:
          type: array
          items:
            type: string
          description: Tool whitelist (empty = minimal set)
      required: [name, system_prompt]

  - name: agent_update
    description: >-
      Update a custom agent (only provided fields change). systemPrompt
      changes are self-modification — audited.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Agent ID
        name: { type: string }
        description: { type: string }
        system_prompt: { type: string }
        tool_names:
          type: array
          items:
            type: string
      required: [id]

  - name: agent_delete
    description: Permanently delete a custom agent. Returns the deleted summary.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Agent ID
      required: [id]

  - name: agent_list
    description: >-
      List custom agents (id, name, description, enabled, tool count).
      Built-in @agents are not included.
    parameters:
      type: object
      properties: {}
      required: []

  - name: agent_toggle
    description: Enable or disable a custom agent. Disabled agents are not mentionable.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Agent ID
        enabled:
          type: boolean
          description: true to enable / false to disable
      required: [id, enabled]

  - name: multi_agent_start_project
    description: >-
      Start a multi-agent collaboration project (orchestrate, architect,
      develop, review/integrate pipeline). Long-running. modules optionally
      hints the module breakdown.
    parameters:
      type: object
      properties:
        goal:
          type: string
          description: Project requirement (full description)
        project_name:
          type: string
          description: Project name (derived from goal if omitted)
        modules:
          type: array
          items:
            type: string
          description: Module breakdown hints (optional)
      required: [goal]

  - name: multi_agent_task_tree
    description: Get the task tree of a multi-agent project (modules, status, outputs).
    parameters:
      type: object
      properties:
        project_name:
          type: string
          description: Project name
      required: [project_name]

  - name: multi_agent_resume
    description: >-
      Resume a previously started multi-agent project (completed phases are
      skipped). Long-running.
    parameters:
      type: object
      properties:
        project_name:
          type: string
          description: Project name
      required: [project_name]

x-i18n:
  name_cn: 运行时管理
  description_cn: 运行时管理工具：设置读写、调度任务生命周期、会话管理、删除对称（技能/模型/知识条目）、UI 与窗口控制。写操作会审计并受信任模式门控。
  category_cn: 系统
  usage_cn: |-
    ## 快速开始

    - **设置**：settings_get({keys?}) / settings_set({key, value})
    - **任务**：task_update({id, patch}) / task_pause / task_resume / task_run_now / task_log
    - **会话**：conversation_list / conversation_create / conversation_rename / conversation_delete
    - **删除**：skill_delete / model_delete / knowledge_update / knowledge_delete
    - **UI**：ui_navigate({page}) / app_window_control({window, action})

    ## 说明

    - 写操作走信任模式门控（strict/normal/auto）并落 app_audit 审计
    - 删除类为 dangerous 级，返回被删内容清单；内置技能不可删（用 toggle_skill）
    - 任务配置格式见 spec_get("task-config")
  tools:
    settings_get:
      name_cn: 读取设置
      description_cn: 读取应用设置（全字段或按 keys 过滤）。
    settings_set:
      name_cn: 写入设置
      description_cn: 按键更新一项应用设置（update_settings 超集）。
    task_update:
      name_cn: 更新任务
      description_cn: 按 patch 更新调度任务（name/enabled/trigger/action/context）。
    task_pause:
      name_cn: 暂停任务
      description_cn: 暂停调度任务（停止轮询/触发，仍保留）。
    task_resume:
      name_cn: 恢复任务
      description_cn: 恢复已暂停的调度任务。
    task_run_now:
      name_cn: 立即执行任务
      description_cn: 立即执行一次任务动作（跳过触发条件/冷却）。
    task_log:
      name_cn: 任务日志
      description_cn: 获取调度任务最近的执行/事件日志。
    conversation_list:
      name_cn: 列出会话
      description_cn: 列出会话（消息数、最近更新时间）。
    conversation_create:
      name_cn: 新建会话
      description_cn: 新建空会话并返回 id。
    conversation_rename:
      name_cn: 重命名会话
      description_cn: 重命名会话。
    conversation_delete:
      name_cn: 删除会话
      description_cn: 删除会话及全部消息（不可逆）。
    skill_delete:
      name_cn: 删除技能
      description_cn: 删除用户自定义技能（内置技能受保护）。
    model_delete:
      name_cn: 删除模型
      description_cn: 按 id 删除模型提供商。
    knowledge_update:
      name_cn: 更新知识条目
      description_cn: 更新知识库条目（title/content/tags 等）。
    knowledge_delete:
      name_cn: 删除知识条目
      description_cn: 删除知识库条目及其向量分块。
    ui_navigate:
      name_cn: 页面导航
      description_cn: 主窗口跳转到指定页面。
    app_window_control:
      name_cn: 窗口控制
      description_cn: 控制主窗口或浮窗（show/hide/toggle/focus/close）。
    project_create:
      name_cn: 创建项目
      description_cn: 创建 workspace 项目（真实文件夹 + project.md/tools.json/sessions）。
    project_list:
      name_cn: 列出项目
      description_cn: 列出 workspace 项目及会话数。
    project_activate:
      name_cn: 激活项目
      description_cn: 把某项目设为当前活跃项目（UI 状态联动）。
    project_session_manage:
      name_cn: 管理项目会话
      description_cn: 项目会话增删改（create/rename/archive/delete）。
    recorder_control:
      name_cn: 录制器控制
      description_cn: 控制录制器（start/pause/resume/stop/cancel）。
    recorder_status:
      name_cn: 录制器状态
      description_cn: 获取录制器状态（事件数、时长、会话 id）。
    analyze_recording:
      name_cn: 分析录制
      description_cn: 把录制会话分析成自动化模板（llm 智能泛化 / local 原样重放）。
    capability_learn:
      name_cn: 能力学习
      description_cn: 控制能力学习器（start/pause/resume/stop/auto）。
    capability_learn_status:
      name_cn: 学习状态
      description_cn: 获取能力学习器状态与进度。
    capability_list_discovered:
      name_cn: 已发现能力
      description_cn: 列出当前学习会话已发现的元素能力。
    agent_create:
      name_cn: 创建 Agent
      description_cn: 创建自定义 @agent（保留名不可用）。
    agent_update:
      name_cn: 更新 Agent
      description_cn: 更新自定义 Agent（systemPrompt 变更会被审计）。
    agent_delete:
      name_cn: 删除 Agent
      description_cn: 永久删除自定义 Agent。
    agent_list:
      name_cn: 列出 Agent
      description_cn: 列出自定义 Agent 及其启用状态。
    agent_toggle:
      name_cn: 切换 Agent
      description_cn: 启用/禁用自定义 Agent。
    multi_agent_start_project:
      name_cn: 启动多 Agent 项目
      description_cn: 启动多 Agent 协作项目（四阶段流水线，长时间运行）。
    multi_agent_task_tree:
      name_cn: 多 Agent 任务树
      description_cn: 获取多 Agent 项目的任务树。
    multi_agent_resume:
      name_cn: 恢复多 Agent 项目
      description_cn: 恢复多 Agent 项目（已完成阶段跳过）。
---
