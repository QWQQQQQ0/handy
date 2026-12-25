// DB row types (snake_case matching SQLite columns)
// 来源: lib/services/database/tables.dart

export interface ModelProviderRow {
  id: string;
  name: string;
  provider_type: string;
  base_url: string;
  model: string;
  encrypted_api_key: string;
  is_default: number;
  supports_tools: number;
  thinking_mode: number;
  supports_multimodal: number;
  created_at: string;
}

export interface ConversationRow {
  id: string;
  title: string;
  model_provider_id: string;
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  timestamp: string;
  reasoning_content?: string | null;
  tool_calls?: string | null;
  tool_call_id?: string | null;
  agent_internal?: number | null;
  agent_type?: string | null;
  /** 1 = 已被上下文压缩折叠（loadMessages 排除；原文仍在表内可查可恢复） */
  compacted?: number | null;
  /** 所属压缩批次 → context_archives.id */
  compaction_id?: string | null;
  /** 1 = 这条消息本身就是压缩摘要 */
  context_summary?: number | null;
}

/** 上下文压缩归档批次（context_archives）行 */
export interface ContextArchiveRow {
  id: string;
  conversation_id: string;
  created_at: string;
  /** 'tool' | 'auto' | 'manual' */
  reason: string;
  keep_count: number;
  summary_message_id: string;
  message_count: number;
  model?: string | null;
  restored_at?: string | null;
}

/** 归档消息快照（context_archive_messages）行 —— 恢复时的真相源 */
export interface ContextArchiveMessageRow {
  archive_id: string;
  seq: number;
  message_id: string;
  /** 完整 MessageRow 形状的 JSON 快照 */
  snapshot_json: string;
}

export interface SavedAppRow {
  id: string;
  name: string;
  code: string;
  created_at: string;
  description?: string;
  project_type?: string;
  files_json?: string;
  entry_file?: string;
  updated_at?: string;
  source_type?: string;
  local_path?: string;
  /** 项目工作空间扩展：目标摘要（一句话，访谈产物） */
  goal?: string;
  /** 项目类型（自由文本：写作/研究/自动化/软件/知识整理…） */
  kind?: string;
  /** 项目根目录绝对路径（workspace/projects/<name>） */
  project_dir?: string;
  /** project.md 相对路径 */
  prompt_path?: string;
  /** 工具白名单 JSON 数组 */
  tools_json?: string;
  /** 是否用项目 prompt 替换静态 base（默认 0 = 追加） */
  override_base_prompt?: number;
}

