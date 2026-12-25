# 全量自控（本体掌控）分步实施计划

> 目标：让 LLM 能**完全掌控 Handy 本体** —— 运行时状态调整、自身功能安装/卸载、自身代码更新、系统提示自改，外加配套的感知/权限/审计闭环。
>
> **本文档是自包含的工单集合**。每个 STEP 都是独立工单，换上下文窗口后，新会话只需读「前置阅读」列出的文件即可开工，不依赖会话历史。

---

## 一、设计原则（保证不影响现有功能）

1. **纯增量**：只新增文件/表/工具，不改任何现有工具的签名与行为。现有 Chat / FreeAgent / 项目页 / 录制 / 调度链路一行不动。
2. **默认关门**：所有新工具挂在 3 个新 Skill 下（`app-observe` / `app-manage` / `app-evolve`），skills 表里默认 `enabled=0`。不开启就不出现在任何 LLM 工具列表里 —— 这就是天然的功能开关，无需额外 feature flag 体系。
3. **先审计后放权**：STEP 1 建好「权限分级 + 审计管线」后，STEP 3 起所有写操作走统一包装器。先有刹车，再上引擎。
4. **每个工具可独立验收**：验收标准都是「在 Chat 里调用 X 工具得到 Y」的形式，不需要理解整体架构。
5. **标准接入管线**：新工具 = schema 定义 + handler + 自动挂审计/权限。注册样板在 STEP 1 固化，后续步骤机械复制。

## 二、总体架构

### 新增模块布局

```
src/services/self-admin/          -- 自控地基（STEP 1）
├── audit.ts                      -- recordAudit / queryAudit（app_audit 表）
├── permission.ts                 -- DangerLevel / trustMode / checkPermission
└── index.ts                      -- runSelfAdmin() 统一包装器（审计+权限+执行）

src/skills/app-observe.ts         -- 感知技能（STEP 2，全部只读）
src/skills/app-manage.ts          -- 运行时管理技能（STEP 3/4，写）
src/skills/app-evolve.ts          -- 演化技能（STEP 5/6/7，安装/卸载/自改，危险）
src/skills/definitions/
├── app-observe/SKILL.md
├── app-manage/SKILL.md
└── app-evolve/SKILL.md

docs/specs/                       -- 说明书层（STEP 2.5，写类工具的「作者规格」）
├── code-map.md                   -- 能力→文件/函数地图（PROJECT_TREE 压缩改写）
├── build-ops.md                  -- 构建运维地图（改哪层跑哪个脚本）
├── db-schema.md                  -- 表结构速查
├── task-config.md                -- 调度任务配置规格
├── agent-prompt.md               -- 自定义 Agent 编写规范
├── feature-bundle.md             -- feature.json 格式规格（spec-first，供 STEP 5）
└── system-prompt-structure.md    -- 系统提示结构地图
```

### 危险等级（permission.ts 的唯一权威枚举）

| 等级 | 含义 | 例 | strict 模式 | normal 模式 | auto 模式 |
|---|---|---|---|---|---|
| `read` | 只读 | app_status | 直接执行 | 直接执行 | 直接执行 |
| `write` | 改运行时状态 | update_settings, task_pause | 确认 | 直接执行 | 直接执行 |
| `dangerous` | 不可逆/破坏性 | delete_chat_messages, skill_delete | 确认 | 确认 | 直接执行 |
| `self-modify` | 改自身能力/代码/提示 | save_skill, system_prompt_override, code_apply_change | 确认 | 确认 | 确认（auto 也不放行） |

trustMode 存 localStorage（`settings-store` 新字段），默认 `normal`。

### 三个新 Skill 的工具归属

- **app-observe**（只读，可放心开）：`app_status` / `engine_status` / `log_query` / `token_usage` / `task_detail` / `config_dump` / `audit_query` / `spec_get` / `self_file_read` / `self_grep`
- **app-manage**（写运行时）：`settings_set` / `settings_get` / `task_update` / `task_pause` / `task_run_now` / `conversation_*` / `skill_delete` / `model_delete` / `knowledge_update` / `knowledge_delete` / `ui_navigate` / `app_window_control` / `project_*` / `recorder_control` / `analyze_recording` / `capability_learn*` / `agent_*` / `multi_agent_*`
- **app-evolve**（自改，最后开）：`plugin_load` / `plugin_unload` / `plugin_list` / `feature_install` / `feature_uninstall` / `feature_list` / `system_prompt_get` / `system_prompt_override` / `system_prompt_reset` / `skill_rollback` / `code_propose_change` / `code_apply_change` / `code_rollback`

## 三、工单模板与换上下文操作指南

**每个 STEP 的格式固定为**：

```
### STEP-N：标题
一句话目标 / 前置阅读 / 变更点 / 实现要点 / 兼容性保证 / 验收标准 / 完成标志 / 规模
```

**换上下文后的新会话启动 prompt（复制即用）**：

```
请阅读 docs/SELF_CONTROL_PLAN.md，按其中 STEP-N 工单实施。
开工前只读该工单「前置阅读」列出的文件。完成后按「验收标准」逐条自检，
汇报结果，并把 PROJECT_TREE.md 中涉及的条目同步更新。
```

**步骤依赖图**（不相邻步骤无上下文依赖）：

```
STEP 0（工程债）──独立
STEP 1（权限+审计地基）──必须最先（除 0）
STEP 2（感知）──依赖 1
STEP 2.5（认知基建/说明书）──依赖 2
STEP 3（运行时状态）──依赖 1、2.5（写工具挂 L0 规格指针）
STEP 4（子系统控制）──依赖 1、3（仅工具注册样板）
STEP 5（安装/卸载）──依赖 1、3、2.5（feature-bundle 规格先行）
STEP 6（系统提示覆盖）──依赖 1、2.5（system-prompt-structure 规格）
STEP 7（自身代码更新）──依赖 1、2.5、5、6
STEP 8（闭环验收+文档）──依赖全部
```

