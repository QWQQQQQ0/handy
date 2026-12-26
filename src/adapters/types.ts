// 来源: lib/adapters/llm_adapter.dart (LLMAdapter 抽象类)

import type { LLMMessage } from '@/types/message';

export type { LLMMessage };

/** 单次输出 token 上限默认值。此前 OpenAI/Google 路径不传 max_tokens，吃兼容端点默认值（常为 4k），容易截断 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 16384;

export interface LLMAdapter {
  readonly adapterId: string;
  readonly displayName: string;
  readonly defaultBaseUrl: string;

  chat(params: {
    messages: LLMMessage[];
    model: string;
    apiKey: string;
    baseUrl?: string;
    tools?: Record<string, unknown>[];
    /** MiMo 等思考模型：开启 thinking 模式 */
    thinkingMode?: boolean;
    /** 单次输出 token 上限，缺省用 DEFAULT_MAX_OUTPUT_TOKENS */
    maxOutputTokens?: number;
  }): AsyncGenerator<string>;
}

/** 流内标记：输出因长度上限被截断（finish_reason=length / max_tokens）。
 *  只在工具调用循环（chat-service / agent-loop / tool-loop-handler / callWithTools）消费，
 *  纯文本消费方不会遇到——正常（未截断）输出不产生此标记。 */
export const TRUNCATED_MARKER = '__TRUNCATED__:';
