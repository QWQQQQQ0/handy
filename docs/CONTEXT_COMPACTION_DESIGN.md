# 上下文折叠与归档设计（Context Compaction Design）

> 状态：已定稿，待实施
> 目标：解决办公/自动化任务中「读取大量文件后，工具返回内容被持久化并在新对话中重复回发」导致的 token 膨胀问题。

---

## 1. 问题背景

Handy 在办公/自动化任务中会通过工具读取大量文件（`read_file` / `com_read` / `web_fetch` / `desktop_screenshot` 等）。当前实现的问题链：

1. 工具返回的**全文**被当作普通 `role:'tool'` 消息写入 `messages` 表（`agent_internal=0`）。
2. 下一轮 / 新对话构建 LLM 历史时，这些全文被原样重发：

| 路径 | 位置 | 行为 |
|---|---|---|
| Tool Loop | `tool-loop-handler.ts:662` | `historyMsgs` 过滤 `!_agentInternal` 后全量重发 |
| FreeAgent | `free-agent-handler.ts:55` | `chatMessages` 全量注入 `historyBeforeCurrent` |
| request_agent 子 Agent | `tool-loop-handler.ts:422` | `agentMessages` 全量传给子 Agent |

3. 唯一的「窗口」是 `send-message.ts:12` 的 `MAX_MESSAGES=200`（**按条数**，非 token），以及 `gateway.ts:278` 的 `checkLength`（**超限直接报错**，而非压缩）。

**核心矛盾**：事实源（工具返回）既要在当前任务中被引用，又不能在任务结束后永久占据后续对话的上下文。

---

## 2. 设计原则

1. **折叠在 `LLMMessage` 层做，Provider 无关**。折叠发生在适配器转换之前，各适配器只看到折叠后的合法消息，零感知。
2. **按 token 长度触发，不按工具类型**。工具类型是代理指标，长度/ token 才是真相。
3. **廉价层优先**：去重 → 指针化 → 摘要，逐级升级，只在必要时才花 LLM 成本。
4. **折叠 = 指针 + 摘要，不删事实**。原文进归档区，上下文里留可回查的引用。
5. **当前任务工作集保护**。活跃的事实字段绝不折叠。
6. **可逆**。归档保留原始句柄，摘要带版本，可回退。

---

## 3. 跨适配器硬约束（关键）

三个适配器的工具结果配对键**不同**，折叠时**同时保留 `toolCallId` 和 `toolCallName`**：

| 适配器 | 配对键 | 来源字段 |
|---|---|---|
| OpenAI（`openai.ts:32`） | `tool_call_id` | `toolCallId` |
| Anthropic（`anthropic.ts:218`） | `tool_use_id` | `toolCallId` |
| **Gemini（`google.ts:194/261`）** | **`functionResponse.name`** | **`toolCallName`** |

**折叠规则**：只替换 `content`，保留 `role:'tool'` + `toolCallId` + `toolCallName`。

**成对原子性**：assistant 的 `tool_use`（`toolCalls`）与其 `tool_result` 要么都保留、要么都归档，**不能切开**。切开会导致 Anthropic `tool_use_id not found` 400（见 `PROJECT_TREE.md:850`）。

---

## 4. 数据模型

新增 `tool_archive` 表（复用 `getDB()` SQLite）：

```sql
CREATE TABLE tool_archive (
  ref_id       TEXT PRIMARY KEY,   -- 'ref_' + 短哈希
  tool_name    TEXT NOT NULL,
  args_hash    TEXT NOT NULL,      -- 归一化参数哈希，用于去重
  args_json    TEXT NOT NULL,
  content      TEXT NOT NULL,      -- 全文
  content_head TEXT NOT NULL,      -- 前 200 字（阶段1 启发式 stub 用）
  char_len     INTEGER NOT NULL,
  line_count   INTEGER NOT NULL,
  has_error    INTEGER NOT NULL DEFAULT 0,
  summary      TEXT,               -- LLM 摘要（阶段2 批量离线生成，可空）
  version      INTEGER NOT NULL DEFAULT 1,
  hit_count    INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  scope        TEXT NOT NULL       -- 'conversation:<id>' | 'task:<id>' | 'global'
);
CREATE INDEX idx_tool_archive_lookup ON tool_archive(scope, args_hash);
```

