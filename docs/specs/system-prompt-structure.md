# system-prompt-structure — 系统提示结构地图（30 场景）

> 权威源：`src/config/system-prompts.json`（全部提示词正文，AGENTS.md 硬规则：静态提示只放这里）。
> 拼装点：`src/services/llm-gateway/gateway.ts` `buildSystemPrompt`、`src/api/client.ts` `injectSystemPrompt`（ENDPOINT_PROMPT_KEY）。
> 危险操作：`system_prompt_override`（SELF_CONTROL_PLAN STEP 6）**只许改「可改段」**，协议段缺失会被结构校验拒绝。

## 1. 30 个场景 key 清单

> 数字必须等于 `Object.keys(require('src/config/system-prompts.json')).length`。新增 key 时两处一起改，别只改一处。

| key | 用途 | 占位符 |
|---|---|---|
| intentClassifier | 意图分类 | — |
| desktopAutomation | 桌面自动化主提示 | {goal}（可选替换） |
| webAutomation | 网页自动化主提示 | {goal}（可选替换） |
| phoneAutomation | 手机自动化主提示 | {goal} |
| chat | 主聊天 | — |
| toolProbe | 工具选择器（返回 JSON 工具名数组） | — |
| taskDecomposer | 任务分解 | — |
| taskVerifier | 任务校验 | — |
| docAgent | 文档 Agent | — |
| codeAgent | 代码 Agent | — |
| regionDiscovery | 屏幕区域发现 | — |
| regionFromOcr | OCR 区域定位 | — |
| skillGenerator | 技能生成 | — |
| skillGeneratorAgent | 技能生成 Agent | — |
| watcherResponse | 屏幕监控触发响应 | {goal} |
| recorderAnalysis | 录制分析 | — |
| chatbotReply | 闲聊回复 | — |
| adminAgent | 工具管理 Agent | {tools_list} |
| complexityJudge | 复杂度判断 | {user_request} {existing_tools} |
| codeGeneration | 代码生成 | {task} {language} {context_section} {constraints_section} |
| codeIteration | 代码迭代（当前为空串） | — |
| agentOrchestrator | 多 Agent 编排 | {project_name} {requirement} |
| agentArchitect | 多 Agent 架构 | {module_name} {module_path} {depth} {parent_contract} {requirement} |
| agentDeveloper | 多 Agent 开发 | {module_name} {module_path} {contract_json} {environment_info} {existing_files} |
| agentReviewer | 多 Agent 评审 | {module_name} {contract_json} {code_files} |
| agentIntegrator | 多 Agent 集成 | {project_name} {modules_summary} |
| freeAgent | 自由 Agent（渐进披露） | {menu} |
| projectAgent | 项目 Agent 场景主提示 | — |
| projectDefaultPrompt | 新建项目 project.md 初始正文 | {name} {goal}（`{{#goal}}…{{/goal}}` 行可选） |
| contextCompaction | 上下文折叠摘要员 | — |

## 2. 拼装顺序（谁在什么时候拼什么）

```
api/client.ts injectSystemPrompt(endpoint, messages, goal, systemExtra):
  1. base = systemPrompts[ENDPOINT_PROMPT_KEY[endpoint]]   ← 用户可改段（override 替换点）
  2. goal 替换 {goal}
  3. {menu} → ToolDisclosure.buildMenuText()               ← 协议段（禁改/禁删占位符）
  4. chat/freeAgent 追加长期记忆段                          ← 系统注入
  5. 追加 systemExtra（知识技能上下文）                      ← 系统注入

gateway.ts buildSystemPrompt(scenario, goal, extra, requiredTool):
  switch scenario 选 base（同上来源）
  requiredTool=true 时追加「You MUST respond ONLY with function calls…」 ← 协议段
```

## 3. 协议段（禁改）vs 可改段

**协议段（override 不得删除或改写，结构校验强制保留）**：

1. `{menu}` 占位符所在的工具披露段（freeAgent）——删了 LLM 不知道有什么工具。
2. 「只输出 function call」类工具调用协议句（requiredTool 后缀、各提示词内"用 XX 工具完成…"的调用规约）。
3. 输出格式约定：toolProbe 的"返回 JSON 数组"、codeGeneration 的占位符结构、multi-agent 的 contract JSON 约定。
4. 占位符本身（{goal}/{menu}/{tools_list}/{task}/{contract_json}/…）——占位符缺失 → 拼装后出现字面花括号或空段。

**可改段（override 允许重写正文）**：

- 角色定位、语气风格、领域规则、优先级偏好、示例。
- 判据：改了它不会破坏「LLM 怎么调工具 / 输出什么结构」，只影响「怎么说、说什么」。

## 4. override 结构校验规则（STEP 6 实现依据）

写入 `system_prompt_override({scenario, text})` 时必须满足，否则拒绝：

1. scenario 是上表 30 key 之一。
2. 若原提示含 `{menu}` / `{tools_list}` / `{task}` / `{contract_json}` 等占位符，override 正文必须保留同名占位符。
3. 若原提示含工具调用协议句（`function call` / "调用工具" 规约），override 须保留同类语义段（校验关键词命中）。
4. 每次写入把旧值记进 app_audit（天然版本历史）；`system_prompt_reset` 删行回厂。

## 5. 修改纪律

- 改静态提示 → 只改 `src/config/system-prompts.json`，禁止硬编码进 TS。
- 新增场景 key → 本表同步 + ENDPOINT_PROMPT_KEY/ModelScenario 若涉及端点路由同步登记。
- 功能包 promptOverrides（feature-bundle.md）只写可改段；协议段由拼装层强制注入，不随包下发。
