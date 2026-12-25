# db-schema — 数据库表速查（27 张）

> 权威源：`src/db/index.ts`（`DDL` 常量 + `runMigrations`）；行类型见 `src/db/types.ts`。
> 适配器：Tauri 端 SQLite（`src/db/tauri.ts`），浏览器端 sql.js（`src/db/wasm.ts`）；DDL 逐语句执行，错误忽略。

## 对话域

| 表 | 用途 | 关键列 |
|---|---|---|
| `conversations` | 会话 | id, title, model_provider_id, updated_at |
| `messages` | 消息 | id, conversation_id, role, content, timestamp；另有 reasoning_content / tool_calls / agent_internal / agent_type（迁移补列） |

## 应用/技能域

| 表 | 用途 | 关键列 |
|---|---|---|
| `savedApps` | 应用库（单文件+多文件项目） | id, name, code, project_type(single/multi), files_json, entry_file, project_dir, tools_json |
| `skills` | 技能注册（SKILL.md 同步 + 用户自定义） | id, name, schema_json(工具数组), enabled(开关), builtin, implementation(JS body), skill_dir, exposed_to_ai |
| `agents` | 用户自定义 Agent | id, name(唯一), system_prompt, tool_names(JSON 数组), enabled |
| `modelProviders` | 模型提供商 | id, provider_type, base_url, model, encrypted_api_key, is_default, supports_tools, thinking_mode |
| `app_audit` | 自控审计（runSelfAdmin 落库） | ts(unix秒), tool_name, danger_level, params_json(脱敏), result_summary, confirmed, session_id |
| `app_logs` | 运行日志（事件总线持久化） | source, source_id, source_name, level, event, message, detail, timestamp(unix秒) |
| `system_prompt_overrides` | 系统提示运行时覆盖（STEP 6） | scenario(主键), override_text, updated_at(unix秒) |
| `feature_installs` | 功能包安装记账（STEP 5） | name+version(主键), installed_at(unix秒), manifest_json（含 installed 组件清单，卸载用） |
| `skill_code_history` | 技能代码版本历史（STEP 7a） | skill_id, version, code（完整 UserSkillConfig JSON 快照）, saved_at(unix秒)。updateSkill 自动记账，skill_rollback 用 |

## 调度/自动化域

| 表 | 用途 | 关键列 |
|---|---|---|
| `scheduled_tasks` | 调度任务（定时/屏幕监控） | id, name, enabled, trigger_json, action_json, poll_interval_ms, diff_strategy, custom_tools, created_at |
| `task_tree` | 多 Agent 协作任务树 | project_name, module_name, parent_module_id, agent_type, status |
| `agent_process_log` | 多 Agent 执行日志 | task_id, agent_id, step_order, action, output_summary |
| `agent_messages` | 多 Agent 消息 | from_agent_id, to_agent_id, task_id, message_type, resolved |

## 缓存域（可清，不影响正确性）

| 表 | 用途 | 关键列 |
|---|---|---|
| `ui_cache` | UI 元素缓存（指纹→交互节点） | fingerprint, app_name, interactive_nodes, ttl_days, hit_count |
| `skill_templates` | L2 技能模板 | name(唯一), template_json, learned_from |
| `step_cache` | 步骤缓存 | goal_fragment, role, name, hit_count |
| `subgoal_cache` | 子目标缓存 | subgoal_key, app_name, template_json |
| `llm_call_cache` | LLM 响应缓存 + 用量统计 | request_hash(唯一), response_text, model, provider_type, message_count, hit_count, created_at(unix秒) |
| `goal_decomposition_cache` | 目标分解缓存 | normalized_goal(主键), subgoals_json |

## 记忆/知识域

| 表 | 用途 | 关键列 |
|---|---|---|
| `daily_memory_snapshots` | 每日对话摘要 | date(唯一), summary_json, compressed_text |
| `long_term_memory` | 长期记忆 | type(task_history/user_profile/…), content, importance, source_date |
| `kb_items` | 知识库条目 | type(fact/work_record/decision/file/doc/note), title, path, dedup_key(唯一), status, ext, content_fp |
| `kb_chunks` | 知识库向量分块 | item_id, chunk_index, content, embedding(base64 Float32), model_id, quality |
| `kb_aliases` | 知识库别名 | alias(唯一), target_path, target_item_id |
| `kb_scan_roots` | 知识库扫描根 | root(唯一), excludes(JSON), enabled, watch_enabled, last_scanned_at |

## 工程/杂项

| 表 | 用途 | 关键列 |
|---|---|---|
| `project_sessions` | 项目会话 | project_id, title, prompt_path, status(active/archived), sort_order |
| `package_registry` | Python 包白名单登记 | package_name, language, approved_at |
| `code_registry` | 代码资产库（可复用代码） | id, name, language, code, tags_json, hit_count |

## 修改纪律

- 加表/加列：DDL 常量加 `CREATE TABLE IF NOT EXISTS`；加列走 `runMigrations` 里 `addColumnIfMissing` 样板。
- 时间戳约定：`app_logs`/`app_audit`/`llm_call_cache`/`scheduled_tasks` 用 **unix 秒**；`messages`/`conversations`/`savedApps` 用 **ISO 字符串**。查询时注意区分。
