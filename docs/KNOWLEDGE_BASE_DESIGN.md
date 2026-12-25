# 本地历史知识库 — 设计文档

> 创建时间: 2026-11-18（v2，从"文件位置检索"扩展为通用历史知识检索）

## 背景

用户需要检索**各种各样的历史知识**："上次那个工作文件放哪了"、"之前做 XX 项目时是怎么解决这个问题的"、"我上周确定的方案是什么"、"去年的报表数据在哪"……

这些知识今天散落在互不连通的地方：

| 知识 | 现在存在哪 | 能否检索 |
|---|---|---|
| 对话中的结论/决策 | messages 表 | 只有原始消息级 LIKE（search_chat_history） |
| 任务经验/教训 | long_term_memory / task-memory | 能（recall_memory），但只覆盖记忆类 |
| 文件/项目位置 | 无 | ❌ 无任何能力 |
| 工作文档内容要点 | 无（只在磁盘上） | ❌ |
| agent 产出的 artifact | 散在 workspace/ | ❌ 不可反查 |
| 用户手动想记的事 | agent_memory_update | 能，但只能记"偏好类" |

缺的是一个**统一的历史知识检索层**：把各类知识以统一形态汇聚，一处查询，按类型返回。

## 设计原则

**知识库只做确定性整理，不做 LLM 加工。**

- **不做 LLM 摘要/总结/改写/抽取** —— 知识以原文、路径、结构化字段形态入库；检索返回"找到的东西"，不是"模型复述的东西"
- **语义理解的上限 = 向量嵌入**：内容级检索用向量库（原文分块 → embedding → 相似度召回），这是知识库允许的最大"智能"程度
- **嵌入模型本地运行**：不接 embedding API，不出网、零 token 成本、结果确定可复现
- LLM 在本系统的位置：chat/agent 对话本身（产品功能）、memory-compressor（既有记忆系统）——但知识库的**摄取与检索管线不引入任何新的 LLM 调用**

## 目标与非目标

**目标**：
1. 统一知识条目模型：事实/工作记录/文件位置/文档要点/决策经验…… 一个 store 全装下
2. 多源摄取：对话、agent 任务、文件系统、文档、手动记录，各自有 adapter 灌入
3. 统一检索：一个 tool 按自然语言查全部历史知识，结果带类型、时间、来源
4. 与现有记忆系统**分工而不重复**（见下）

**与现有系统的职责切分**（关键，避免造两个轮子）：

| 系统 | 职责 | 形态 |
|---|---|---|
| **知识库（新）** | **按需检索**："查"——用户/agent 主动问起时召回历史知识 | 检索型，量大面广，允许长尾 |
| long_term_memory | **自动注入**："记"——重要的少量事实常驻 system prompt | 注入型，≤4000 字，贵精不贵多 |
| task-memory | 任务经验闭环（FreeAgent 试错总结） | 生产经验条目，**其产物是知识库的摄取源之一** |
| search_chat_history | 原始消息级检索（原话） | 保留不动，知识库存"结论"它存"原文" |
| page-knowledge | UI 页面能力 | 不动，无关 |

关系：知识库是**下层冷数据全集**，long_term_memory 是**上层热数据精华**。被反复检索命中的知识可升格进长期记忆；memory-compressor 的压缩结论直接作为知识条目摄取。不迁移、不改现有表。

## 知识类型（taxonomy）

```
fact        — 事实：用户信息、项目情况、确定下来的约定 ("报表口径按含税算")
work_record — 工作记录：做过什么任务、结论、产出物在哪 ("11月重构了调度器，方案见 docs/xxx")
decision    — 决策/经验：技术选型、踩坑教训 ("WPS COM 不可用，改用 python-docx")
file        — 文件/位置：文件、目录、项目位置 ("季度报表.xlsx 在 D:\work\report-2026")
doc         — 文档内容：工作文档原文分块（二期，纯文本抽取，不做摘要）
note        — 手动笔记：knowledge_remember 显式记录的任意知识
```

一期覆盖 fact / work_record / decision / file / note；doc 二期。

## 总体架构

