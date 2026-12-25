// 来源: lib/skills/skill_executor.dart

import type { SkillResult, ToolDefinition } from '@/types/skill';
import type { Skill, SkillTool, ToolContext } from './skill';
import { toolToOpenAI } from './skill';
import type { ISkillExecutor } from '@/interfaces/skill-executor';
import { applyCoordinateScale, getScreenshotScale } from '@/utils/coordinate-scale';
import {
  VisualContext,
  applyFrameToArgs,
  restoreEchoArgs,
  type VisualFrame,
} from '@/utils/visual-context';
import { compressImageForLlm } from '@/utils/image';

/** 坐标换算覆盖的工具（含拖拽/平滑移动/截图 region） */
const FRAME_TOOLS = new Set([
  'desktop_click', 'desktop_double_click', 'desktop_right_click', 'desktop_middle_click',
  'desktop_scroll', 'desktop_move_mouse', 'desktop_mouse_down', 'desktop_mouse_up',
  'desktop_drag', 'desktop_move_cursor',
  'desktop_screenshot', 'desktop_screenshot_window', 'desktop_screenshot_region',
]);

/** 执行后会使截图帧失效的工具（界面布局/内容可能变化） */
const INVALIDATE_FRAME_TOOLS = new Set([
  'desktop_focus_window', 'desktop_open_app', 'request_user_input',
]);

export class SkillExecutor implements ISkillExecutor {
  private skills: Map<string, Skill> = new Map();
  private toolToSkill: Map<string, Skill> = new Map();
  disabledTools: Set<string> = new Set();

  /**
   * 截图帧上下文 — 坐标换算的唯一真相。
   * LLM 坐标空间 = 最近一张定位截图的像素空间，换算在 executeToolCall 边界统一完成。
   */
  readonly visualContext = new VisualContext();

  /** Legacy tool names → unified replacements (transparent to LLM, for backward compat) */
  private static LEGACY_MAP: Record<string, string> = {
    'glob': 'glob_files',
    'find_files': 'glob_files',
    'search_files': 'grep_files',
    'desktop_double_click': 'desktop_click',
    'desktop_right_click': 'desktop_click',
    'desktop_middle_click': 'desktop_click',
    'desktop_screenshot_window': 'desktop_screenshot',
    'desktop_screenshot_region': 'desktop_screenshot',
  };

  register(skill: Skill): void {
    this.skills.set(skill.id, skill);
    for (const tool of skill.tools) {
      this.toolToSkill.set(tool.name, skill);
    }
  }

  unregister(id: string): void {
    const skill = this.skills.get(id);
    if (skill) {
      for (const tool of skill.tools) {
        this.toolToSkill.delete(tool.name);
      }
      this.skills.delete(id);
    }
  }

  getSkill(id: string): Skill | undefined {
    return this.skills.get(id);
  }

  get allSkills(): Skill[] {
    return [...this.skills.values()];
  }

  get allTools(): SkillTool[] {
    return this.allSkills.flatMap((s) => s.tools);
  }

  get hasTools(): boolean {
    return this.allTools.length > 0;
  }

  get enabledToolNames(): string[] {
    return this.allTools
      .filter((t) => !this.disabledTools.has(t.name))
      .map((t) => t.name);
  }

  get enabledToolsBySkill(): Map<string, SkillTool[]> {
    const result = new Map<string, SkillTool[]>();
    for (const skill of this.allSkills) {
      const tools = skill.tools.filter((t) => !this.disabledTools.has(t.name));
      if (tools.length > 0) result.set(skill.name, tools);
    }
    return result;
  }

  /** 按 skill id 取工具名集合——agent 亲和过滤用，避免各处抄工具名名单 */
  toolNamesOf(skillIds: string[]): Set<string> {
    const names = new Set<string>();
    for (const id of skillIds) {
      const skill = this.skills.get(id);
      if (!skill) continue;
      for (const t of skill.tools) {
        if (!this.disabledTools.has(t.name)) names.add(t.name);
      }
    }
    return names;
  }

