// Prompt construction for LLM analysis and refinement.

import type { RecordingSession } from '@/types/recording-session';
import type { DataFlow } from '@/types/unified-data';
import type { UnifiedAction } from '@/types/unified-action';
import type { AutomationTemplate } from '@/types/automation-template';
import type { SemanticEvent, ManualStep } from '@/types/semantic-event';
import { getScreenCoord } from './utils';
import { buildCoordinatePatternsSummary } from './coord-patterns';
import type { CoordinatePattern } from './types';
import { buildMergedTimeline } from './timeline';
import { getBuiltinExecutor } from '@/skills/builtin-executor';
import { useSettingsStore } from '@/stores/settings-store';

/**
 * 格式化事件 target 描述
 */
export function describeTarget(target?: UnifiedAction['target'], params?: Record<string, unknown>): string {
  if (!target) return '';
  if (target.semantic) return `[${target.semantic.role}] "${target.semantic.name}"`;
  if (target.path) return `path: ${target.path}`;
  if (params?.start_x !== undefined) {
    return `(${params.start_x},${params.start_y}) → (${params.end_x},${params.end_y})`;
  }
  if (target.coordinate) return `(${target.coordinate.x}, ${target.coordinate.y})`;
  return '';
}

/** 录制上下文，分析阶段产生，供微调阶段复用 */
export interface RecordingContext {
  /** 用户录制描述 */
  userDescription: string;
  /** 涉及的窗口列表（逗号分隔） */
  windowList: string;
  /** 格式化的事件序列摘要 */
  eventsSummary: string;
  /** 数据流摘要（可选） */
  dataFlowSummary?: string;
  /** 坐标规律摘要（可选） */
  coordPatternsSummary?: string;
  /** 用户录制前预选的工具名（微调阶段注入完整 schema） */
  preselectedTools?: string[];
}

/** 从 session.metadata 读取用户预选的工具名（容错：非法类型返回 undefined） */
function readPreselectedTools(session?: RecordingSession): string[] | undefined {
  const raw = session?.metadata?.preselectedTools;
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((n): n is string => typeof n === 'string' && n.length > 0);
}

/** 摘要噪声事件：鼠标按下/抬起、按键按下/抬起，不进操作序列 */
function isSummaryNoise(actionType: string): boolean {
  return actionType === 'mouse_down' || actionType === 'mouse_up'
    || actionType === 'key_up' || actionType === 'key_down';
}

/** 格式化单个事件为一行摘要（buildEventsSummary / buildTimelineSummary 共用） */
function formatEventLine(e: SemanticEvent, displayIndex: number, waitBeforeMs: number): string {
  const action = e.action.type;
  const element = e.element
    ? `[${e.element.identity.role}] "${e.element.identity.name}"`
    : '';
  const structure = e.element?.structure
    ? ` (in ${e.element.structure.container?.role})`
    : '';
  const window = e.context?.windowTitle ? ` @ "${e.context.windowTitle}"` : '';
  let coord = '';
  if (action === 'drag' && e.action.params?.start_x !== undefined) {
    const wr = e.context?.windowRect as Record<string, number> | undefined;
    const ch = (wr && wr.chromeHeight > 0) ? wr.chromeHeight : 0;
    coord = ` (${e.action.params.start_x},${(e.action.params.start_y as number) + ch})→(${e.action.params.end_x},${(e.action.params.end_y as number) + ch})`;
  } else {
    const sc = getScreenCoord(e);
    if (sc) coord = ` (${sc.x},${sc.y})`;
  }
  const key = e.action.params?.key ? ` key="${e.action.params.key}"` : '';
  const waitStr = waitBeforeMs > 100 ? ` [等待${Math.round(waitBeforeMs)}ms]` : '';

  return `${displayIndex}. ${action}${coord} ${element}${structure}${window}${key}${waitStr}`;
}

/**
 * 从录制事件构建格式化的步骤摘要（可复用，分析和微调阶段共用）
 */
export function buildEventsSummary(
  events: SemanticEvent[],
): string {
  const filteredEvents = events.filter(e => !isSummaryNoise(e.action.type));

  return filteredEvents.map((e, i) => {
    const waitBefore = i > 0 ? e.timestamp - filteredEvents[i - 1].timestamp : 0;
    return formatEventLine(e, i + 1, waitBefore);
  }).join('\n');
}

