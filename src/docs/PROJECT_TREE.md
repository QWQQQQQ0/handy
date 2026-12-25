# Handy 项目目录树

> 每个文件一行说明，排除 node_modules/.next/out/dist/.git/target 等自动生成目录

---

## 项目概述

Handy 是一个 **AI 驱动的桌面自动化助手**，通过自然语言指令控制桌面应用、浏览器和手机。

**技术栈**：
- 前端：React + Vite SPA + TypeScript + Zustand + Tailwind
- 桌面端：Tauri (Rust) + Windows UIA
- 自动化后端：Python + Playwright
- LLM：OpenAI / Anthropic / Google Gemini (可切换)

**核心能力**：
1. 自然语言理解用户意图
2. 截图 + 视觉分析定位 UI 元素
3. 自动化执行鼠标/键盘操作
4. 屏幕监控和定时任务
5. 学习应用 UI 能力并复用
6. 网络搜索与网页抓取 (DuckDuckGo + Playwright/httpx 双策略)
7. Playwright 脚本沙箱执行 (LLM 生成 Python 代码 → 沙箱执行 → 返回结果)
8. 文档自动化 Agent (Word/Excel/PPT 读取、编辑、生成，与桌面自动化 Agent 同级)

---

## 根目录配置

```
handy/
├── package.json                  -- 项目依赖与脚本 (含 android:build:debug / build:backend)
├── package-lock.json             -- 依赖锁文件
├── vite.config.ts                -- Vite 构建配置
├── tsconfig.json                 -- TypeScript 配置
├── tsconfig.tsbuildinfo          -- TS 构建缓存
├── index.html                    -- SPA 入口
├── eslint.config.mjs             -- ESLint 配置
├── next.config.ts                -- Next.js 配置 (逐步废弃)
├── next-env.d.ts                 -- Next.js 类型声明
├── .gitignore                    -- Git 忽略配置
├── README.md                     -- 项目说明
├── AGENTS.md / CLAUDE.md         -- AI Agent 规则 (含 Android 构建注意事项)
├── scripts/                      -- 构建脚本
│   ├── android-env.sh            -- Android 构建环境变量 (Rust/SDK 路径，构建前 source)
│   ├── build-backend.cjs         -- esbuild 打包后端 → dist-backend/server.cjs
│   └── server.cjs                -- 生产 sidecar 后端启动入口
├── test/                         -- 杂项测试脚本 (COM/Excel 测试、浏览器进程清理 bat、plan-fold-boundary.test.ts 折叠边界用例)
├── workspace/                    -- 运行时工作区 (workspace/projects/<name>/ 项目文件、调试脚本、杂项文档)
└── handy-video/                  -- 旁支：小说/视频生成小项目 (out/ 生成物)
```

---

## src/ -- 前端源码

### 入口

```
src/
├── main.tsx                      -- React 入口，初始化全局状态
├── router.tsx                    -- 路由表 (React Router)
├── index.css                     -- 全局 CSS
```

### src/app/ -- Next.js App Router 页面 (逐步迁移到 Vite SPA)

```
src/app/
├── favicon.ico                   -- 网站图标
├── layout.tsx                    -- 根布局
├── page.tsx                      -- 主聊天页面
├── loading.tsx                   -- 路由切换加载动画
├── globals.css                   -- 全局样式: Tailwind, 亮暗主题变量
├── desktop/page.tsx              -- 桌面自动化页面
├── float/page.tsx                -- 浮动助手窗口
├── models/page.tsx               -- 模型提供商配置
├── settings/page.tsx             -- 设置页面
├── skills/page.tsx               -- 技能浏览页面
├── web/page.tsx                  -- Web 自动化页面
```

### src/pages/ -- Vite SPA 页面

```
src/pages/
├── chat.tsx                      -- 聊天页：LLM 流式对话，支持工具调用 + knowledge_skill 路由 ★
├── desktop.tsx                   -- 桌面自动化页：截图、目标输入、执行
├── float/                        -- 浮窗模块 (Tauri 悬浮窗口，核心交互入口)
│   ├── index.tsx                 -- 主壳：标题栏、tab 栏、模式路由
│   ├── utils.ts                  -- localStorage 工具函数
│   ├── types.ts                  -- 浮窗类型定义 (FloatMode, ActionLog)
│   ├── chat-mode.tsx             -- Chat 模式：LLM 流式对话，命令确认 + knowledge_skill 路由 ★
│   ├── task-mode.tsx             -- Task 模式：桌面自动化执行，实时日志
│   ├── watcher-mode.tsx          -- 后台任务模式：定时/监控管理
│   └── learn-mode.tsx            -- Learn 模式：UI 能力学习 (半自动/级联/受控浏览)
├── web.tsx                       -- Web 自动化页：Playwright 浏览器控制
├── phone.tsx                     -- 手机控制页 (占位)
├── models.tsx                    -- 模型配置管理：Provider CRUD
├── skills/                       -- 技能管理页
│   ├── index.tsx                 -- SkillsPage 主组件 + CategoryHeader
│   ├── skill-detail.tsx          -- ToolCard, SkillDetail, KnowledgeSkillDetail
│   ├── dialogs.tsx               -- TestDialog, SkillEditorDialog, GenerateSkillDialog, AgentEditorDialog
│   └── cache-viewer.tsx          -- CacheHitTester, CacheViewer (7级缓存仪表盘)
├── settings.tsx                  -- 设置页：主题、语言、工具偏好
├── apps.tsx                      -- 项目页：项目列表、文件树、代码编辑器、HTML 预览、内嵌 Chat (多轮工具调用)
├── watchers.tsx                  -- 后台任务管理页 (/scheduled-tasks)：查看、编辑、删除
├── knowledge.tsx                 -- 知识库页：历史知识检索/条目管理/索引管理 (/knowledge)
├── page-knowledge.tsx            -- 页面知识库：UI 页面能力学习 (/page-knowledge，原 knowledge.tsx)
├── agents.tsx                    -- Agent 管理页
├── tasks.tsx                     -- 任务管理页：查看、编辑、删除任务
├── free-agent.tsx                  -- FreeAgent 页：全能力 AI 开发者，左侧对话 + 右侧预览
```

### src/types/ -- 类型定义

```
src/types/
├── index.ts                      -- Barrel 导出
├── message.ts                    -- 消息类型 (角色、内容、状态)
├── chat.ts                       -- 统一聊天类型 (DisplayMessage, ToolCallEntry, ChatPanelProps)
├── agent.ts                      -- 用户自定义 Agent 配置 (UserAgentConfig)
├── provider.ts                   -- LLM Provider 类型 (OpenAI, Anthropic, Google)
├── skill.ts                      -- 技能类型 (工具、步骤、配置；ToolDefinition.menu 标记菜单层级)
├── events.ts                     -- 事件总线类型 (agent, app, watcher 事件)
├── goal.ts                       -- 目标解析类型 (once/timer/screen_change)
├── cache.ts                      -- 缓存类型 (UI缓存/子目标缓存/技能模板)
├── scheduler.ts                  -- 调度器类型
├── watcher.ts                    -- 监控共享类型 (差异策略/工作流/区域/聊天上下文)
├── automation-template.ts        -- 自动化模板类型
├── recording-session.ts          -- 录制会话类型
├── semantic-event.ts             -- 语义事件类型
├── unified-action.ts             -- 统一动作类型 (click, type, drag 等)
├── unified-data.ts               -- 统一数据类型
├── unified-element.ts            -- 统一元素类型 (视觉/UIA/DOM 元素)
├── page-component.ts             -- 页面组件类型
```

### src/adapters/ -- LLM 适配器 + 平台适配器

```
src/adapters/
├── types.ts                      -- LLMAdapter 接口 (统一的 LLM 调用规范)
├── openai.ts                     -- OpenAI 适配器
├── anthropic.ts                  -- Anthropic 适配器
├── google.ts                     -- Google Gemini 适配器
├── model-call-service.ts         -- 向后兼容层 (委托到 LlmGateway)
├── request-logger.ts             -- LLM 请求日志：fetch 前把完整请求体写入 logs/llm
├── platform-adapter.ts           -- 平台适配器接口 + 注册中心
├── dom-adapter.ts                -- 浏览器 DOM 适配器
├── uia-adapter.ts                -- Windows UIA 适配器
├── index.ts                      -- 桶文件
```

### src/agents/ -- Agent API

> 各 Agent 独立接口，前端直接调用后端 `/api/agent/{endpoint}`

```
src/agents/
├── index.ts                      -- Barrel 导出
├── intent-classifier-api.ts      -- IntentClassifierAgent：意图分类 (once/timer/screen_change)
├── verification-api.ts           -- VerificationAgent：任务完成验证 (纯文本 YES/NO)
├── chat-api.ts                   -- ChatAgent：流式聊天 (SSE)
├── code-generation-api.ts        -- CodeGenerationAgent：代码生成/迭代修复 (SSE)
├── ui-vision-api.ts              -- UIVisionAgent：截图视觉分析、语义标注、OCR 分类
├── screen-analysis-api.ts        -- ScreenAnalysisAgent：差异检测、区域发现、工作流分析
```