  async executeToolCall(
    toolName: string,
    params: Record<string, unknown>,
    ctx?: ToolContext,
  ): Promise<SkillResult> {
    // Legacy tool name → search with unified name, but execute with ORIGINAL
    // name so the skill's internal alias can translate params (e.g. right_click → button:'right')
    const mappedName = SkillExecutor.LEGACY_MAP[toolName] ?? toolName;
    const legacyNote = mappedName !== toolName ? ` (→${mappedName})` : '';

    // 防御性拷贝：params 可能来自 frozen 对象（Zustand、onStep 回调等），
    // 坐标还原需要修改 params，必须先拷贝
    const mutableParams = { ...params };

    // ── 坐标还原中间件（所有执行路径必经） ──
    // LLM 坐标空间 = 最近一张定位截图（VisualFrame）的像素空间，
    // 在此统一换算到屏幕绝对坐标，skill 与调用方不感知。
    // 执行前快照 LLM 原始坐标，执行后回显还原（restoreEchoArgs）。
    const frame = this.resolveFrame(ctx);
    let echoSnapshot: Record<string, unknown> | null = null;
    if (frame && FRAME_TOOLS.has(toolName) && !ctx?.screenCoords) {
      echoSnapshot = { ...mutableParams };
      applyFrameToArgs(mutableParams, toolName, frame);
      // 注入 scale 给 desktop.ts 的 captureRegionAround（验证截图 1:1 映射 LLM 坐标空间）
      if (!('_scale_x' in mutableParams)) {
        mutableParams['_scale_x'] = frame.scaleX;
        mutableParams['_scale_y'] = frame.scaleY;
      }
    } else if (ctx?.scale && !ctx?.screenCoords) {
      // 旧调用方显式传 scale 的兼容路径
      echoSnapshot = { ...mutableParams };
      applyCoordinateScale(mutableParams, toolName, ctx.scale);
      if (!('_scale_x' in mutableParams)) {
        mutableParams['_scale_x'] = ctx.scale.scaleX;
        mutableParams['_scale_y'] = ctx.scale.scaleY;
      }
    }

    // 设置目标窗口（用于避免浮窗遮挡）
    if (ctx?.targetWindowHwnd) {
      const webSkill = this.getSkill('web_screen');
      if (webSkill && 'setTargetWindow' in webSkill) {
        (webSkill as any).setTargetWindow(ctx.targetWindowHwnd);
      }
    }

    for (const skill of this.allSkills) {
      if (skill.tools.some((t) => t.name === mappedName)) {
        const argsStr = JSON.stringify(mutableParams);
        const argsPreview = argsStr.length > 500
          ? argsStr.substring(0, 500) + '...'
          : argsStr;
        console.log(`[executor] ▶ ${toolName}${legacyNote}(${argsPreview}) via ${skill.name}`);
        const start = Date.now();
        // Pass ORIGINAL toolName — skill's executeTool handles legacy param translation
        const result = await skill.execute(toolName, mutableParams);
        const duration = Date.now() - start;
        if (result.success) {
          const dataPreview = result.data
            ? JSON.stringify(result.data).substring(0, 200)
            : result.message?.substring(0, 200) ?? '';
          console.log(`[executor] ◀ ${toolName} ✓ ${duration}ms — ${dataPreview}`);
        } else {
          console.warn(`[executor] ◀ ${toolName} ✗ ${duration}ms — ${result.message}`);
        }
        await this.postProcess(mappedName, result, echoSnapshot);
        return result;
      }
    }
    console.warn(`[executor] ◀ ${toolName} ✗ — no skill handles this tool`);
    return { success: false, message: `No enabled skill handles tool: ${toolName}` };
  }

  /** 解析当前坐标帧：优先 VisualFrame，兼容旧调用方显式传的 scale（合成全屏帧） */
  private resolveFrame(ctx?: ToolContext): VisualFrame | null {
    const frame = this.visualContext.frame;
    if (frame) return frame;
    const s = ctx?.scale;
    if (s && (s.scaleX !== 1 || s.scaleY !== 1)) {
      return { scaleX: s.scaleX, scaleY: s.scaleY, origin: { x: 0, y: 0 }, source: 'fullscreen' };
    }
    return null;
  }