/** 格式化手动插入步骤为一行摘要（带 [手动] 标记） */
function formatManualStepLine(s: ManualStep, displayIndex: number): string {
  const desc = s.description ? ` — ${s.description}` : '';
  switch (s.stepType) {
    case 'tool_call':
      return `${displayIndex}. [手动] tool_call: ${s.toolName || '?'}${desc}`;
    case 'llm_call':
      return `${displayIndex}. [手动] llm_call: "${(s.llmPrompt || '').substring(0, 80)}"${desc}`;
    case 'if':
      return `${displayIndex}. [手动] if: ${s.condition || ''}${desc}`;
    case 'else':
      return `${displayIndex}. [手动] else${desc}`;
    case 'endif':
      return `${displayIndex}. [手动] endif${desc}`;
    case 'goto':
      return `${displayIndex}. [手动] goto → ${s.gotoStepId || ''}${desc}`;
  }
}

/**
 * 按合并时间线（buildMergedTimeline）构建「操作序列」摘要：
 * 录制事件与手动插入步骤排成一个编号连续的列表，[手动] 条目已落在最终位置。
 * LLM 按此顺序编排 steps 即可，无需自行推断插入点。
 */
export function buildTimelineSummary(session: RecordingSession): string {
  const timeline = buildMergedTimeline(session);
  const lines: string[] = [];
  let prevTs: number | undefined;
  let idx = 0;

  for (const entry of timeline) {
    if (entry.kind === 'manual') {
      idx++;
      lines.push(formatManualStepLine(entry.manual, idx));
      continue;
    }
    const e = entry.event;
    if (isSummaryNoise(e.action.type)) continue;
    const waitBefore = prevTs !== undefined ? e.timestamp - prevTs : 0;
    prevTs = e.timestamp;
    idx++;
    lines.push(formatEventLine(e, idx, waitBefore));
  }

  return lines.join('\n');
}

/** 录制工作流中常用的工具白名单 — 始终提供完整参数 schema */
const RECORDER_TOOL_WHITELIST = new Set([
  'desktop_screenshot',
  'desktop_focus_window',
  'desktop_ocr',
]);

/**
 * 构建"可用工具"提示段：白名单 + 用户预选 + 步骤引用 -> 全部给出完整参数 schema。
 * 未勾选的工具**不列出** -- LLM 只能用这里给出的工具，参数严格按 schema 填写。
 *
 * @param session        录制会话（取 manualSteps 里引用的工具名）
 * @param preselected    用户勾选的工具名（完整 schema）
 * @param referencedSteps 已有模板步骤（refine 阶段取其中 tool_call 引用的工具名）
 */
export function buildAvailableToolsSummary(
  session?: RecordingSession,
  preselected?: Iterable<string>,
  referencedSteps?: Array<{ action?: string; params?: Record<string, unknown> }>,
): string {
  try {
    const executor = getBuiltinExecutor();
    if (!executor || executor.allTools.length === 0) return '';

    // 完整 schema 名单：白名单 ∪ 手动步骤引用 ∪ 用户预选 ∪ 模板已引用
    const fullSchemaNames = new Set<string>(RECORDER_TOOL_WHITELIST);
    if (session?.manualSteps) {
      for (const s of session.manualSteps) {
        if (s.stepType === 'tool_call' && s.toolName) fullSchemaNames.add(s.toolName);
      }
    }
    if (preselected) for (const name of preselected) if (name) fullSchemaNames.add(name);
    if (referencedSteps) {
      for (const s of referencedSteps) {
        const name = s.params?.toolName;
        if (s.action === 'tool_call' && typeof name === 'string' && name) fullSchemaNames.add(name);
      }
    }

    // 过滤全局禁用的工具（设置页 disabledTools）
    const disabled = useSettingsStore.getState().disabledTools;

    const fullTools: Array<{ name: string; description: string; parameters: Record<string, unknown>; returns?: string }> = [];
    const seen = new Set<string>();

    for (const tool of executor.allTools) {
      if (seen.has(tool.name)) continue;
      seen.add(tool.name);
      if (disabled.has(tool.name) || executor.disabledTools.has(tool.name)) continue;
      if (fullSchemaNames.has(tool.name)) fullTools.push(tool);
    }

    if (fullTools.length === 0) return '';

    const parts: string[] = [];
    parts.push('### 可用工具（完整参数 schema）');
    parts.push('');
    parts.push('以下工具是本次**唯一可以使用**的工具（action="tool_call"，params.toolName=工具名，params.arguments=参数对象）。务必参照参数定义填写：');
    parts.push('');

    for (const tool of fullTools) {
      const paramsStr = JSON.stringify(tool.parameters, null, 2);
      const isWhitelisted = RECORDER_TOOL_WHITELIST.has(tool.name);
      const tag = isWhitelisted ? ' [内置]' : ' [已勾选]';
      parts.push(`**${tool.name}**${tag}: ${tool.description}`);
      if (paramsStr !== '{}' && paramsStr !== '{"type":"object","properties":{}}') {
        parts.push(`\`\`\`json\n${paramsStr}\n\`\`\``);
      } else {
        parts.push(`  参数: 无（空对象 {}）`);
      }
      if (tool.returns) {
        parts.push(`  返回值: ${tool.returns}`);
      }
      parts.push('');
    }

    return '\n' + parts.join('\n') + '\n';
  } catch {
    return '';
  }
}

