# 项目工作空间设计（Project Workspace Design）

> 状态：设计稿，待评审
> 目标：把「项目」功能从"代码仓库 / HTML Playground"升级为 **LLM 主导、多阶段多会话窗口、异构产物的通用工作空间**。创建时既可 LLM 访谈澄清需求、自动提案工具集并生成可编辑的项目/会话 prompt 文件，也可跳过访谈由用户直接手配；项目过程中产生的输入输出文档统一落盘管理。

---

## 1. 背景与问题

当前「项目」页（`src/pages/apps.tsx`）的隐含世界观是 **"项目 = 代码仓库"**，体现在多处硬编码：

| 位置 | 硬编码假设 |
|---|---|
| `SavedProject` 的 `code`/`files_json`/`entry_file`（apps.tsx:87） | 项目 = 一组文件 + 一个入口文件 |
| 新建项目默认模板（apps.tsx:826） | 默认产物是 HTML 网页 |
| 右侧渲染分支（apps.tsx:1372） | 只有两态：generated=编辑器+HTML预览，imported=文件树+编辑器 |
| 预览 = `HTMLPreview` iframe（apps.tsx:407） | 唯一"成果展示"是渲染 HTML |
| 内嵌 Chat 固定走 `codeAgent`（apps.tsx:1036） | 唯一执行者是 code agent |
| 导入 = 选一个文件夹（apps.tsx:905） | "外部项目"被理解为"一个代码目录" |

问题：写作、研究、自动化流程、知识整理等非代码项目，在这套模型里无处安放。

---

## 2. 设计原则

1. **项目 = 真实文件夹 + 结构化文件，不是 DB 记录**。prompt、文档、产物物理落盘，可编辑、可导出、可被 code agent 直接操作。
2. **执行者 = 项目 agent**：会话执行锁定独立的「项目 agent」，不直接路由到 desktop / web / doc / code。项目 agent 提供基础能力（读写文件、澄清需求、提案并生成配置），在创建与执行过程中负责"询问/生成"项目所需的其它配置（工具白名单、子 agent、prompt 文件等）。
3. **创建与工具选择 = 访谈可选**：LLM 可访谈澄清并提案一个可见清单（工具、会话）供用户勾选增减；用户也可跳过访谈，直接手写/配置项目所需文件。
4. **Prompt 分层可编辑**：全局静态 → 项目级 → 会话级，逐层叠加，用户随时手改。
5. **最大化复用现有能力**：`conversation_id`、`SkillExecutor.buildToolsForLLM`、`systemPromptExtra` 钩子、`toolProbe` prompt 都直接复用，不重造。

---

## 3. 核心概念模型

```
项目 (Project)
 ├── goal          目标摘要（一句话，访谈产物）
 ├── kind          类型（自由文本：写作/研究/自动化/软件/知识整理…，LLM 访谈时判断，不硬编码枚举）
 ├── project.md    项目级 prompt（可编辑，落盘）
 ├── tools.json    工具白名单（LLM 提案 → 用户确认，落盘）
 ├── 会话 (Session) × N           ← 对应"阶段"
 │    ├── session-xxx.md  会话级 prompt（当前阶段目标/上下文，可编辑）
 │    └── messages        对话历史（conversation_id = session_id，复用现有 messages 表）
 ├── 会话窗口 (Session Window) × N  ← 会话的 UI 呈现，多窗口并存
 │    └── 每个窗口绑定一个会话，可并排 / 分屏 / 多标签同时打开
 └── docs/ + 根目录产物   输入输出文档、数据、截图等（任意类型 artifact）
```

- **阶段 = 会话**：不单独建模"阶段"，用户通过"新增会话 + 写会话 prompt"表达阶段（阶段1=资料搜集，阶段2=大纲…）。
- **会话窗口 = 会话的呈现**：一个会话对应一个窗口；支持多窗口并存（并排 / 分屏 / 多标签），而非单一"会话列表 + 一个当前对话"。
- **会话继承项目工具白名单**，可选再收窄（MVP 先不做会话级收窄，见 §13）。

---

## 4. 目录结构（文件落盘）

每个项目是一个真实目录，默认在 `workspace/projects/<project-name>/`：

```
my-project/
  project.md            # 项目级 prompt（markdown + YAML frontmatter）
  tools.json            # 工具白名单（["web_search","read_file",...]）
  sessions/
    session-<id>.md     # 会话级 prompt（阶段目标/上下文）
    session-<id>.md
  docs/                 # 输入输出文档（研究笔记、草稿、产出物……）
    research-notes.md
    draft-v1.docx
  ...                   # 软件项目还有代码文件，写作项目有章节文件等
```

**为什么用真实文件而非 DB 字段 + 文本框**：

