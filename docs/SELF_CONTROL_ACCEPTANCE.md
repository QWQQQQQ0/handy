# 全量自控 · 闭环验收（自检剧本 + 回归清单）

> 对应 `docs/SELF_CONTROL_PLAN.md` STEP 8。LLM（或人工）依序执行剧本 7 步并全部通过，再过回归清单 6 项。
> 前置：技能页「未启用」区开启 **app-observe / app-manage / app-evolve** 三个自控技能（默认关门）。

## 一、自检剧本（7/7 通过为绿）

### 1. 自我认知 —— `app_status`

调用 `app_status`，结果应包含：
- `version`（package.json）与 `build_id`（自构建轨，未构建过可为空）
- `enabled_skills` ≥ 3（三个自控技能已开）、`self_control_trust_mode`（默认 normal）
- `default_model`（已配置模型时）与 `db_table_rows`（app_audit / skills 等行数）

### 2. 设置往返 —— `settings_set` → `settings_get` → 改回

1. `settings_set({key:"themeMode", value:"light"})`
2. `settings_get({keys:["themeMode"]})` → `"light"`，且 UI 设置页同步显示
3. `settings_set({key:"themeMode", value:"system"})` 改回

### 3. 调度执行 —— notify 任务全链路

1. `create_timer_task({name:"自检-notify", interval_ms: 3600000, action_type:"notify", notify_template:"自检通知"})` → 得 task_id
2. `task_run_now({id: task_id})` → success=true（dangerous 级，确认门生效）
3. `task_log({id: task_id})` → 有触发记录；`audit_query({tool:"task_run_now"})` 可查
4. `cancel_scheduled_task({task_id})` 清理

### 4. 功能包装卸 —— 最小 feature.json

1. 准备最小功能包目录（见 `docs/specs/feature-bundle.md` §5）：`feature.json` + `skills/hello.md`（一份含 tools 的 SKILL.md）
2. `feature_install({path})` → `status:"installed"`，技能页出现 hello 技能、其工具可调用一次
3. 再装一次 → `status:"already_installed"`（幂等）
4. `feature_uninstall({name:"hello-feature"})` → 技能/任务/提示覆盖干净移除
5. 反例：`feature_uninstall({name:"desktop-screen"})` → 被拒并提示改用 `toggle_skill`

### 5. 系统提示覆盖 —— 写入 → 验证 → 回厂

1. `system_prompt_override({scenario:"chat", text: 合规文本（含工具语义）})` → 成功
2. 新会话生效；`system_prompt_get({scenario:"chat"})` 显示 `source:"override"`
3. 反例：丢工具协议语义的纯文本 → **结构校验拒绝**
4. `system_prompt_reset({scenario:"chat"})` → 回厂默认

### 6. 技能版本化回滚 —— `skill_update` ×2 → `skill_rollback`

1. `save_skill` 建一个测试技能 → `skill_update` 改 v2 → 再改 v3
2. `skill_rollback({id})`（撤销最近）→ `skill_rollback({id, to_version:1})` 回 v1
3. executor 重注册后工具行为回到旧版；`audit_query({tool:"skill_rollback"})` 可查

### 7. 审计复盘 —— `audit_query`

`audit_query({limit:100})` 应能看到 1–6 步的全部写操作（tool_name、danger_level、params 脱敏、result_summary、confirmed），且无 read 级噪音。

## 二、回归清单（6/6 无回归）

| # | 路径 | 检查点 |
|---|---|---|
| 1 | 主 Chat 多轮工具调用 | 基础工具模式对话、连续工具调用、@agent 路由正常 |
| 2 | FreeAgent 任务 | toolMode=all 一轮任务跑完（tool_detail 菜单、finalize 收口） |
| 3 | 项目页内嵌 Chat | workspace 项目创建/会话/工具白名单生效 |
| 4 | 录制 → 分析 → 回放 | recorder 开始/停止 → analyze_recording 出模板 → workflow 回放 |
| 5 | 定时任务触发 | create_timer_task 到点自动执行（notify/agent_execute 各一） |
| 6 | MCP 工具调用 | add_mcp_server / use_mcp_server / 工具调用 / remove_mcp_server |

## 三、构建面已验证记录（静态，2026-12-17）

- `npx vite build` 全程通过；`cargo check` 通过（仅存量警告）
- 全部 SKILL.md js-yaml 解析通过（无冒号坑静默跳过）；工具名与实现零漂移、全表无重名
- self-build 全链路实测：vite 构建 → 后端构建 → 冒烟 → 原子换名 → `--revert` 回滚 ✓
- 发布轨验签实测：合法包 PASS / 篡改 version REJECTED / 篡改 sha256 REJECTED ✓

## 四、各 STEP 运行面验收汇总（需启动应用实测）

| STEP | 关键验收项 |
|---|---|
| 0 | 技能页工具数 = SKILL.md 列出数；Chat 逐技能清单一致 |
| 1 | `add_model` 后 `audit_query` 可查；trustMode=strict 时写工具弹确认；回归正常 |
| 2 | 开 app-observe 后菜单出工具；`config_dump` 无明文 apiKey；`log_query` 可查调用流 |
| 2.5 | 普通聊天 token 零注入；建任务前 LLM 经指针查 task-config；`self_grep('create_timer_task')` 命中 scheduler-tools.ts |
| 3 | `settings_set workspacePath` 设置页同步；任务 pause→resume→update→run_now→cancel 审计全链 |
| 4 | project_create 项目页可见；recorder 全链路出模板；agent_create 进 @ 列表 |
| 5 | plugin_load example-plugin +4 工具后 unload 消失；feature 装卸干净 |
| 6 | override 新会话生效；缺协议段被拒；reset 回厂 |
| 7 | 7-pre 正式版 5174 加载 + 兜底提示；7c propose→apply→rollback 且失败自动还原；7d 0.0.2 包升级→回滚 |

## 五、边界备忘（避免误判为 bug）

- **TS 工具实现不热载**：`src/skills/**` 的 TS 改动经 7c 也是「重建 + webview-reload」；免重启热更走 `save_skill`（JS body）与插件动态加载两条既有通道。
- **toggle_skill/save_skill 是 self-modify 级**：默认 normal 模式也走确认门（计划等级表如此）。
- **审计里 read 级不落库**；写级 params 中 apiKey/token 一律 `***`。
- **升级 helper 从 %TEMP% 启动**绕文件锁；升级失败时旧版留在 `app-previous/`，`update_rollback` 可换回。