### src/api/ -- 前端 API Client

```
src/api/
├── index.ts                      -- Barrel 导出
├── types.ts                      -- 共享协议类型：AgentEndpoint 枚举、请求/响应/SSE 类型
├── client.ts                     -- fetch 封装：apiPost(非流式)、apiStream(SSE 事件)
```

### src/backend/ -- 后端 API Server (Vite 中间件)

```
src/backend/
├── index.ts                      -- Barrel 导出
├── vite-plugin.ts                -- Vite 插件：configureServer 挂载中间件
├── middleware.ts                  -- 请求路由表：端点 → handler 分发 + JSON/SSE 响应 (22 个 Agent 端点 + 5 个 /mcp/* 端点)
├── handlers.ts                   -- Agent 端点 Handler：每个 /api/agent/{name} 一个处理函数
├── llm-executor.ts               -- 统一 LLM 调用：executeCall(非流式) / executeStream(流式)
├── server-entry.ts               -- 生产后端入口：独立 HTTP server (esbuild 打包 → dist-backend/server.cjs sidecar)
├── mcp.ts                        -- MCP 客户端管理器：连 stdio/http MCP server，聚合工具 + 动态 add/remove + 持久化 (/mcp/tools /mcp/servers /mcp/call /mcp/add /mcp/remove)
```

### src/mcp/ -- MCP 客户端桥接

```
src/mcp/
└── skill.ts                      -- McpSkill：前端薄桥接，fetch 后端 /mcp/tools /mcp/call，零 SDK 依赖
```

### src/db/ -- 数据库层 (双 SQLite 适配器)

```
src/db/
├── adapter.ts                    -- SQLiteAdapter 接口
├── types.ts                      -- DB 行类型
├── tauri.ts                      -- Tauri 原生 SQLite 适配器
├── wasm.ts                       -- Web SQLite 适配器 (sql.js WASM)
├── index.ts                      -- DB 工厂：平台检测、DDL、迁移
```

### src/stores/ -- Zustand 状态管理

```
src/stores/
├── chat-store.ts                 -- Barrel re-export (→ chat/)
├── chat/                         -- 聊天状态管理
│   ├── index.ts                  -- Store 定义 + 简单 CRUD actions + manualCompactContext + 摘要消息删/改护栏 ★
│   ├── tool-config.ts            -- ToolMode、工具常量、Agent 路由表
│   ├── send-message.ts           -- sendMessage 调度层
│   ├── build-llm-history.ts      -- ChatMessage[]→LLMMessage[] 唯一出口（补 toolCallName + 透传 reasoning_content）★
│   ├── free-agent-handler.ts     -- FreeAgent 分支 (toolMode=all，含入口预压缩)
│   └── tool-loop-handler.ts      -- Tool Loop 分支 (LLM 循环 + agent 路由 + 上下文压缩预检/超限重试) ★
├── settings-store.ts             -- 设置状态：主题、语言、工具偏好
├── model-config-store.ts         -- 模型配置状态：Provider CRUD、API Key 加密
├── skill-store.ts                -- 技能状态：DB CRUD、SkillRegistry 集成、知识型技能管理 ★
├── agent-store.ts                -- 用户自定义 Agent 状态：SQLite CRUD (system prompt + 工具过滤 + 启用开关，启用后进入 request_agent 枚举和 @ 提及)
├── project-store.ts              -- 项目状态：当前选中项目 (项目页内部使用，含 workspace 项目 projectDir/tools/goal/kind)
```

### src/skills/ -- 技能系统 (AgentSkills 标准兼容)

> Skill 定义采用 AgentSkills 开放标准（SKILL.md 格式），含 Handy 扩展（tools 工具定义 + x-i18n 国际化）。
> 内置 Skill 以目录形式存放于 src/skills/definitions/<name>/SKILL.md (import.meta.glob 编译期内联)。
> 外部知识型 Skill 从 .handy/skills/（项目级）和 ~/.handy/skills/（用户级）运行时扫描加载。
> 支持 .redirect 文件：指向任意外部 skill 目录。


> 技能是 LLM 可调用的工具，每个技能包含多个工具定义

```
src/skills/
├── skill.ts                      -- Skill 接口 + 工具格式化辅助 (toolToOpenAI)，SkillTool.menu 标记菜单层级
├── executor.ts                   -- SkillExecutor：注册、分发、构建 LLM 工具列表 + toolNamesOf(skillIds) agent 亲和兜底 + LEGACY_MAP 向后兼容 + 坐标还原中间件（VisualFrame 换算、截图压缩与帧登记、坐标回显还原）
├── loader.ts                     -- 技能加载器：import.meta.glob 扫描 definitions/*/SKILL.md → 标准解析
├── standard-md-parser.ts         -- AgentSkills 标准 SKILL.md 解析/生成 (js-yaml, 含 Handy 扩展 tools + x-i18n + menu:inline 标记)
├── skill-md-adapter.ts           -- SkillMdAdapter：将标准 SKILL.md 目录适配为 Skill 接口 (三级渐进加载)
├── builtin-executor.ts           -- 内置执行器工厂 + getKnowledgeSkillBody() 知识型skill查询 + CodeTools workspace 注入 ★
├── tool-disclosure.ts            -- ToolDisclosure：渐进式工具披露 (两级菜单：常驻工具逐条 + 按 skill 折叠分组 → 门卫 tool_detail 按需加载，支持 skill:<id> 整组)
├── desktop.ts                    -- 桌面视觉技能：截图、点击、拖拽、键盘、OCR、窗口管理
├── desktop_uia.ts                -- 桌面 UIA 技能：语义元素操作
├── web.ts                        -- Web 自动化技能 (含 run_playwright_script 脚本沙箱)
├── phone.ts                      -- 手机控制技能
├── app-builder.ts                -- 应用构建器技能
├── office-doc.ts                 -- Office 文档生成技能
├── code-tools.ts                 -- 代码工具技能 Barrel 导出 (详见 code-tools/ 子目录)
├── system-config.ts              -- 系统配置技能：技能管理、模型管理、设置管理、后台任务管理 (Chat Agent 自配置)
├── scheduler-tools.ts            -- 任务调度技能：create_timer_task / create_screen_watcher / cancel / list (Agent 自主调度)
├── chat-tools.ts                 -- 对话+控制工具：agent_memory_update / search_chat_history / recall_memory / compact_context / think / request_user_input / finalize / propose_project_plan
├── knowledge-tools.ts            -- 知识库工具：knowledge_search / knowledge_remember / knowledge_refresh (历史知识统一检索)
├── app-observe.ts                -- 自我感知技能（自控 STEP 2/2.5，只读）：app_status / engine_status / log_query / token_usage / task_detail / config_dump / audit_query / spec_get / self_file_read / self_grep（默认关门，skills 表 enabled=0）
├── app-manage.ts                 -- 运行时管理技能（自控 STEP 3/4，写）：settings/task/conversation/delete 对称、UI 窗口、项目(project_*)、录制器(recorder_*/analyze_recording)、能力学习(capability_*)、自定义 Agent(agent_*)、多 Agent(multi_agent_*)（默认关门，走 runSelfAdmin）
├── app-evolve.ts                 -- 演化技能（自控 STEP 5/6/7，自改）：system_prompt_*、plugin_*、feature_*、skill_update/rollback（7a 版本化）、code_propose/apply/rollback（7c 两段式：白名单+diff+备份还原+变更矩阵+空闲保护）
├── user-defined.ts               -- 用户自定义技能 (沙盒 JS / 步骤回放)
├── plugin-loader.ts              -- 插件加载器 (动态加载第三方技能插件)
├── plugins/                      -- 插件目录
│   └── example-plugin.ts         -- 示例插件
├── sources/                      -- 多源技能加载 ★
│   ├── index.ts                  -- Barrel 导出
│   ├── types.ts                  -- SkillSource 接口 + SkillManifest + KnowledgeSkillInfo
│   ├── registry.ts               -- SkillRegistry 统一注册表 (多源聚合、优先级仲裁)
│   ├── builtin-source.ts         -- BuiltinSource 包装 import.meta.glob
│   └── directory-source.ts       -- DirectorySource 运行时目录扫描 + .redirect
```

### src/skills/code-tools/ -- 代码工具子模块

> code-tools.ts 的实现模块，每个处理器一个文件
> index.ts 新增 setWorkspacePath() 方法：注入工作区根目录到 write_file/run_command 工具描述
> memory 工具 (agent_memory_update/search_chat_history/recall_memory) 已迁至 chat-tools.ts

