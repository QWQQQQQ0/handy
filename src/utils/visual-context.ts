// 截图帧（VisualFrame）— 坐标空间的唯一真相
//
// 约定：LLM 的坐标空间 = 最近一张发给它的"定位截图"的像素空间。
// 每张定位截图（desktop_screenshot 返回、以多模态图片发给 LLM 的图）登记为一个
// VisualFrame，记录压缩比例与画面原点在屏幕上的位置，换算公式统一为：
//
//   screen_x = image_x * scaleX + origin.x
//   screen_y = image_y * scaleY + origin.y
//
// 其中 origin 按截图来源不同：
//   - fullscreen: (0, 0)
//   - window:     窗口左上角的屏幕绝对坐标
//   - region:     裁剪区左上角的屏幕绝对坐标
//
// 点击/拖拽/滚动等坐标工具在 SkillExecutor 边界统一换算（applyFrameToArgs），
// 调用方与 skill 不感知坐标空间；返回值里的坐标回显为 LLM 原始值（restoreEchoArgs），
// 避免 LLM 看到屏幕绝对坐标后困惑重试。
//
// 注意：点击验证小图（desktop_click 等返回的 region_screenshot）不是定位图，
// 不更新当前帧 —— LLM 用它数像素偏移时，偏移量是加在原定位坐标上的。

import { scaleSvgPath } from './coordinate-scale';

export interface VisualFrame {
  /** 原始宽度 / 压缩宽度 */
  scaleX: number;
  /** 原始高度 / 压缩高度 */
  scaleY: number;
  /** 画面 (0,0) 对应的屏幕绝对坐标 */
  origin: { x: number; y: number };
  /** 截图来源 */
  source: 'fullscreen' | 'window' | 'region';
  /** 尺寸信息（用于给 LLM 的提示文本，可选） */
  originalWidth?: number;
  originalHeight?: number;
  compressedWidth?: number;
  compressedHeight?: number;
}

/** 需要坐标换算的鼠标/键盘坐标工具 */
const COORD_TOOLS = new Set([
  'desktop_click', 'desktop_double_click', 'desktop_right_click', 'desktop_middle_click',
  'desktop_scroll', 'desktop_move_mouse', 'desktop_mouse_down', 'desktop_mouse_up',
]);

/** 坐标换算后需要移除 window_hwnd 的工具（防止 desktop.ts resolveCoords 二次加窗口偏移） */
const OFFSET_RISK_TOOLS = new Set([
  ...COORD_TOOLS,
  'desktop_drag', 'desktop_move_cursor',
]);

/** 截图工具（含旧名） — region 参数同样需要换算 */
const SCREENSHOT_TOOLS = new Set([
  'desktop_screenshot', 'desktop_screenshot_window', 'desktop_screenshot_region',
]);

export class VisualContext {
  private currentFrame: VisualFrame | null = null;

  get frame(): VisualFrame | null {
    return this.currentFrame;
  }

  /** 登记一张新的定位截图 */
  setFrame(frame: VisualFrame): void {
    this.currentFrame = frame;
    console.debug(
      `[visual-context] setFrame — source=${frame.source}`,
      `scale=(${frame.scaleX.toFixed(4)}, ${frame.scaleY.toFixed(4)})`,
      `origin=(${frame.origin.x}, ${frame.origin.y})`,
      `img=${frame.compressedWidth}x${frame.compressedHeight} ← ${frame.originalWidth}x${frame.originalHeight}`,
    );
  }

  /** 帧失效（界面可能已变化，旧坐标不可信） */
  invalidate(reason = ''): void {
    if (this.currentFrame) {
      console.debug(`[visual-context] invalidate — ${reason}`);
    }
    this.currentFrame = null;
  }
}

/**
 * 将 LLM 输出的坐标（定位图的像素空间）换算到屏幕绝对坐标（原地修改 args）。
 *
 * 三步：压缩比例缩放 → 画面原点偏移 → 移除 window_hwnd（偏移已在此应用，
 * 防止 desktop.ts resolveCoords 二次加窗口偏移）。
 *
 * 覆盖：点击类 x/y、拖拽 start/end、平滑移动 path、截图 region。
 * 返回是否发生了换算。
 */