```
 摄取层 (adapters，被动/定时/手动)              检索层 (tools，按需)
 ┌────────────────────────────────┐          ┌──────────────────────────┐
 │ agent-artifact   任务产出落盘   │          │ knowledge_search  查      │
 │ file-scanner     文件系统扫描   │──┐   ┌──▶│ knowledge_remember 记    │
 │ doc-extractor    文档原文(二期) │  │   │   │ knowledge_refresh 刷新   │
 │ manual           手动记录       │  │   │   └────────────┬─────────────┘
 └────────────────────────────────┘  ▼   │                ▼
                              ┌──────────────┴─┐   ┌──────────────────────────┐
                              │  kb_items 表    │   │   KnowledgeBaseService   │
                              │  + FTS5 索引    │◄──│ query.ts 关键词召回+打分 │
                              │  + 向量索引(二) │   │ indexer.ts 摄取/去重     │
                              └────────────────┘   └──────────────────────────┘
```

解耦原则不变：Agent 只见 tool → tool 只调 Service → Service 不感知调用方；摄取 adapter 与检索互不依赖，任何一路挂掉不影响查询。

## 模块与文件

```
src/services/knowledge-base/
├── index.ts           # KnowledgeBaseService：search/remember/refresh/indexContent*/contentStats 对外接口
├── types.ts           # KbItem / KbType / KbSearchResult(含 snippet/matchType) / KbSearchMode
├── query.ts           # 查询管线：关键词三路召回 + 向量召回 → RRF 融合 → 打分 → 邻块摘录
├── indexer.ts         # 摄取调度：调各 adapter、去重、upsert、FTS 维护
├── content-indexer.ts # 内容索引管线：extract→chunk→quality→embed→store（content_fp 增量）
├── vector/            # 向量子模块（自包含）
│   ├── chunker.ts           # 结构感知分段器（5 类语言分支 + 碎片合并 + 上下文前缀）
│   ├── quality.ts           # 入库质量体检（碎片/噪声/截断 + 黑名单 + quality 评分）
│   ├── embedding-config.ts  # 模型常量（bge-small-zh-v1.5 q8，revision 钉死，hf-mirror）
│   ├── embedding-engine.ts  # Transformers.js 引擎（懒加载）
│   ├── embedding-worker.ts  # 嵌入 Worker（后台线程）
│   ├── embedding.ts         # EmbeddingProvider 实现（Worker + 内联降级）
│   └── vector-store.ts      # kb_chunks 存储 + 内存缓存 + 余弦 top-K
├── content/           # 内容抽取
│   ├── extract.ts           # 分派器（文本直读 / Office 桥 / 黑名单）
│   └── office-extract.ts    # docx/xlsx/pptx 纯文本抽取（python 桥）
└── adapters/
    ├── file-scanner.ts      # 文件位置（Rust kb_scan 流式枚举 + mtime 增量）
    ├── agent-artifact.ts    # agent 任务产出路径 + 任务总结 → work_record
    └── manual.ts            # knowledge_remember 写入

src/skills/
├── knowledge-tools.ts                    # Skill 实现（search 含 mode 参数，refresh 含 content scope）
└── definitions/knowledge-tools/SKILL.md  # AgentSkills 标准定义

src-tauri/src/commands/
└── kb_scan.rs          # 新增：目录流式枚举（file-scanner 的执行器）

docs/KNOWLEDGE_BASE_DESIGN.md  # 本文档
```

## 数据模型（复用 src/db + FTS5，零新依赖）

```sql
-- 统一知识条目（所有类型一张表）
CREATE TABLE IF NOT EXISTS kb_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,               -- fact/work_record/decision/file/doc/note
  title TEXT NOT NULL,              -- 一行标题（"季度报表.xlsx" / "调度器重构方案"）
  content TEXT,                     -- 知识正文/摘要（file 类可为 NULL，路径在 path）
  path TEXT,                        -- 关联路径（file=路径本身；work_record=产出物位置）
  source TEXT NOT NULL,             -- chat/agent/file_scan/doc/manual
  source_ref TEXT,                  -- 来源追溯（conversation_id / task_id / 扫描批次）
  tags TEXT,                        -- JSON 数组：项目名、实体（"报表项目","2026"）
  happened_at TEXT,                 -- 知识发生/形成时间
  ingested_at TEXT NOT NULL,
  importance INTEGER DEFAULT 5,     -- 1-10，升格 long_term_memory 的依据
  use_count INTEGER DEFAULT 0,      -- 检索命中热度
  last_used_at TEXT,
  status TEXT DEFAULT 'active',     -- active / missing(关联文件消失) / archived
  UNIQUE(type, title, source_ref)   -- 摄取去重键
);

-- 全文索引（title + content + tags + path）
-- trigram tokenizer：unicode61 不切中文，trigram 对中文子串匹配友好
CREATE VIRTUAL TABLE kb_items_fts USING fts5(
  title, content, tags, path,
  content='kb_items', content_rowid='id',
  tokenize='trigram'
);

-- 别名表：口语称呼 → 条目/路径（"报表项目" → D:\work\report-2026）
CREATE TABLE IF NOT EXISTS kb_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alias TEXT NOT NULL UNIQUE,
  target_path TEXT,
  target_item_id INTEGER,
  created_at TEXT
);

-- 文件扫描范围配置（file-scanner 专用）
CREATE TABLE IF NOT EXISTS kb_scan_roots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  root TEXT NOT NULL UNIQUE,
  excludes TEXT,                    -- JSON glob 排除（node_modules/.git/AppData…）
  enabled INTEGER DEFAULT 1,
  last_scanned_at TEXT
);
```

