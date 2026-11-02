/**
 * 统一分析器服务
 *
 * 功能：
 * 1. 从录制会话中提取数据流
 * 2. 调用 LLM 分析操作模式
 * 3. 生成通用自动化模板
 *
 * 结构：
 *   index.ts              — UnifiedAnalyzer 主类 (组合)
 *   types.ts              — LLMAnalysisResult, CoordinatePattern, RefineResult
 *   utils.ts              — median, variance, diffs, getScreenCoord
 *   data-flow.ts          — extractDataFlow + 辅助函数
 *   coord-patterns.ts     — 坐标模式检测、摘要、应用
 *   prompt-builder.ts     — LLM 提示构建 (分析/微调)
 *   template-generator.ts — 本地模板生成 + 模式检测
 *   llm-client.ts         — LLM 调用 + JSON 解析
 */

import type { RecordingSession, DetectedPattern } from '@/types/recording-session';
import type { AutomationTemplate, TemplateStep, TemplateParameter } from '@/types/automation-template';
import type { DataFlow } from '@/types/unified-data';
import type { IModelService } from '@/interfaces/model-service';
import type { ProviderConfig } from '@/types/provider';

import { getScreenCoord } from './utils';
import { extractDataFlow } from './data-flow';
import {
  detectCoordinatePatterns,
  detectCoordinatePatternsFromTemplate,
  applyCoordinatePatterns,
  removeRedundantClicks,
} from './coord-patterns';
import { buildCombinedPrompt, buildRefinePrompt, type RecordingContext } from './prompt-builder';
import { callLLM, parseLLMResponse, parseSimpleTemplateResponse } from './llm-client';
import { detectPatternLocally, generateTemplateLocally } from './template-generator';
import type { LLMAnalysisResult, CoordinatePattern, RefineResult } from './types';

// Re-export types for external consumers
export type { LLMAnalysisResult, CoordinatePattern, RefineResult } from './types';

/**
 * 转告用户 LLM 报告的三类信息（不产生步骤，仅提醒）：
 *   missing_tools —— 用户点名但不可用的工具（按规矩明说，不猜参数、不找替代）
 *   added_steps   —— LLM 自主添加的流程辅助步骤（用户要知情）
 *   warnings      —— 风险提示
 */
function reportNotices(
  result: { missing_tools?: string[]; added_steps?: string[]; warnings?: string[] },
  onNotice?: (msg: string) => void,
): void {
  if (!onNotice) return;
  const msgs: string[] = [];
  if (result.missing_tools?.length) {
    msgs.push(`⚠️ 以下工具不可用（未勾选或不存在），已跳过：${result.missing_tools.join('、')}。请在工具面板勾选后重新生成。`);
  }
  if (result.added_steps?.length) {
    msgs.push(`ℹ️ 为保证流程顺畅，自动补充了以下步骤：\n${result.added_steps.map(s => `  • ${s}`).join('\n')}`);
  }
  if (result.warnings?.length) {
    msgs.push(...result.warnings.map(w => `⚠️ ${w}`));
  }
  if (msgs.length > 0) onNotice(msgs.join('\n'));
}

/**
 * 校验 llm_call 的 include_screenshots 引用是否有效。
 * 只检查显式填了 include_screenshots 的步骤（不填 = 不需要截图，正常）。
 * 发现无效引用时通过 onProgress 回调报告用户，由用户引导 LLM 修改。
 */
