---
name: app-observe
description: >-
  Read-only self-observation tools for the AI agent: app status snapshot,
  engine status, runtime log query, LLM token usage, scheduled task detail,
  config dump with redacted secrets, and audit log query. This skill should
  be used when the agent needs to inspect the application's own running state,
  diagnose recent failures, or review what operations were performed.
license: MIT
compatibility: Requires Tauri v2+
usage: |-
  ## Quick Start

  - **App status**: app_status — version / enabled skills / trust mode / default model / DB row counts
  - **Engine status**: engine_status — Python engine + browser extension / Playwright state
  - **Logs**: log_query({level?, keyword?, source?, since?, limit?}) — recent runtime logs
  - **Token usage**: token_usage({days?, group_by?}) — LLM call aggregation (estimated tokens)
  - **Task detail**: task_detail({task_id?}) — scheduled task runtime state
  - **Config dump**: config_dump — settings / model providers (apiKey redacted) / skill enablement
  - **Audit**: audit_query({tool?, level?, since?, limit?}) — self-admin audit log
  - **Specs**: spec_get({name?}) — bundled spec manuals (task-config / code-map / db-schema / ...)
  - **Self source**: self_file_read({path}) / self_grep({pattern, glob?}) — read/search own source & docs

  ## Notes

  - All tools are read-only (danger level "read"), no audit noise is produced.
  - config_dump NEVER returns plaintext API keys.

tools:
  - name: app_status
    description: >-
      Get the app's own status snapshot (version, enabled skill count, trust
      mode, default model, DB table row counts). Use FIRST when asked about
      the app's version, status, or enablement.
    parameters:
      type: object
      properties: {}
      required: []

  - name: engine_status
    description: >-
      Get engine status (Python engine prewarm result, browser extension
      connection, Playwright launch state). Use when diagnosing web/desktop
      automation failures.
    parameters:
      type: object
      properties: {}
      required: []

  - name: log_query
    description: >-
      Query the app runtime log (app_logs table) with optional filters.
      Use to diagnose what happened recently.
    parameters:
      type: object
      properties:
        level:
          type: string
          enum: [info, warn, error]
          description: Filter by log level
        keyword:
          type: string
          description: Fuzzy match on message content
        source:
          type: string
          description: 'Filter by event source (e.g. scheduler, chat, recorder)'
        since:
          type: number
          description: unix seconds — only logs after this time
        limit:
          type: number
          description: Max results (default 30, max 100)

  - name: token_usage
    description: >-
      Aggregate LLM call usage by day / provider / model (call counts, message
      counts, estimated response tokens). Data from llm_call_cache, tokens are
      estimates.
    parameters:
      type: object
      properties:
        days:
          type: number
          description: Only include the last N days (default 7)
        group_by:
          type: string
          enum: [day, provider, model]
          description: Aggregation dimension (default day)

  - name: task_detail
    description: >-
      Get scheduled task runtime state (status, trigger count, last trigger,
      last error, queue size). Without task_id returns all tasks.
    parameters:
      type: object
      properties:
        task_id:
          type: string
          description: Task ID (from list_scheduled_tasks)

  - name: config_dump
    description: >-
      Dump a config snapshot (settings, model providers with API keys redacted
      to *** , skill enablement). Never returns plaintext secrets.
    parameters:
      type: object
      properties: {}
      required: []

  - name: audit_query
    description: >-
      Query the self-admin audit log (tool calls with danger level, params,
      result summary, confirmed flag). Write-level and above operations are
      recorded automatically; read-level operations are not logged.
    parameters:
      type: object
      properties:
        tool:
          type: string
          description: 'Filter by tool name (e.g. "add_model")'
        level:
          type: string
          enum: [read, write, dangerous, self-modify]
          description: Filter by danger level
        since:
          type: number
          description: unix seconds — only records after this time
        limit:
          type: number
          description: Max results (default 50, max 200)

  - name: spec_get
    description: >-
      Load one of the bundled spec documents (author manuals for writing valid
      configs and knowing where to change code). Without name, lists available
      specs. Call BEFORE writing task configs, agent prompts, feature bundles,
      or code changes.
    parameters:
      type: object
      properties:
        name:
          type: string
          description: 'Spec name (e.g. "task-config"). Omit to list all specs.'

  - name: self_file_read
    description: >-
      Read a file from the app's own installation directory (source, docs,
      specs). Scope-limited to the app directory; path traversal is rejected.
    parameters:
      type: object
      properties:
        path:
          type: string
          description: 'File path relative to app root (e.g. "src/skills/system-config.ts")'
      required: [path]

  - name: self_grep
    description: >-
      Regex-search the app's own source/docs (grep_files scoped to the app
      installation directory). Use to locate definitions before changes.
    parameters:
      type: object
      properties:
        pattern:
          type: string
          description: Regex pattern
        glob:
          type: string
          description: 'File filter glob (e.g. "*.ts"), optional'
        max_results:
          type: number
          description: Max matches (default 50)

x-i18n:
  name_cn: 自我感知
  description_cn: 只读自我感知工具：应用状态、引擎状态、日志查询、token 用量、任务详情、配置快照（apiKey 脱敏）、审计日志查询。
  category_cn: 系统
  usage_cn: |-
    ## 快速开始

    - **应用状态**：app_status — 版本 / 启用技能数 / 信任模式 / 默认模型 / DB 行数
    - **引擎状态**：engine_status — Python 引擎 + 浏览器扩展 / Playwright 状态
    - **日志**：log_query({level?, keyword?, source?, since?, limit?})
    - **Token 用量**：token_usage({days?, group_by?})
    - **任务详情**：task_detail({task_id?})
    - **配置快照**：config_dump — 设置 / 模型（apiKey 脱敏）/ 技能启用情况
    - **审计**：audit_query({tool?, level?, since?, limit?})

    ## 说明

    - 全部只读（read 级），不产生审计噪音
    - config_dump 绝不返回明文 apiKey
  tools:
    app_status:
      name_cn: 应用状态
      description_cn: 获取应用自身状态快照（版本、启用技能数、信任模式、默认模型、DB 行数概览）。
    engine_status:
      name_cn: 引擎状态
      description_cn: 获取引擎状态（Python 引擎、浏览器扩展连接、Playwright 启动状态）。
    log_query:
      name_cn: 查询日志
      description_cn: 查询应用运行日志（app_logs 表），按级别/关键词/来源/时间过滤。
    token_usage:
      name_cn: Token 用量
      description_cn: 按天/提供商/模型聚合 LLM 调用用量与估算 token。
    task_detail:
      name_cn: 任务详情
      description_cn: 获取调度任务运行时状态（状态、触发次数、最近触发、最近错误）。
    config_dump:
      name_cn: 配置快照
      description_cn: 导出应用配置快照（设置、模型、技能），apiKey 脱敏为 ***。
    audit_query:
      name_cn: 查询审计记录
      description_cn: 查询自控审计日志（工具调用的危险等级、参数、结果摘要、是否经确认）。
    spec_get:
      name_cn: 获取说明书
      description_cn: 加载内置说明书（配置格式/改码地图权威规格），不传 name 列出全部。
    self_file_read:
      name_cn: 读自身文件
      description_cn: 读取应用自身安装目录内的文件（源码/文档），路径穿越会被拒绝。
    self_grep:
      name_cn: 搜索自身源码
      description_cn: 按正则在应用自身源码/文档中搜索，用于定位工具/功能定义位置。
---
