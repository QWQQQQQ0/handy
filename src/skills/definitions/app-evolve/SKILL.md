---
name: app-evolve
description: >-
  Self-evolution tools for the AI agent: read, override, and reset the app's
  own system prompts at runtime. Overrides are audited, structurally validated
  (protocol segments and placeholders must survive), and always reversible.
  This skill should be used when the agent needs to inspect or change how it is
  prompted, or review what prompt changes were made.
license: MIT
compatibility: Requires Tauri v2+
usage: |-
  ## Quick Start

  - **List**: system_prompt_list — 28 scenarios + which have overrides
  - **Get**: system_prompt_get({scenario, include_history?}) — effective prompt + source + history
  - **Override**: system_prompt_override({scenario, text}) — runtime body override (self-modify)
  - **Reset**: system_prompt_reset({scenario}) — fall back to factory default (dangerous)
  - **Plugins**: plugin_list / plugin_load({path|config}) / plugin_unload({plugin_id})
  - **Features**: feature_install({path}) / feature_uninstall({name}) / feature_list
  - **Skill update**: skill_update({id, skill_md}) / skill_rollback({id, to_version?}) — update + version rollback
  - **Self code edit**: code_propose_change({files, reason}) → code_apply_change({patch_id}) → code_rollback({patch_id})
  - **Release track**: update_check() → update_apply({version}) → update_rollback() — signed full-package upgrade

  ## Self-check

  - End-to-end acceptance script: docs/SELF_CONTROL_ACCEPTANCE.md (7-step
    self-check + 6-item regression checklist for the self-control feature set).

  ## Guard rails

  - Overrides must keep all placeholders ({menu}, {goal}, ...) and tool-call
    protocol language of the original — structural validation rejects violations.
  - Every write stores the old value in the audit log (audit_query
    {tool:"system_prompt_override"}) — that is the version history.
  - Factory defaults are never modified; reset is always one call away.
  - Plugin code is scanned for eval/Function/fetch/invoke/require — findings
    require an explicit danger_ack retry before loading.
  - Feature bundles are idempotent (same name+version = already_installed);
    uninstall is reverse-order and protects built-in skills + Agent references.
  - Feature manifest format: spec_get("feature-bundle").