**ref 生成**：`ref_id = 'ref_' + hash(tool_name + '|' + args_hash)`，内容寻址，同一工具+同一参数天然映射到同一 ref，去重零成本。

**折叠指针格式**（写入原 tool 消息 `content`，替换全文）：

```
[已归档 → ref_a1b2c3] read_file(D:/report.xlsx)
48213 字符 · 3 sheet · 无报错
开头: "Sheet1 销售明细表，列：日期/产品/数量/金额…"
```

指针必须带 stub 摘要，让模型决定是否 `get_archive` 回查；裸指针会把省下的 token 变成回查往返。

---

## 5. 工作集保护（不折叠白名单）

以下内容在当前任务生命周期内**原样保留，绝不折叠**：

- 当前目标 / 子目标
- 活跃槽位（正在填充的参数、未决事项）
- 用户硬约束、否定条件（"不要 X"、"必须 Y"）
- 最近 N 条工具返回（尚未被后续动作消费的）
- 用户更正（user correction）
- 决策理由（decision rationale）

**硬信息抽取式保留**：以下事实字段折叠时**不交给模型改写**，原样存留——

- 数字（ID、金额、数量、分页游标）
- 时间（日期、时间戳）
- 否定（"失败"、"未找到"、"无权限"）
- 主体（文件名、路径、元素名）
- 错误码 / 状态码

---

## 6. 折叠阶梯（L0 → L3，廉价优先）

核心函数（新增 `src/services/context-compactor.ts`）：

```ts
compactContext(messages: LLMMessage[], budgetTokens: number, policy: CompactPolicy): LLMMessage[]
```

- **L0 估算**：修正后的 `estimateTokens`（见 §9 修复）。未超预算直接返回。
- **L1 去重**（零 LLM 成本）：扫描 `assistant.toolCalls`，`(name, args_hash)` 命中 `tool_archive` 的，tool 结果替换为 `"已调用过 X，结果见 ref_xxx（+stub）"`。收编现有 `tool-loop-handler.ts:805` 的连续重复检测。
- **L2 指针化**（零 LLM 成本）：对**已完成、不活跃**的 tool 结果，全文写 `tool_archive`、替换为指针 + stub（`content_head` + 统计，见 §7 阶段1）。
- **L3 摘要**（需 LLM）：将已完成的子任务/旧轮次合并成 `role:'user'` 摘要消息。仅在**事件触发**或**结束归档**时执行，不做实时滚动摘要。

---

## 7. 两层摘要（定稿）

摘要有两个消费者，需求不同，因此分两阶段：

**消费者 A：任务中的模型** —— 只需判断「这条折叠结果值不值得回查」，用廉价 stub 即可。
**消费者 B：跨任务 / 新对话的模型** —— 对内容零记忆，需要真正的语义摘要，用 LLM 生成。

### 阶段 1：实时折叠 stub（零 LLM，确定性）

折叠时由代码从原文机械提取，写入 `content_head`/`char_len`/`line_count`/`has_error`：

```
[已归档 → ref_a1b2c3] read_file(D:/report.xlsx)
48213 字符 · 3 sheet · 无报错
开头: "Sheet1 销售明细表，列：日期/产品/数量/金额…"
```

- 字符数、行数、`error|failed|traceback|denied` 关键词检测、`substring(0, 200)`。

### 阶段 2：批量离线 LLM 摘要（任务结束）

`finalize`/`*_done` 触发时 **fire-and-forget** 起后台任务（不阻塞返回）：

- **批量**：N 条归档 → 1 次 LLM 调用，prompt 一次给完。
- **离线**：不在任务热循环内，不污染任务上下文。
- **选择性**：只摘要 `char_len` 大或 `hit_count > 0` 的条目，冷条目 stub 即够。
- **可回退**：`summary` 带 `version`，发现退化可回退到 stub 或上一版。

---

## 8. 三层折叠策略（定稿）

| 层 | 时机 | 动作 | 触发 |
|---|---|---|---|
| **实时无损归档** | 任务进行中 | 去重 + 已完成工具链的指针化（成对、可回查、硬字段原样留） | 每轮，但**只动已完成链，绝不碰活跃工作集** |
| **事件驱动折叠** | 子任务完成 / 工具链闭环 / 预算逼近硬上限 | 把**已完成且不活跃**的子链折成「摘要 + 指针 + 关键字段」 | 三个事件之一 |
| **结束归档（主战场）** | `finalize`/`*_done` | 激进：中间过程全文归档，转录只留结论 + ref；批量离线 LLM 升级摘要 | 任务收尾，fire-and-forget |

