---
name: system-config
description: >-
  System configuration tools for the AI agent: manage skills, models, settings,
  and scheduled tasks. This skill should be used when the agent needs to list
  or toggle skills, manage model providers, read or update application settings,
  or view scheduled background tasks.
license: MIT
compatibility: Requires Tauri v2+
usage: |-
  ## Quick Start

  - **List skills**: list_skills — all registered skills with status
  - **Toggle skill**: toggle_skill({skill_id, enabled}) — enable/disable a skill
  - **Save skill**: save_skill({skill_md, implementation?}) — create/update a user-defined skill
  - **List models**: list_models — all configured providers
  - **Switch model**: switch_model({provider_id}) — change default provider
  - **Add model**: add_model({name, type, baseUrl, model, apiKey}) — register new provider
  - **Update model**: update_model({id, ...}) — modify existing provider
  - **Settings**: get_settings / update_settings({themeMode?, locale?, ...})
  - **Tasks**: list_tasks_brief — view all background tasks (brief); use scheduler_tools list_scheduled_tasks for detail
  - **MCP**: add_mcp_server / list_mcp_servers / use_mcp_server / remove_mcp_server — manage MCP services

tools:
  - name: list_skills
    menu: inline
    description: List all registered skills (builtin and user-defined) with their status
    parameters:
      type: object
      properties: {}
      required: []
  - name: toggle_skill
    menu: inline
    description: Enable or disable a skill by its ID
    parameters:
      type: object
      properties:
        skill_id:
          type: string
          description: The skill ID (e.g. "desktop_screen", "code_tools")
        enabled:
          type: boolean
          description: true to enable, false to disable
      required: [skill_id, enabled]
  - name: save_skill
    description: >-
      Create or save a user-defined skill from a SKILL.md definition. Provide the
      full SKILL.md text (YAML frontmatter with name/description/tools, optionally
      an implementation field) and an optional skill-level implementation
      (JavaScript function body). The skill becomes immediately available.
    parameters:
      type: object
      properties:
        skill_md:
          type: string
          description: 'Complete SKILL.md content (YAML frontmatter with name/description/tools, optionally implementation)'
        implementation:
          type: string
          description: 'Optional skill-level JS implementation body, executed via new Function(params, skill, executor). Overrides skill_md implementation if both provided.'
      required: [skill_md]
  - name: list_models
    description: List all configured model providers with their settings
    parameters:
      type: object
      properties: {}
      required: []
  - name: switch_model
    description: Switch the default model provider
    parameters:
      type: object
      properties:
        provider_id:
          type: string
          description: The provider ID to set as default
      required: [provider_id]
  - name: add_model
    description: Add a new model provider. The API key will be encrypted and stored securely.
    parameters:
      type: object
      properties:
        name:
          type: string
          description: Display name (e.g. "My GPT-4o")
        type:
          type: string
          enum: [openai, anthropic, google]
          description: Provider type
        baseUrl:
          type: string
          description: API endpoint URL (e.g. "https://api.openai.com/v1")
        model:
          type: string
          description: Model identifier (e.g. "gpt-4o")
        apiKey:
          type: string
          description: API key for authentication
        isDefault:
          type: boolean
          description: Set as default provider (default false)
        supportsTools:
          type: boolean
          description: Supports tool/function calling (default true)
        thinkingMode:
          type: boolean
          description: Enable thinking/reasoning mode (default false)
        supportsMultimodal:
          type: boolean
          description: Supports image+text input (default true)
      required: [name, type, baseUrl, model, apiKey]
  - name: update_model
    description: Update an existing model provider. Only provided fields will be changed.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: The provider ID to update
        name:
          type: string
          description: New display name
        type:
          type: string
          enum: [openai, anthropic, google]
          description: Provider type
        baseUrl:
          type: string
          description: New API endpoint URL
        model:
          type: string
          description: New model identifier
        apiKey:
          type: string
          description: New API key (leave empty to keep existing)
        isDefault:
          type: boolean
          description: Set as default provider
        supportsTools:
          type: boolean
          description: Supports tool/function calling
        thinkingMode:
          type: boolean
          description: Enable thinking/reasoning mode
        supportsMultimodal:
          type: boolean
          description: Supports image+text input
      required: [id]
  - name: get_settings
    description: Read current application settings
    parameters:
      type: object
      properties: {}
      required: []
  - name: update_settings
    description: Update application settings. Only provided fields will be changed.
    parameters:
      type: object
      properties:
        themeMode:
          type: string
          enum: [system, light, dark]
          description: Theme mode
        locale:
          type: string
          enum: [en, zh]
          description: UI language
        enableGlobalListener:
          type: boolean
          description: Enable global input listener
        selfControlTrustMode:
          type: string
          enum: [strict, normal, auto]
          description: 'Self-control trust mode. strict: confirm all writes; normal: confirm dangerous+; auto: confirm self-modify only'
  - name: list_tasks_brief
    description: >-
      List all scheduled background tasks in brief (id, name, type, enabled only).
      For detailed task status use list_scheduled_tasks in scheduler_tools.
    parameters:
      type: object
      properties: {}
      required: []
  - name: list_watchers
    description: '[Deprecated] List all scheduled background tasks in brief. Use list_tasks_brief instead.'
    parameters:
      type: object
      properties: {}
      required: []

  - name: add_mcp_server
    description: >-
      Dynamically connect an MCP server and immediately expose its tools
      (no restart). Provide the service name, its streamable HTTP URL, and
      optional Bearer token.
    parameters:
      type: object
      properties:
        name:
          type: string
          description: 'Service name (unique identifier, e.g. cap-rag)'
        description:
          type: string
          description: 'Optional service purpose description'
        url:
          type: string
          description: 'Streamable HTTP URL of the MCP service, e.g. http://host:18080/mcp'
        authorization:
          type: string
          description: 'Optional Bearer token (with or without "Bearer " prefix)'
        headers:
          type: object
          description: 'Optional extra request headers (object)'
      required: [name, url]

  - name: remove_mcp_server
    description: Disconnect and remove a previously connected MCP server by name
    parameters:
      type: object
      properties:
        name:
          type: string
          description: Name of the MCP service to remove
      required: [name]

  - name: list_mcp_servers
    description: List all connected MCP services and their enabled status
    parameters:
      type: object
      properties: {}
      required: []

  - name: use_mcp_server
    description: >-
      Enable or disable a connected MCP service so its tools become available.
      Call with enable=true before using that service's tools.
    parameters:
      type: object
      properties:
        name:
          type: string
          description: 'MCP service name (see list_mcp_servers)'
        enable:
          type: boolean
          description: 'true to enable / false to disable (default true)'
      required: [name]