function validateScreenshotRefs(
  result: LLMAnalysisResult,
  onProgress?: (text: string) => void,
): void {
  for (let i = 0; i < result.steps.length; i++) {
    const step = result.steps[i];
    if (step.action !== 'llm_call') continue;

    const includeRefs = (step.params?.include_screenshots as string[] | undefined);
    // 没有 include_screenshots 或为空 → 不需要截图，正常跳过
    if (!includeRefs || includeRefs.length === 0) continue;

    const issues: string[] = [];
    for (const ref of includeRefs) {
      // 检查是否为有效 step_N 格式
      if (!/^step_\d+$/.test(ref)) {
        issues.push(`"${ref}" 不是有效的步骤 ID（格式应为 step_N，如 step_3）`);
        continue;
      }
      // 检查引用的步骤是否存在
      const refIndex = parseInt(ref.split('_')[1], 10);
      const refStep = result.steps[refIndex];
      if (!refStep) {
        issues.push(`"${ref}" 步骤不存在（steps 共 ${result.steps.length} 个步骤，索引范围 0-${result.steps.length - 1}）`);
        continue;
      }
      // 检查引用的步骤是否为 desktop_screenshot
      const isScreenshot = refStep.action === 'tool_call'
        && (refStep.params?.toolName === 'desktop_screenshot' || refStep.params?.toolName === 'screenshot');
      if (!isScreenshot) {
        issues.push(`"${ref}" 引用的不是截图步骤（是 ${refStep.action}${refStep.params?.toolName ? ':' + refStep.params.toolName : ''}），请改为截图步骤的 ID`);
      }
    }

    if (issues.length > 0) {
      const msg = `⚠️ 第 ${i + 1} 步 llm_call（「${step.description || '无描述'}」）的 include_screenshots 引用有问题：\n${issues.map(s => `  • ${s}`).join('\n')}\n请在微调对话中修正（如"把 llm_call 的 include_screenshots 改为 step_X"）。`;
      console.warn(`[UnifiedAnalyzer] ${msg}`);
      onProgress?.(msg);
    }
  }
}

class UnifiedAnalyzer {
  constructor(
    private modelService?: IModelService,
    private provider?: ProviderConfig,
    private apiKey?: string,
  ) {}

  /**
   * 设置 LLM 配置
   */
  configure(modelService: IModelService, provider: ProviderConfig, apiKey: string): void {
    this.modelService = modelService;
    this.provider = provider;
    this.apiKey = apiKey;
  }

  /**
   * 单次 LLM 调用完成分析+生成
   */
  private async analyzeAndGenerateWithLLM(
    session: RecordingSession,
    dataFlow: DataFlow | null,
    callbacks?: {
      onReasoning?: (text: string) => void;
      onProgress?: (text: string) => void;
      onNotice?: (msg: string) => void;
    },
  ): Promise<AutomationTemplate> {
    // 提前提取坐标规律（LLM 调用前后都需要用）
    const coordPatterns = detectCoordinatePatterns(session.events);

    // 获取屏幕尺寸
    let screenSize = { width: window.screen.width, height: window.screen.height };
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const s = await invoke<{ width: number; height: number }>('get_screen_size');
      if (s?.width && s?.height) screenSize = s;
    } catch { /* use browser fallback */ }

    // 构建组合 prompt
    const prompt = buildCombinedPrompt(session, dataFlow, coordPatterns, screenSize);

    if (!this.modelService || !this.provider || !this.apiKey) {
      throw new Error('LLM not configured');
    }

    // 调用 LLM
    const response = await callLLM(this.modelService, this.provider, this.apiKey, prompt, 600000, callbacks);
    console.log('[UnifiedAnalyzer] LLM raw response length:', response.length);
    console.log('[UnifiedAnalyzer] LLM raw response preview:', response.substring(0, 500));

    // 解析结果
    const result = parseLLMResponse(response);

    // 转告用户：缺失工具 / 风险提示（这些不产生步骤，只提醒）
    reportNotices(result, callbacks?.onNotice);

    // 后处理：将检测到的坐标规律强制应用到 LLM 输出
    if (coordPatterns.size > 0) {
      applyCoordinatePatterns(result, coordPatterns);
      console.log('[UnifiedAnalyzer] applied coordinate patterns:', coordPatterns.size, 'groups');
    }

    // 后处理：删除 desktop_focus_window 后面冗余的窗口切换 click
    removeRedundantClicks(result, screenSize);

    // 后处理：校验 llm_call 的 include_screenshots 引用有效性
    // 发现无效引用时通过 onProgress 通知用户，引导用户在微调对话中修正
    validateScreenshotRefs(result, callbacks?.onProgress);

