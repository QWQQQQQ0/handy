# 项目工作空间功能 —— 交接/待办清单

> 给新窗口接手用。本文件汇总「项目工作空间（Project Workspace）」功能已完成的工作 + 尚未完成/未验证的事项，含文件路径、命令、验证点。
> 设计文档见 `docs/PROJECT_WORKSPACE_DESIGN.md`（已按用户三点意见修订：项目 agent 单一执行者 / 访谈可选 / 多会话窗口）。

---

## 0. 一句话现状

把「项目」页从"代码仓库 / HTML Playground"泛化为 LLM 主导的通用工作空间：新增 `workspace` 类型项目（真实文件夹 + project.md / tools.json / sessions/），支持多标签会话、纵向会话侧栏（改名/归档/删除）、project/会话 prompt 编辑、工具白名单（tools.json 权威源）、override_base_prompt、AI 访谈创建（内联表单）、导入现有文件夹为项目，并收敛出独立的 `projectAgent` 端点。**generated / imported 旧项目行为完全不变，旧数据零迁移。**

---

## 1. 已完成的工作（勿重复做）

全部改动只在 `source_type='workspace'` 项目上激活，旧逻辑不受影响。

### 数据层
- `src/db/types.ts`：`SavedAppRow` 加 `goal/kind/project_dir/prompt_path/tools_json/override_base_prompt`；新增 `ProjectSessionRow`。
- `src/db/index.ts`：DDL 加 `project_sessions` 表 + `addColumnIfMissing` 迁移 6 个 savedApps 新字段 + 导出 `ProjectSessionRow`。

### 服务层（新目录 `src/services/project-workspace/`）
- `frontmatter.ts`：project.md / session-xxx.md 的 YAML 解析生成（宽容策略，无 frontmatter 不抛错）。
- `fs.ts`：文件 I/O（Tauri `write_file`/`read_file` 优先，plugin-fs 兜底）+ `listDir`。
- `index.ts`：`resolveProjectDir` / `createWorkspaceProject`（支持自定义 promptBody + 多会话）/ `loadWorkspaceContext` / `writeSessionPrompt` / `writeProjectTools`。
- `sessions.ts`：`project_sessions` CRUD + `ensureProjectSessions`（从 sessions/ 目录懒同步）+ `createSessionFile` / `renameSessionFile`。

### 注入管线
- `src/stores/project-store.ts`：`ActiveProject` 加 `projectDir/tools/goal/kind`，`sourceType` 加 `workspace`。
- `src/services/agent-loop.ts`：加 `systemPromptExtra`（项目/会话 prompt 注入）+ `onUserInput`（request_user_input 暂停等待）。
- `src/skills/chat-tools.ts`：加 `propose_project_plan` 工具。

### 项目 agent 独立场景
- `src/api/types.ts`：`AgentEndpoint.projectAgent = '/api/agent/project-agent'`。
- `src/backend/handlers.ts` + `src/backend/middleware.ts`：`handleProjectAgent` + 路由。
- `src/services/llm-gateway/gateway.ts`：`ModelScenario.projectAgent` + token 上限 + buildSystemPrompt 分支。
- `src/config/system-prompts.json`：新增 `projectAgent` 场景 prompt。
- `src/api/client.ts`：`ENDPOINT_PROMPT_KEY` 映射 `projectAgent`。

### UI（`src/pages/apps.tsx`，改动最大）
- workspace 项目创建（手动 + AI 访谈）、多标签会话窗口、会话双击改名、项目/会话 Prompt 编辑入口、工具白名单面板（项目级 + 创建时）、聊天走 projectAgent + 注入 project.md 正文 + 工具白名单。

### 文档
- `src/docs/PROJECT_TREE.md` 已同步；`docs/PROJECT_WORKSPACE_DESIGN.md` 已按用户意见修订。

### 第二轮增强（P2 决策落地 + P3 全部四项）

- `frontmatter.ts` / `index.ts`：工具白名单收敛 **tools.json 单一来源**（`generateProjectMd` 不再写 tools；`writeProjectTools` 只写 tools.json）。
- `index.ts`：新增 `ensureWorkspaceScaffold`（导入现有文件夹补建脚手架，已有文件不覆盖）。
- `fs.ts`：新增 `removeFile`。
- `sessions.ts`：新增 `deleteProjectSessionDeep`（记录 + messages + 文件三级清理）、`setProjectSessionStatus`（归档）、`deleteSessionFile`；`deleteProjectSessions` 删项目时同步清理会话 messages。
- `client.ts` / `agent-loop.ts`：新增 `systemPromptOverride` 注入链路（override_base_prompt 用）。
- `apps.tsx`：访谈内联表单（日志 + fields 表单 + 计划确认卡）、纵向会话侧栏（内联改名 / 归档 / 删除）、导入文件夹「作为工作空间项目」勾选、聊天头部「追加 base / 替换 base」切换。