/**
 * 构建组合 prompt（分析+生成一步到位）
 */
export function buildCombinedPrompt(
  session: RecordingSession,
  dataFlow: DataFlow | null,
  coordPatterns: Map<string, CoordinatePattern>,
  screenSize: { width: number; height: number },
): string {
  const windowSet = new Set<string>();
  for (const e of session.events) {
    const title = e.context?.windowTitle;
    if (title) windowSet.add(title);
  }
  const windowList = [...windowSet].join('、') || '未知';

  // 合并时间线摘要：录制事件 + 手动插入步骤排成一个完整有序列表（单一事实源）
  const timelineSummary = buildTimelineSummary(session);

  // 过滤后的有效事件数（供概况行使用）
  const filteredCount = session.events.filter(e => !isSummaryNoise(e.action.type)).length;
  const manualCount = session.manualSteps?.length ?? 0;

  const dataFlowSummary = dataFlow
    ? `
## 数据流

源: ${dataFlow.source.type} - ${dataFlow.source.fields.map(f => f.name).join(', ')}
目标: ${dataFlow.target.type} - ${dataFlow.target.fields.map(f => f.name).join(', ')}
映射: ${dataFlow.mapping.map(m => `${m.source} → ${m.target}`).join(', ')}
`
    : '';

  const coordPatternsSummary = buildCoordinatePatternsSummary(coordPatterns);

  const duration = session.endTime && session.startTime
    ? `${Math.round((session.endTime - session.startTime) / 1000)}秒`
    : '未知';

  return `## 操作录制分析与模板生成

### 录制概况
- 操作数量: ${filteredCount} 个录制${manualCount > 0 ? ` + ${manualCount} 个手动插入` : ''}
- 录制时长: ${duration}
- 涉及窗口: ${windowList}
- 屏幕分辨率: ${screenSize.width}x${screenSize.height}
- 用户描述: ${session.metadata.userDescription || '无'}

### 操作序列（含录制到的具体窗口名、元素名、坐标、按键；已按最终执行顺序排好，[手动] = 用户手动插入的步骤，生成 steps 时保持此顺序）

${timelineSummary}
${dataFlowSummary}
${coordPatternsSummary}
${buildAvailableToolsSummary(session, readPreselectedTools(session))}

### 任务要求

1. **分析模式**：根据录制内容判断操作类型：
    - 步骤无重复、每步各不相同 → 线性模式，pattern.type 设为 "linear"
    - 相同步骤序列重复出现 ≥2 次，或坐标差值规律一致 → 循环模式，pattern.type 设为 "loop"
    - 含复制粘贴、跨窗口搬运数据 → 附加 dataFlow

2. **可用动作类型（action 字段必须使用以下值之一）**：

   鼠标操作：
   - \`click\` — 单击，target.coordinate 指定坐标
   - \`double_click\` — 双击
   - \`right_click\` — 右键点击
   - \`long_press\` — 长按（按住 >500ms），target.coordinate 指定坐标
   - \`drag\` — 拖拽，params 必须含 start_x/start_y/end_x/end_y
   - \`scroll\` — 滚动，params.direction="up"|"down"，params.amount=滚动量

   键盘操作：
   - \`key\` — 按单个键，params.key="键名"
   - \`hotkey\` — 组合键，params.key="Ctrl+c" 格式
   - \`type\` — 输入文本，params.text="要输入的文本"

   剪贴板操作：
   - \`copy\` — 复制（Ctrl+C），自动读取剪贴板到 vars.clipboard
   - \`paste\` — 粘贴（Ctrl+V）

   流程控制：
   - \`wait\` — 等待，params.duration=毫秒
   - \`code\` — 执行 JS 代码（数据加工），params.code 为代码字符串
   - \`loop_start\` / \`loop_end\` — 循环包裹
   - \`if\` / \`else\` / \`endif\` — 条件分支（见下方说明）
   - \`goto\` — 跳转到指定步骤（params.stepId=目标步骤ID）
   - \`break\` / \`continue\` — 循环控制

   外部调用（调用已注册的 skill tool 或 LLM）：
   - \`tool_call\` — 调用 skill tool。params.toolName=工具名, params.arguments={参数对象}。**只可使用上方"可用工具（完整参数 schema）"里列出的工具**，arguments 必须严格按其参数定义填写，严禁猜测参数
   - \`llm_call\` — 调用 LLM 执行智能判断任务。params.prompt=提示词文本, params.systemPrompt=系统提示词(可选), params.model=模型名(可选), params.multimodal=是否启用多模态(布尔值), params.include_screenshots=引用前序截图步骤ID的数组。执行时可将截图传给 LLM 做视觉分析

   **重要**：事件摘要中的 action 类型已对齐上表，直接引用即可。

3. **窗口标题、元素名称、按键**等固定值直接硬编码到 steps 中，不要抽象成参数

4. **坐标参数化**（循环模式下适用）：
   - 坐标规律检测到等差变化时，用 \`{{base + loop_index * step}}\` 表达式代替逐个硬编码坐标
   - base 取录制到的第一个坐标值，step 取差值，固定轴直接用数字
   - 线性模式下直接用录制坐标，不需要参数化
5. **循环参数化（关键）**：
   - 循环次数必须作为参数 \`loop_count\`，不要硬编码。loop_start 的 over 设为 \`{{loop_count}}\`
   - 起始轮次必须作为参数 \`start_index\`，默认值为 0
   - **start_index 的作用是跳过前 N 轮**：loop_start 设置初始变量 \`loop_index = start_index\`
   - 坐标公式中只用 \`loop_index\`，不要把 start_index 加进公式（loop_index 已经包含了 start_index 的偏移）
   - 在 parameters 中定义这两个参数，让用户执行时可以修改
6. **如果没有坐标规律**，则直接使用录制到的具体坐标值
7. **窗口切换使用 \`tool_call\`**：切换窗口时用 \`tool_call\` + \`desktop_focus_window\`（传 \`windowTitle\`）。
    示例：\`{"action": "tool_call", "params": {"toolName": "desktop_focus_window", "arguments": {"windowTitle": "Visual Studio Code"}}}\`
8. **工具使用纪律（重要）**：
   - **只允许使用**上方"可用工具（完整参数 schema）"里列出的工具，且参数**必须严格按 schema 填写**。**严禁猜测参数名、枚举值或必填项**。
   - 若「用户描述」要求在某步骤之后/之前调用某个工具（如"第 3 步后调用 com_edit"），而该工具**在上述列表中**，照做并插入到指定位置（步骤序号按"操作序列"编号，1-based）。
   - 若用户点名的工具**不在上述列表中**，**不要猜参数、不要找替代工具、不要自行查它的用法**，直接把它写进输出 JSON 的 \`missing_tools\` 数组（如 \`"missing_tools": ["com_edit"]\`），并在相应位置留空不插入该步骤。我会转告用户去勾选。
9. **保留操作间隔**：每步的 waitBefore 是录制时的实际等待时间（ms），必须原样写入 steps 中的 waitBefore 字段，不要省略
10. **跳过无效目标**：如果某个步骤的 target role 为 "unknown" 且 name 为空，则跳过该步骤（如窗口切换的中间点击）
11. **动作分类与自由度（关键）**：生成步骤时区分两类动作——**业务动作从严，流程辅助从宽**。
    - **业务动作**（真正干活的操作）：\`click\`、\`double_click\`、\`right_click\`、\`long_press\`、\`drag\`、\`type\`、\`key\`、\`hotkey\`、\`copy\`、\`paste\`，以及实际做事的 \`tool_call\`、\`code\`。
      这类动作**只能来自录制事件序列或用户明确要求**，不得自行新增。
    - **流程辅助动作**（让流程跑得顺、不半路崩掉的操作）：\`wait\`、\`scroll\`、翻页（hotkey PageDown/PageUp）、\`tool_call\` + \`desktop_screenshot\` 截图、\`if\`/\`else\`/\`endif\`、\`goto\`、\`loop_start\`/\`loop_end\`。
      这类动作**可以自主添加**，用于保证流程可靠：等待页面加载、滚动到目标可见、翻页继续处理、循环遍历同类条目、边界保护、失败分支。
    - **凡是自主添加的流程辅助动作，必须写进输出的 \`added_steps\` 数组**（如 \`"added_steps": ["第 4 步后插入 wait 500ms 等待表格加载"]\`），我会转告用户。不报告视为违规。

12. **循环控制**：检测到循环模式时（相同步骤序列重复出现、坐标呈等差变化），**主动**使用 loop_start 和 loop_end 包裹循环体，配合第 5 条的循环参数化。这是本功能的核心价值，请大胆生成，无需用户额外说明。

13. **代码转换步骤（业务动作）**：\`code\` 步骤用于数据加工（去符号、格式转换、过滤、计算等），属业务动作。**只有当「用户描述」明确要求数据加工，或录制序列中确实存在"复制 → 加工 → 粘贴"这类数据加工痕迹**时才添加；添加后写进 \`added_steps\`。代码运行在沙箱中，可用变量：
    - \`vars\` — 读写上下文变量（vars.clipboard 获取剪贴板，vars.xxx = value 设置变量）
    - \`params\` — 当前步骤的参数
    - \`ok(msg, data)\` / \`fail(msg)\` — 返回结果
    - 代码中可用 fetch、JSON、Math、Date、RegExp 等标准 API
    - 示例：复制价格后去掉 ¥ 符号并转数字 → \`vars.price = parseFloat(vars.clipboard.replace('¥', ''))\`

14. **条件分支（流程辅助）**：if/else/endif/goto 用于流程可靠性，可自主添加，但要有依据，不要凭空捏造：
	    - 「用户描述」给出了条件（如"遇到X则跳过"、"如果A则B否则C"）
	    - 录制序列中确实存在同一步骤在不同情形下走向不同操作的痕迹
	    - 循环中的边界保护（如"数据为空则退出"、"超出屏幕则翻页"）
	    自主添加的分支写进 \`added_steps\`。

	    if/else/endif 用法：
	    - \`if\` 步骤使用 \`condition\` 字段（顶层字段，不在 params 中）。条件表达式支持：\`{{var}}\` 模板引用、\`==\` \`!=\` \`>\` \`<\` \`>=\` \`<=\` 比较、\`and\`/\`or\`/\`not\` 逻辑运算、\`includes\`/\`not_includes\` 字符串匹配
	    - 条件示例：\`"{{index}} >= 5"\`、\`"{{clipboard}} == ''"\`、\`"{{row_count}} > 10 and {{has_more}}"\`、\`"{{title}} includes '完成'"\`
	    - \`else\` 和 \`endif\` 不需要额外参数，仅作为流程标记
	    - if/else/endif 支持嵌套
	    - \`goto\` 用于无条件跳转，使用 \`params.stepId\` 指定目标步骤的 id

	    条件分支示例：
	    \`\`\`json
	    {
	      "action": "if",
	      "description": "判断是否还有更多数据",
	      "condition": "{{has_more}} == true",
	      "params": {}
	    },
	    {
	      "action": "scroll",
	      "description": "向下滚动加载更多",
	      "params": { "direction": "down", "amount": 500 }
	    },
	    {
	      "action": "else",
	      "description": "否则跳过加载",
	      "params": {}
	    },
	    {
	      "action": "wait",
	      "description": "等待数据稳定",
	      "params": { "duration": 1000 }
	    },
	    {
	      "action": "endif",
	      "description": "条件结束",
	      "params": {}
	    }
	    \`\`\`

15. **边界与翻页（流程辅助）**：当循环过程的坐标变化趋势会超出屏幕可见区域（屏幕高度 ${screenSize.height}px），或内容需要滚动才能继续处理时，**主动**插入滚动/翻页步骤，别让流程半路断掉。添加后写进 \`added_steps\`。
    - 翻页：\`{"action": "hotkey", "description": "向下翻页", "params": {"key": "PageDown"}}\`
    - 滚动：\`{"action": "scroll", "description": "向下滚动", "params": {"direction": "down", "amount": 500}}\`

16. **llm_call 智能判断（业务动作）**：\`llm_call\` 会改变流程走向，属业务动作。**当「用户描述」明确要求智能判断/识别/决策时添加**（如识别验证码、判断弹窗、总结内容）；若录制内容强烈暗示需要（如反复目视确认某个变化的文字），也可添加，但要写进 \`added_steps\` 说明理由。
    使用方式：先用 \`tool_call\` + \`desktop_screenshot\` 截图，再用 \`llm_call\` 分析截图。
    - params.multimodal 设为 true
    - **params.include_screenshots 必须填写截图步骤的 ID**。步骤 ID 格式为 \`"step_N"\`，其中 N 是该步骤在 steps 数组中的 0-based 索引位置（即第 1 个步骤的 id 是 step_0，第 2 个是 step_1，以此类推）。你必须根据截图步骤在 steps 数组中的实际位置来填写正确的 ID，不要使用占位文字。
    - 如果想引用当前步骤之前最近的一个 desktop_screenshot 步骤，先把它的索引找出来再填入。

### 输出格式

返回纯 JSON，不要添加任何说明文字。JSON 中所有字符串值必须正确转义：
- 字符串内部的双引号必须写成 \\" （例如："描述中包含\\"引号\\"的内容"）
- 字符串内部的反斜杠必须写成 \\\\
- 字符串内部不能出现未转义的双引号，否则 JSON 解析会失败

**两个可选字段（有需要时必须填）**：
- \`missing_tools\` — 字符串数组。用户点名了工具但它不在"可用工具"列表里时填写，如 \`"missing_tools": ["com_edit"]\`。**此时不要为它编造 tool_call 步骤**，也不要猜参数。
- \`added_steps\` — 字符串数组。**自主添加的流程辅助步骤**（wait/scroll/翻页/截图/循环/if 分支等，见第 11 条）必须逐条说明，如 \`"added_steps": ["第 4 步后插入 wait 500ms 等待表格加载", "循环末尾加 scroll 翻页以继续下一批"]\`。**不报告视为违规。**
- \`warnings\` — 字符串数组。需要提醒用户但不应产生步骤的情况（如"第 5 步坐标可能超出屏幕"），如 \`"warnings": ["循环坐标可能越界"]\`。

**示例 1：单次线性操作（无循环）**

录制：打开记事本，输入一行文字，保存。3 步，无重复。

\`\`\`json
{
  "pattern": {
    "type": "linear",
    "confidence": 0.95,
    "description": "打开记事本→输入文字→保存"
  },
  "parameters": [],
  "steps": [
    {
      "action": "hotkey",
      "description": "打开运行窗口",
      "waitBefore": 0,
      "params": { "key": "Win+r" }
    },
    {
      "action": "type",
      "description": "输入 notepad 并回车启动记事本",
      "waitBefore": 300,
      "params": { "text": "notepad\\n" }
    },
    {
      "action": "type",
      "description": "输入内容",
      "waitBefore": 500,
      "params": { "text": "测试文本" }
    },
    {
      "action": "hotkey",
      "description": "保存文件",
      "waitBefore": 200,
      "params": { "key": "Ctrl+s" }
    }
  ]
}
\`\`\`

**示例 2：循环操作（含坐标规律）**

录制：重复点击列表中的 5 行数据并复制。坐标 y 每次 +60。

\`\`\`json
{
  "pattern": {
    "type": "loop",
    "confidence": 0.95,
    "description": "循环点击列表中每行并复制",
    "loopVariable": "loop_index",
    "loopSource": "count",
    "count": "{{loop_count}}"
  },
  "parameters": [
    { "name": "loop_count", "type": "number", "label": "循环次数", "default": 5, "description": "总共执行多少轮" },
    { "name": "start_index", "type": "number", "label": "起始轮次", "default": 0, "description": "从第几轮开始（已执行过的轮数）" }
  ],
  "steps": [
    {
      "action": "loop_start",
      "description": "开始循环",
      "params": { "over": "{{loop_count}}", "variable": "loop_index", "startIndex": "{{start_index}}" }
    },
    {
      "action": "tool_call",
      "description": "切换到 Chrome 窗口",
      "params": { "toolName": "desktop_focus_window", "arguments": { "windowTitle": "Google Chrome" } }
    },
    {
      "action": "click",
      "description": "点击浏览器中的数据行",
      "target": {
        "coordinate": { "x": 320, "y": "{{270 + loop_index * 60}}" }
      },
      "window": "Google Chrome",
      "waitBefore": 350,
      "params": {}
    },
    {
      "action": "hotkey",
      "description": "复制",
      "params": { "key": "Ctrl+c" }
    },
    {
      "action": "scroll",
      "description": "超过一屏后向下滚动",
      "params": { "direction": "down", "amount": 500 }
    },
    {
      "action": "drag",
      "description": "拖动选择区域",
      "target": { "coordinate": { "x": 421, "y": 698 } },
      "window": "PixPin",
      "waitBefore": 500,
      "params": { "start_x": 9, "start_y": 613, "end_x": 421, "end_y": 698 }
    },
    {
      "action": "tool_call",
      "description": "截取当前屏幕",
      "params": { "toolName": "desktop_screenshot", "arguments": {} }
    },
    {
      "action": "llm_call",
      "description": "用 LLM 识别截图中的表格数据",
      "params": {
        "prompt": "识别图片中的表格数据，提取第一列的所有行文本内容，以 JSON 数组格式返回。每行的格式为 {\"text\": \"...\", \"row_index\": N}",
        "multimodal": true,
        "include_screenshots": ["step_6"]
      }
    },
    {
      "action": "code",
      "description": "转换数据格式",
      "params": {
        "code": "vars.value = vars.clipboard.replace(/[^\\d.]/g, '')"
      }
    },
    {
      "action": "loop_end",
      "description": "结束循环"
    }
  ]
}
\`\`\`

注意：循环模式下 coordinate 使用模板表达式（如 "{{150 + loop_index * 60}}"），线性模式下直接用具体坐标值。

注意：parameters 数组在循环模式下包含 loop_count 和 start_index；线性模式下 parameters 通常为空。

注意：code 步骤仅在需要数据加工时使用。code 是单行或多行合法 JS 代码字符串。
`;
}

