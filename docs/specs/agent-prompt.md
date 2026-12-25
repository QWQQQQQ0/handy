# agent-prompt — 自定义 Agent 编写规范

> 权威源：`src/stores/agent-store.ts`（UserAgentConfig CRUD）、`src/types/agent.ts`（RESERVED_AGENT_NAMES）、
> `src/pages/skills/dialogs.tsx` AgentEditorDialog（编辑 UI）、`src/services/custom-agent/custom-gateway.ts`（执行注入）。

## UserAgentConfig 结构

```jsonc
{
  "id": "uuid",                  // 新建时 crypto.randomUUID()
  "name": "数据分析师",           // 必填；唯一；不能用保留名（见下）
  "description": "简短用途描述",
  "systemPrompt": "……",          // 项目/角色级提示词正文（见「写法」）
  "toolNames": ["read_file", "knowledge_search"],  // 工具白名单（见「合法值」）
  "enabled": true
}
```

- 保留名（`RESERVED_AGENT_NAMES`）：`computeruse` / `web` / `document` / `code` / `free` —— 与内置 @agent 冲突，创建时被拒。
- 落库 `agents` 表（`src/db/index.ts` DDL）；CRUD 在 agent-store（UI 调用面）。

## tool_names 合法值

- 只能填**当前 executor 注册的工具名**。获取方式：
  1. 调用 `list_skills`（system-config）看各技能 toolsCount；
  2. 技能页每个技能的工具卡（准确工具名）；
  3. 工具选择面板（chat 工具菜单）。
- 常用安全组合：`["think","request_user_input","finalize"]` + 该角色必需的业务工具（如 `["read_file","glob_files","knowledge_search"]`）。
- **不要全量塞工具**：工具越多 token 越贵、误调越多。宁少勿多，缺了可以后续 update 补。
- 工具名拼错**不会报错**，只会静默不可用——填完后用 `agent_list` 或技能页核对。

## systemPrompt 写法

结构建议（三段式）：

```
# 角色
你是……（一句话定位 + 服务对象）

# 目标与产出
- 你负责……（2~5 条可验收的产出）
- 交付格式：……

# 约束
- 只使用给定工具；不确定时先用 request_user_input 问用户
- 完成后必须调用 finalize 总结
```

要点：

1. **把上下文写全**：自定义 Agent 每次被 @ 起动近似全新会话，不要依赖"它记得"。
2. **工具协议段勿删**：systemPrompt 是用户可改段；但"何时调用哪个工具"的指令要写清楚——工具 schema 本身由系统注入，不用在 prompt 里复述参数。
3. **可引用记忆/知识**：需要历史上下文就明确指示使用 `recall_memory` / `knowledge_search`，不要在 prompt 里硬编码历史事实。
4. 中文用户优先写中文提示词（模型对中文指令遵从良好，且便于人工维护）。

## 执行链路（改行为去哪看）

```
@名字 提及 → tool-loop-handler（agentName 路由）
  → useAgentStore.getEnabledAgents() 匹配 name
  → toolFilter = toolNames 白名单
  → custom-gateway.ts 注入 systemPrompt（CustomAgentGateway）
  → 正常工具循环
```

- 只有 `enabled=true` 的 Agent 会被 @ 到。
- 与项目会话（project-workspace）正交：项目工具白名单是 `tools.json`，Agent 白名单是 `tool_names`，互不覆盖。

## 验收

- `agent_create` 后 @ 列表出现该 Agent；对话中它只用白名单内的工具；`agent_delete` 后消失（对应 UI 增删改同样生效）。