---

## STEP 0：工程债清理（工具面文档对齐）

**一句话目标**：把现有工具定义的重名、schema 缺失、死代码清掉，为新工具腾出干净地基。

**前置阅读**（约 400 行）：
- `src/skills/system-config.ts`（重点：`tools` 数组与 `execute` 分发）
- `src/skills/scheduler-tools.ts`
- `src/skills/app-builder.ts`（只看 `save_project` 分支）
- `src/skills/definitions/system-config/SKILL.md`、`scheduler-tools/SKILL.md`、`chat-tools/SKILL.md`、`app-builder/SKILL.md`

**变更点**：
1. **重名去重**：`list_scheduled_tasks` 同时存在于 system-config 和 scheduler-tools。保留 scheduler-tools 的详细版；system-config 版改名 `list_tasks_brief`（或直接删，若 SKILL.md 未列）。
2. **schema 对齐**：
   - `definitions/system-config/SKILL.md` 补 `save_skill` + MCP 四工具（`add_mcp_server`/`remove_mcp_server`/`list_mcp_servers`/`use_mcp_server`）
   - `definitions/scheduler-tools/SKILL.md` 补 `wait_for_screen_change`
   - `definitions/chat-tools/SKILL.md` 补 `propose_project_plan`
   - `definitions/web-screen/SKILL.md` 补 `web_scroll`
   - `app-builder`：二选一 —— 给 `save_project` 补进 SKILL.md 与 tools 数组（让 LLM 调得到），或删除 execute 里的死分支
3. **stub 标记**：`src/skills/phone.ts` 工具在 SKILL.md description 加「(未实现)」前缀，`tool-disclosure` 的 `buildMenuText` 跳过 description 含 `(未实现)` 的工具。
4. **死代码裁决**：`src/services/agent-memory.ts` 全项目无引用 —— 删除该文件，或在文件头注释标注「DEAD CODE，勿接线」。二选一，推荐删除。

**兼容性保证**：仅改 SKILL.md 文档、重命名未被 SKILL.md 记录的内部工具、删死文件。所有对外行为不变（`save_project` 若选择补 schema，属于「让隐藏功能可见」，不是行为变更）。

**验收标准**：
- 启动应用后在技能页查看：每个技能的工具数 = SKILL.md 列出的工具数，无重复工具名
- Chat 里让 LLM `list_skills` 后逐技能报工具清单，与 SKILL.md 一致
- `npx vite build` 通过

**完成标志**：工具面 schema 与实现零漂移。**规模**：小（~1 小时）。

---

## STEP 1：权限与审计地基（self-admin）

**一句话目标**：建好「危险等级 + 信任模式 + 审计表 + 统一包装器」，之后所有自控工具都走这条管线。

**前置阅读**（约 300 行）：
- `src/db/index.ts`（只看 DDL 区 10-360 行的表定义写法 + `runMigrations` 411 行 + `addColumnIfMissing` 404 行）
- `src/stores/settings-store.ts`（字段定义与 localStorage 持久化模式）
- `src/skills/tool-disclosure.ts`（重点 68 行 `FREE_AGENT_TOOLS`）
- `src/skills/chat-tools.ts` 的 `request_user_input` 实现（确认交互复用它）

**变更点**：
1. **DB**：`src/db/index.ts` DDL 加表：
   ```sql
   CREATE TABLE IF NOT EXISTS app_audit (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     ts INTEGER NOT NULL,
     tool_name TEXT NOT NULL,
     danger_level TEXT NOT NULL,
     params_json TEXT,
     result_summary TEXT,
     confirmed INTEGER DEFAULT 0,
     session_id TEXT
   )
   ```
   `src/db/types.ts` 加 `AppAuditRow`。
2. **`src/services/self-admin/audit.ts`**：
   ```ts
   recordAudit(entry: {tool, level, params, resultSummary, confirmed, sessionId}): Promise<void>
   queryAudit(filter: {tool?, level?, since?, limit?}): Promise<AppAuditRow[]>
   ```
3. **`src/services/self-admin/permission.ts`**：
   ```ts
   type DangerLevel = 'read'|'write'|'dangerous'|'self-modify'
   type TrustMode = 'strict'|'normal'|'auto'
   checkPermission(level: DangerLevel, mode: TrustMode): {needConfirm: boolean}
   ```
   规则见「总体架构」表格。trustMode 读 settings-store 新字段 `selfControlTrustMode`（localStorage key `self_control_trust_mode`，默认 `'normal'`）。
4. **`src/services/self-admin/index.ts`**：统一包装器
   ```ts
   runSelfAdmin<T>(tool: string, level: DangerLevel, params: any,
     exec: () => Promise<T>): Promise<{ok: boolean, needConfirm?: boolean, data?: T}>
   // 内部：checkPermission → (需确认则返回 needConfirm，由调用方走 request_user_input) → exec → recordAudit
   ```
5. **settings-store** 加 `selfControlTrustMode` + `setSelfControlTrustMode`（照抄 `setThemeMode` 的模式）。
6. **`FREE_AGENT_TOOLS` 裁决**：删除该死白名单常量，改为注释指向 danger-level 机制（危险判定以 `runSelfAdmin` 的 level 为准）。同时更新 `chat-tools.ts:180` 附近过时注释。
7. **样板挂钩**：把 `system-config.ts` 中 6 个写工具（`toggle_skill`/`save_skill`/`switch_model`/`add_model`/`update_model`/`update_settings`）的 execute 分支包上 `runSelfAdmin`（level：前 2 个 `self-modify`，`add_model`/`update_model`/`update_settings` 为 `write`，`switch_model` 为 `write`）。**这是唯一改动现有技能的步骤**，只在 execute 内部包一层，不动 schema。
8. **工具**：`audit_query`（level=`read`），挂在 system-config（STEP 2 后移至 app-observe）。