```
src/skills/code-tools/
├── index.ts                   -- CodeToolsSkill 主类 + 工具定义 + 执行分发 + setWorkspacePath
├── helpers.ts                 -- 共享辅助：文件 I/O、代码块提取、提示构建
├── shell-utils.ts             -- Shell 工具：命令安全、执行、目录列表、文件搜索、Glob
├── file-ops.ts                -- write_file / read_file 处理器
├── code-gen.ts                -- generate_code / execute_code 处理器
├── registry.ts                -- save_code / list_code / generate_project 处理器
├── shell-cmd.ts               -- run_command 处理器
├── file-search.ts             -- grep_files / glob_files 处理器
└── web-tools.ts               -- web_search / web_fetch 处理器
```

### src/skills/definitions/ -- 内置技能定义 (AgentSkills 标准)

> 每个子目录一个 SKILL.md，构建期被 import.meta.glob 内联进包，运行时零文件读取

```
src/skills/definitions/
├── code-tools/SKILL.md          -- 代码工具：代码生成 + 文件 I/O + Shell + 搜索
├── desktop-screen/SKILL.md      -- 桌面视觉控制：截图、键鼠、窗口、OCR
├── desktop-uia/SKILL.md         -- 桌面 UIA 控制：语义元素操作
├── web-screen/SKILL.md          -- Web 浏览器控制 + Playwright 脚本沙箱
├── phone-screen/SKILL.md        -- 手机屏幕控制
├── app-builder/SKILL.md         -- 应用构建器：保存/列出/更新/删除应用
├── office-doc/SKILL.md          -- Office 文档：生成/COM 读取/COM 编辑/代码执行
├── system-config/SKILL.md       -- 系统配置：技能/模型/设置管理、后台任务
├── chat-tools/SKILL.md          -- 对话工具：记忆/历史搜索/回忆/think/request_user_input
├── knowledge-tools/SKILL.md     -- 知识库：历史知识检索/记录/索引刷新
├── scheduler-tools/SKILL.md     -- 任务调度：定时任务/屏幕监控/工作流/取消/列表
├── app-observe/SKILL.md         -- 自我感知（自控）：状态/引擎/日志/用量/任务/配置/审计/说明书/自源码（只读，默认关闭）
├── app-manage/SKILL.md          -- 运行时管理（自控）：设置/调度生命周期/会话/删除对称/UI 窗口（写，默认关闭）
└── app-evolve/SKILL.md          -- 自我演化（自控）：系统提示读/改/重置（自改，默认关闭）
```

### src/services/ -- 核心服务

> 核心业务逻辑层，包含 Agent、调度、监控等关键服务

```
src/services/
├── chat-service.ts               -- 聊天服务：LLM 流式编排、工具调用分发
├── agent-loop.ts                 -- 共享 Agent 循环：流式→工具调用→执行→多轮 (chat-store 和项目 Chat 共用)
├── agent-mention-resolver.ts     -- @ 提及解析器：所有聊天窗口统一处理 @agent 提及 (systemExtra / FreeAgent 直通 / 消息前缀)
├── desktop-service.ts            -- 桌面服务：Tauri API 封装
├── extension-bridge.ts           -- 浏览器扩展桥：Chrome 扩展通信
├── web-screen-service.ts         -- Web 屏幕服务
├── model-service-singleton.ts    -- 模型服务单例 (LlmGateway)
├── cache-service.ts              -- 缓存服务：L1(UI指纹)/L2(动作序列)/L3(技能模板)
├── cache-service-singleton.ts    -- 缓存服务单例
├── intent-classifier.ts          -- 意图分类器：向后兼容层
├── task-builder.ts               -- 任务构建器
├── agent-task-service.ts         -- Agent 任务服务：顶层编排，分发给 Agent 或调度器
├── desktop-automation-agent.ts   -- 桌面自动化 Agent：三级流水线 (L3→Plan→PerTurn)
├── web-automation-agent.ts       -- Web 自动化 Agent
├── semantic-annotation-service.ts -- 语义标注服务
├── global-state.ts               -- 全局状态管理器 (用户操作上下文、任务状态、环境感知)
├── event-bus.ts                  -- 全局事件总线 (agent/app/watcher 事件)
├── app-logger.ts                 -- 应用日志器
├── global-listener.ts            -- 全局输入监听服务
├── unified-analyzer.ts           -- 统一分析器 Barrel 导出 (详见 analyzer/ 子目录)
├── unified-executor.ts           -- 统一执行引擎 (支持 repeat 重复执行整套步骤)
├── unified-recorder.ts           -- 统一录制器 Barrel 导出 (详见 recorder/ 子目录)
├── web-recorder.ts               -- Web 录制器 (Playwright DOM 采集)
├── page-knowledge.ts             -- 页面知识库服务
├── code-gateway.ts               -- 代码生成入口 (独立文件，CodeAgent 子目录外的旧入口)
├── recorder.ts                   -- 自动化录制器
├── state-machine.ts              -- Agent 状态机
├── recovery-chain.ts             -- 失败恢复链
├── action-memory.ts              -- 动作记忆
├── memory-compressor.ts          -- 长期记忆压缩器：每日首次打开压缩未归纳对话 + 前日摘要 → long_term_memory 表 (三层记忆: messages→daily_snapshots→long_term_memory)
├── context-compaction.ts         -- 上下文压缩：折叠较早历史为摘要消息 + 原文进 context_archives 可恢复 ★
│                                     planFoldBoundary(纯函数，按 toolCallId 配对/吸边界/不变量校验，绝不切开 tool_use↔tool_result)
│                                     compactConversation(摘要→归档→打标→store 拼接，archive-first + 补偿回滚) / restoreContextArchive
├── task-memory.ts                -- TaskMemory：FreeAgent 任务经验闭环 (agent_heuristic 常驻注入 / task_workflow 按需检索 / agent_artifact 走 code_registry)
├── template-edit-utils.ts        -- 模板步骤编辑工具：applyStepFieldEdit (recorder-mode 和 tasks.tsx 共用)
├── python-package-meta.ts        -- Python 库元数据：LLM 批量生成用途描述 + localStorage 缓存 (app/dep 分类)
├── app-events.ts                 -- 应用事件服务
├── clipboard-capture.ts          -- 剪贴板捕获服务
├── temporary-task-store.ts       -- 临时任务存储
```

### src/services/recorder/ -- 统一录制器

> 多源事件采集、手势分类、去重合并、会话管理

```
src/services/recorder/
├── index.ts                   -- UnifiedRecorder 主类 + 单例导出
└── gesture-classifier.ts      -- GestureClassifier (手势分类器)
```

### src/services/analyzer/ -- 统一分析器

> 从录制会话中提取数据流、检测坐标规律、调用 LLM 生成通用自动化模板

```
src/services/analyzer/
├── index.ts                   -- UnifiedAnalyzer 主类 (组合) + 单例导出 (analyze=LLM 优先, analyzeLocal=无 LLM 直接重放)
├── types.ts                   -- LLMAnalysisResult, CoordinatePattern, RefineResult 类型
├── timeline.ts                -- 合并时间线：录制事件 + 手动插入步骤排成统一有序清单 (本地生成与 LLM 提示共用)
├── utils.ts                   -- median, variance, diffs, getScreenCoord
├── data-flow.ts               -- extractDataFlow + 辅助函数
├── coord-patterns.ts          -- 坐标模式检测、摘要、应用 + 冗余点击清理
├── prompt-builder.ts          -- LLM 提示构建 (分析/微调)
├── template-generator.ts      -- 本地模板生成 + 模式检测
└── llm-client.ts              -- LLM 调用 + JSON 解析/修复
```

### src/services/llm-gateway/ -- 统一 LLM 调用入口

```
src/services/llm-gateway/
├── gateway.ts                    -- LlmGateway：适配器管理、提示构建、缓存、长度检查
```

### src/services/capability-learner/ -- 能力学习器

> 自动探索应用 UI 能力，支持半自动、级联、受控浏览三种学习模式

```
src/services/capability-learner/
├── index.ts                      -- 主入口：生命周期管理
├── types.ts                      -- 类型定义
├── state.ts                      -- 单例状态
├── detection.ts                  -- UIA 差异检测
├── semi-auto.ts                  -- 半自动学习：截屏 + LLM 视觉分析
├── browser-learn.ts              -- 受控浏览学习：Playwright + DOM 分析
├── cascade.ts                    -- 级联学习：自动探索子组件
├── browser.ts                    -- 浏览器检测
├── vision.ts                     -- 视觉分析
├── inference.ts                  -- 能力推断
├── storage.ts                    -- 存储操作
└── classification.ts             -- LLM 分类
```

### src/services/skill-agents/ -- Skill-Agent 模块

```
src/services/skill-agents/
├── index.ts                      -- Barrel 导出
├── types.ts                      -- 接口定义
└── chatbot-agent.ts              -- 聊天机器人
```