**关键澄清**：

- 「无损」指**全文在 archive 里可回查**，而非「内容仍在上下文」。
- **实时层不折叠活跃工作集**，只对已完成、已闭环、不活跃的子链做指针化。
- **事件驱动**而非「每轮评估」：每轮判断「是否要折」本身有成本，且易折早。
- **预算逼近硬上限是唯一的「准实时」场景**：此时做**降级归档**，只折已完成子链，活跃集仍不碰。

---

## 9. 必须修复的两个 bug

1. **`estimateTokens` 低估**（`gateway.ts:264`）：每条消息 `>8000` 字符就按 8000 算，5 万字文件被当成 8000 字。不修，token 闸门失真，该折时没折。
2. **`toolCallName` 全项目未写入**（`src/types/message.ts:47` 定义，`google.ts`/`openai.ts` 读取，但无写入处）：Gemini 的 `functionResponse.name` 一直是空串，工具调用半残；折叠后必炸。需在 `runner.ts`/`tool-loop-handler.ts`/`free-agent-handler.ts` 构建 tool 消息处补齐 `toolCallName`。

---

## 10. 回查工具 `get_archive`

放入 **`chat-tools`** skill，所有 Agent 通用：

```
get_archive(ref_id) → 返回 content（截断到 12000 字符，超了提示可指定 offset）
```

进阶（Phase 4）：让 `read_file`/`web_fetch` 等读取工具**先查 archive**，命中就返回「已归档 ref_xxx」，省去重复读取耗时。

---

## 11. 接入点（文件级）

| 文件 | 改动 |
|---|---|
| `src/services/context-compactor.ts`（新增） | `compactContext()` + `archiveToolResult()` + ref 生成 + stub 启发式 |
| `src/db/index.ts` + `src/db/types.ts` | `tool_archive` 表 DDL + row 类型 |
| `src/services/task-agent/runner.ts` | 事件驱动折叠接入；补 `toolCallName`（第 380/414/433 行） |
| `src/stores/chat/tool-loop-handler.ts` | `historyMsgs`（662 行）套 `compactContext`；tool 结果落库改折；补 `toolCallName` |
| `src/stores/chat/free-agent-handler.ts` | `chatMessages`（55 行）只注入近 N 轮 + 折叠旧 tool 结果；补 `toolCallName` |
| `src/stores/chat/send-message.ts` | `MAX_MESSAGES` 条数 → token 预算闸门 |
| `src/services/llm-gateway/gateway.ts` | 修 `estimateTokens`；`checkLength` 从报错改为「提示触发压缩」 |
| `src/skills/chat-tools.ts` | 新增 `get_archive` 回查工具 |

---

## 12. 指标护栏

折叠后监控以下指标，任一恶化即回退（退回归档策略，而非继续压）：

- **重复工具调用率**（上升 = 指针化丢失了关键上下文，模型被迫重调）
- **用户纠正率**（上升 = 折叠丢了用户约束/否定条件）
- **任务完成率**（下降 = 折叠破坏了因果链）
- **平均轮次**（上升 = 摘要不够，模型来回查往返）

---

## 13. 分阶段实施

1. **Phase 1（地基，无行为变化）**：修 `estimateTokens` + 补 `toolCallName` + 建 `tool_archive` 表。
2. **Phase 2（结束层，收益最大最安全）**：任务结束归档（中间 tool 输出折成指针 + stub 落库）+ `get_archive` 回查工具。直接解决「新对话残留读取结果」主诉。
3. **Phase 3（实时层）**：实时无损归档（去重 + 已完成链指针化）+ 事件驱动折叠 + token 预算闸门替换 `MAX_MESSAGES`。
4. **Phase 4（可选）**：L3 滚动摘要 + 读取工具 archive 优先命中。

---

## 14. 已定决策记录

- `get_archive` 回查工具 → `chat-tools`（所有 Agent 通用）。
- 摘要生成 → 两阶段：实时用启发式 stub（零 LLM），任务结束批量离线 LLM 升级。
- 实时折叠 → 不做「当前任务工作集」的实时折叠，只做无损归档；折叠按事件触发。