export function applyFrameToArgs(
  args: Record<string, unknown>,
  toolName: string,
  frame: VisualFrame,
): boolean {
  const before = { ...args };
  const { scaleX, scaleY, origin } = frame;

  if (COORD_TOOLS.has(toolName)) {
    if (typeof args['x'] === 'number') {
      args['x'] = Math.round((args['x'] as number) * scaleX + origin.x);
    }
    if (typeof args['y'] === 'number') {
      args['y'] = Math.round((args['y'] as number) * scaleY + origin.y);
    }
  } else if (toolName === 'desktop_drag') {
    if (typeof args['start_x'] === 'number') args['start_x'] = Math.round((args['start_x'] as number) * scaleX + origin.x);
    if (typeof args['start_y'] === 'number') args['start_y'] = Math.round((args['start_y'] as number) * scaleY + origin.y);
    if (typeof args['end_x'] === 'number') args['end_x'] = Math.round((args['end_x'] as number) * scaleX + origin.x);
    if (typeof args['end_y'] === 'number') args['end_y'] = Math.round((args['end_y'] as number) * scaleY + origin.y);
  } else if (toolName === 'desktop_move_cursor' && typeof args['path'] === 'string') {
    args['path'] = scaleSvgPath(args['path'] as string, { scaleX, scaleY }, origin);
  } else if (SCREENSHOT_TOOLS.has(toolName)) {
    scaleScreenshotRegion(args, scaleX, scaleY, origin);
  } else {
    return false;
  }

  // 坐标已换算为屏幕绝对坐标，移除 window_hwnd 避免 desktop.ts 二次加窗口偏移
  // （desktop_screenshot 的 hwnd/window_hwnd 是截图目标选择器，不能删）
  if (OFFSET_RISK_TOOLS.has(toolName) && 'window_hwnd' in args) {
    delete args['window_hwnd'];
  }

  const changed: string[] = [];
  for (const k of Object.keys(args)) {
    if (before[k] !== args[k] && (typeof args[k] === 'number' || typeof args[k] === 'string')) {
      changed.push(`${k}: ${JSON.stringify(before[k])} → ${JSON.stringify(args[k])}`);
    }
  }
  if (changed.length > 0) {
    console.debug(
      `[visual-context] applyFrameToArgs — ${toolName}`,
      `scale=(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)}) origin=(${origin.x}, ${origin.y})`,
      changed.join(', '),
    );
  }
  return true;
}

/** 截图 region 参数换算：left/top 缩放+偏移，width/height 只缩放 */
function scaleScreenshotRegion(
  args: Record<string, unknown>,
  scaleX: number,
  scaleY: number,
  origin: { x: number; y: number },
): void {
  // 新版：region: {left, top, width, height}；旧版 desktop_screenshot_region：扁平 left/top/width/height
  // region 是嵌套对象 — 先克隆再改，避免污染调用方的原始（可能 frozen）参数对象
  const nested = args['region'];
  const target: Record<string, unknown> = (nested && typeof nested === 'object')
    ? { ...(nested as Record<string, unknown>) }
    : args;
  if (typeof target['left'] === 'number') target['left'] = Math.round((target['left'] as number) * scaleX + origin.x);
  if (typeof target['top'] === 'number') target['top'] = Math.round((target['top'] as number) * scaleY + origin.y);
  if (typeof target['width'] === 'number') target['width'] = Math.round((target['width'] as number) * scaleX);
  if (typeof target['height'] === 'number') target['height'] = Math.round((target['height'] as number) * scaleY);
  if (target !== args) args['region'] = target;
}

/**
 * 将返回值中的坐标回显还原为 LLM 原始值（原地修改 resultData）。
 * 执行时坐标已被换算为屏幕绝对坐标，直接回显会让 LLM 困惑重试。
 */
export function restoreEchoArgs(
  resultData: Record<string, unknown>,
  originalArgs: Record<string, unknown>,
  toolName: string,
): void {
  if (COORD_TOOLS.has(toolName)) {
    restoreNumber(resultData, originalArgs, 'x');
    restoreNumber(resultData, originalArgs, 'y');
  } else if (toolName === 'desktop_drag') {
    if (resultData['from'] && typeof resultData['from'] === 'object') {
      const from = resultData['from'] as Record<string, unknown>;
      restoreNumber(from, originalArgs, 'x', 'start_x');
      restoreNumber(from, originalArgs, 'y', 'start_y');
    }
    if (resultData['to'] && typeof resultData['to'] === 'object') {
      const to = resultData['to'] as Record<string, unknown>;
      restoreNumber(to, originalArgs, 'x', 'end_x');
      restoreNumber(to, originalArgs, 'y', 'end_y');
    }
  } else if (SCREENSHOT_TOOLS.has(toolName)) {
    const region = resultData['region'];
    if (region && typeof region === 'object') {
      const reg = region as Record<string, unknown>;
      const origRegion = (originalArgs['region'] as Record<string, unknown> | undefined) ?? originalArgs;
      restoreNumber(reg, origRegion, 'left');
      restoreNumber(reg, origRegion, 'top');
      restoreNumber(reg, origRegion, 'width');
      restoreNumber(reg, origRegion, 'height');
    }
  }
}

function restoreNumber(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
  key: string,
  sourceKey = key,
): void {
  if (typeof target[key] === 'number' && typeof source[sourceKey] === 'number') {
    target[key] = source[sourceKey];
  }
}