### src/services/agent/ -- Agent 子模块

```
src/services/agent/
├── index.ts                      -- Barrel 导出
├── agent-types.ts                -- AgentContext、AgentDeps 等共享类型
├── goal-decomposer.ts            -- 目标分解器 (子目标拆分)
├── plan-executor.ts              -- 计划执行器：LLM 规划 + 验证循环
├── cache-replayer.ts             -- 缓存回放器
├── skill-matcher.ts              -- 技能匹配器 (L3 模板匹配)
├── agent-cache.ts                -- Agent 缓存辅助
├── subgoal-executor.ts           -- 子目标执行器
```

### src/services/scheduler/ -- 任务调度器

> 1s TickLoop 通用调度，支持定时任务、屏幕变化、事件监听
> action-executor 四路分发：agent_execute → TaskAgentRunner / workflow → executor-v2 / script → 沙箱 / notify → 通知

```
src/services/scheduler/
├── scheduler.ts                  -- TickLoop：1s 通用 tick 循环
├── trigger.ts                    -- Trigger 接口
├── base-watcher.ts               -- BaseWatcher 基类 (tick 生命周期)
├── screen-change-watcher.ts      -- 屏幕变化 Watcher
├── screen-change-trigger.ts      -- 屏幕变化触发器
├── timer-watcher.ts              -- 定时 Watcher
├── task-factory.ts               -- 任务工厂：TriggerConfig → Tickable
├── screen-change-source.ts       -- 屏幕变化事件源
├── action-executor.ts            -- 动作执行器 (纯分发：agent_execute / workflow / script / notify)
└── watcher-runtime-state.ts      -- Watcher 运行时状态
```

### src/services/watcher/ -- 后台任务管理与监控

```
src/services/watcher/
├── index.ts                      -- Barrel 导出
├── watcher-manager.ts            -- ScheduledTaskManager 单例 (原 WatcherManager)
├── diff-detector.ts              -- 多阶段差异检测器
├── region-capture.ts             -- 区域截图
├── region-discovery.ts           -- 自动区域发现
├── region-from-ocr.ts            -- OCR 区域发现
├── region-quality.ts             -- 区域质量追踪
├── uia-compressor.ts             -- UIA 树压缩
├── workflow-recorder.ts          -- 工作流录制器
├── workflow-executor.ts          -- 工作流回放执行器
├── workflow-executor-v2.ts       -- 工作流回放执行器 v2
├── workflow-recorder-v2.ts       -- 工作流录制器 v2
├── watcher-utils.ts              -- 工具函数
├── logger.ts                     -- 日志
```

### src/services/code-sandbox/ -- 代码沙箱

```
src/services/code-sandbox/
├── sandbox-types.ts              -- 沙箱类型
├── sandbox-js.ts                 -- JS 沙箱
├── sandbox-html.ts               -- HTML 沙箱 (iframe 沙箱执行)
├── sandbox-sql.ts                -- SQL 沙箱
├── sandbox-python.ts             -- Python 沙箱
├── python-bridge.ts              -- Python 桥接
├── index.ts                      -- 桶文件
```

### src/services/code-registry/ -- 代码注册表

```
src/services/code-registry/
├── code-registry-types.ts        -- 类型
├── code-registry-db.ts           -- DB 操作
├── index.ts                      -- 桶文件
```

### src/services/multi-agent/ -- 多 Agent 协作

```
src/services/multi-agent/
├── types.ts                      -- 共享类型 (含 TaskAgentType、TaskSplitDecision)
├── task-tree-db.ts               -- 任务树 DB
├── process-log-db.ts             -- 过程日志 DB
├── agent-message-db.ts           -- Agent 消息 DB
├── package-registry-db.ts        -- 包注册表 DB
├── recovery.ts                   -- 断点恢复
├── context-builder.ts            -- 上下文构建器
├── agent-runner.ts               -- Agent 运行器
├── orchestrator.ts               -- 编排器
├── index.ts                      -- 桶文件
```

### src/services/task-agent/ -- 桌面自动化 Task 架构

> 替代 AgentTaskService，采用 Orchestrator 模式：意图分类 → 工具筛选 → 拆分 → 执行 → 验证

```
src/services/task-agent/
├── gateway.ts                    -- TaskGateway 入口：意图分类 + 复杂度判断 + 工具筛选 + 路由
├── orchestrator.ts               -- TaskOrchestrator：4 阶段编排 (Decompose → Execute → Verify)
├── runner.ts                     -- TaskAgentRunner：LLM 工具调用循环 + SkillExecutor 委托
├── context-builder.ts            -- 上下文构建器 (user 消息构建，项目上下文由调用方注入)
├── tools.ts                      -- Task 工具集定义 (decomposer/verifier 静态，executor/doc 动态)
├── index.ts                      -- Barrel 导出
```

### src/services/doc-agent/ -- 文档自动化 Agent

> 与 task-agent 同级，专注于 Word/Excel/PPT 文档操作：读取 → LLM 处理 → 写回

```
src/services/doc-agent/
├── doc-gateway.ts                -- DocGateway 入口：工具筛选 + TaskAgentRunner 执行
├── index.ts                      -- Barrel 导出
```

### src/services/web-agent/ -- Web 浏览器 Agent

> 与 task-agent/doc-agent/code-agent 同级，处理所有浏览器相关任务：浏览、搜索、导航、元素交互、数据抓取等

```
src/services/web-agent/
├── web-gateway.ts                -- WebGateway 入口：工具筛选 + TaskAgentRunner 执行
├── index.ts                      -- Barrel 导出
```

### src/services/code-agent/ -- 代码/文件 Agent

> 与 task-agent/doc-agent/web-agent 同级，处理文件操作、代码生成、Shell 命令执行等任务
> 项目页内嵌 Chat 直接调用 AgentEndpoint.codeAgent + runAgentLoop，不经过 request_agent 路由

```
src/services/code-agent/
├── code-gateway.ts               -- CodeGateway 入口：工具筛选 + TaskAgentRunner 执行
├── index.ts                      -- Barrel 导出
```

### src/services/free-agent/ -- 全能力 AI 开发者 Agent

> 独立页面调用，全工具开放 + Python 完全访问 + ToolDisclosure 渐进式披露
> 不经过 Chat 的 request_agent 路由，页面直接调用 FreeAgentGateway

```
src/services/free-agent/
├── free-gateway.ts               -- FreeAgentGateway：全工具开放 + Python 完全访问 + 菜单注入
├── index.ts                      -- Barrel 导出
```

### src/services/custom-agent/ -- 用户自定义 Agent

> 复用 TaskAgentRunner + customSystemPrompt (agent-store 中配置的 system prompt + 工具过滤)，与 FreeAgentGateway 同模式

```
src/services/custom-agent/
├── custom-gateway.ts             -- CustomAgentGateway：按 UserAgentConfig 裁剪工具集并注入自定义系统提示
└── index.ts                      -- Barrel 导出
```

### src/services/knowledge-base/ -- 历史知识库

> 统一历史知识检索层：多源摄取（文件扫描/agent 产出/手动记录）→ kb_items 表 → 双路检索（关键词 + 向量 RRF 融合）
> 与 long_term_memory 分工：知识库="按需查"（冷数据全集），长期记忆="自动注入"（热数据精华）
> 内容向量库（二期落地）：文件内容结构感知分段 → 本地嵌入（bge-small-zh q8，零 LLM 零出网）→ kb_chunks 表 → 语义召回
> 设计文档: docs/KNOWLEDGE_BASE_DESIGN.md