## 摄取策略（各 adapter）

| adapter | 触发 | 写入 | 去重键 |
|---|---|---|---|
| file-scanner | 手动/启动后空闲/定时增量 | `type=file`，title=文件名，path=绝对路径 | type+path |
| agent-artifact | 任务完成（task-memory 收口处挂钩） | `type=work_record`，content=任务结论原文，path=产出物 | type+title+source_ref |
| manual | `knowledge_remember` tool | 用户给的 type/title/content/path | 用户给的 title |
| doc-extractor（二期） | 文件扫描发现新文档时切块 | `type=doc`，content=原文分块（固定长度切块 + 重叠，不摘要） | type+path+块序号 |

> 注：早期设计有 chat-conclusion（LLM 抽对话结论），按设计原则**已移除**——LLM 生成的内容不进知识库。
> 对话里用户明说的事实由 `knowledge_remember` 手动收口，或由 agent 在 finalize 时以原文写入。

失效处理：file 类在扫描中消失 → `status=missing`，查询结果标注"可能已移动"；两轮缺失后归档。热度信号：每次检索命中 → `use_count++ / last_used_at`。

## 检索管线（query.ts）

```
输入: "上次做报表的那个 excel 放哪了"
  ① 归一化 + 拆词: [报表, excel]（扩展名同义: excel→xls/xlsx/csv）
  ② 按需类型过滤: type 参数不传则全类型混合
  ③ 三路召回:
     a. kb_aliases 命中
     b. kb_items_fts MATCH（trigram 中文子串）
     c. title/content LIKE 模糊兜底
  ④ 打分排序:
     score = 4×title 命中(精确>前缀>包含)
           + 2×tags/alias 命中
           + 1.5×FTS rank
           + 1×时间衰减(happened_at 近 30 天线性衰减)
           + 0.5×log(1+use_count) + 0.5×importance/10
  ⑤ top-K (默认 8) 紧凑输出
```

输出 schema（带类型，LLM 一眼可辨）：

```json
{"results":[{
  "type":"file",
  "title":"季度报表.xlsx",
  "summary":"D:\\work\\report-2026\\季度报表.xlsx（11-02 更新）",
  "path":"D:\\work\\report-2026\\季度报表.xlsx",
  "happened_at":"2026-11-02",
  "source":"file_scan",
  "score":7.2
},{
  "type":"work_record",
  "title":"2026Q3 报表生成任务",
  "summary":"产出季度报表.xlsx，口径按含税算；源数据来自 ERP 导出",
  "path":"D:\\work\\report-2026",
  "happened_at":"2026-10-15",
  "source":"agent",
  "score":5.8
}],"total":12}
```

描述性查询的语义召回由**二期向量检索**补足（查询文本本地嵌入 → 向量相似度），不走 LLM 改写。

## Tool 设计（3 个，进 tool 过滤体系）

| tool | 用途 | 关键参数 |
|---|---|---|
| `knowledge_search` | 统一查历史知识 | `query`（自然语言）、`type?`、`days?`、`limit?`、`mode?`（hybrid/keyword/vector，默认 hybrid） |
| `knowledge_remember` | 主动记一条知识 | `content`、`title?`、`type?`（默认 note）、`path?`、`tags?` |
| `knowledge_refresh` | 刷新摄取 | `scope`（files/content/all）、`root?` |

- 实现照 `chat-tools.ts` 模式：`KnowledgeToolsSkill implements Skill`，description 明确触发时机（"查找历史知识、过去的结论、文件位置、以往工作记录时"）
- 注册进 `tool-config.ts` / tool-selector，默认对 chat + 六个 Gateway 开启；custom-agent 工具过滤可裁剪
- 返回紧凑（≤8 条、每条 summary 一行），防止撑爆上下文