**兼容性保证**：新增 1 表 + 1 目录 + 1 store 字段；`system-config` execute 只加包装不改逻辑；trustMode 默认 `normal` 时现有写工具行为与今天一致（write 级不弹确认）。

**验收标准**：
- Chat 中调用 `add_model` 后，`audit_query` 返回该条记录（含 params、danger_level、confirmed）
- 把 trustMode 设为 `strict` 后调用 `update_settings` → 返回 needConfirm / 弹 `request_user_input` 确认后才生效
- 调用 `audit_query` 本身不产生审计噪音（read 级可不落库，或落库但查询默认排除自身）
- 现有回归：主 Chat 多轮工具调用、FreeAgent 一轮任务均正常

**完成标志**：包装器可复用、审计可查、strict 确认生效。**规模**：中（~半天）。

---

## STEP 2：自我感知（app-observe，全部只读）

**一句话目标**：LLM 第一次能「看见」自己的运行状态——日志、引擎、用量、配置快照。

**前置阅读**（约 400 行）：
- `src/skills/knowledge-tools.ts`（新技能类的最小样板：Skill 接口 + tools 数组 + execute）
- `src/skills/system-config.ts`（execute 分发模式 + STEP 1 的 `runSelfAdmin` 用法）
- `src/services/app-logger.ts` + `src/db/index.ts` 的 `app_logs` 表定义（178 行附近）
- `src-tauri/src/commands/bridge.rs`（`prewarm_python_engine` 182 行、`get_extension_status` 197 行，只看命令名与返回结构）

**变更点**：
1. **新文件** `src/skills/app-observe.ts`：`AppObserveSkill implements Skill`，id=`app_observe`，全部工具 level=`read`。
2. **工具清单**（handler 数据源都已存在）：
   | 工具 | 数据源 |
   |---|---|
   | `app_status` | 版本（package.json import）、启用技能数（skill-store）、trustMode、当前默认模型、DB 表行数概览 |
   | `engine_status` | Tauri `invoke('get_extension_status')` + `invoke('prewarm_python_engine')` 的返回（进程/端口 19840/扩展连接） |
   | `log_query` | `app_logs` 表（按 level/关键词/时间过滤，limit） |
   | `token_usage` | `llm_call_cache` / `app_logs` 中 LLM 调用记录聚合（按天/按 provider 的次数与估算 token） |
   | `task_detail` | `scheduledTaskManager.getStates()` + 该任务最近触发记录 |
   | `config_dump` | settings/model/skill 配置快照，**apiKey 脱敏为 `***`** |
   | `audit_query` | 从 system-config 移入（或留双注册但归 app-observe） |
3. **SKILL.md**：`src/skills/definitions/app-observe/SKILL.md`，逐工具一行描述。
4. **注册**：照 knowledge-tools 的方式在 `builtin-executor.ts` 的技能装配处加一行（搜 `KnowledgeTools` 的注册点照抄）。skills 表新行默认 `enabled=0`，在技能页手动开启验收。

**兼容性保证**：纯新增 skill，不动任何现有文件（除 builtin-executor 注册一行 + PROJECT_TREE.md）。不开就完全不存在。

**验收标准**：
- 技能页开启 app-observe 后，Chat 工具菜单出现 7 个工具
- 逐个调用返回合法 JSON；`config_dump` 中无明文 apiKey
- `log_query` 能查到刚才工具调用的审计/日志条目

**完成标志**：LLM 一句话能说清自己当前状态。**规模**：中（~半天）。

---

## STEP 2.5：认知基建（说明书层 + 自源码可见性）

**一句话目标**：解决「放权 ≠ 赋知」——LLM 不只知道能干什么，还知道**怎么写才合法、去哪改才对**；且说明书按需加载，**基础聊天零负担**。

**问题模式**（源码域缺口的泛化）：每个写工具域都需要「认知三角」——①读现状（get/status 类工具）②规格地图（作者规格/结构地图）③验证反馈（校验/回滚）。计划里①③基本配齐，②系统性缺失：知道 `feature_install` 能装，不知道 feature.json 怎么写；知道 `agent_create` 能建，不知道 prompt 怎么起草；能 `grep_files`，但搜不到自己源码（read_file/grep_files 锁在 workspace/）。

**前置阅读**（约 500 行）：
- `src/docs/PROJECT_TREE.md`（写 code-map 说明书的底稿——能力→文件地图从它压缩改写）
- `src/skills/knowledge-tools.ts`（spec_get 工具的实现样板）
- `src/skills/code-tools/file-ops.ts` + `shell-utils.ts`（现有 read_file/grep_files 的路径作用域限制方式，self_file_read/self_grep 照此加安装目录作用域）
- `src/config/system-prompts.json`（只看 28 个场景 key 列表，写 system-prompt-structure 用）

**变更点**：

1. **说明书文档**（`docs/specs/`，每份 50~100 行，PROJECT_TREE 为底稿，**标注权威源码路径防漂移**）：
   | 文档 | 内容 | 权威源 |
   |---|---|---|
   | `code-map.md` | 能力→文件/函数地图（工具定义在哪、执行链路在哪、页面在哪） | PROJECT_TREE.md 压缩改写 |
   | `build-ops.md` | 构建运维地图：改哪层跑哪个脚本（`npx vite build` / `build-backend.cjs` / **不跑 tsc** 的坑） | AGENTS.md + tauri.conf.json |
   | `db-schema.md` | 27 张表用途 + 关键列速查 | src/db/index.ts DDL |
   | `task-config.md` | TriggerConfig/TaskActionConfig 判别联合的合法取值 + 示例 | src/types/scheduler.ts |
   | `agent-prompt.md` | 自定义 Agent 编写规范：system_prompt 写法、tool_names 合法值获取（`list_skills`） | src/stores/agent-store.ts |
   | `feature-bundle.md` | feature.json 格式规格（**spec-first**：先定格式，STEP 5 实现照此） | 本计划 STEP 5 |
   | `system-prompt-structure.md` | 28 场景 key 清单 + 每个提示词的「协议段（禁改）/可改段」划分 | src/config/system-prompts.json |