```
src/services/knowledge-base/
├── index.ts                      -- KnowledgeBaseService：search/remember/refresh/listItems/stats + contentStats/indexContent*/reindexContent/addFileToIndex(单文件加入即建内容索引) + 扫描范围/别名管理
├── types.ts                      -- KbItem / KbType(fact/work_record/decision/file/doc/note) / KbSearchResult(含 snippet/matchType) / KbSearchMode
├── query.ts                      -- 查询管线：关键词三路召回(别名/FTS5 trigram/LIKE 兜底) + 向量召回 → RRF 双路融合(k=60) → 五因子微调 → 邻块扩展摘录 → top-K
├── indexer.ts                    -- 摄取 upsert(dedup_key 幂等) / 文件批量写入 / missing 失效处理 / FTS 维护(批量增量 syncFts / 全量 rebuildFts / 漂移自愈 ensureFtsFresh)
├── content-indexer.ts            -- 内容索引管线：extract→chunk→quality→embed→store，content_fp 增量(幂等) / model_id 变更自动重建队列
├── vector/                       -- 向量子模块（自包含：只依赖 SQLiteAdapter 接口）★
│   ├── index.ts                  -- Barrel 导出
│   ├── types.ts                  -- EmbeddingProvider 接口 / Chunk / VectorHit
│   ├── chunker.ts                -- 结构感知分段器：Markdown 标题树/代码函数级/JSON key/CSV 行组/纯文本句子边界 + 碎片合并 + 标题路径上下文前缀
│   ├── quality.ts                -- 入库质量体检：碎片/噪声/截断检测 + 文件黑名单(node_modules/min.js/lock) + quality 评分
│   ├── embedding-config.ts       -- 模型常量：bge-small-zh-v1.5 q8 @ revision 钉死 + hf-mirror 镜像
│   ├── embedding-engine.ts       -- Transformers.js 引擎（懒加载，webgpu 优先 wasm/cpu 兜底）
│   ├── embedding-worker.ts       -- 嵌入 Worker（模型推理后台线程，主界面不卡）
│   ├── embedding.ts              -- TransformersEmbeddingProvider：Worker 批量嵌入 + 内联降级 + 单例
│   └── vector-store.ts           -- kb_chunks CRUD(base64 向量) / 内存向量缓存 / 余弦 top-K(quality 加权) / 模型过期检测
├── content/                      -- 内容抽取 ★
│   ├── index.ts                  -- Barrel 导出
│   ├── extract.ts                -- 分派器：文本类直读 / Office 走 python 桥 / 黑名单跳过
│   └── office-extract.ts         -- docx/xlsx/pptx 纯文本抽取 (doc_code_exec: python-docx/openpyxl/python-pptx)
└── adapters/
    ├── file-scanner.ts           -- 文件位置扫描 (Rust kb_scan 流式枚举 + mtime 增量 + 默认根 Desktop/Documents/Downloads)
    ├── manual.ts                 -- 手动记录 (knowledge_remember)
    └── agent-artifact.ts         -- agent 任务产出 → work_record (finalize 收口处挂钩)
```

### src/services/project-workspace/ -- 项目工作空间（文件级）

> 「项目 = 真实文件夹」落地层：读写 workspace/projects/<name>/ 下的 project.md / tools.json / sessions/
> 与页面/DB 解耦，不触碰正在运行的业务。项目页 workspace 类型项目的创建与 prompt/工具注入复用此服务。

```
src/services/project-workspace/
├── index.ts                      -- 高层 API：resolveProjectDir / createWorkspaceProject / ensureWorkspaceScaffold（导入现有文件夹补建脚手架）/ loadWorkspaceContext / writeSessionPrompt / writeProjectTools（tools.json 单一权威源）
├── frontmatter.ts                -- project.md / session-xxx.md 的 YAML frontmatter 解析与生成 (js-yaml；tools 只读兜底，生成时不写入)
├── fs.ts                         -- 最小文件 I/O（Tauri write_file/read_file 优先，plugin-fs 兜底，自动建父目录 + listDir + removeFile）
└── sessions.ts                   -- project_sessions 表 CRUD + sessions/ 目录懒同步（id 作为 conversation_id 关联 messages）+ deleteProjectSessionDeep（记录/messages/文件三级清理）+ 归档状态
```

### src/services/self-admin/ -- 自控地基（权限分级 + 审计 + 统一包装器）

> LLM 掌控本体的「刹车与记录」：所有自控写操作走 runSelfAdmin（checkPermission → 确认门 → 执行 → app_audit 落库）
> 设计文档: docs/SELF_CONTROL_PLAN.md（STEP 1）

```
src/services/self-admin/
├── audit.ts                      -- recordAudit（敏感字段脱敏 + app_logs 镜像）/ queryAudit（app_audit 表）
├── permission.ts                 -- DangerLevel(read/write/dangerous/self-modify) / TrustMode(strict/normal/auto) / checkPermission（未知等级 fail-closed）/ getTrustMode（settings-store selfControlTrustMode）
├── confirm.ts                    -- 真人确认凭证（防模型自报 confirmed）：被拦下登记 pending(工具+参数哈希) → UI 交互 markUserInteraction → 原样重试才放行
└── index.ts                      -- runSelfAdmin 统一包装器（needConfirm 走 confirm.ts 三重绑定，模型自报的 confirmed 一律无效）
```

### src/services/system-prompt-overrides.ts -- 系统提示运行时覆盖层（STEP 6）

> DB 权威（system_prompt_overrides 表）+ 结构校验（占位符/工具协议语义保留）+ resolvePrompt
> 拼装接线：api/client.ts injectSystemPrompt（异步主链路）+ llm-gateway buildSystemPrompt（经 prompt-override-cache.ts 同步缓存，零依赖可进 sidecar 包）

### scripts/self-build.cjs -- 统一自构建入口（STEP 7-pre/7c）

> 前端（vite 保真 / esbuild+tailwind 兜底）+ 后端构建 → dist-staging 冒烟 → 原子换名（dist ↔ dist-previous，--revert 回滚）
> 生产拓扑：sidecar 静态托管 dist/（127.0.0.1:5174），主窗口 navigate 外部化，内嵌 dist 兜底（capabilities remote.urls 授权 IPC）

### scripts/make-release.cjs + handy-updater.cjs + src/services/self-update.ts -- 发布轨自升级（STEP 7d）

> make-release（开发机）：app 目录级 zip + ed25519 签名 manifest（release-out/）；公钥经 update-keys.ts 编译进包
> self-update（运行时）：update_check/apply/rollback 的 manifest 拉取、版本比对、sha256 快筛、旁路 helper 计划
> handy-updater（旁路 helper）：验签→解压→等主程序退出→逐条目换目录（app-previous/）→拉起新版；由 Rust spawn_updater_helper 从 %TEMP% 拉起（绕文件锁）

### src/interfaces/ -- 服务接口

```
src/interfaces/
├── cache-service.ts              -- ICacheService
├── desktop-service.ts            -- IDesktopService
├── extension-bridge.ts           -- IExtensionBridge
├── model-service.ts              -- IModelService
├── skill-executor.ts             -- ISkillExecutor
├── web-screen-service.ts         -- IWebScreenService
```

### src/core/ -- 核心智能

```
src/core/
├── skill-resolver.ts             -- 目标→技能解析器
├── skill-learner.ts              -- 技能学习器 (L2→L3 提升)
```

### src/utils/ -- 工具函数

```
src/utils/
├── platform.ts                   -- 平台检测 (Tauri/Web)
├── content.ts                    -- 消息内容序列化
├── crypto.ts                     -- AES-GCM 加密 (API Key)
├── image.ts                      -- 图片压缩 (CompressedImage) + 全局画质模式 (isHdImageMode 高清开关：默认 1024/0.45，高清不裁尺寸/0.95 + 超限降档，compressImageForLlm 统一入口)
├── coordinate-scale.ts           -- 坐标转换：压缩比例还原、窗口偏移、SVG path 缩放
├── visual-context.ts             -- 截图帧 (VisualFrame)：坐标空间唯一真相，LLM 图片坐标→屏幕坐标统一换算
├── retry.ts                      -- 指数退避重试
├── save-images.ts                -- LLM 图片保存到磁盘
├── multimodal-provider.ts        -- 多模态自动切换
├── svg-path.ts                   -- SVG 路径生成
```

### src/i18n/ -- 国际化

```
src/i18n/
├── strings.ts                    -- 翻译字典 (en/zh)
```

### src/config/ -- 配置

```
src/config/
├── system-prompts.json           -- LLM 系统提示 (29 个场景，含 contextCompaction 上下文压缩摘要)
```

### src/components/ -- React 组件

```
src/components/
├── app-shell.tsx                 -- 应用外壳：导航栏、侧边栏、内容区
├── app-init.tsx                  -- 应用初始化 (Next.js)
├── app-init-wrapper.tsx          -- 应用初始化 (Vite)
├── error-boundary.tsx            -- 错误边界
├── theme-provider.tsx            -- 主题提供者 (亮/暗)
├── page-skeleton.tsx             -- 页面骨架
├── model-config-form.tsx         -- 模型配置表单
├── float-window-toggle.tsx       -- 浮窗开关
├── region-selector.tsx           -- 区域选择器
├── watcher-dialog.tsx            -- 后台任务编辑对话框
├── bbox-overlay.tsx              -- 包围框叠加层
├── ui/switch.tsx                 -- Toggle 开关
├── chat/                         -- 聊天组件
│   ├── chat-panel.tsx            -- 通用对话组件 (props 控制功能开关，主Chat/浮窗/项目页/FreeAgent/录制微调 共用) ★
│   ├── chat-bubble.tsx           -- 消息气泡
│   ├── markdown-body.tsx         -- Markdown 渲染
│   ├── message-input.tsx         -- 消息输入框 (@ Agent + 知识型 skill 分组选择) ★
│   ├── model-switcher.tsx        -- 模型切换
│   ├── streaming-text.tsx        -- 流式文本
│   ├── thinking-block.tsx        -- 思考/推理块 (流式结束后自动折叠)
│   ├── agent-log-group.tsx       -- Agent 执行日志折叠组 (兼容 ChatMessage / DisplayMessage)
│   ├── tool-mode-bar.tsx         -- 工具模式栏 (all/favorites/custom/none)
│   ├── tool-selector-panel.tsx   -- 工具选择面板（分组从 executor 注册表按 skill 反查，无手工名单）
│   └── index.ts                  -- Barrel 导出
├── recorder/                     -- 录制器组件
│   ├── index.tsx                 -- 桶文件
│   ├── recorder-mode.tsx         -- 录制流程控制 (主壳，AI 分析 / 直接重放 双入口 + 重复执行次数)
│   ├── recorder-panel.tsx        -- 录制面板
│   ├── event-list.tsx            -- 事件列表
│   ├── manual-recorder.tsx       -- 手动录制器
│   ├── template-preview.tsx      -- 模板预览
│   ├── insert-step-dialog.tsx    -- 插入步骤对话框
│   ├── param-dialog.tsx          -- 参数输入对话框
│   ├── step-detail-fields.tsx    -- 步骤详情字段 (if/goto/llm_call/坐标等编辑，recorder-mode 和 tasks.tsx 共用)
│   ├── variable-combo-input.tsx  -- 变量输入框 ({{var}} chip 插入到光标位置)
│   ├── variable-hints.tsx        -- 变量提示面板 (前序步骤输出变量，点击插入 {{var}})
│   └── refine-panel.tsx          -- 模板微调对话面板（支持提问讨论 / 修改模板两种意图）
```