/**
 * 构建录制上下文摘要文本（供 refine prompt 复用）
 */
export function buildRecordingContextText(ctx: RecordingContext): string {
  const parts: string[] = [];

  parts.push(`- 用户描述: ${ctx.userDescription || '无'}`);
  parts.push(`- 涉及窗口: ${ctx.windowList}`);

  if (ctx.dataFlowSummary) {
    parts.push(`\n### 数据流\n${ctx.dataFlowSummary}`);
  }
  if (ctx.coordPatternsSummary) {
    parts.push(`\n### 坐标规律\n${ctx.coordPatternsSummary}`);
  }

  parts.push(`\n### 录制事件序列\n${ctx.eventsSummary}`);

  return parts.join('\n');
}

/**
 * 构建 refine（模板微调）prompt
 * 输出为 chat/modify 两态信封：intent + reply + template?
 */
export function buildRefinePrompt(
  currentTemplate: AutomationTemplate,
  conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>,
  userMessage: string,
  screenSize: { width: number; height: number },
  recordingContext?: RecordingContext,
  preselectedTools?: Iterable<string>,
): string {
  const templateJson = JSON.stringify({
    name: currentTemplate.name,
    description: currentTemplate.description,
    parameters: currentTemplate.parameters,
    steps: currentTemplate.steps,
  }, null, 2);

  const historyStr = conversationHistory.length > 0
    ? conversationHistory.map(m => `**${m.role === 'user' ? '用户' : 'AI'}**: ${m.content}`).join('\n\n')
    : '（无历史对话）';

  const recordingSection = recordingContext
    ? `### 原始录制信息（模板由此生成，请参照修改）

${buildRecordingContextText(recordingContext)}

**重要**：以上是录制时采集的原始数据。当前模板是根据这些数据生成的。当用户要求调整模板时，请参照这些原始信息来理解每个步骤的来源，避免做出与录制事实不符的修改。

`
    : '';

  return `## 模板微调

### 当前模板

\`\`\`json
${templateJson}
\`\`\`

${recordingSection}${buildAvailableToolsSummary(undefined, preselectedTools ?? recordingContext?.preselectedTools, currentTemplate.steps)}### 对话历史

${historyStr}

### 用户最新要求

${userMessage}

### 屏幕分辨率
${screenSize.width}x${screenSize.height}

### 任务要求

这是围绕「模板微调」的多轮对话。用户的消息可能是**提问/讨论**，也可能是**修改模板的指令**。
先判断意图，再决定输出内容：

1. **意图判断（关键，决定 intent 字段）**：
    - **chat（提问/讨论）**：用户在询问细节、原因、概念，或征求意见、确认理解
      （如"第3步为什么用坐标？"、"这个工具是干嘛的？"、"你觉得哪里有问题？"）。
      → \`intent="chat"\`，在 \`reply\` 中用 markdown 回答/讨论。
      **不输出 template，绝不修改模板。**
    - **modify（修改/重新生成）**：用户明确要求修改、增删步骤、调整参数或重新生成
      （如"把第3步改成语义定位"、"加一个循环次数参数"、"那重新生成一份"）。
      → \`intent="modify"\`，输出完整 \`template\`，并在 \`reply\` 中简要总结改了什么（解释、建议也写在 reply 里）。
    - **模糊或拿不准 → 一律按 chat**，在 reply 中追问用户想改什么。**宁可不改，不可错改。**
    - 结合对话历史：前面讨论中达成的共识，当用户说"那就改吧/重新生成"时要落实到 template 中。

以下是生成 template 时的规则（仅 intent=modify 适用）：

2. **输出完整模板**：template 是修改后的完整模板，不要只返回差异
3. **保持结构一致**：template 结构与「当前模板」相同（name, description, parameters, steps）
4. **坐标参数化**：如涉及坐标调整，优先使用语义定位（role+name），其次用坐标模板表达式 \`{{base + loop_index * step}}\`
5. **可用 action 类型**：click, double_click, right_click, long_press, drag, scroll, key, hotkey, type, copy, paste, wait, code, loop_start, loop_end, if, else, endif, goto, break, continue, tool_call, llm_call
6. **循环参数**：loop_start 的 over 字段用 \`{{loop_count}}\`，variable 设为 \`loop_index\`
7. **tool_call**：params.toolName 为工具名，params.arguments 为参数对象。参数严格按"可用工具"里的 schema 填写，严禁猜测
8. **用户点名的工具调用**：若用户说"第 N 步后调用某工具"、"在某步之前加上..."，这是明确要求（不属于"编造操作"），照做并插入到指定位置（步骤序号按当前模板 steps 数组顺序，1-based）。
   **但仅限该工具已在"可用工具（完整参数 schema）"中列出**：参数必须严格按 schema 填写，**严禁猜测参数名或枚举值**。若用户点名的工具不在列表中，不要猜、不要找替代，写进输出的 \`missing_tools\` 数组即可，我会转告用户去勾选
9. **llm_call**：调用 LLM 做智能判断，params.prompt 为提示词，params.multimodal 开启多模态，params.include_screenshots 引用截图步骤 id 数组
10. **waitBefore**：保留步骤间的等待时间（ms）
11. **动作分类与自由度（关键）**：**业务动作从严，流程辅助从宽**。
    - **业务动作**（click、double_click、right_click、long_press、drag、type、key、hotkey、copy、paste，以及实际做事的 tool_call、code、llm_call）：只能来自录制事件序列或用户明确要求，**不得自行新增**。
    - **流程辅助动作**（wait、scroll、翻页、截图、if/else/endif、goto、loop_start/loop_end）：**可以自主添加**，用于保证流程可靠（等待加载、滚动到可见、翻页继续、循环遍历、边界保护）。
    - **凡是自主添加的流程辅助动作，必须写进输出的 \`added_steps\` 数组**，我会转告用户。

### 输出格式

返回纯 JSON，不要添加任何说明文字。JSON 中所有字符串值必须正确转义：
- 字符串内部的双引号必须写成 \\" （例如："描述中包含\\"引号\\"的内容"）
- 字符串内部的反斜杠必须写成 \\\\
- 字符串内部不能出现未转义的双引号，否则 JSON 解析会失败

顶层结构：

\`\`\`json
{
  "intent": "chat | modify",
  "reply": "给用户的回答/说明（markdown，可含解释、建议、追问）",
  "template": { },
  "missing_tools": [],
  "added_steps": [],
  "warnings": []
}
\`\`\`

**示例 1：intent=chat（只回答问题，不改模板）**

用户问："第3步为什么用坐标？"

\`\`\`json
{
  "intent": "chat",
  "reply": "第 3 步用坐标是因为该元素没有稳定的语义标识（role 是 unknown、name 为空），只能按录制到的位置点击。如果担心分辨率变化导致偏移，我可以改成按语义定位或加个查找步骤——需要的话告诉我。"
}
\`\`\`

**示例 2：intent=modify（输出完整模板 + 简述改动）**

用户说："把第3步改成语义定位"

\`\`\`json
{
  "intent": "modify",
  "reply": "已将第 3 步改为语义定位（按钮 \"提交\"），其余步骤保持不变。",
  "template": {
    "name": "模板名称",
    "description": "模板描述",
    "parameters": [
      { "name": "param_name", "type": "number", "label": "参数标签", "default": 0, "description": "参数说明", "required": true }
    ],
    "steps": [
      {
        "action": "click",
        "description": "步骤描述",
        "target": { "coordinate": { "x": 320, "y": "{{270 + loop_index * 60}}" } },
        "waitBefore": 350,
        "params": {}
      }
    ]
  }
}
\`\`\`

**三个可选字段（有需要时必须填）**：
- \`missing_tools\` — 用户点名了工具但它不在"可用工具"列表里时填写，如 \`"missing_tools": ["com_edit"]\`。**不要为它编造 tool_call 步骤，不要猜参数。**
- \`added_steps\` — **自主添加的流程辅助步骤**必须逐条说明，如 \`"added_steps": ["第 4 步后插入 wait 500ms 等待表格加载"]\`。**不报告视为违规。**（仅 modify 时有意义）
- \`warnings\` — 需要提醒用户但不应产生步骤的情况，如 \`"warnings": ["第 5 步坐标可能超出屏幕"]\`。

注意：intent=chat 时**只输出 intent 和 reply**，不要输出 template。
注意：循环模式下 coordinate 使用模板表达式（如 "{{150 + loop_index * 60}}"），线性模式下直接用具体坐标值。
注意：parameters 数组在循环模式下包含 loop_count 和 start_index；线性模式下 parameters 通常为空。`;
}