2. **三级按需加载**（核心约束：**基础 LLM 询问不携带重信息**）：
   - **L0 常驻**：写类工具 description 末尾挂 ~20 token 指针，如「配置格式: `spec_get('task-config')`」——只有一行指针随工具 schema 走，说明书正文不进上下文
   - **L1 按需**：`spec_get({name})`（app-observe，read 级）返回说明书全文；`docs/specs/` 同时进知识库扫描根，`knowledge_search` 亦可召回
   - **L2 深查**：`self_file_read` / `self_grep` 直接看权威源码
   - **普通聊天（无工具调用）不注入任何说明书**，token 与今天完全一致
3. **自源码可见性**（修源码域①缺口）：
   - `self_file_read({path})` / `self_grep({pattern, glob?})`（read 级，只读）
   - 作用域限定**应用安装目录**（源码随包分发，见 7-pre）+ `docs/`；路径穿越校验（realpath 必须在白名单根内）
   - 与现有 `read_file`/`grep_files`（workspace/ 作用域）互不干扰
4. **知识库接线**：`kb_scan_roots` 表增加 `<app_root>/docs`（注意：默认扫描根是 Desktop/Documents/Downloads，**不含应用目录**，需显式添加）→ `knowledge_refresh` 后说明书进向量索引

**兼容性保证**：纯只读工具 + 新文档目录，零侵入；不开 app-observe 则新工具和说明书对 LLM 完全不存在；普通聊天上下文一字不加。

**验收标准**：
- 普通聊天前后 token 对比无变化（说明书零注入）
- 调用 `create_timer_task` 类写工具前，LLM 经 L0 指针调 `spec_get('task-config')`，产出的 trigger/action JSON 符合判别联合合法取值
- `self_grep({pattern:'create_timer_task'})` 能在安装目录搜到工具定义位置（源码域「知道去哪改」闭环）
- `knowledge_search('feature.json 格式')` 能召回 feature-bundle.md

**完成标志**：写类工具动手前有规格可查、改码有图可循，且基础对话负担为零。**规模**：中（7 份说明书 ~1 天 + 工具接线 ~半天）。

---

## STEP 3：运行时状态调整（app-manage 第一批）

**一句话目标**：补齐所有「改运行时状态」的写工具——设置全字段、调度全生命周期、会话管理、删除对称。

**前置阅读**（约 500 行）：
- `src/stores/settings-store.ts`（全文，列出每个 setter）
- `src/skills/scheduler-tools.ts` + `src/services/watcher/watcher-manager.ts` 的 `ScheduledTaskManager` 接口（create/remove/getStates 之外还有什么）
- `src/stores/chat/` 或 `src/services/project-workspace/sessions.ts`（会话 CRUD 的现有入口）
- `src/skills/app-manage.ts` 不存在——按 STEP 2 的 app-observe 样板新建

**变更点**：
1. **新文件** `src/skills/app-manage.ts`（id=`app_manage`）+ `definitions/app-manage/SKILL.md`。
2. **设置类**（level=`write`）：
   - `settings_get({keys?})` / `settings_set({key, value})`，支持全字段：`themeMode` / `locale` / `enableGlobalListener` / `workspacePath` / `disabledTools` / `favoriteTools` / `pythonImportWhitelist` / `imageHdMode` / `selfControlTrustMode`（后两者若 store 尚无 setter，先在 settings-store 补 `setHdImageMode`，照 `setEnableGlobalListener` 模式）
   - 注意：`update_settings` 保留不动（兼容），`settings_set` 是超集
3. **调度类**（level=`write`；`task_run_now` 为 `dangerous`）：
   - `task_update({id, patch})` —— 改名/改 enabled/改触发配置（watcher-manager 若无 update 方法，实现为 remove+create 同 id 重建，DB 层复用现有行）
   - `task_pause({id})` / `task_resume({id})` —— 若 Scheduler 有 enabled 概念直接用；否则包装为暂停轮询
   - `task_run_now({id})` —— 立即触发一次动作（复用 action-executor 四路分发）
   - `task_log({id, limit})` —— 该任务最近执行记录（app_logs 或 scheduler 自有日志）
4. **会话类**（`conversation_delete` 为 `dangerous`）：
   - `conversation_list` / `conversation_create` / `conversation_rename` / `conversation_delete` —— 对 `conversations`/`messages` 表（SQL 写法参照 `chat-tools.ts` 的 `search_chat_history`/`delete_chat_messages`）
5. **删除对称**（全部 `dangerous`）：
   - `skill_delete({id})` → `useSkillStore.deleteSkill(id)`（skill-store.ts:74 现成）
   - `model_delete({providerId})` → model-config-store 删 provider（若无 delete 方法，补一个，照 `save` 的持久化模式）
   - `knowledge_update({id, patch})` / `knowledge_delete({id})` → knowledge-base/index.ts 的 kb_items 行级操作（若无，补 `updateItem`/`deleteItem`）
6. **UI 类**（level=`write`，可选做）：
   - `ui_navigate({page})` —— 约定 page 枚举对应 `router.tsx` 路由表
   - `app_window_control({window:'main'|'float', action})` —— 参照 `src/components/float-window-toggle.tsx` 的 `WebviewWindow.getByLabel('float')` 用法