1. prompt 文件天然可编辑——"用户可改"最自然的形态就是打开 md 改。
2. code agent 的 `write_file`/`read_file` 直接操作这些文件，闭环。
3. 项目可导出/迁移/版本化——一个文件夹拷走即完整项目。
4. 与 SKILL.md 生态一致——项目已用 js-yaml 解析 markdown frontmatter（`standard-md-parser.ts`），`project.md` 用同款格式（frontmatter 存结构化元数据，正文是自然语言 prompt）。

DB 只留"项目元数据索引"，真实内容全在文件里。

---

## 5. 数据模型

### 5.1 扩展 `savedApps`（作为项目表，复用而非新建）

通过 `addColumnIfMissing` 迁移新增字段：

```sql
ALTER TABLE savedApps ADD COLUMN goal        TEXT DEFAULT '';        -- 目标摘要
ALTER TABLE savedApps ADD COLUMN kind        TEXT DEFAULT 'generic'; -- 项目类型（自由文本）
ALTER TABLE savedApps ADD COLUMN project_dir TEXT DEFAULT '';        -- 项目根目录（绝对路径）
ALTER TABLE savedApps ADD COLUMN prompt_path TEXT DEFAULT '';        -- project.md 相对路径
ALTER TABLE savedApps ADD COLUMN tools_json  TEXT DEFAULT '[]';      -- 工具白名单
ALTER TABLE savedApps ADD COLUMN override_base_prompt INTEGER DEFAULT 0; -- 是否用项目prompt替换静态base（默认否=追加）
```

> 复用而非新建 `projects` 表的理由：`savedApps` 已被 `apps.tsx` / `app-builder.ts` / `code-gen.ts` 多处引用，新建表迁移成本高。旧字段（`code`/`project_type`/`files_json`）保留兼容，视为"软件类项目"的一种产物，不删除。

### 5.2 新增 `project_sessions` 表

```sql
CREATE TABLE project_sessions (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL,
  title       TEXT NOT NULL,
  prompt_path TEXT DEFAULT '',            -- session-xxx.md 相对路径
  status      TEXT DEFAULT 'active',      -- active / archived
  sort_order  INTEGER DEFAULT 0,
  created_at  TEXT DEFAULT (datetime('now')),
  updated_at  TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_sessions_project ON project_sessions(project_id, sort_order);
```

### 5.3 复用 `messages` / `conversations`

- `messages.conversation_id` 指向 `session_id`（现有字段直接复用，**零改动**）。
- 现有的 `conversations` 表（`db/index.ts:16`）可作为会话的轻量索引，或由 `project_sessions` 承担，二选一（见 §13 待定 3）。

> 现状：项目页 Chat 用 `conversation_id = projectId`（apps.tsx:28-41），改造后改为 `conversation_id = sessionId`，数据层几乎不动，只是"切到哪个会话"变了。

---

## 6. Prompt 分层与注入机制

### 6.1 分层模型

```
最终 system prompt =
    静态 base prompt（按 agent 场景，来自 system-prompts.json，client.ts:17 ENDPOINT_PROMPT_KEY 选择）
  + 项目级 prompt（project.md 正文）
  + 会话级 prompt（session-xxx.md 正文）
```

默认**追加**；若 `override_base_prompt=1` 则项目 prompt 完全替换静态 base。

### 6.2 注入点（关键发现：已存在，无需动后端核心）

**system prompt 实际在前端注入**，位于 `src/api/client.ts:29` 的 `injectSystemPrompt()`：

- 已支持 `params['systemPromptExtra']` 钩子（client.ts:67-69，`systemExtra`），会在 base prompt 末尾追加。
- 已支持 `noSystemPrompt`（client.ts:201）跳过注入。

**接入方式**：新增一个辅助函数，把"项目 prompt + 会话 prompt"读出来后拼成一段 `systemExtra`，随每次会话请求传入。改动集中在 `client.ts` 或调用方，`gateway.ts`/`llm-executor.ts` **零改动**（它们注释即声明"系统提示词已由前端注入"，gateway.ts:305）。

```
会话执行时：
  systemExtra = `${project.md 正文}\n\n${session-xxx.md 正文}`
  → 传给 apiStreamCompat（→ injectSystemPrompt 追加）
```

### 6.3 prompt 文件格式

`project.md` / `session-xxx.md` 复用 SKILL.md 的 markdown + YAML frontmatter（js-yaml 解析）：

```markdown
---
kind: 写作
goal: 写一本关于时间管理的书
tools: [web_search, web_fetch, write_file, read_file]
status: in_progress
---

（正文 = 自然语言 system prompt：目标、约束、风格、规则……用户可自由编辑）
```

