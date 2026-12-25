# task-config — 调度任务配置规格（TriggerConfig / TaskActionConfig）

> 权威源：`src/types/scheduler.ts`（判别联合定义）+ `src/types/watcher.ts`（MonitorTarget/ScreenRegion 等）。
> 写工具：`create_timer_task` / `create_screen_watcher`（`src/skills/scheduler-tools.ts`），落库 `scheduled_tasks` 表。
> **动手前先读本规格**——trigger/action 是判别联合，type 值拼错或字段缺失会被拒绝/静默走错分支。

## TaskConfig（持久化单元）

```jsonc
{
  "id": "uuid",                // 生成方负责（crypto.randomUUID()）
  "name": "每小时检查邮件",      // 必填，简短描述
  "enabled": true,
  "trigger": { /* TriggerConfig，见下 */ },
  "action":  { /* TaskActionConfig，见下 */ },
  "context": "可选，任务上下文",
  "createdAt": 0, "updatedAt": 0   // unix 秒
}
```

## TriggerConfig（判别联合，type 必须二选一）

### `{"type": "timer", ...}` 定时

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| intervalMs | number | ✅ | 执行间隔（毫秒）。60000=1分钟, 3600000=1小时 |
| cooldownMs | number | ✅ | 每次执行后的最小冷却（毫秒），可为 0 |

### `{"type": "screen_change", ...}` 屏幕监控

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| pollIntervalMs | number | ✅ | 轮询间隔（毫秒），默认 2000 |
| cooldownMs | number | ✅ | 触发冷却（毫秒），工具默认 5000 |
| debounceMs | number | ✅ | 去抖（毫秒），默认 300 |
| minConfidence | number | ✅ | 变化置信度阈值 0~1，默认 0.9 |
| monitorTarget | MonitorTarget | ✅ | `{"type":"fullscreen"}` 或 `{"type":"window", "appName"?, "windowTitle"?, "windowHwnd"?}` |
| region | ScreenRegion | ✅ | `{"x":0,"y":0,"width":1,"height":1}`；auto 模式由 OCR 定位覆盖 |
| diffStrategy | enum | ✅ | `fast_visual`（默认）/ `semantic_text` / `llm_vision` |
| regionMode | enum | ✅ | `manual` / `auto`（auto 配合 regionDescription） |
| regionDescription? | string | | 自然语言区域描述（auto 模式用） |
| preparationGoal? | string | | 监控启动前执行一次的准备目标 |
| actionGoal? | string | | 触发后注入 agent 的详细动作描述 |

## TaskActionConfig（判别联合，type 五选一）

### `{"type": "agent_execute", ...}` 起一个 Agent 会话（默认）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| goalTemplate | string | ✅ | 完整目标（每次执行是全新会话，写全上下文） |
| customTools? | string[] | | 工具白名单，省略=全部工具（简单任务建议指定） |
| toolMode? | string | | 'custom' 时配 customTools |
| requiresScreenshot? | boolean | | 默认 true；纯文本任务（如回消息）设 false |
| workflowTemplate? | object | | 系统自动录制/回放用，**创建时不要手填** |
| lastExecution? | object | | 上次执行记录，**创建时不要手填** |

### `{"type": "workflow", ...}` 回放已录制模板

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| steps | WorkflowStep[] | ✅ | 模板步骤（来自 list_recorded_workflows 的模板拷贝） |
| goalTemplate? | string | | 目标描述 |

### `{"type": "script", ...}` 沙箱脚本

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| language | enum | ✅ | `javascript` / `python` / `shell` |
| code | string | ✅ | 脚本源码 |
| timeoutMs? | number | | 超时，默认 60000 |

### `{"type": "notify", ...}` 浏览器通知

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| notifyTemplate | string | ✅ | 通知文本，支持 {variable} 占位 |

### `{"type": "custom", ...}` 自定义处理器

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| handler | string | ✅ | 处理器名（内部注册，一般不手写） |

## 合法示例

定时 + agent_execute：
```json
{
  "trigger": { "type": "timer", "intervalMs": 300000, "cooldownMs": 0 },
  "action": {
    "type": "agent_execute",
    "goalTemplate": "检查下载文件夹是否有超过 100MB 的新文件，有则通知我",
    "customTools": ["read_file", "glob_files"],
    "requiresScreenshot": false
  }
}
```

屏幕监控 + notify：
```json
{
  "trigger": {
    "type": "screen_change", "pollIntervalMs": 2000, "cooldownMs": 5000,
    "debounceMs": 300, "minConfidence": 0.9,
    "monitorTarget": { "type": "window", "appName": "Chrome" },
    "region": { "x": 0, "y": 0, "width": 1, "height": 1 },
    "diffStrategy": "fast_visual", "regionMode": "manual"
  },
  "action": { "type": "notify", "notifyTemplate": "页面发生了变化：{diff}" }
}
```

## 常见错误

- `trigger.type` 写成 `interval`/`timer_task` → 非法，必须 `timer` 或 `screen_change`。
- `action.type=agent_execute` 忘带 goalTemplate → 创建被拒（buildAction 返回 null）。
- `action.type=workflow` 的 workflow_from_task_id 误传调度任务 ID → 必须传 list_recorded_workflows 里的**模板** ID。
- 给 timer 配 monitorTarget/region → 无意义字段（timer 不读）。