**兼容性保证**：新 skill 默认关；所有新工具走 `runSelfAdmin`；不改任何现有 setter 行为，只做调用方。

**验收标准**：
- `settings_set({key:'workspacePath', value:'D:/tmp'})` 后 UI 设置页同步显示
- 创建定时任务 → `task_pause` → `task_resume` → `task_update` 改名 → `task_run_now` 立即触发 → `cancel_scheduled_task`（现有工具）删除，全链路审计可查
- `conversation_delete` 在 strict 模式下弹确认
- 回归：现有 scheduler-tools 四件套行为不变

**完成标志**：运行时状态「可读可写可暂停可回滚」。**规模**：大（~1 天）。

---

## STEP 4：子系统控制面（app-manage 第二批）

**一句话目标**：项目、录制器、能力学习器、用户 Agent、多 Agent 协作五个子系统开闸。

**前置阅读**（按做哪个子系统读哪个，互不依赖）：
- 项目：`src/services/project-workspace/index.ts` + `sessions.ts`（函数签名清单）
- 录制：`src/services/recorder/index.ts` 的 `UnifiedRecorder` 公开方法 + `src/services/analyzer/index.ts` 的 `UnifiedAnalyzer`
- 学习：`src/services/capability-learner/index.ts` 导出函数
- Agent：`src/stores/agent-store.ts`（createAgent/updateAgent/deleteAgent/toggleAgent/getEnabledAgents）
- 多 Agent：`src/services/multi-agent/orchestrator.ts` 导出方法

**变更点**（全部加进 `app-manage.ts`，level 见括号）：
1. `project_create({name, kind, projectPrompt, tools, sessions})`（write）—— 直接调 `createWorkspaceProject` + `ensureWorkspaceScaffold`；`project_list` / `project_activate` / `project_session_manage({projectId, action: create|rename|archive|delete})`（delete 为 dangerous）。让 `propose_project_plan` 从「只能提案」升级为「可落地」（提案工具保留不动）。
2. `recorder_control({action: start|pause|resume|stop|cancel})`（write）+ `recorder_status`（read）—— 调 unifiedRecorder；`analyze_recording({taskId, mode:'llm'|'local'})`（write）—— 调 unifiedAnalyzer.analyze/analyzeLocal。
3. `capability_learn({action: start|pause|resume|stop|auto})`（write）+ `capability_learn_status`（read）+ `capability_list_discovered`（read）。
4. `agent_create({name, description, systemPrompt, toolNames})` / `agent_update` / `agent_delete`（self-modify）/ `agent_list` / `agent_toggle` —— agent-store CRUD。**注意**：systemPrompt 是自我修改载体，按 self-modify 审计。
5. `multi_agent_start_project({goal, modules})`（write）/ `multi_agent_task_tree({projectId})`（read）/ `multi_agent_resume({projectName})`（write）。

**兼容性保证**：均为对现有 service 函数的薄封装，不改 service 内部；agent-store CRUD 目前只有 UI 调用，加工具不影响 UI 路径。

**验收标准**：
- LLM 经工具创建一个 workspace 项目 → 项目页出现该项目 → `project_session_manage` 建会话 → `project_session_manage` 删除（确认门生效）
- `recorder_control start` → 手动点几下 → `recorder_control stop` → `analyze_recording` 返回模板 JSON
- `agent_create` 建的 Agent 出现在 @ 提及列表，`agent_delete` 后消失

**完成标志**：五大子系统 LLM 全可达。**规模**：大（~1 天，五个子系统可拆成 5 个微工单分多次上下文做，做完一个删一个）。

---

## STEP 5：功能安装与卸载（app-evolve 第一批）

**一句话目标**：插件装卸载 + 「功能包」安装/卸载——LLM 第一次能给自己增删成建制的能力。

**前置阅读**（约 350 行）：
- `src/skills/builtin-executor.ts`（重点 223-264 行的 `loadPluginFromPath`/`loadPluginFromConfig`/`unloadPlugin`）
- `src/skills/plugin-loader.ts`（`PluginLoader`/`PluginRegistry` 接口）
- `src/skills/skill-store.ts` 72-75 行（createSkill/updateSkill/deleteSkill/toggleSkill 签名）
- `src/services/project-workspace/frontmatter.ts`（manifest 解析可复用 js-yaml 模式）

**变更点**：
1. **新文件** `src/skills/app-evolve.ts`（id=`app_evolve`）+ `definitions/app-evolve/SKILL.md`。
2. **插件三件套**（level：list=`read`，load/unload=`self-modify`）：
   - `plugin_list()` / `plugin_load({path? | config?})` / `plugin_unload({pluginId})` —— 直接包装 builtin-executor 三个现成导出。load 前对插件代码做危险 API 扫描（`eval`/`Function`/`fetch`/`invoke`/`require` 出现则在结果中警告并要求确认）。
3. **功能包（feature bundle）**：
   - 契约：一个目录含 `feature.json`（`{name, version, description, skills: [{md, js}], promptOverrides?: {scenario: text}, tasks?: [TaskConfig]}`）
   - `feature_install({path})`（self-modify）：解析 manifest → 逐 skill `createSkill` + executor.register → 写 promptOverrides（依赖 STEP 6，若未做则跳过该字段并警告）→ 逐 task `scheduledTaskManager.create`。**幂等**：同 name+version 二次安装返回 already_installed。
   - `feature_uninstall({name})`（dangerous）：逆序卸载（删任务 → 删 promptOverrides → `deleteSkill`）。**保护**：内置技能（skill id 在内置清单内）拒绝卸载，只能 `toggle_skill` 关闭；被自定义 Agent 的 toolNames 引用时返回引用清单要求先改 Agent。
   - `feature_list()`（read）：列出已装功能包（新增 DB 表 `feature_installs(name, version, installed_at, manifest_json)`，DDL 加在 `src/db/index.ts`）。