### src/docs/ -- 内部文档

```
src/docs/
├── PROJECT_TREE.md               -- 项目目录树 (本文件)
├── GM_IMPLEMENTATION.md          -- GM Agent 设计
└── PERFORMANCE_PLAN.md           -- 性能优化计划
```

---

## src-tauri/ -- Tauri 桌面端

```
src-tauri/
├── Cargo.toml                    -- Rust 依赖与项目元信息
├── Cargo.lock                    -- Rust 依赖锁
├── build.rs                      -- Tauri 构建脚本
├── tauri.conf.json               -- Tauri 窗口/插件/权限配置
├── index.html                    -- Tauri HTML 入口
├── package.json                  -- Tauri 前端包配置
├── vite.config.ts                -- Tauri Vite 配置
├── tsconfig.json                 -- Tauri TypeScript 配置
├── tsconfig.node.json            -- Tauri Node TypeScript 配置
├── list_d_drive_sizes.ps1        -- D 盘大小调试脚本
├── .gitignore                    -- Tauri Git 忽略配置
├── capabilities/
│   └── default.json              -- 权限能力声明 (IPC、文件系统等)
├── icons/                        -- 应用图标 (Tauri 自动生成的多尺寸 ico/png/icns)
```

### src-tauri/src/ -- Rust 后端源码

```
src-tauri/src/
├── main.rs                       -- Tauri 入口
├── lib.rs                        -- 应用构建器：命令注册、插件(含 tauri-plugin-dialog)、托盘
├── commands/
│   ├── mod.rs                    -- 模块声明
│   ├── screenshot.rs             -- 截图：全屏、窗口、子区域
│   ├── capture.rs                -- 区域截图
│   ├── input.rs                  -- 输入模拟：鼠标、键盘
│   ├── window.rs                 -- 窗口管理
│   ├── app.rs                    -- 应用启动与管理
│   ├── app_index.rs              -- 应用索引 (开始菜单+注册表)
│   ├── bridge.rs                 -- Python 桥接 (含 web_code_exec 命令)
│   ├── gdi_utils.rs              -- GDI 工具
│   ├── image_process.rs          -- 图像处理
│   ├── file_util.rs              -- 文件工具
│   ├── kb_scan.rs                -- 知识库文件扫描 (目录递归枚举 + 默认根 Desktop/Documents/Downloads)
│   ├── global_listener.rs        -- 全局输入钩子
│   └── global_state.rs           -- 全局状态管理（后端存储）
```

---

## public/ -- 静态资源

```
public/
├── manifest.json                 -- PWA manifest
├── sw.js                         -- Service Worker
├── file.svg                      -- 文件图标
├── globe.svg                     -- 地球图标
├── next.svg                      -- Next.js 图标
├── vercel.svg                    -- Vercel 图标
├── window.svg                    -- 窗口图标
├── icons/                        -- PWA 图标
│   ├── icon-192.svg              -- 192px 图标
│   └── icon-512.svg              -- 512px 图标
└── skills/                       -- (已迁移) 技能定义移至 src/skills/definitions/，此目录保留兼容
```

---

## docs/ -- 架构文档

```
docs/
├── DEVELOPMENT.md                -- 开发指南
├── QUICK-START.md                -- 快速开始
├── BACKEND_PRODUCTION_PROGRESS.md -- 后端生产化 (sidecar) 进度记录
├── PLUGIN-GUIDE.md               -- 插件开发指南
├── PLUGIN-PERMISSIONS.md         -- 插件权限系统
├── PLUGIN-PERMISSIONS-CHEATSHEET.md -- 插件权限速查
├── GENERAL_PRIMITIVES_DESIGN.md  -- Shell/文件工具设计
├── CODE_GENERATION_DESIGN.md     -- 代码生成设计
├── FREE_AGENT_DESIGN.md          -- FreeAgent 设计
├── SELF_CONTROL_PLAN.md          -- 全量自控（本体掌控）分步实施计划 (自包含工单，可换上下文逐个实施)
├── SELF_CONTROL_ACCEPTANCE.md    -- 全量自控闭环验收（7 步自检剧本 + 6 项回归清单 + 构建面验证记录）
├── LONG_TERM_MEMORY_DESIGN.md    -- 长期记忆设计 (三层记忆架构)
├── KNOWLEDGE_BASE_DESIGN.md      -- 历史知识库设计 (统一知识检索层)
├── MULTI_AGENT_COLLABORATION.md  -- 多 Agent 协作
├── RUN_COMMAND_BACKEND_MIGRATION.md -- run_command 后端迁移设计
├── CONTEXT_COMPACTION_DESIGN.md  -- 上下文折叠与归档设计 (token 膨胀治理)
├── PREVIEW_SYSTEM_PLAN.md        -- 实时预览系统计划
├── TOOL_OUTPUT_SCHEMA_PLAN.md    -- 工具输出 schema 规范计划
├── PROJECT_WORKSPACE_DESIGN.md   -- 项目工作空间设计（项目功能泛化：LLM 访谈创建、动态工具选择、项目/会话 prompt、多会话文档）
├── PROJECT_WORKSPACE_TODO.md     -- 项目工作空间待办
├── chat-message-structure-fix.md -- 聊天消息结构修复记录
├── WPS_COM_INVESTIGATION.md      -- WPS COM 自动化排查报告
└── specs/                        -- 说明书层（自控 STEP 2.5：写类工具的「作者规格」，spec_get 内联下发）
    ├── code-map.md               -- 能力→文件/函数地图（去哪改）
    ├── build-ops.md              -- 构建运维地图（改哪层跑哪个脚本）
    ├── db-schema.md              -- 27 张表用途 + 关键列速查
    ├── task-config.md            -- TriggerConfig/TaskActionConfig 判别联合合法取值 + 示例
    ├── agent-prompt.md           -- 自定义 Agent 编写规范
    ├── feature-bundle.md         -- feature.json 功能包格式规格（spec-first，供 STEP 5）
    └── system-prompt-structure.md -- 30 场景提示词结构地图（协议段/可改段划分）
```

---

## python-engine/ -- Python 自动化后端

> 通过 JSON Line 协议与 Tauri 通信，提供浏览器自动化、OCR、Office 文档生成

```
python-engine/
├── main.py                       -- 引擎入口 (JSON Line 协议 + WebSocket 扩展服务)
├── protocol.py                   -- 协议定义
├── requirements.txt              -- Python 依赖 (含 websockets 扩展通信)
├── test_com.py                   -- COM 接口测试
├── test_resolve.py               -- 解析器测试
├── extension/                    -- Chrome 扩展 (--load-extension 自动加载)
│   ├── manifest.json             -- Manifest V3 扩展清单
│   ├── background.js             -- 后台脚本：WebSocket ws://127.0.0.1:19840/extension
│   └── stealth.js                -- 内容脚本：反检测 (navigator.webdriver/plugins/languages)
├── scripts/                      -- 调查/测试脚本 (WPS COM 排查等临时脚本)
└── engine/
    ├── __init__.py                -- 包标记
    ├── screenshot.py             -- 截图
    ├── browser.py                -- Playwright 浏览器自动化 (--load-extension 自动加载扩展)
    ├── browser_recording.py     -- 浏览器 DOM 事件录制 Mixin (从 browser.py 拆分)
    ├── extension_ws.py           -- Chrome 扩展 WebSocket 服务端 (port 19840)
    ├── web_search.py             -- 网络搜索+网页抓取 (DuckDuckGo + Playwright/httpx 双策略，含 stealth 反检测)
    ├── desktop_uia.py            -- 桌面 UIA 自动化
    ├── ocr.py                    -- OCR 文字识别
    ├── sandbox.py               -- 代码沙箱执行 (exec_python/web_code_exec/doc_code_exec, 从 main.py 拆分)
    ├── global_listener.py        -- 全局输入监听
    ├── event_collector.py        -- 事件收集器
    └── office/                   -- Office 文档生成 + COM 实时编辑
        ├── __init__.py
        ├── word_doc.py           -- Word 文档生成 (python-docx)
        ├── excel_doc.py          -- Excel 文档生成 (openpyxl)
        ├── ppt_doc.py            -- PPT 文档生成 (python-pptx)
        ├── com_word.py           -- Word COM 自动化 (pywin32, 实时编辑已打开文档)
        ├── com_excel.py          -- Excel COM 自动化 (pywin32, 实时编辑已打开工作簿)
        ├── com_ppt.py            -- PPT COM 自动化 (pywin32, 实时编辑已打开演示文稿)
        └── com_resolver.py       -- COM 类型解析器
```