    // 构建 pattern
    const pattern: DetectedPattern = {
      type: result.pattern.type,
      confidence: result.pattern.confidence,
      description: result.pattern.description,
      loopVariable: result.pattern.loopVariable || (result.pattern.count !== undefined ? 'index' : undefined),
      loopSource: result.pattern.loopSource || (result.pattern.count !== undefined ? String(result.pattern.count) : undefined),
      dataFlow: dataFlow || undefined,
    };

    return {
      id: crypto.randomUUID(),
      name: session.metadata.userDescription || 'Recorded Template',
      description: pattern.description,
      version: '1.0.0',
      dataFlow: dataFlow || undefined,
      parameters: result.parameters.map(p => ({
        name: p.name,
        description: p.description,
        type: p.type as TemplateParameter['type'],
        required: p.required,
      })),
      steps: result.steps.map((step, index) => ({
        id: `step_${index}`,
        action: step.action,
        description: step.description,
        target: step.target ? {
          semantic: step.target.semantic,
          path: step.target.path,
          coordinate: step.target.coordinate,
        } : undefined,
        waitBefore: step.waitBefore,
        params: step.params,
        control: step.control ? {
          type: step.control.type as TemplateStep['control'] extends { type: infer T } ? T : never,
          over: step.control.over,
          variable: step.control.variable,
          body: step.control.body,
        } : undefined,
      })),
      createdAt: Date.now(),
      sourceSession: session.id,
      llmModel: this.provider?.model,
    };
  }

  /**
   * 多轮对话微调模板（chat/modify 两态）
   *
   * - chat：用户只是提问/讨论 → 只返回 reply，不碰模板
   * - modify：用户明确要求修改 → 返回完整新模板 + reply 简述改动
   *   （reply 为空时兜底合成变更摘要）
   */
  async refine(
    currentTemplate: AutomationTemplate,
    conversationHistory: Array<{ role: 'user' | 'assistant'; content: string }>,
    userMessage: string,
    callbacks?: {
      onReasoning?: (text: string) => void;
      onProgress?: (text: string) => void;
      onNotice?: (msg: string) => void;
    },
    recordingContext?: RecordingContext,
    preselectedTools?: Iterable<string>,
  ): Promise<RefineResult> {
    if (!this.modelService || !this.provider || !this.apiKey) {
      throw new Error('LLM not configured');
    }

    let screenSize = { width: window.screen.width, height: window.screen.height };
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const s = await invoke<{ width: number; height: number }>('get_screen_size');
      if (s?.width && s?.height) screenSize = s;
    } catch { /* use browser fallback */ }

    const prompt = buildRefinePrompt(
      currentTemplate,
      conversationHistory,
      userMessage,
      screenSize,
      recordingContext,
      preselectedTools,
    );

    console.log('[UnifiedAnalyzer] refine — userMessage:', userMessage);
    const response = await callLLM(this.modelService, this.provider, this.apiKey, prompt, 300000, callbacks);
    console.log('[UnifiedAnalyzer] refine — LLM response length:', response.length);

    const parsed = parseSimpleTemplateResponse(response);
    console.log('[UnifiedAnalyzer] refine — intent:', parsed.intent, 'reply length:', parsed.reply.length);

    // modify 且有可用模板才真正改模板；其余一律按 chat 处理（含 intent=modify 但模板缺失的退化情形）
    const usable = parsed.intent === 'modify' && parsed.template && parsed.template.steps.length > 0
      ? parsed.template
      : undefined;

    if (usable) {
      // 转告用户：缺失工具 / 自主补充步骤 / 风险提示
      reportNotices(parsed, callbacks?.onNotice);

      // 后处理（只作用于 steps）
      const coordPatterns = detectCoordinatePatternsFromTemplate(currentTemplate);
      if (coordPatterns.size > 0) {
        applyCoordinatePatterns(usable as unknown as LLMAnalysisResult, coordPatterns);
      }
      removeRedundantClicks(usable as unknown as LLMAnalysisResult, screenSize);

      const template: AutomationTemplate = {
        id: currentTemplate.id,
        name: usable.name || currentTemplate.name,
        description: usable.description || currentTemplate.description,
        version: currentTemplate.version,
        dataFlow: currentTemplate.dataFlow,
        parameters: (usable.parameters || currentTemplate.parameters).map(p => ({
          name: p.name,
          description: p.description || '',
          type: (p.type as TemplateParameter['type']) || 'string',
          required: p.required ?? false,
        })),
        steps: (usable.steps || []).map((step, index) => ({
          id: `step_${index}`,
          action: step.action || 'click',
          description: step.description || '',
          target: step.target ? {
            semantic: step.target.semantic,
            path: step.target.path,
            coordinate: step.target.coordinate,
          } : undefined,
          waitBefore: step.waitBefore,
          params: step.params,
          control: step.control ? {
            type: step.control.type as TemplateStep['control'] extends { type: infer T } ? T : never,
            over: step.control.over,
            variable: step.control.variable,
            body: step.control.body,
          } : undefined,
        })),
        createdAt: currentTemplate.createdAt,
        sourceSession: currentTemplate.sourceSession,
        llmModel: this.provider?.model,
      };

      // reply 为空时兜底合成变更摘要
      const reply = parsed.reply || `已更新模板「${template.name}」，现在共 ${template.steps.length} 步${
        template.parameters.length > 0 ? `，${template.parameters.length} 个参数` : ''
      }。${template.description ? `\n\n${template.description}` : ''}`;

      return { intent: 'modify', reply, template };
    }

    // ── chat 分支（含 modify 退化：没产出可用模板）──
    // 不转告 added_steps（没加任何步骤，报了就是假话）；missing_tools/warnings 照常
    reportNotices({ missing_tools: parsed.missing_tools, warnings: parsed.warnings }, callbacks?.onNotice);

    if (parsed.intent === 'modify') {
      callbacks?.onNotice?.('⚠️ 本次回复没有可用的模板步骤，模板未做修改，请重试或换个说法。');
    }

    const reply = parsed.reply
      || (parsed.intent === 'modify'
        ? '模型没有返回有效的模板，请重试或换个说法。'
        : '（模型未返回说明），请换个问法再试。');

    return { intent: 'chat', reply };
  }

  /**
   * 分析录制会话，生成模板（单次 LLM 调用完成分析+生成）
   */
  async analyze(session: RecordingSession, callbacks?: {
    onReasoning?: (text: string) => void;
    onProgress?: (text: string) => void;
    onNotice?: (msg: string) => void;
  }): Promise<AutomationTemplate> {
    // 1. 提取数据流
    const dataFlow = extractDataFlow(session.events);

    // 2. 如果配置了 LLM，一次性完成分析+生成
    if (this.modelService && this.provider && this.apiKey) {
      try {
        console.log('[UnifiedAnalyzer] Starting LLM analysis...');
        callbacks?.onProgress?.('正在分析操作模式...');
        const start = Date.now();
        const result = await this.analyzeAndGenerateWithLLM(session, dataFlow, callbacks);
        console.log(`[UnifiedAnalyzer] LLM analysis completed in ${Date.now() - start}ms`);
        return result;
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        console.warn('[UnifiedAnalyzer] LLM analysis failed, using local fallback:', error);
        callbacks?.onProgress?.(`LLM 分析失败: ${errorMsg}，使用本地分析`);
      }
    } else {
      console.warn('[UnifiedAnalyzer] LLM not configured, using local analysis');
      callbacks?.onProgress?.('未配置 LLM，使用本地分析');
    }

    // 3. 本地回退
    return this.analyzeLocal(session).template;
  }

  /**
   * 本地快速生成模板（无 LLM）："直接重放"入口。
   * 把录制事件机械转换为模板（线性铺开 / 重复序列包循环），保留实测操作间隔；
   * 手动插入的步骤（tool_call / llm_call / if / else / endif / goto）按 afterEventId 落位。
   */
  analyzeLocal(session: RecordingSession): { template: AutomationTemplate; pattern: DetectedPattern } {
    const dataFlow = extractDataFlow(session.events);
    const pattern = detectPatternLocally(session, dataFlow);
    return { template: generateTemplateLocally(session, pattern, dataFlow), pattern };
  }
}

// 导出单例
export const unifiedAnalyzer = new UnifiedAnalyzer();