4. **技能生命周期补齐**（self-modify）：`skill_update({id, skillMd})` → `updateSkill`（skill-store.ts:73 现成）+ executor 重注册。

**兼容性保证**：新表 + 新 skill；插件 API 之前就有只是没暴露；内置技能卸载保护防止 LLM 拆掉自己脚下的地板。

**验收标准**：
- `plugin_load` example-plugin 路径 → 工具菜单多 4 个工具 → `plugin_unload` 后消失
- 造一个最小 feature.json + 一个 skill → `feature_install` → 技能页可见且工具可用 → `feature_uninstall` → 干净移除（含任务与技能）
- 尝试 `feature_uninstall` 内置 desktop-screen → 被拒绝并返回改用 toggle_skill 的提示

**完成标志**：能力可装卸且可回退。**规模**：大（~1 天）。

---

## STEP 6：系统提示运行时覆盖层（app-evolve 第二批）

**一句话目标**：LLM 能读/改/重置自己的系统提示，且永远可一键回滚。

**前置阅读**（约 250 行）：
- `src/services/llm-gateway/gateway.ts`（`buildSystemPrompt` 的场景拼装逻辑）
- `src/config/system-prompts.json`（只看场景 key 列表，不要全文）
- `src/db/index.ts` 的迁移写法（`addColumnIfMissing` 样板）

**变更点**：
1. **存储**：新 DB 表（不要放 localStorage——要审计、要跨窗口一致）：
   ```sql
   CREATE TABLE IF NOT EXISTS system_prompt_overrides (
     scenario TEXT PRIMARY KEY,
     override_text TEXT NOT NULL,
     updated_at INTEGER NOT NULL
   )
   ```
2. **接线**：`gateway.buildSystemPrompt(scenario, ...)` 在读 `system-prompts.json` 之后、拼装之前，查 override 表命中则替换正文（**只替换正文，不动结构/工具说明**，避免 LLM 改提示时把工具协议删了——拼装顺序里协议段保持强制注入）。
3. **工具**（都在 app-evolve）：
   - `system_prompt_list()`（read）—— 列出 scenario + 是否有覆盖
   - `system_prompt_get({scenario})`（read）—— 返回生效中的提示（含覆盖标记）
   - `system_prompt_override({scenario, text})`（self-modify）—— 写覆盖
   - `system_prompt_reset({scenario})`（dangerous）—— 删覆盖行，回落到编译期默认
4. **护栏**：override 写入前跑结构校验（必须保留 `{menu}`/工具协议占位符所在段落，缺失则拒绝）；每次写入把旧值记进 app_audit 的 params_json（天然版本历史，`system_prompt_get` 可查）。

**兼容性保证**：无覆盖行时 `buildSystemPrompt` 行为与今天逐字节一致；表空 = 零影响。

**验收标准**：
- `system_prompt_override('chat', text)` 后新会话生效，旧默认仍在（`system_prompt_get` 显示来源=override）
- 尝试写入不含工具协议段的文本 → 被结构校验拒绝
- `system_prompt_reset('chat')` 后行为回到出厂
- 回归：不设覆盖时,所有场景提示与改前一致（可写个小脚本对比 buildSystemPrompt 输出）

**完成标志**：提示可自改、可审计、可回滚。**规模**：中（~半天）。

---

## STEP 7：自身代码更新（app-evolve 第三批，最高风险）

**一句话目标**：正式版（NSIS 装机版）也能自构建自升级——双轨体系：用户机自构建热更（skills/前端/后端/Python）+ 发布轨签名升级包（原生层/整包），级级有回滚。

**前置阅读**（按 7-pre / 7a / 7b / 7c / 7d 分别读）：
- 7-pre：`src-tauri/tauri.conf.json` + `src-tauri/src/lib.rs`（setup 段 148-215 行）+ `scripts/server.cjs` + `scripts/build-backend.cjs`
- 7a：`src/stores/skill-store.ts` + `src/skills/user-defined.ts`（JS 实现的执行机制 `new Function`）
- 7b：`src/skills/plugin-loader.ts` + `docs/PLUGIN-GUIDE.md`
- 7c：`scripts/build-backend.cjs` + `package.json` 的 scripts + `AGENTS.md`（构建注意事项）
- 7d：`src-tauri/Cargo.toml`（插件清单）+ Tauri v2 `tauri-plugin-updater` 文档（若走官方 updater；用自研 helper 则只需看 `src-tauri/src/lib.rs` 的子进程管理模式）

**变更点**：

**7a 技能代码版本化 + 回滚**（前置，必做）
- `skills` 表加列：`version INTEGER DEFAULT 1`、`updated_at INTEGER`（`addColumnIfMissing` 样板）
- 新表 `skill_code_history(id, skill_id, version, code, saved_at)` —— 每次 `save_skill`/`skill_update` 自动把旧实现存入
- 工具：`skill_rollback({id, toVersion?})`（self-modify）—— 恢复历史版本并重注册

**7b 插件热载加固**
- `plugin_load` 增加来源记录（path → app_audit）；`plugin_unload` 后强制 `executor` 工具列表刷新。此部分在 STEP 5 已基本完成，本步只补「加载失败自动回滚」（load 抛错时清理半注册状态）。

**7-pre 正式版可升级架构（一次性前置，动线最小）**