### 第三轮调整（布局重构 + 注入补全）

- **workspace 主区改为视图切换**（用户反馈"切会话与点文件两套导航同屏混乱"）：顶部「会话 / 文档」切换——会话视图 = 会话侧栏 + 多标签聊天（撑满高度，不再挤成小条）；文档视图 = 文件树 + 编辑器。「项目 Prompt / 会话 Prompt」按钮改为跳文档视图并打开对应文件；「工具」跳会话视图并开面板。imported/generated 布局不变。
- **会话 prompt 注入补全**：`session-xxx.md` 正文此前未接入注入链路（只注了 project.md），已修复——system prompt = base + project.md 正文 + 当前会话 prompt（DESIGN §6.2）。
- **「新建项目」按钮改名「HTML 原型」**（i18n `projects.newProject`），tooltip 说明其定位（轻量单文件、存 DB 不建文件夹）。
- **修复：聊天中 request_user_input 无表单**（用户实测发现"模型说弹了表单但没看见"）：`handleChatSend` 此前没传 `onUserInput`，工具空转后返回"将提示用户"误导模型。现已接入 ChatPanel 自带的 `userInputForm`（与 free-agent 页同款），agent 调用 `request_user_input` 时消息区与输入框之间渲染蓝色表单；「停止」会一并取消挂起表单避免 promise 永久 pending。
- **补齐消息删除/编辑**（用户反馈"输错指令无法修正"）：`ChatPanel` 气泡新增编辑 UI（铅笔 → 内联改写 → 保存并重发）；项目页聊天传入 `allowDelete/allowEdit` + 处理器，语义与主聊天 chat-store 对齐——删除 user 消息连带其回复轮次，编辑 = 改内容 + 截断后续 + 自动重发；`ChatMessage` 加稳定 `id`（= messages 表主键），UI/DB/LMM 历史三处联动（历史按 `buildHistoryFromMessages` 重建）。
- **会话 prompt 注入补全（第二处）**（用户实测 system prompt 缺 session 内容）：会话文件通常只有 frontmatter（title/goal）正文为空，而注入只取正文 → 阶段目标永远进不了 prompt。现改为注入 `【当前阶段】会话：title + 阶段目标：goal + prompt 文件路径` + 正文；读取失败加 console.warn 便于排查。
- **修复：产物写错位置**（用户实测文档被写到 `workspace/docs/` 而非项目目录）：根因是 DESIGN §10 的"选中项目时 `setWorkspacePath(项目目录)`"从未实现，工具描述一直告诉模型工作区 = 应用工作空间根。现三层修复：① system prompt 置顶「文件路径规则」；② 发送时 `applyWorkspacePath(项目目录)` 临时切换工具描述的工作区路径；③ **机械层**：`shell-utils.setResolveBaseOverride(项目目录)` 覆盖相对路径解析基准（模型传 `docs/xx.md` 也机械落在项目下，不靠模型自觉）；均在 `finally` 恢复（主聊天与项目页共享 executor，不可污染）。另修 `helpers.ts` 内存缓存跨项目同名相对路径撞键（缓存键补绝对路径）。

---

## 2. 未完成 / 待办（按优先级）

### P0 —— 构建与验证

- [x] **构建冒烟**：`npx vite build` 通过（两次均无错误）。
- [x] **后端类型检查**：scoped `tsc --noEmit` 过滤 `src/backend/`——`handlers.ts` / `middleware.ts` 无错误（唯一报错 `llm-executor.ts:77 'extra'` 属既有问题，非本功能引入）。
- [ ] **功能冒烟**（需真实 Tauri 桌面端手动验证，代码层无法覆盖）：
  1. 新建工作空间（手动 +「AI 访谈」两条路径；访谈已改内联表单 + 计划确认卡）。
  2. 多标签会话：新建 / 切换 / 关闭；纵向会话侧栏：双击改名 / 悬停归档、恢复、删除（删除含 messages + session 文件清理）。
  3. 聊天走 `/api/agent/project-agent`，project.md 正文注入生效，工具白名单生效；「追加 base / 替换 base」切换后观察 system prompt 变化。
  4. 「项目 Prompt」「会话 Prompt」打开编辑并保存写回磁盘。
  5. 「工具」白名单勾选保存，只写 tools.json（frontmatter 不再同步）。
  6. 「导入文件夹」勾选「作为工作空间项目导入」：补建脚手架（已有 project.md 不被覆盖）。
  7. **回归**：旧 HTML 项目预览、导入文件夹编辑均正常。