- 工具白名单权威源 = `tools.json`（见 §13-2）：frontmatter 不写 tools，仅在 tools.json 缺失时只读兜底。

---

## 7. 工具选择机制

### 7.1 工具池（复用）

- `SkillExecutor.allTools` / `enabledToolsBySkill`（executor.ts:77,91）：全量工具、按 skill 分组。
- `buildToolsForLLM(only?)`（executor.ts:254）：按名字集合过滤并转 OpenAI 工具格式——会话执行时只暴露白名单工具。
- `disabledTools`（executor.ts:32）：全局禁用集合，与项目白名单叠加取交集。

### 7.2 提案（LLM 选工具，复用 toolProbe）

`system-prompts.json` 已有 `toolProbe`（"你是工具选择器…返回 JSON 数组，包含完成任务可能用到的工具名"）。创建访谈收敛时，LLM 基于需求产出工具名列表。

### 7.3 确认（用户增减）

前端复用 `tool-selector-panel.tsx`，按 skill 分组展示工具 + 勾选，默认勾选 LLM 提案，用户可增减。结果写入 `tools.json` / frontmatter。

### 7.4 应用

会话执行：`buildToolsForLLM(new Set(projectTools))`，LLM 只见白名单内的工具。

---

## 8. 创建流程（两条路径：向导模式 / 手动模式）

创建分两条路径，用户自选；两条路径最终汇合到同一个"确认/编辑 → 落盘"。

```
用户：新建项目"帮我写一本关于时间管理的书"
  ↓
【选择路径】
  ├─ 路径 A：向导模式（LLM 访谈，可选，可中途退出）
  │    【访谈阶段】项目创建向导，复用 runAgentLoop 多轮循环
  │         LLM 循环提问澄清：目标读者？篇幅？产出格式？要查资料吗？分几个阶段？
  │         交互：对话框内问答（复用 onUserInput / request_user_input）
  │    ↓
  │    【提案阶段】LLM 调 propose_project_plan 产出结构化 proposal：
  │         { goal, kind, project_prompt, suggested_tools[], suggested_sessions[] }
  │    ↓
  └─ 路径 B：手动模式（跳过访谈，用户自己配）
        直接进入确认/编辑界面，用户手写 project.md、勾选 tools.json、新增会话文件
  ↓
【确认阶段】（两条路径汇合）UI 呈现可编辑预览：
     - project.md 草稿（textarea 可编辑）
     - 工具清单（tool-selector-panel；向导模式默认勾选 LLM 提案，手动模式为空由用户勾选）
     - 会话列表（可改名/合并/删除；手动模式由用户自行新增）
  ↓
【落盘】建目录 → 写 project.md / tools.json → 创建第一个 session + session.md
     → savedApps 写入元数据 → 项目列表刷新
```

- 访谈/提案**不强制**：用户可跳过访谈进入手动模式，创建流程不依赖 LLM 在线；访谈也可中途退出转手动。
- **访谈 + 提案**的"执行器"：推荐新增 `ModelScenario.projectPlanner` + `system-prompts.json` 新增 `projectPlanner` key（在 toolProbe 基础上扩展为"澄清需求 + 产出计划"），工具集含 `propose_project_plan` / `request_user_input`。MVP 可先复用 `freeAgent`/`codeAgent` 端点 + 自定义 `systemPromptExtra`，再收敛为独立场景（见 §11 Phase 1）。

---

## 9. UI 结构（apps.tsx 改造）

```
左侧 sidebar：项目列表 + 搜索 + "新建项目"（进入向导）
右侧内容区（选中项目后）：
  ├── 顶部工具栏：项目名、类型 badge、状态
  ├── 主区（多视图，可并排 / 分屏 / 多标签）：
  │    ① 会话窗口（默认）——多会话窗口并存：可同时打开多个会话窗口（并排/分屏/多标签），
  │        每个窗口绑定一个会话的对话（复用 ChatPanel）
  │    ② prompt 视图 —— project.md / session.md 编辑器（复用 CodeEditor）
  │    ③ 文档视图 —— 文件树（复用 DiskFileExplorer）+ 文件编辑/预览
  └── 工具集入口：查看/编辑项目工具白名单（复用 tool-selector-panel）
```

- 现有 `CodeEditor`（textarea）、`DiskFileExplorer`、`ChatPanel`、`tool-selector-panel` 全部复用，**无新编辑器**。
- 多会话窗口复用现有多窗口 / 分屏布局能力；窗口布局状态（哪些会话打开、位置）存 UI store，不进 DB。
- HTML 预览降级为"软件类项目"的文档视图插件，不再是主视图。

---

## 10. 文件级接入点