架构事实（已核实 `src-tauri/tauri.conf.json` + `src-tauri/src/lib.rs` + `scripts/server.cjs`）：
- **构建不停应用**：构建都是旁路子进程，只写产物文件，运行中应用照常跑。
- **正式版本来就依赖用户机 Node**（`lib.rs:169` 从 PATH 解析 `node.exe` 启动 sidecar）——应用天生半自托管，用户机构建的前提已存在。
- **sidecar 后端不内嵌**（exe 旁 `dist-backend/server.cjs`，带 5174 端口探测）——文件式、可独立重启。
- **Python 引擎**文件式子进程——可独立重启。
- **唯一硬阻塞：前端资产编译期内嵌进 exe**（`frontendDist: "../dist"`）——`vite build` 改了 dist 也没用，webview 从 exe 读旧资源，重建 exe 又被 Windows 文件锁挡住。

改造内容（只动加载方式，不动业务代码）：
1. **前端资产外部化**：`src/backend/server-entry.ts`（及 `dist-backend` 构建）增加静态托管 `dist/`（仅绑定 `127.0.0.1`）；主窗口 setup 后 `navigate('http://127.0.0.1:5174')`（Tauri `WebviewWindow.navigate`）。exe 内嵌 dist **保留**，降级为恢复兜底——sidecar 起不来时窗口停留在内嵌旧版 UI 并显示修复提示。
2. **构建工具随包分发**：`esbuild.exe` + `tailwindcss` standalone CLI 放 `exe_dir/tools/`；安装目录携带 `src/` 与 `scripts/self-build.cjs`（统一构建入口：前端 esbuild+tailwind、后端 build-backend.cjs，**不跑 tsc**，见 AGENTS.md）。生产重建不再需要 node_modules（esbuild 单文件二进制 + tailwind CLI 单文件）。
3. **staging 原子换名**：构建产物先落 `dist-staging/`，冒烟校验（入口 JS 可解析、关键 chunk 齐全）通过后 `dist → dist-previous`、`dist-staging → dist`（同卷 rename，毫秒级）；webview reload 加载新版，失败自动回退 `dist-previous`。

**兼容性保证**：dev 模式（devUrl 3000 + Vite 中间件）路径不变；不改任何技能/工具代码；外部化失败时内嵌 UI 兜底，应用不会变砖。

**7c 源码级受控自更新**（dev / 正式版均支持，依赖 7-pre）

**变更分类 → 构建/生效矩阵**（`code_apply_change` 的核心路由表）：

| 变更层 | 构建动作 | 生效方式（effect 值） | 停主程序？ |
|---|---|---|---|
| `python-engine/**` | 无需构建 | `engine-restart`：bridge kill+respawn Python 子进程 | 否 |
| `src/backend/**` | `node scripts/build-backend.cjs` | `sidecar-restart`：kill+respawn node 子进程 | 否 |
| `src/**`（dev） | 无需构建（Vite 按需编译） | `webview-reload`：刷新 webview 即生效 | 否 |
| `src/**`（正式版，7-pre 后） | `node scripts/self-build.cjs`（esbuild+tailwind，staging→原子换名） | `webview-reload`：刷新 webview 即生效 | 否 |
| `src-tauri/**` | 不自动构建 | `release-track`：走 7d 发布轨出升级包 | 经 7d 重启到新版 |

工具三件套（app-evolve）——**两段式：Apply 段不停应用，Effect 段分级可控**：

- `code_propose_change({files: [{path, newContent}], reason})`（self-modify）—— **只写不生效**：diff 存 `workspace/patches/<timestamp>/`，返回 diff 文本供用户确认。路径白名单：`src/skills/**`、`src/config/**`、`src/backend/**`、`src/pages|components|services|stores/**`、`python-engine/**`；改 `src-tauri/**` 时返回「原生层走 7d 发布轨」。
- `code_apply_change({patchId})`（self-modify，**强制确认，auto 模式也不放行**）—— Apply 段：git 工作区快照（`git stash create` 或备份 `workspace/patches/<id>/backup/`）→ 应用文件 → 按上表跑对应构建（子进程后台执行；失败自动还原备份并返回错误日志尾部）。Effect 段（构建成功后）：
  - `engine-restart` / `sidecar-restart`：自动执行，主程序无感（sidecar 重启毫秒级，5174 请求加一次重试）
  - `webview-reload`：自动刷新（先检查空闲，见下）
  - `release-track`：返回「需出正式升级包」，引导走 7d
  - **空闲保护**：有流式对话/录制/调度任务执行中时，Effect 段一律只排队不执行——shadow 产物落盘 + 标记 pending-apply，空闲或下次启动时原子生效。保证运行中的会话永不被半成品状态砸到。
- `code_rollback({patchId})`（dangerous）—— 从备份还原 + 按同一矩阵重建/重启；7-pre 的 `dist-previous` 是 reload 级回退的最后一道保险。

**7d 发布轨：原生层/整包自升级（正式版更新器）**

覆盖 `src-tauri/**` 及任何需要重打 NSIS 的变更。构建在开发机/CI（用户机无 Rust 工具链），升级闭环在用户机自动完成：

1. **发布产物**：`update-manifest.json`（`{version, channel, artifacts: [{path, url, sha256, size}], min_version}`）+ 升级包（app 目录级全量 zip 或 diff zip：exe、dist/、dist-backend/、python-engine/、tools/）+ **ed25519 签名**（manifest 整体签名，公钥编译进 exe）。
2. **运行时工具**（app-evolve）：
   - `update_check()`（read）—— 拉 manifest，比对当前版本（package.json version + build_id），返回可升级版本与变更摘要
   - `update_apply({version})`（self-modify，强制确认）—— 下载 → sha256 + 签名校验 → 解压到 `update-staging/` → 生成旁路 helper 计划：退出主程序 → helper 原子换目录（旧版移入 `app-previous/`）→ 拉起新版。用户看到的是「应用重启到新版本」，几秒
   - `update_rollback()`（dangerous）—— 从 `app-previous/` 换回 + 重启