### P1 —— git 提交（已决定暂时不提交）

- [ ] 当前 `master` 分支有大量未提交改动（含本功能全部文件 + 之前会话的 mcp/backend 改动）。
- [ ] 建议分阶段提交（可参考下面"提交建议"），不要一次性混提交无关改动（仓库里还有 `src/backend/mcp.ts`、`src/mcp/` 等本次范围外的未提交文件）。

### P2 —— 设计决策（已全部拍板并落地）

见 `docs/PROJECT_WORKSPACE_DESIGN.md` §13 决策记录：
1. 项目目录位置：默认 `workspace/projects/<name>` **+ 「作为工作空间项目导入」入口**（已实现 `ensureWorkspaceScaffold`）。
2. 工具白名单权威源：**tools.json 单一来源**（已实现：不再双写 frontmatter，frontmatter 只读兜底）。
3. 会话索引：`project_sessions`（维持）。
4. 会话级工具收窄：MVP 只项目级（维持，留待后续）。
5. `override_base_prompt`：**已实现**（默认追加，可切换替换 base；聊天头部按钮 + `systemPromptOverride` 注入链路）。
6. 项目 agent 实现：独立 `ModelScenario.projectAgent`（完成）。

### P3 —— 增强项（本轮已完成 4 项）

- [x] **访谈向导交互升级**：`window.prompt` / `window.confirm` 全部移除，改为内联面板（访谈日志 + `request_user_input` fields 结构化表单 + 计划确认卡，支持取消访谈中断 agent loop）。
- [x] **会话删除 UI + 消息清理**：侧栏删除入口 + `deleteProjectSessionDeep`（project_sessions / messages / session 文件三级清理）；删除项目时也顺手清理其会话 messages（`deleteProjectSessions`）。
- [x] **会话归档**：`project_sessions.status` 启用，侧栏归档/恢复按钮 +「显示已归档」切换。
- [x] **纵向会话侧栏**：横向 chips 移除，改为内容区最左侧纵向列表（双击改名内联编辑、悬停操作、Tab 栏保留多窗口）。
- [ ] **多会话窗口增强**：当前是多标签 Tab（用户已确认选择），后续可加"标签拖出成分屏"。

---

## 3. 关键文件定位（新窗口快速导航）

| 关注点 | 文件 |
|---|---|
| 页面主体（workspace 创建/多标签/聊天/工具面板） | `src/pages/apps.tsx` |
| 文件级 CRUD + frontmatter | `src/services/project-workspace/*` |
| 会话索引 CRUD | `src/services/project-workspace/sessions.ts` |
| 聊天循环（systemPromptExtra / onUserInput） | `src/services/agent-loop.ts` |
| 项目 agent 场景 | `gateway.ts` / `system-prompts.json` / `api/types.ts` / `backend/handlers.ts` / `backend/middleware.ts` |
| 设计文档 | `docs/PROJECT_WORKSPACE_DESIGN.md` |

---

## 4. 提交建议（供参考）

```
# 1) 纯项目工作空间功能（本次 15 个文件）
git add src/db/types.ts src/db/index.ts src/services/project-workspace/ \
        src/stores/project-store.ts src/services/agent-loop.ts src/skills/chat-tools.ts \
        src/api/types.ts src/api/client.ts src/services/llm-gateway/gateway.ts \
        src/config/system-prompts.json src/backend/handlers.ts src/backend/middleware.ts \
        src/pages/apps.tsx src/docs/PROJECT_TREE.md docs/PROJECT_WORKSPACE_DESIGN.md
git commit -m "feat: 项目工作空间（workspace 类型、多标签会话、prompt/工具白名单、AI 访谈、projectAgent）"

# 2) 仓库里本次范围外的未提交改动（mcp 等）单独处理，勿混入
```

> 注意：`git status` 里还有 `src/backend/mcp.ts`、`src/mcp/`、`src/backend/middleware.ts`(部分)、`src/backend/vite-plugin.ts` 等可能与 MCP 相关的改动，属于**本次范围外**，提交时需区分开。

---

## 5. 接手时的注意事项

- 前端**不要跑 `tsc`**（项目规则明确：前端有类型错误，用 `npx vite build` 替代）。
- 所有 workspace 逻辑都通过 `source_type === 'workspace'` / `isFolderProject()` 守卫，改旧逻辑时要保持 generated/imported 行为不变。
- 聊天 toolFilter 是**运行时从 tools.json 实时读**（`loadWorkspaceContext`），不是从 `ActiveProject.tools` 读——改工具白名单后下次发消息即生效。
- `project_sessions.id` 就是 `messages.conversation_id`（generated/imported 项目仍用 projectId 作 conversation_id，保持旧数据兼容）。