x-i18n:
  name_cn: 系统配置
  description_cn: 系统配置工具：管理技能、模型、设置和后台任务。
  category_cn: 系统
  tools:
    list_skills:
      name_cn: 列出技能
      description_cn: 列出所有已注册的技能（内置和用户自定义）及其状态
    toggle_skill:
      name_cn: 切换技能
      description_cn: 按 ID 启用或禁用技能
    save_skill:
      name_cn: 保存技能
      description_cn: 从 SKILL.md 定义创建或保存用户自定义技能，保存后立即可用
    list_models:
      name_cn: 列出模型
      description_cn: 列出所有已配置的模型提供商及其设置
    switch_model:
      name_cn: 切换模型
      description_cn: 切换默认模型提供商
    add_model:
      name_cn: 添加模型
      description_cn: 添加新的模型提供商，API key 会加密存储
    update_model:
      name_cn: 更新模型
      description_cn: 更新现有模型提供商，只修改提供的字段
    get_settings:
      name_cn: 获取设置
      description_cn: 读取当前应用设置
    update_settings:
      name_cn: 更新设置
      description_cn: 更新应用设置，只修改提供的字段
    list_tasks_brief:
      name_cn: 列出后台任务（简版）
      description_cn: 简要列出所有后台任务（仅 id、名称、类型、启用状态）
    list_watchers:
      name_cn: '[已废弃] 列出后台任务'
      description_cn: 已废弃，请使用 list_tasks_brief
    add_mcp_server:
      name_cn: 添加 MCP 服务
      description_cn: 动态连接一个 MCP 服务并立即启用其工具（无需重启）
    remove_mcp_server:
      name_cn: 移除 MCP 服务
      description_cn: 按名称断开并移除一个已连接的 MCP 服务
    list_mcp_servers:
      name_cn: 列出 MCP 服务
      description_cn: 列出所有已连接的 MCP 服务及其启用状态
    use_mcp_server:
      name_cn: 启用 MCP 服务
      description_cn: 启用或停用一个已连接的 MCP 服务，使其工具对你可用
---
