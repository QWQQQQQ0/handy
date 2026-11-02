// Local (non-LLM) template generation and pattern detection.

import type { RecordingSession, DetectedPattern } from '@/types/recording-session';
import type { AutomationTemplate, TemplateStep, TemplateParameter } from '@/types/automation-template';
import type { DataFlow } from '@/types/unified-data';
import type { SemanticEvent, ManualStep } from '@/types/semantic-event';
import { buildMergedTimeline } from './timeline';

// ── Pattern detection ──

/** 噪声事件：鼠标移动轨迹 / 按键抬起等，不可回放也不代表业务动作，生成模板时剔除 */
const NOISE_ACTIONS = new Set<string>(['hover', 'mouse_move', 'key_up', 'key_down']);

export function detectPatternLocally(
  session: RecordingSession,
  dataFlow: DataFlow | null,
): DetectedPattern {
  const events = session.events.filter(e => !NOISE_ACTIONS.has(e.action.type));

  const loopPattern = detectLoopPattern(events);
  if (loopPattern) return loopPattern;

  if (dataFlow) {
    return {
      type: 'loop',
      confidence: 0.7,
      description: `从 ${dataFlow.source.type} 复制数据到 ${dataFlow.target.type}`,
      dataFlow,
    };
  }

  return {
    type: 'linear',
    confidence: 0.9,
    description: `执行 ${events.length} 个操作`,
  };
}

function detectLoopPattern(events: SemanticEvent[]): DetectedPattern | null {
  if (events.length < 4) return null;

  const significant = events.filter(e => {
    if (NOISE_ACTIONS.has(e.action.type)) return false;
    return true;
  });

  if (significant.length < 4) return null;

  const crossAppPattern = detectCrossAppLoop(significant);
  if (crossAppPattern) return crossAppPattern;

  const sequenceLength = findRepeatingSequence(significant);
  if (sequenceLength === 0) return null;

  const loopCount = Math.floor(significant.length / sequenceLength);
  const loopBody = significant.slice(0, sequenceLength);
  const loopVariable = identifyLoopVariable(loopBody);

  return {
    type: 'loop',
    confidence: 0.8,
    description: `循环 ${loopCount} 次，每次执行 ${sequenceLength} 个操作`,
    loopVariable: loopVariable || 'item',
    loopBody,
  };
}

/** 检测跨应用循环模式：在不同窗口间来回切换的重复操作 */
function detectCrossAppLoop(events: SemanticEvent[]): DetectedPattern | null {
  const windowCounts = new Map<string, number>();
  for (const e of events) {
    const title = e.context?.windowTitle || '';
    if (title) windowCounts.set(title, (windowCounts.get(title) || 0) + 1);
  }

  if (windowCounts.size < 2) return null;

  const windowSeq = events.map(e => e.context?.windowTitle || '').filter(Boolean);
  const patternLen = findWindowSwitchPattern(windowSeq);
  if (patternLen === 0) return null;

  const loopCount = Math.floor(events.length / patternLen);
  if (loopCount < 2) return null;

  const loopBody = events.slice(0, patternLen);
  const windows = [...new Set(windowSeq.slice(0, patternLen))];

  return {
    type: 'loop',
    confidence: 0.85,
    description: `跨应用循环 ${loopCount} 次，涉及窗口: ${windows.join(' → ')}`,
    loopVariable: 'item',
    loopBody,
  };
}

function findWindowSwitchPattern(windowSeq: string[]): number {
  for (let len = 2; len <= Math.floor(windowSeq.length / 2); len++) {
    const first = windowSeq.slice(0, len);
    let matches = true;
    for (let i = len; i < windowSeq.length; i += len) {
      const chunk = windowSeq.slice(i, i + len);
      if (chunk.length !== len) continue;
      let matchCount = 0;
      for (let j = 0; j < len; j++) {
        if (first[j] === chunk[j]) matchCount++;
      }
      if (matchCount < len * 0.6) { matches = false; break; }
    }
    if (matches) return len;
  }
  return 0;
}

