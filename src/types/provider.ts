// 来源: lib/models/model_provider.dart

export type ProviderType = 'openai' | 'anthropic' | 'google';

export interface ProviderConfig {
  id: string;
  name: string;
  type: ProviderType;
  baseUrl: string;
  model: string;
  encryptedApiKey: string;
  isDefault: boolean;
  supportsTools: boolean;
  /** MiMo 等思考模型：开启 thinking 模式 */
  thinkingMode?: boolean;
  /** 单次输出 token 上限（max_output_tokens），不设则用 adapter 默认 16384 */
  maxOutputTokens?: number;
  /** 模型是否支持多模态（图片+文本），用于截图视觉分析等场景 */
  supportsMultimodal?: boolean;
  createdAt: string;
}
