# code-map — 能力→文件/函数地图（去哪改）

> 权威源：`src/docs/PROJECT_TREE.md`（全量树）；本文件是其压缩改写，只保留「改哪里」的信息。
> 每条给出 **权威源码路径**，以路径+符号名为准（行号会漂移）。

## 1. 工具面（LLM 看到的工具从哪来）

| 关注点 | 位置 |
|---|---|
| 技能定义（SKILL.md，工具 schema 权威源） | `src/skills/definitions/<skill>/SKILL.md` |
| SKILL.md 解析（YAML → 工具数组） | `src/skills/standard-md-parser.ts` `parseStandardSkillMd` |
| 工具 schema + 执行同文件（自定义类） | `src/skills/system-config.ts` / `chat-tools.ts` / `scheduler-tools.ts` / `knowledge-tools.ts` / `app-observe.ts` 各自的 `tools` 数组 + `execute` |
| 工具 schema 来自 SKILL.md（类只执行） | `src/skills/web.ts` / `app-builder.ts` / `phone.ts` / `desktop.ts` / `desktop_uia.ts` / `code-tools/index.ts` |
| 技能注册装配（哪个 id → 哪个类） | `src/skills/builtin-executor.ts` `initBuiltinExecutor`（switch + 自定义注册块） |
| 工具分发（toolName → skill.execute） | `src/skills/executor.ts` `SkillExecutor.executeToolCall`（首个含该工具名的技能胜出） |
| 工具菜单（渐进披露 menu 文本） | `src/skills/tool-disclosure.ts` `buildMenuText` |
| 工具分组面板 | `src/components/chat/tool-selector-panel.tsx` `TOOL_GROUP_MAP` |
| Chat 各模式工具白名单 | `src/stores/chat/tool-config.ts`（DESKTOP_CHAT_TOOLS / AGENT_TOOL_FILTERS） |

## 2. 执行链路（一次 Chat 工具调用的路径）

```
send-message.ts (stores/chat)            -- 入口：装配 executor + 判 FreeAgent
  → tool-loop-handler.ts buildTools/轮询 -- toolFilter 决定 LLM 可见工具
  → services/agent-loop.ts / task-agent/runner.ts / free-agent/free-gateway.ts
  → executor.executeToolCall(name, args) -- executor.ts（坐标还原中间件在此）
  → skill.execute(name, params)          -- 各技能类
```

- FreeAgent（toolMode=all）：`src/services/free-agent/free-gateway.ts`（ToolDisclosure 菜单注入）
- 项目会话：`src/services/project-workspace/sessions.ts`（工具白名单 `buildToolsForLLM(only)`）
- 后端 Agent 端点：`src/api/client.ts`（`ENDPOINT_PROMPT_KEY` 系统提示注入）→ `src/backend/`（Vite 中间件）

## 3. 自控（self-control）链路

| 关注点 | 位置 |
|---|---|
| 权限分级/信任模式 | `src/services/self-admin/permission.ts`（DangerLevel / TrustMode / checkPermission） |
| 审计读写 | `src/services/self-admin/audit.ts`（recordAudit / queryAudit → app_audit 表） |
| 统一包装器 | `src/services/self-admin/index.ts` `runSelfAdmin` |
| 写工具包装样板 | `src/skills/system-config.ts` `guard()`（6 个写工具的调用处） |
| 信任模式存储 | `src/stores/settings-store.ts` `selfControlTrustMode`（localStorage `self_control_trust_mode`） |
| 自控技能开关（enabled=0 默认关） | `src/stores/skill-store.ts` `SELF_CONTROL_SKILL_IDS` + `builtin-executor.ts` app-observe 注册块 |

## 4. 数据层

| 关注点 | 位置 |
|---|---|
| 建表 DDL（唯一权威） | `src/db/index.ts` `DDL` 常量 + `runMigrations` |
| 行类型 | `src/db/types.ts` |
| 适配器（Tauri SQLite / sql.js） | `src/db/tauri.ts` / `src/db/wasm.ts` |
| 说明书规格（本目录） | `docs/specs/*.md`（由 `src/skills/app-observe.ts` `spec_get` 内联） |

## 5. 页面（改 UI 去哪）

| 页面 | 位置 |
|---|---|
| 聊天 | `src/pages/chat.tsx` + `src/components/chat/` |
| 技能管理 | `src/pages/skills/index.tsx`（含「未启用」开启入口）+ `dialogs.tsx` + `skill-detail.tsx` |
| 设置 | `src/pages/settings/`（模型/工作区/信任模式等） |
| 调度任务 | `src/pages/tasks.tsx`（与 `src/services/watcher/`、`src/services/scheduler/` 配合） |
| 知识库 | `src/pages/knowledge.tsx` + `src/services/knowledge-base/` |
| 应用库 | `src/pages/apps.tsx` |
| 路由表 | `src/router.tsx` |

## 6. 修改纪律

1. **改工具 schema**：自定义类技能改类里的 `tools` 数组 **并同步** SKILL.md；SKILL.md 驱动的技能只改 SKILL.md。两者必须一致（工具数 = SKILL.md 列出数）。
2. **SKILL.md YAML**：description 含「冒号+空格」必须加引号，否则 js-yaml 静默跳过整个技能。
3. **新增静态提示词**：只进 `src/config/system-prompts.json`（AGENTS.md 硬规则）。
4. **改架构/加文件**：同步 `src/docs/PROJECT_TREE.md`。