---

## 核心架构

### Chat → Agent 路由流水线

```
用户输入 (Chat)
  ↓
Chat LLM (系统配置工具 + request_agent)
  ├── 直接调用系统配置工具 (list_skills, switch_model, update_settings, ...)
  │   → 在 Chat 内直接执行，管理应用自身配置
  │
  └── 调用 request_agent(agent='desktop'|'web'|'document'|'code')
      ├── agent='desktop' → TaskGateway
      │   ├── 意图分类 → IntentClassifierAgent
      │   ├── 工具筛选 → classifyToolsForTask
      │   ├── simple → TaskAgentRunner (desktopAutomation 端点)
      │   └── complex → TaskOrchestrator
      │                   ├── Decomposer (/api/agent/task-decomposer)
      │                   ├── Executor × N (/api/agent/desktop-automation)
      │                   └── Verifier (/api/agent/task-verifier)
      │
      ├── agent='web' → WebGateway (轻量，无意图分类)
      │   └── TaskAgentRunner (webAgent 端点, Playwright 工具集)
      │       ├── web_search / web_fetch → 搜索和抓取
      │       ├── web_launch → 启动浏览器
      │       ├── web_navigate → 导航到 URL
      │       ├── web_get_interactive → 获取可交互元素
      │       ├── web_click / web_fill / web_scroll → 页面操作
      │       ├── run_playwright_script → 执行自定义脚本
      │       └── web_done → 完成
      │
      ├── agent='document' → DocGateway (轻量，无意图分类)
      │   └── TaskAgentRunner (docAgent 端点, 文档工具集)
      │       ├── office_detect → 检测文档
      │       ├── com_read → 读取内容
      │       ├── LLM 智能处理 (翻译/总结/分类/生成)
      │       ├── com_edit → 写回结果
      │       └── doc_done → 完成
      │
      └── agent='code' → CodeGateway (轻量，无意图分类)
          └── TaskAgentRunner (codeAgent 端点, 代码/文件工具集)
              ├── read_file / write_file → 文件读写
              ├── glob / search_files → 文件搜索
              ├── generate_code → 代码生成
              ├── run_command → Shell 命令执行
              ├── execute_code → 沙箱执行
              └── code_done → 完成

项目页 Chat (直达 code agent，不经 Chat LLM 路由)：
  用户输入 (项目页内嵌 Chat)
    ↓
  runAgentLoop(codeAgent 端点, 多轮工具调用循环)
    ├── 流式响应实时更新 UI
    ├── 工具调用 → SkillExecutor 执行 → 结果发回 LLM
    └── 用户可手动停止 (不限轮数)
```

坐标还原：executor 层自动处理（ToolContext + SkillExecutor.applyCoordinateScale）

### injectHistory：对话上下文的双层架构

**所有模式都会记住对话历史**，区别在于历史是**在哪一层**被消费的：

```
send-message.ts (入口)
  │
  ├── FreeAgent (全工具模式)
  │     ↓
  │   handleFreeAgent → FreeAgentGateway → runner.runAgent(injectHistory: true)
  │                                               ↑
  │                    runner 内部从零构建 messages[]，必须手动注入完整对话历史
  │                    （user + assistant[toolCalls] + tool[toolCallId] 消息链）
  │
  ├── Tool Loop (工具循环/基础/常用模式)
  │     ↓
  │   Chat LLM 直接收到完整历史 ← 消息在 Zustand store + DB 中自然积累
  │     ↓ (LLM 调 request_agent)
  │   子 Agent → runner.runAgent(injectHistory: false)
  │                    ↑
  │              子 Agent 不注入历史，只拿当前指令 + chatMessages 中的图片
  │              因为子 Agent 执行的是单次任务，用户闲聊历史与干活无关
  │
  └── 基础模式 (无工具)
        ↓
      Chat LLM 直接收到完整历史 ← LLM 系统本身维持多轮记忆
```

**关键区分**：

- **Chat LLM 层**：消息在 Zustand store ↔ DB 之间持久化，`loadMessages()` 加载，直接发给 Chat LLM。对话历史**天然存在**，不需要 `injectHistory` 机制。
- **runner 层**：`TaskAgentRunner` 有自己的内部 LLM 循环和 `messages[]` 数组，**每次执行都从零构建**。`injectHistory: true` 的作用是把外层 store 中的历史消息手动灌进 runner 的内部数组。
- **子 Agent 层**：`injectHistory: false` — 子 Agent 是"工具人"，只需当前任务指令，不需要之前的闲聊上下文。

> **注意**：`injectHistory` 路径（`runner.ts:150-181`）在注入历史消息时**必须同时传递 `toolCalls`（assistant 消息）和 `toolCallId`（tool 消息）**，漏掉任何一个都会导致 Anthropic API 报错 "tool_use_id not found"。

### 上下文压缩与超限自救（compact_context）

**问题**：工具返回的全文写入 `messages` 后在每轮原样重发，token 只涨不降；`checkLength` 超限直接报错不重试，对话即废。

**三条触发路径**（都汇聚到 `context-compaction.ts` 的 `compactConversation`）：

```
LLM 主动调 compact_context (chat-tools)     UI 手动按钮 (message-input → chat-panel)
        │                                              │
        └──────────────┬───────────────────────────────┘
                       ▼
              compactConversation()
                       │
   tool-loop-handler 预检（chatAgent.chat 前） ── 超预算 → 先折再调
   tool-loop-handler 兜底（__ERROR__ 是长度告警） ── 摘掉本轮空 assistant → 折 → continue 重试
   free-agent-handler 入口（handleUserGoal 前） ── 超预算先折
```

**折叠边界（最关键）**：`planFoldBoundary` 是纯函数，**按 `toolCallId` 配对，绝不按相邻**（`request_agent` 会在工具对中间插内部 assistant）。边界取「≤ target 的最大安全切点」，绝不折进最近 `keepRecent` 条；跨界时整组同进同出，否则 Anthropic 报 `tool_use_id not found` 400。不变量校验失败则拒绝压缩，宁可不压也不写坏。

**持久化**：原文行保留在 `messages`（只打 `compacted=1` + `compaction_id`），全文快照另存 `context_archive_messages` —— 这样 `search_chat_history` / memory-compressor 直接查 `messages` 时事实不丢，且 `restoreContextArchive` 可还原。摘要消息是 `role:'user'` 且 `context_summary=1`，放在重写后数组首位。

**两条既有 bug 顺手修**：`estimateTokens` 去掉 8000 字符封顶 + 图片段记账（原严重低估，压缩触发时机失真）；`toolCallName` 在 `build-llm-history.ts` 里从 `toolCallId` 反查补齐（Gemini 按 `functionResponse.name` 配对，原本恒为空串）。

**UI 护栏**：摘要消息禁编辑禁删除 —— `editMessage` 会删光后续消息、`deleteMessage` 原本对 `user` 消息级联删除，摘要在首位时等于清空整个保留区。

**范围外**：FreeAgent / `task-agent/runner.ts` 运行中途对内部 `messages[]` 的压缩（`compact_context` 在这些运行里只改转写 + DB，对下一次发送生效，工具返回值里会明说）。

### Agent API 架构