| 文件 | 改动 |
|---|---|
| `src/pages/apps.tsx` | 主视图从"编辑器+HTML预览"改为"会话/prompt/文档"三视图；创建流程改向导；Chat 改走 session |
| `src/api/client.ts` | `injectSystemPrompt` 扩展为接受"项目+会话"两段 `systemExtra`（复用现有钩子） |
| `src/db/index.ts` + `src/db/types.ts` | `savedApps` 加字段迁移 + 新增 `project_sessions` 表 + row 类型 |
| `src/services/llm-gateway/gateway.ts` | `ModelScenario` 加 `projectAgent` / `projectPlanner`（可选，MVP 可复用现有 agent 跳过） |
| `src/config/system-prompts.json` | 加 `projectAgent` / `projectPlanner` key（可选） |
| `src/skills/...` | 新增 `propose_project_plan` 工具（放 `system-config` 或 `chat-tools`） |
| `src/skills/code-tools/index.ts` | 选中项目时 `setWorkspacePath(项目目录)`（已有方法，apps.tsx 调用即可） |
| `src/stores/project-store.ts` | `ActiveProject` 增加 `projectDir`/`tools` 字段 |

**零改动**：`gateway.ts` 的 prompt 构建、`llm-executor.ts`、`messages` 表结构、适配器层。

---

## 11. 分阶段实施

1. **Phase 1（地基，无行为变化）**：`savedApps` 迁移加字段 + 建 `project_sessions` 表 + `project-store` 扩展。复用 codeAgent + `systemPromptExtra` 打通"项目/会话 prompt 注入"。
2. **Phase 2（会话化）**：apps.tsx Chat 从 `conversation_id=projectId` 改为 session 维度；新增会话 UI + 会话 prompt 文件；会话列表视图。
3. **Phase 3（创建向导）**：访谈式创建流程 + `propose_project_plan` + 工具白名单 UI + prompt 文件落盘。
4. **Phase 4（项目 agent + 多会话窗口 + 文档视图）**：会话执行锁定独立的项目 agent（提供基础能力，按需"询问/生成"项目配置）；多会话窗口布局；文档视图统一管理输入输出文档。
5. **Phase 5（独立场景收敛）**：`projectPlanner` 独立 ModelScenario + prompt，替代 Phase 3 的复用方案。

---

## 12. 已定决策

- **项目 = 真实文件夹**，prompt/文档/产物落盘，DB 只存元数据索引。
- **复用 `savedApps` 作项目表**（迁移扩展），不新建 `projects` 表。
- **阶段 = 会话**，不单独建模；会话继承项目工具白名单。
- **会话呈现 = 多会话窗口**：多个会话窗口并存（并排 / 分屏 / 多标签），不是单一"会话列表 + 当前对话"。
- **执行者 = 项目 agent**：会话执行锁定独立项目 agent（基础能力 + 询问/生成项目配置），不直接路由 desktop/web/doc/code。
- **创建 = 访谈可选**：LLM 访谈提案与用户手配两条路径并存，创建不依赖 LLM 在线。
- **system prompt 注入复用前端 `systemPromptExtra` 钩子**，`gateway.ts`/`llm-executor.ts` 零改动。
- **工具选择 = LLM 提案 + 用户确认**（或用户手配），复用 `toolProbe` 逻辑 + `tool-selector-panel` + `buildToolsForLLM(only)`。
- **prompt 文件格式 = markdown + YAML frontmatter**（与 SKILL.md 一致，js-yaml 解析）。

## 13. 决策记录

1. **项目目录位置**（已定）：默认 `workspace/projects/<name>/`；另提供「作为工作空间项目导入」入口（`ensureWorkspaceScaffold`：project_dir 指向用户自选文件夹，缺 project.md / tools.json / sessions 时补建，已有文件不覆盖）。
2. **工具白名单权威源**（已定）：`tools.json` 单一来源。`writeProjectTools` 只写 tools.json；`project.md` frontmatter 的 tools 不再写入（`generateProjectMd` 已剔除），仅在 tools.json 缺失时作只读兜底。空数组 `[]` = 不设白名单（全量工具可用）。
3. **会话索引**（已定）：新建 `project_sessions` 表（语义清晰、挂 prompt_path/status），`conversations` 继续闲置。
4. **会话级是否可收窄工具**（暂定）：MVP"工具只在项目级，会话只叠加 prompt"；会话级收窄留待后续。
5. **`override_base_prompt`**（已定，已实现）：默认 0=项目 prompt 追加到静态 base 末尾；置 1=项目 prompt 完全替换静态 base（走 `systemPromptOverride`，client.ts 注入 `{role:'system'}`，不经过 base 构建）。聊天头部「追加 base / 替换 base」按钮切换。
6. **项目 agent 实现**（已定）：独立 `ModelScenario.projectAgent` + prompt（已完成收敛）。