function findRepeatingSequence(events: SemanticEvent[]): number {
  for (let len = 2; len <= Math.floor(events.length / 2); len++) {
    if (isRepeatingSequence(events, len)) return len;
  }
  return 0;
}

function isRepeatingSequence(events: SemanticEvent[], sequenceLength: number): boolean {
  const sequence = events.slice(0, sequenceLength);

  for (let i = sequenceLength; i < events.length; i += sequenceLength) {
    const chunk = events.slice(i, i + sequenceLength);
    if (chunk.length !== sequenceLength) continue;

    for (let j = 0; j < sequenceLength; j++) {
      if (sequence[j].action.type !== chunk[j].action.type) return false;
    }
  }
  return true;
}

function identifyLoopVariable(events: SemanticEvent[]): string | null {
  for (const event of events) {
    if (event.element?.structure?.container) {
      const container = event.element.structure.container;

      if (container.role === 'table' || container.role === 'grid') return 'row';
      if (container.role === 'list') return 'item';
    }
  }
  return null;
}

// ── Template generation ──

function getEventDescription(event: SemanticEvent): string {
  const { action, element } = event;
  const elementName = element?.identity.name ? ` "${element.identity.name}"` : '';

  switch (action.type) {
    case 'click': return `点击${elementName}`;
    case 'double_click': return `双击${elementName}`;
    case 'right_click': return `右键点击${elementName}`;
    case 'long_press': return `长按${elementName}`;
    case 'type': return `输入 "${action.params?.text}"`;
    case 'key':
    case 'hotkey': return `按键 ${action.params?.key}`;
    case 'copy': return '复制';
    case 'paste': return '粘贴';
    case 'focus': return `聚焦${elementName}`;
    case 'scroll': return `滚动 ${action.params?.direction}`;
    case 'drag': return `拖动 (${action.params?.start_x},${action.params?.start_y}) → (${action.params?.end_x},${action.params?.end_y})`;
    default: return action.type;
  }
}

function buildActionTarget(event: SemanticEvent): TemplateStep['target'] {
  const target: TemplateStep['target'] = {};

  if (event.element) {
    target.semantic = {
      role: event.element.identity.role,
      name: event.element.identity.name,
    };
  }

  if (event.action.target?.coordinate) {
    target.coordinate = {
      x: event.action.target.coordinate.x,
      y: event.action.target.coordinate.y,
    };
  }

  if (event.element?.location.precisePath) {
    target.path = event.element.location.precisePath;
  }

  return target;
}

// ── 手动插入步骤（tool_call / llm_call / if / else / endif / goto）──

/**
 * 手动步骤 → 模板步骤。参数形状与 UnifiedExecutor 对齐：
 * tool_call → params.toolName/arguments，llm_call → params.prompt/multimodal/include_screenshots，
 * if → step.condition，goto → params.stepId
 */
function manualStepToTemplateStep(s: ManualStep): TemplateStep {
  switch (s.stepType) {
    case 'tool_call':
      return {
        id: `manual_${s.id}`,
        action: 'tool_call',
        description: s.description,
        params: { toolName: s.toolName, arguments: s.toolArgs ?? {} },
      };
    case 'llm_call':
      return {
        id: `manual_${s.id}`,
        action: 'llm_call',
        description: s.description,
        params: {
          prompt: s.llmPrompt,
          multimodal: s.multimodal ?? false,
          include_screenshots: s.includeScreenshots ?? [],
        },
      };
    case 'if':
      return {
        id: `manual_${s.id}`,
        action: 'if',
        description: s.description,
        condition: s.condition,
      };
    case 'else':
      return { id: `manual_${s.id}`, action: 'else', description: s.description };
    case 'endif':
      return { id: `manual_${s.id}`, action: 'endif', description: s.description };
    case 'goto':
      return {
        id: `manual_${s.id}`,
        action: 'goto',
        description: s.description,
        params: { stepId: s.gotoStepId },
      };
  }
}