```
前端 Agent API (src/agents/)
    │
    │  fetch('/api/agent/{name}')
    ▼
┌──────────────────────────────────────────┐
│  后端 API (src/backend/)                  │
│  开发: Vite 中间件 / 生产: server-entry   │
│  (esbuild → dist-backend/server.cjs)      │
│                                           │
│  /api/agent/intent-classifier            │
│  /api/agent/verification                 │
│  /api/agent/chat               (SSE)     │
│  /api/agent/code-generation    (SSE)     │
│  /api/agent/code-iteration     (SSE)     │ ← 代码迭代修复
│  /api/agent/ui-vision/*                  │
│  /api/agent/screen-analysis/*            │
│  /api/agent/desktop-automation (SSE)     │
│  /api/agent/desktop-automation-tools(SSE)│
│  /api/agent/run-command                  │ ← 不要求 provider
│  /api/agent/task-decomposer    (SSE)     │
│  /api/agent/task-verifier      (SSE)     │
│  /api/agent/doc-agent          (SSE)     │ ← 文档 Agent
│  /api/agent/web-agent          (SSE)     │ ← Web Agent
│  /api/agent/code-agent         (SSE)     │ ← 代码 Agent
│  /api/agent/free-agent         (SSE)     │ ← FreeAgent
│  /api/agent/project-agent      (SSE)     │ ← 项目 Agent（项目工作空间）
│  /mcp/tools /mcp/servers /mcp/call       │ ← MCP 管理 (无需 provider)
│  /mcp/add /mcp/remove                    │
│         │                                 │
│         ▼                                 │
│  LlmExecutor (统一 LLM 入口)              │
│  └── LlmGateway → Adapter                │
│         │                                 │
└─────────┼─────────────────────────────────┘
          │
   ┌──────┼──────┐
   ▼      ▼      ▼
 OpenAI Anthropic Google
```

### 全局状态管理

```
架构：
  ┌─────────────────────────────────────────────────────────────┐
  │                    Tauri 后端 (Rust)                         │
  │  src-tauri/src/commands/global_state.rs                     │
  │                                                             │
  │  GlobalState (单一实例，所有窗口共享)                        │
  │  ├── last_user_action     -- 最后用户操作 (全局输入监听)    │
  │  ├── active_window        -- 活动窗口                       │
  │  ├── current_task         -- 当前 Agent 任务                │
  │  ├── recent_user_actions  -- 最近 50 条用户操作             │
  │  ├── recent_agent_actions -- 最近 100 条 Agent 操作         │
  │  └── last_screenshot      -- 最后截图                       │
  │                                                             │
  │  数据源：                                                   │
  │  ├── global_listener.rs   -- 全局鼠标/键盘钩子              │
  │  ├── 事件总线             -- Agent 执行事件                 │
  │  └── Tauri API            -- 活动窗口检测                   │
  └─────────────────────────────────────────────────────────────┘
          ↑ invoke                        ↓ emit 事件
          │                               │
  ┌───────┴───────┐               ┌───────┴───────┐
  │   主应用窗口  │               │   浮窗窗口    │
  │ global-state  │               │ global-state  │
  │   (前端代理)  │               │   (前端代理)  │
  └───────────────┘               └───────────────┘

前端代理 (src/services/global-state.ts)：
  - 调用后端 invoke 命令读取/更新状态
  - 监听 global-state-changed 事件
  - 监听 global-input-event 事件
  - 监听事件总线 Agent 事件
```

### 浮窗模块

```
src/pages/float/

5 种模式：
  ├── Chat      -- LLM 流式对话，支持图片、命令确认
  ├── Task      -- 桌面自动化执行，实时日志、录制功能
  ├── 后台任务  -- 定时任务/屏幕监控管理，差异检测、图片对比
  ├── Recorder  -- 操作录制 (RecorderMode 组件)
  └── Learn     -- UI 能力学习 (半自动/级联/受控浏览)

状态持久化：
  ├── float_mode           -- 当前模式
  ├── float_send_to_model  -- 是否发送到模型
  ├── float_allow_image_paste -- 是否允许图片粘贴
  ├── llm_image_hd_mode    -- 图片高清模式（全局，浮窗 Maximize2 按钮切换：ON=原图直发给 LLM，OFF=自动压缩省 token）
  ├── float_tool_mode      -- 工具模式
  └── float_custom_tools   -- 自定义工具列表
```

### 技能系统

```
11 个内置技能 (AgentSkills 标准 SKILL.md 格式，定义位于 src/skills/definitions/)：
  ├── code-tools       -- 代码工具 (代码生成、沙箱、Shell、代码搜索、联网搜索)
  ├── desktop-screen   -- 桌面视觉控制 (截图、点击、拖拽、键盘、OCR)
  ├── desktop-uia      -- 桌面 UIA 控制 (语义元素操作)
  ├── web-screen       -- Web 屏幕控制 + Playwright 脚本沙箱
  ├── phone-screen     -- 手机屏幕控制
  ├── app-builder      -- 应用构建器
  ├── office-doc       -- Office 文档生成 + COM 实时编辑
  ├── system-config    -- 系统配置 (技能/模型/设置/后台任务管理)
  ├── chat-tools       -- 对话工具 (记忆/历史/回忆/think/request_user_input)
  ├── knowledge-tools  -- 知识库 (历史知识检索/记录/索引刷新)
  └── scheduler-tools  -- 任务调度 (定时/监控/工作流)

三级缓存：
  ├── L1 (UI 指纹)    -- 页面状态 → 动作映射
  ├── L2 (动作序列)   -- 目标 → 步骤序列
  └── L3 (技能模板)   -- 可复用的自动化模板
```

### 坐标变换流水线

```
LLM 输出坐标 (压缩截图空间, 窗口相对)
  │
  ├─① 压缩比例还原──→ applyCoordinateScale()
  │
  └─② 窗口偏移──────→ addWindowOffset()
      执行工具

返回值通过 snapshotCoords / restoreOriginalCoords 还原为 LLM 原始坐标
```

### 区域验证截图

```
执行坐标操作
  ↓
captureRegionAround(screenX, screenY, 150, scaleX, scaleY)
  抓取 150×scale × 150×scale 屏幕像素 → resize 到 150×150
  ↓
Agent 层剥离 region_screenshot → 转为多模态 user 消息
  → LLM 看到图片 + "中心即你的点击坐标"
```

### 网络搜索流水线

```
LLM 调用 web_search / web_fetch 工具
  ↓
CodeToolsSkill.handleWebSearch() / handleWebFetch()
  ↓
Tauri invoke('web_search' | 'web_fetch')
  ↓
Rust 命令层 (bridge.rs: web_search / web_fetch)
  ↓
Python 引擎 (main.py: TOOL_MAP 路由)
  ↓
WebSearchEngine (web_search.py)
  ├── search()  ── duckduckgo_search (DDGS) → [{title, url, snippet}]
  └── fetch()   ── 双策略抓取
       ├── 策略1: Playwright Chromium + stealth JS → 4 种内容提取 (容器选择器/body/visible text/content)
       └── 策略2: httpx HTTP 兜底 → HTML → 纯文本 (去除 script/style 等标签)
  ↓
结果通过 JSON 返回 → Rust → 前端 → 格式化输出给 LLM
```

**关键设计**：
- 抓取结果截断为 50000 字符
- Playwright 抓取拦截 image/font/media/websocket 请求以加速
- 自动滚动触发懒加载
- stealth.js 反检测脚本内联在 web_search.py 中
- 两个工具 (web_search/web_fetch) 通过 WebGateway 使用（agent='web' 路由）

### Web 代码执行流水线 (run_playwright_script)

```
LLM 调用 run_playwright_script({code: "..."})
  ↓
WebScreenSkill.runPlaywrightScript()
  ↓
Tauri invoke('web_code_exec', {code, timeout_sec})
  ↓
Rust bridge.rs: web_code_exec() → bridge_call_async()
  ↓
Python 引擎 (main.py: _handle_web_code_exec)
  ├── 注入 page, browser, wait_for(), screenshot_b64()
  ├── 危险操作拦截 (os.*, subprocess.*, ctypes.*)
  ├── 允许导入: time, json, re, base64, math
  ├── 线程执行 + 超时控制 (默认 60s)
  └── 返回 result 变量 + stdout 输出
  ↓
结果通过 JSON 返回 → Rust → 前端 → SkillOk/SkillFail → LLM
```

**预注入变量**：
- `page`: Playwright Page 对象（当前活动页面）
- `browser`: Playwright Browser 对象
- `wait_for(selector, timeout)`: 等待元素出现
- `screenshot_b64()`: 截图返回 base64 字符串

### Chrome 扩展 WebSocket 通信

```
Chrome 扩展 (background.js)
  ↓ WebSocket ws://127.0.0.1:19840/extension
Python 引擎 (engine/extension_ws.py)
  ├── 守护线程启动，监听 19840 端口
  ├── ext_get_tab_info → 获取当前标签页 URL/标题
  └── ext_execute_script → 注入执行 JS 代码
  ↓
BrowserEngine (browser.py) 提供 page/browser 实例
```

**浏览器启动自动加载扩展**：
- `_launch_with_debug_port()`: `--load-extension` + `--disable-extensions-except`
- Playwright `launch()`: 通过 `args` 参数注入
- 扩展目录：`python-engine/extension/`，自动检测是否存在