  /**
   * 工具执行后处理：
   *   1. 截图结果统一压缩 + 登记 VisualFrame（坐标换算的唯一真相）
   *   2. 返回值坐标回显还原为 LLM 原始值
   *   3. 界面可能变化的工具 → 帧失效
   */
  private async postProcess(
    mappedName: string,
    result: SkillResult,
    echoSnapshot: Record<string, unknown> | null,
  ): Promise<void> {
    if (!result.success || !result.data) return;

    if (mappedName === 'desktop_screenshot') {
      await this.compressAndRegisterFrame(result.data);
    }
    if (echoSnapshot) {
      restoreEchoArgs(result.data, echoSnapshot, mappedName);
    }
    if (INVALIDATE_FRAME_TOOLS.has(mappedName)) {
      this.visualContext.invalidate(`${mappedName} executed`);
    }
  }

  /** 截图压缩（所有执行路径共用） + 登记 VisualFrame + 附加 image_meta */
  private async compressAndRegisterFrame(data: Record<string, unknown>): Promise<void> {
    const imageData = data['image_data'];
    if (typeof imageData !== 'string' || imageData.length === 0) return;
    try {
      const dataUrl = imageData.startsWith('data:') ? imageData : `data:image/bmp;base64,${imageData}`;
      // 画质模式统一入口：默认 1024/0.45，高清模式不裁尺寸 + 高质量（坐标帧按实际输出尺寸登记，两种模式均正确）
      const compressed = await compressImageForLlm(dataUrl);
      if (!compressed?.dataUrl) return;
      data['image_data'] = compressed.dataUrl;
      data['format'] = 'jpeg';

      const scale = getScreenshotScale(compressed);
      if (!scale) return; // 缺少尺寸信息（非浏览器环境直传），无法登记帧

      // 画面原点：region 截图 = 裁剪区左上角；窗口截图 = 窗口左上角；全屏 = (0,0)
      const region = data['region'] as { left?: number; top?: number } | undefined;
      const bounds = data['window_bounds'] as { x?: number; y?: number } | undefined;
      const source: VisualFrame['source'] = region
        ? 'region'
        : (bounds || data['hwnd']) ? 'window' : 'fullscreen';
      const origin = {
        x: Math.round(region?.left ?? bounds?.x ?? 0),
        y: Math.round(region?.top ?? bounds?.y ?? 0),
      };

      const frame: VisualFrame = {
        scaleX: scale.scaleX,
        scaleY: scale.scaleY,
        origin,
        source,
        originalWidth: compressed.originalWidth,
        originalHeight: compressed.originalHeight,
        compressedWidth: compressed.compressedWidth,
        compressedHeight: compressed.compressedHeight,
      };
      this.visualContext.setFrame(frame);

      data['image_meta'] = {
        ...frame,
        hint: `Image ${compressed.compressedWidth}×${compressed.compressedHeight}px (screen ${compressed.originalWidth}×${compressed.originalHeight}px, origin ${origin.x},${origin.y}). Coordinates read from this image are automatically converted to screen coordinates — just report positions in this image's pixel space.`,
      };
    } catch (e) {
      console.warn('[executor] screenshot compress/register failed:', e);
    }
  }

  buildToolsForLLM(only?: Set<string> | string[]): Record<string, unknown>[] {
    let tools = this.allTools.filter((t) => !this.disabledTools.has(t.name));
    if (only) {
      const has = only instanceof Set
        ? (name: string) => only.has(name)
        : (name: string) => only.includes(name);
      tools = tools.filter((t) => has(t.name));
    }
    return tools.map(toolToOpenAI);
  }

  async loadAll(): Promise<void> {
    for (const skill of this.skills.values()) {
      await skill.onLoad?.();
    }
  }

  async disposeAll(): Promise<void> {
    for (const skill of this.skills.values()) {
      await skill.onDispose?.();
    }
  }
}