tools:
  - name: system_prompt_list
    description: >-
      List all system prompt scenarios (28 keys) with whether an override is
      active and its update time.
    parameters:
      type: object
      properties: {}
      required: []

  - name: system_prompt_get
    description: >-
      Get the effective system prompt for a scenario (override if present,
      else factory default), with source marker and recent override history
      from the audit log.
    parameters:
      type: object
      properties:
        scenario:
          type: string
          description: 'Scenario key (e.g. "chat", "freeAgent")'
        include_history:
          type: boolean
          description: Include override history from audit log (default true)
      required: [scenario]

  - name: system_prompt_override
    description: >-
      Override a scenario's system prompt body at runtime (new sessions take
      effect immediately). Structural validation REJECTS text that drops
      placeholders or tool-call protocol language. Old value is stored in the
      audit log for rollback.
    parameters:
      type: object
      properties:
        scenario:
          type: string
          description: Scenario key
        text:
          type: string
          description: Override body (must keep original placeholders and tool protocol language)
      required: [scenario, text]

  - name: system_prompt_reset
    description: >-
      Remove the override for a scenario, falling back to the factory default
      prompt. The previous override stays in the audit log.
    parameters:
      type: object
      properties:
        scenario:
          type: string
          description: Scenario key
      required: [scenario]

  - name: plugin_list
    description: List currently loaded runtime plugins (id, name, tool names).
    parameters:
      type: object
      properties: {}
      required: []

  - name: plugin_load
    description: >-
      Load a plugin at runtime from a module path or inline config. Code is
      scanned for dangerous APIs (eval/Function/fetch/invoke/require) —
      findings require an explicit danger_ack retry before loading.
    parameters:
      type: object
      properties:
        path:
          type: string
          description: Plugin module path (or use config instead)
        config:
          type: object
          description: Inline plugin config (or use path instead)
          properties:
            id: { type: string }
            name: { type: string }
            description: { type: string }
            tools: { type: array, items: { type: object } }
        danger_ack:
          type: boolean
          description: Set true on retry after acknowledging dangerous API risk

  - name: plugin_unload
    description: >-
      Unload a runtime plugin by id. Its tools disappear from the tool list
      immediately.
    parameters:
      type: object
      properties:
        plugin_id:
          type: string
          description: Plugin ID (from plugin_list)
      required: [plugin_id]

  - name: feature_install
    description: >-
      Install a feature bundle (directory with feature.json declaring skills /
      promptOverrides / tasks). Idempotent — same name+version returns
      already_installed. Manifest format — spec_get("feature-bundle").
    parameters:
      type: object
      properties:
        path:
          type: string
          description: Feature bundle directory (or feature.json path)
      required: [path]

  - name: feature_uninstall
    description: >-
      Uninstall a feature bundle by name (reverse order — tasks, prompt
      overrides, skills). Built-in skills are protected; Agent references are
      checked and must be updated first. Format — spec_get("feature-bundle").
    parameters:
      type: object
      properties:
        name:
          type: string
          description: Feature name (from feature_list)
      required: [name]

  - name: feature_list
    description: List installed feature bundles (name, version, component counts).
    parameters:
      type: object
      properties: {}
      required: []

  - name: skill_update
    description: >-
      Update an existing user-defined skill from a new SKILL.md definition
      (same id), then re-register it so new tools take effect immediately.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Skill ID
        skill_md:
          type: string
          description: Full SKILL.md content (YAML frontmatter)
        implementation:
          type: string
          description: Optional skill-level JS implementation body
      required: [id, skill_md]

  - name: skill_rollback
    description: >-
      Roll a user-defined skill back to a previous version from the code
      history (every skill_update snapshots the old version). Without
      to_version, undoes the LAST update. The rollback itself is recorded —
      it can be rolled back too.
    parameters:
      type: object
      properties:
        id:
          type: string
          description: Skill ID
        to_version:
          type: number
          description: Target version (omit to undo the last update)
      required: [id]

  - name: code_propose_change
    description: >-
      Propose a source code change WITHOUT applying it. Writes the diff to
      workspace/patches/<id>/ for review. Whitelist — src/skills/**,
      src/config/**, src/backend/**, src/{pages,components,services,stores}/**,
      python-engine/**. src-tauri/** must use the release track. Requires dev
      mode or the allowSelfCodeEdit setting.
    parameters:
      type: object
      properties:
        files:
          type: array
          items:
            type: object
            properties:
              path: { type: string, description: File path relative to app root }
              new_content: { type: string, description: Full new file content }
            required: [path, new_content]
          description: Files to change (new_content = full content after edit)
        reason:
          type: string
          description: Change reason (for audit/records)
      required: [files, reason]

  - name: code_apply_change
    description: >-
      Apply a proposed patch — backup originals, write files, build the
      affected layers (python-engine no build / src/backend build-backend /
      src/** self-build or dev reload), then take effect via engine-restart /
      sidecar-restart / webview-reload. Build failure auto-restores backups.
      Effects defer while a stream/recording/task runs (idle protection).
      ALWAYS requires user confirmation.
    parameters:
      type: object
      properties:
        patch_id:
          type: string
          description: Patch ID (from code_propose_change)
      required: [patch_id]

  - name: code_rollback
    description: >-
      Roll back an applied patch — restore backed-up originals, rebuild the
      affected layers, same effect routing. Last resort — self-build --revert
      restores the previous dist.
    parameters:
      type: object
      properties:
        patch_id:
          type: string
          description: Patch ID
      required: [patch_id]

  - name: update_check
    description: >-
      Check the release channel for updates — fetch the signed update-manifest
      and compare versions (package.json version + build_id). Configure the
      source via settings_set updateManifestUrl first.
    parameters:
      type: object
      properties: {}
      required: []

  - name: update_apply
    description: >-
      Download and apply an update — sha256 + ed25519 signature verification,
      extract to update-staging, then a sidecar helper swaps directories after
      the app exits (old version to app-previous/) and relaunches. The app
      WILL restart into the new version. For native-layer changes that cannot
      hot-patch.
    parameters:
      type: object
      properties:
        version:
          type: string
          description: Target version (update_check latest_version)
      required: [version]

  - name: update_rollback
    description: >-
      Roll back to the previous version kept in app-previous/ (created by
      update_apply). Swaps directories back via the sidecar helper and
      relaunches. The app WILL restart.
    parameters:
      type: object
      properties: {}
      required: []

x-i18n:
  name_cn: 自我演化
  description_cn: 自我演化工具：读取/覆盖/重置应用自身的系统提示（可审计、可回滚）。覆盖前做结构校验保留协议段；每次写入旧值存入审计日志。
  category_cn: 系统
  usage_cn: |-
    ## 快速开始

    - **列出**：system_prompt_list — 28 个场景 + 覆盖状态
    - **读取**：system_prompt_get({scenario}) — 生效提示 + 来源 + 历史
    - **覆盖**：system_prompt_override({scenario, text}) — 运行时覆盖（self-modify 级）
    - **重置**：system_prompt_reset({scenario}) — 回落出厂默认（dangerous 级）

    ## 护栏

    - 覆盖文本必须保留原文占位符（{menu}/{goal}/…）与工具调用协议语义，否则拒绝
    - 每次写入旧值入审计日志（audit_query tool="system_prompt_override"）——即版本历史
    - 出厂默认永不动，reset 一键回厂
  tools:
    system_prompt_list:
      name_cn: 列出系统提示
      description_cn: 列出全部系统提示场景及覆盖状态。
    system_prompt_get:
      name_cn: 读取系统提示
      description_cn: 获取某场景生效中的系统提示（含来源标记与覆盖历史）。
    system_prompt_override:
      name_cn: 覆盖系统提示
      description_cn: 运行时覆盖某场景系统提示正文（结构校验 + 旧值入审计）。
    system_prompt_reset:
      name_cn: 重置系统提示
      description_cn: 删除覆盖，回落出厂默认（旧覆盖仍存审计日志）。
    plugin_list:
      name_cn: 列出插件
      description_cn: 列出当前已加载的运行时插件。
    plugin_load:
      name_cn: 加载插件
      description_cn: 运行时加载插件（危险 API 扫描 + danger_ack 二次确认）。
    plugin_unload:
      name_cn: 卸载插件
      description_cn: 按 id 卸载运行时插件，工具立即消失。
    feature_install:
      name_cn: 安装功能包
      description_cn: 安装功能包（skills/promptOverrides/tasks），幂等。
    feature_uninstall:
      name_cn: 卸载功能包
      description_cn: 逆序卸载功能包（内置技能保护 + Agent 引用检查）。
    feature_list:
      name_cn: 列出功能包
      description_cn: 列出已安装的功能包及组件数。
    skill_update:
      name_cn: 更新技能
      description_cn: 用新 SKILL.md 更新用户自定义技能并重新注册。
    skill_rollback:
      name_cn: 技能回滚
      description_cn: 回滚用户自定义技能到历史版本（每次更新自动快照，可反悔）。
    code_propose_change:
      name_cn: 提案代码变更
      description_cn: 提案源码变更不生效（diff 存 workspace/patches/ 供审阅）。
    code_apply_change:
      name_cn: 应用代码变更
      description_cn: 应用补丁（备份→构建→分级生效，失败自动还原，空闲保护）。
    code_rollback:
      name_cn: 回滚代码变更
      description_cn: 还原备份并重建（极端可用 self-build --revert 兜底）。
    update_check:
      name_cn: 检查更新
      description_cn: 拉取签名 manifest 比对版本（package.json version + build_id）。
    update_apply:
      name_cn: 应用更新
      description_cn: 下载升级包（验签）→ 旁路 helper 换目录 → 重启到新版本。
    update_rollback:
      name_cn: 回滚版本
      description_cn: 从 app-previous/ 换回上一版本并重启。
---