3. **helper 绕文件锁**：Windows 下运行中 exe 无法覆盖——helper 是 exe 旁的独立小 exe（`handy-updater.exe`，Rust 编译一次即可，属工具链产物），主程序退出后执行换目录。
4. **版本记账**：每次自构建（7c）bump build_id 并写 `app_audit`；发布轨升级 bump version。两轨版本统一进 `app_status`。

**验收标准（7-pre/7c/7d 合并）**：
- 7-pre：正式版窗口从 5174 加载 UI；停掉 sidecar 后应用显示内嵌兜底 UI 而非白屏
- 7c：正式版里 `code_apply_change` 改一个页面文案 → `self-build` 构建过 → reload 后新文案可见，全程主程序未重启；构建失败路径自动还原
- 7d：造一个 0.0.2 测试升级包 → `update_check` 发现 → `update_apply` 校验通过 → 应用重启到 0.0.2 → `update_rollback` 回旧版；篡改包内容 → 签名校验拒绝
- **热更豁免**：`src/skills/**` 下纯 TS 工具实现不能热载进已构建 bundle —— 7c 改的是**源码**，生效依赖重建+重启。对「免重启热更」的真实需求，引导走 7a（skill JS body 经 `save_skill` 立即生效）与 STEP 5（插件动态加载）两条既有动态通道，工单里写明这个边界，避免实现者硬啃不可能的热载。

**兼容性保证**：7a/7b 只加列/表；7c 的 apply 需用户确认且默认只在 dev 环境（检测 `import.meta.env.DEV` 或 settings 开关 `allowSelfCodeEdit`，默认关）。

**验收标准**：
- 7a：`skill_update` 两次后 `skill_rollback` 回 v1，工具行为回到旧版
- 7b：故意让 plugin 抛错 → 无半注册残留（工具列表干净）
- 7c：`code_propose_change` 给某个 skill 的 SKILL.md description 改字 → diff 正确 → `code_apply_change` 构建通过 → 重启后生效；再 `code_rollback` 还原
- 7c 失败路径：提交语法错误的文件 → 构建失败 → 自动还原 → 恢复可运行

**完成标志**：正式版里自改可提案/可构建/可生效/可回滚，任何一步失败都不留坏状态；原生层可经发布轨升级与回退。**规模**：大（7-pre 一天 + 7a 半天 + 7c 半天 + 7d 一天）。

---

## STEP 8：闭环验收 + 文档收口

**一句话目标**：端到端自检剧本全绿 + 文档同步。

**前置阅读**：本文档全文 + `src/docs/PROJECT_TREE.md`。

**变更点**：
1. **自检剧本**（写进 `definitions/app-evolve/SKILL.md` 的「自检」段，或独立 `docs/SELF_CONTROL_ACCEPTANCE.md`）——LLM 依序执行并全部通过：
   1. `app_status` 说清自己版本/模型/技能数
   2. `settings_set` 改主题 → `settings_get` 验证 → 改回
   3. `task_run_now` 触发一个 notify 任务
   4. `feature_install` 一个最小功能包 → 用其工具一次 → `feature_uninstall`
   5. `system_prompt_override` → 验证 → `system_prompt_reset`
   6. `skill_rollback` 走一遍
   7. `audit_query` 把上述操作全部列出（自我复盘）
2. **回归清单**（人工过一遍）：主 Chat 多轮、FreeAgent 任务、项目页内嵌 Chat、录制→分析→回放、定时任务触发、MCP 工具调用。
3. **文档**：`src/docs/PROJECT_TREE.md` 补 `src/services/self-admin/`、三个新 skill、`docs/SELF_CONTROL_PLAN.md` 条目；`docs/` 下各设计文档如与实现冲突以本计划为准并修正。

**验收标准**：自检剧本 7/7 通过；回归清单 6/6 无回归。

**完成标志**：全量自控闭环成立。**规模**：小（~2 小时）。

---

## 四、风险清单与回退策略

| 风险 | 缓解 |
|---|---|
| LLM 自改系统提示后「变傻/失控」 | STEP 6 结构校验 + reset 一键回厂 + 审计里存旧值 |
| 自改代码搞坏构建 | STEP 7c 构建失败自动还原 + staging 冒烟校验 + apply 强制确认 |
| 正式版自构建搞坏 UI 无法启动 | 7-pre 内嵌 dist 兜底 UI + `dist-previous` 自动回退 |
| 升级包被篡改/供应链攻击 | 7d ed25519 签名 + sha256 校验，公钥编译进 exe，校验不过不换目录 |
| 升级换目录中途断电/崩溃 | helper 先移旧版再换新版，启动时检测半完成状态自动还原 `app-previous/` |
| 说明书与代码漂移 | 每份说明书标注权威源码路径（file:line）；STEP 8 自检剧本加「抽查说明书与源码一致」 |
| 卸载内置能力导致应用不可用 | STEP 5 内置技能卸载保护 + toggle 代替 delete |
| 新工具污染现有 LLM 上下文 | 三个新 skill 默认 `enabled=0`，不开不出现 |
| 破坏性工具误删数据 | dangerous 级确认门 + delete 均先查后删（返回将删内容清单） |
| 某步做砸影响后续 | 每步独立工单、独立验收；做砸只回滚该步的新增文件，主链路零污染 |

## 五、建议实施节奏

- 每个 STEP 一个新会话（用第三节的启动 prompt），做完验收再开下一步。
- STEP 4 含五个子系统，可拆成 5 次会话，完成一个子系统就过一次验收。
- STEP 2.5 必须在 STEP 3 之前——所有写类工单动手前，规格就位、指针可挂。
- STEP 7 内部顺序：**7-pre（架构前置）→ 7a → 7b → 7c → 7d**，其中 7-pre 最先做（它是 7c 正式版生效的前提）。
- 顺序严格执行：**1 → 2 → 2.5 → 3 → 4/5/6（可并行换会话）→ 7 → 8**；STEP 0 随时可做。