/** 项目会话（project_sessions）行 */
export interface ProjectSessionRow {
  id: string;
  project_id: string;
  title: string;
  prompt_path: string;
  status: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface SkillRow {
  id: string;
  name: string;
  description: string | null;
  category: string;
  schema_json: string;
  enabled: number;
  builtin: number;
  steps_json: string | null;
  implementation: string | null;
  created_at: string;
  updated_at: string;
  name_cn: string | null;
  description_cn: string | null;
  category_cn: string | null;
  usage_text: string | null;
  usage_cn: string | null;
  exposed_to_ai: number;
  /** AgentSkills standard: path to skill directory */
  skill_dir: string | null;
  /** AgentSkills standard: SPDX license identifier */
  license: string | null;
  /** AgentSkills standard: compatibility requirements */
  compatibility: string | null;
}

export interface TaskTreeRow {
  id: string;
  project_name: string;
  module_name: string;
  parent_module_id: string | null;
  module_path: string;
  agent_id: string | null;
  agent_type: string;
  status: string;
  depth: number;
  sort_order: number;
  contract_json: string | null;
  decision_json: string | null;
  output_files_json: string | null;
  error_info: string | null;
  created_at: string;
  updated_at: string;
  target_window_hwnd?: number | null;  // 目标窗口句柄（避免浮窗遮挡）
  target_window_title?: string | null; // 目标窗口标题（便于调试）
}

export interface AgentProcessLogRow {
  id: number;
  task_id: string;
  agent_id: string;
  step_order: number;
  action: string;
  file_path: string | null;
  input_summary: string | null;
  output_summary: string | null;
  full_input_path: string | null;
  full_output_path: string | null;
  decision_rationale: string | null;
  error_info: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface AgentMessageRow {
  id: string;
  from_agent_id: string;
  to_agent_id: string;
  task_id: string;
  message_type: string;
  subject: string;
  content: string;
  reply_to_id: string | null;
  resolved: number;
  resolution: string | null;
  created_at: string;
}

export interface PackageRegistryRow {
  id: number;
  package_name: string;
  language: string;
  approved_at: string;
}

export interface CodeRegistryRow {
  id: string;
  name: string;
  description: string;
  language: string;
  code: string;
  params_json: string;
  tags_json: string;
  created_at: string;
  updated_at: string;
  hit_count: number;
}

/** 知识库条目（kb_items）行 */
export interface KbItemRow {
  id: number;
  type: string;
  title: string;
  content: string | null;
  path: string | null;
  source: string;
  source_ref: string | null;
  tags: string | null;
  happened_at: string | null;
  ingested_at: string;
  importance: number;
  use_count: number;
  last_used_at: string | null;
  status: string;
  dedup_key: string;
  /** 文件扩展名（无点小写，如 'pdf'），仅 type='file' 有值 */
  ext: string | null;
  /** 文件字节数（目录为 0），仅 type='file' 有值 */
  size: number | null;
  /** 内容索引（向量库）完成时间；NULL=尚未索引 */
  content_indexed_at: string | null;
  /** 已索引分块数 */
  chunk_count: number | null;
  /** 内容指纹（file=size:mtime，其他=内容哈希），增量索引变更检测 */
  content_fp: string | null;
}

/** 知识库内容分块（kb_chunks）行 — 向量库 */
export interface KbChunkRow {
  id: number;
  item_id: number;
  chunk_index: number;
  /** 分块原文（展示/摘录用） */
  content: string;
  /** 实际嵌入文本（带结构上下文前缀） */
  embed_input: string | null;
  /** base64(Float32Array)，与 dim 配合还原 */
  embedding: string | null;
  dim: number | null;
  /** 嵌入模型标识（如 Xenova/bge-small-zh-v1.5@rev），模型变更→重建 */
  model_id: string | null;
  /** 分块质量分 0~1（质量体检产出，检索打分加权） */
  quality: number | null;
  created_at: string;
}

/** 知识库别名（kb_aliases）行 */
export interface KbAliasRow {
  id: number;
  alias: string;
  target_path: string | null;
  target_item_id: number | null;
  created_at: string;
}

/** 知识库扫描范围（kb_scan_roots）行 */
export interface KbScanRootRow {
  id: number;
  root: string;
  excludes: string | null;
  enabled: number;
  /** 是否对该根目录启用文件变更监听（默认 0，用户显式开启） */
  watch_enabled: number;
  last_scanned_at: string | null;
}

/** 自控审计（app_audit）行 — 记录通过 runSelfAdmin 的工具调用 */
export interface AppAuditRow {
  id: number;
  /** unix 秒 */
  ts: number;
  tool_name: string;
  /** read | write | dangerous | self-modify */
  danger_level: string;
  params_json: string | null;
  result_summary: string | null;
  /** 1 = 经用户确认 */
  confirmed: number;
  session_id: string | null;
}

/** 系统提示覆盖（system_prompt_overrides）行 — STEP 6 运行时覆盖层 */
export interface SystemPromptOverrideRow {
  scenario: string;
  override_text: string;
  /** unix 秒 */
  updated_at: number;
}

/** 功能包安装记账（feature_installs）行 — STEP 5 */
export interface FeatureInstallRow {
  name: string;
  version: string;
  /** unix 秒 */
  installed_at: number;
  /** { manifest: FeatureManifest, installed: { skills: [{id,name}], tasks: [{id,name}], prompt_overrides: [{scenario, old_override}] } } */
  manifest_json: string | null;
}