## 界面入口（菜单规划）

**检索的主入口是 tool（chat/agent 自动调用），页面只是管理与人工浏览入口。**

- **侧边栏主菜单**新增「知识库」，位于「技能」与「应用」之间（与技能/应用同级的"资源类"能力）：

  ```
  聊天
  任务
  技能
  知识库   ← 新增 (icon: BookOpen, 路由 /knowledge)
  应用
  定时任务
  ────
  模型 / 设置
  ```

- **路由命名**：现有 `/knowledge`（`pages/knowledge.tsx`，UI 页面知识/能力学习，当前是无菜单入口的孤儿路由）改名 `/page-knowledge` 并挪进「高级」组（它本质是 agent 辅助知识）；`/knowledge` 让给历史知识库。
- **页面内容**（`src/pages/knowledge/` 拆分组件）：
  1. 顶部搜索框 —— 直接调 `knowledge_search` 同款管线，人工验证检索效果
  2. 条目列表 —— 按 type 分组/过滤（fact / work_record / decision / file / note），显示 source、happened_at、热度
  3. 索引管理 —— 来源开关（file/chat/agent/doc）、扫描范围配置（kb_scan_roots）、`knowledge_refresh` 手动触发、条目数/上次扫描时间、清空
- **设置页不重复放管理面板**，最多留一行"知识库 → 前往管理"跳转；管理集中在知识库页，避免两处入口漂移。
- **chat 内隐式入口**：`knowledge_search` 返回的 `path` 字段由消息渲染层变成可点击文件链接（复用现有文件打开能力），不新增 UI。

## 边界与风险

| 风险 | 应对 |
|---|---|
| 与 long_term_memory 职责混淆 | "查 vs 注入"分工写死在 tool description 里，LLM 自然分流 |
| 知识条目膨胀/低质 | 摄取纯原文不做扩写；file 类不进 content 不膨胀；archived 机制 |
| 中文检索不准 | trigram 子串 + title token 兜底；二期向量检索补语义召回 |
| 隐私 | 本地 SQLite 不出网；嵌入模型本地运行；设置页可排除扫描目录/来源，一键清空 |
| Web 模式无 Tauri | file-scanner 降级（backend 端点包装或仅 manual/agent 来源） |

## 分期

**一期（核心检索闭环）**
1. `kb_items` 建表 + `src/services/knowledge-base/`（types/query/indexer/service）
2. adapter：file-scanner（Rust `kb_scan.rs` 流式扫描 + 增量）+ manual
3. tool：`knowledge_search` / `knowledge_remember` / `knowledge_refresh` + SKILL.md + 注册
4. agent-artifact 摄取挂钩（task-memory 收口处）
5. 设置页：知识库管理（来源开关、扫描范围、条目数、清空）

**二期（向量检索 + 内容级召回）—— 已落地**
- ✅ 本地嵌入模型（vector/embedding-engine.ts）：bge-small-zh-v1.5 q8（512 维），Transformers.js WebGPU/WASM，revision 钉死（75c43b069aac），国内 hf-mirror 镜像下载 + 浏览器缓存（下载一次后零联网）
- ✅ 向量索引：kb_chunks 表（base64 Float32Array）+ 内存向量缓存暴力余弦（≤5 万 chunk <50ms，quality 加权）
- ✅ 内容抽取（content/）：文本类直读 + docx/xlsx/pptx 走 python 桥抽纯文本（doc_code_exec）
- ✅ 结构感知分段（vector/chunker.ts）：Markdown 标题树/代码函数级/JSON key/CSV 行组/纯文本句子边界，碎片合并，embedInput 带标题路径上下文前缀
- ✅ 入库质量体检（vector/quality.ts）：碎片/噪声/截断检测 + 文件黑名单 + quality 评分进检索打分
- ✅ 检索管线升级（query.ts）：关键词 + 向量双路 RRF 融合（k=60）+ 邻块扩展摘录 + 同条目折叠；模型未就绪自动退化纯关键词
- ✅ 增量索引（content-indexer.ts）：content_fp 变更检测 + model_id 变更自动重建队列
- ⬜ 检索命中热度 → 升格 long_term_memory 的联动（三期）

**三期（按需）**
- 目录 watcher 增量、Windows Search / Everything 联动
- 知识图谱式关联（tags 实体展开："报表项目"牵出全部相关条目）