/**
 * 本地生成模板（无需 LLM）：按合并时间线（buildMergedTimeline）顺序一次性转换为步骤。
 * 噪声事件（鼠标移动轨迹等）跳过，手动插入步骤原位保留（落位由时间线决定，不再二次插入）。
 * 循环模式：时间线中属于 loopBody 的事件进循环体；手动步骤按其在时间线中的位置
 * 落到循环前 / 循环体 / 循环后。
 */
export function generateTemplateLocally(
  session: RecordingSession,
  pattern: DetectedPattern,
  dataFlow: DataFlow | null,
): AutomationTemplate {
  const timeline = buildMergedTimeline(session);
  const loopBody = pattern.type === 'loop' ? pattern.loopBody : undefined;
  const bodyIds = loopBody ? new Set(loopBody.map(e => e.id)) : null;

  const pre: TemplateStep[] = [];   // 循环前（循环模式）：首个循环体事件之前的手动步骤
  const body: TemplateStep[] = [];  // 循环体（循环模式）或全部步骤（线性模式）
  const post: TemplateStep[] = [];  // 循环后（循环模式）：全部循环体事件之后的手动步骤

  let prevEmittedTs: number | undefined;
  let bodyEmitted = 0;
  let eventIdx = 0;

  for (const entry of timeline) {
    if (entry.kind === 'manual') {
      const step = manualStepToTemplateStep(entry.manual);
      if (!bodyIds) {
        body.push(step);
      } else if (bodyEmitted === 0) {
        pre.push(step);
      } else if (bodyEmitted >= bodyIds.size) {
        post.push(step);
      } else {
        body.push(step);
      }
      continue;
    }

    const event = entry.event;
    // 噪声事件不产生步骤；循环模式下非循环体事件也不产生步骤（重复轮次已折叠进 loop）
    if (NOISE_ACTIONS.has(event.action.type)) continue;
    if (bodyIds && !bodyIds.has(event.id)) continue;

    // waitBefore = 与上一个实际产生步骤的事件的时间差（跨噪声事件的空档累计在内）
    const waitBefore = prevEmittedTs !== undefined ? event.timestamp - prevEmittedTs : 0;
    prevEmittedTs = event.timestamp;

    body.push({
      id: bodyIds ? `loop_step_${body.length}` : `step_${eventIdx}`,
      action: event.action.type,
      description: getEventDescription(event),
      target: buildActionTarget(event),
      waitBefore: waitBefore > 100 ? waitBefore : undefined,
      params: event.action.params,
    });
    eventIdx++;
    if (bodyIds) bodyEmitted++;
  }

  const steps: TemplateStep[] = [];
  if (bodyIds) {
    steps.push(...pre);
    steps.push({
      id: 'loop_start',
      action: 'loop_start',
      description: '开始循环',
      params: {
        over: pattern.loopSource || '{{items}}',
        variable: pattern.loopVariable || 'item',
      },
      control: {
        type: 'loop',
        over: pattern.loopSource || '{{items}}',
        variable: pattern.loopVariable || 'item',
        body: [],
      },
    });
    steps.push(...body);
    steps.push({
      id: 'loop_end',
      action: 'loop_end',
      description: '结束循环',
      control: { type: 'break' },
    });
    steps.push(...post);
  } else {
    steps.push(...body);
  }

  const parameters: TemplateParameter[] = [];

  if (dataFlow) {
    parameters.push({ name: 'source', description: '数据源', type: 'element', required: true });
    parameters.push({ name: 'target', description: '数据目标', type: 'element', required: true });
  }

  return {
    id: crypto.randomUUID(),
    name: session.metadata.userDescription || 'Recorded Template',
    description: pattern.description,
    version: '1.0.0',
    dataFlow: dataFlow || undefined,
    parameters,
    steps,
    createdAt: Date.now(),
    sourceSession: session.id,
  };
}
