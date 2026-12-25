// Built-in skill: Knowledge base tools — search / remember / refresh.
// 本地历史知识库（kb_items）的 tool 入口：
//   knowledge_search   — 统一检索历史知识（事实/工作记录/决策/文件位置/笔记）
//   knowledge_remember — 主动记录一条知识
//   knowledge_refresh  — 刷新摄取（文件扫描等）
// 设计文档: docs/KNOWLEDGE_BASE_DESIGN.md

import type { Skill, SkillTool, SkillResult } from './skill';
import { SkillOk, SkillFail } from './skill';
import { getKnowledgeBase } from '@/services/knowledge-base';
import type { KbType } from '@/services/knowledge-base';

export class KnowledgeToolsSkill implements Skill {
  id = 'knowledge_tools';
  name = 'Knowledge Tools';
  nameCn = '知识库工具';
  category = 'System';
  categoryCn = '系统';
  description = 'Local knowledge base tools: search historical knowledge (facts, past work records, decisions, file locations, notes), remember new knowledge, and refresh the index. Use knowledge_search when the user asks where a file/project is, what was done before, or any question about past context not in the current conversation.';
  descriptionCn = '本地知识库工具：检索历史知识（事实、过往工作记录、决策经验、文件位置、笔记），记录新知识，刷新索引。当用户询问文件/项目在哪、以前做过什么、或任何当前对话之外的历史上下文时使用。';

  tools: SkillTool[] = [
    // ── knowledge_search ──
    {
      name: 'knowledge_search',
      menu: 'inline',
      description: 'Search the local knowledge base for historical knowledge: file/project locations ("where is the report file"), past work records ("what did we do for X"), decisions and lessons ("which approach did we choose"), facts and notes. Returns typed results with path/time/source. Use this BEFORE searching the filesystem blindly or asking the user.',
      nameCn: '检索知识库',
      descriptionCn: '检索本地历史知识库：文件/项目位置（"报表文件在哪"）、过往工作记录（"之前 XX 做了什么"）、决策经验（"当时选了什么方案"）、事实与笔记。返回带类型/时间/来源的结果。在盲目搜索文件系统或反问用户之前先用它。',
      returns: '{"results":[{"id":number,"type":"file/work_record/decision/fact/note","title":"...","summary":"...","path":"...|null","happenedAt":"...|null","source":"...","score":number,"status":"...","snippet?":"...","matchType?":"keyword/vector/both"}],"total":number}',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '自然语言查询或关键词，如 "季度报表 excel 放哪了"、"调度器重构"' },
          type: { type: 'string', enum: ['fact', 'work_record', 'decision', 'file', 'doc', 'note', 'all'], description: '知识类型过滤：fact=事实, work_record=工作记录, decision=决策经验, file=文件位置, doc=文档要点, note=笔记, all=全部（默认）' },
          days: { type: 'number', description: '只检索最近 N 天的知识' },
          limit: { type: 'number', description: '返回条数（默认 8，最大 30）' },
          mode: { type: 'string', enum: ['hybrid', 'keyword', 'vector'], description: '检索模式：hybrid=关键词+语义双路融合（默认）, keyword=纯关键词, vector=纯语义' },
        },
        required: ['query'],
      },
    },
    // ── knowledge_remember ──
    {
      name: 'knowledge_remember',
      description: 'Record a piece of knowledge into the local knowledge base for future retrieval. Use when the user states an important fact, decision, file location, or asks to remember something that is not a personal preference (personal preferences go to agent_memory_update).',
      nameCn: '记录知识',
      descriptionCn: '把一条知识写入本地知识库供未来检索。当用户陈述重要事实、决策、文件位置，或要求记住某事时使用（个人偏好类用 agent_memory_update）。',
      returns: '{"id":number}',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '知识内容（完整描述，检索时会匹配）' },
          title: { type: 'string', description: '简短标题（可选，缺省取内容首行）' },
          type: { type: 'string', enum: ['fact', 'work_record', 'decision', 'file', 'doc', 'note'], description: '知识类型（默认 note；给了 path 且未给 type 时自动判为 file）' },
          path: { type: 'string', description: '关联的文件/目录绝对路径（可选）' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签：项目名、实体等（可选）' },
        },
        required: ['content'],
      },
    },
    // ── knowledge_refresh ──
    {
      name: 'knowledge_refresh',
      description: 'Refresh the knowledge base index. scope=files: re-scan configured directories for file locations. scope=content: (re)index file contents into the vector index for semantic search. Use when the user just moved/created files and search results look stale, or asks to rebuild the index.',
      nameCn: '刷新知识库索引',
      descriptionCn: '刷新知识库索引。scope=files：重新扫描已配置目录的文件位置；scope=content：把文件内容（重新）接入向量索引供语义检索。当用户刚移动/创建了文件而检索结果过时，或要求重建索引时使用。',
      returns: '{"total":number,"missing":number,"archived":number} 或 {"indexed":number,"chunks":number,"failed":number}',
      parameters: {
        type: 'object',
        properties: {
          scope: { type: 'string', enum: ['files', 'content', 'all'], description: '刷新范围：files=文件位置扫描（默认）, content=内容向量索引, all=两者' },
          root: { type: 'string', description: '只扫描指定根目录（可选，缺省扫描全部已配置目录，仅 scope=files 生效）' },
        },
      },
    },
  ];

  async execute(toolName: string, params: Record<string, unknown>): Promise<SkillResult> {
    switch (toolName) {
      case 'knowledge_search':
        return this.handleSearch(params);
      case 'knowledge_remember':
        return this.handleRemember(params);
      case 'knowledge_refresh':
        return this.handleRefresh(params);
      default:
        return SkillFail(`knowledge_tools: unknown tool ${toolName}`);
    }
  }

  // ── knowledge_search handler ──

  private async handleSearch(params: Record<string, unknown>): Promise<SkillResult> {
    const query = (params['query'] as string | undefined)?.trim();
    if (!query) return SkillFail('knowledge_search: query is required.');
    const type = params['type'] as KbType | 'all' | undefined;
    const days = params['days'] as number | undefined;
    const limit = params['limit'] as number | undefined;
    const mode = params['mode'] as 'hybrid' | 'keyword' | 'vector' | undefined;

    try {
      const kb = getKnowledgeBase();
      const { results, total } = await kb.search({ query, type, days, limit, mode });
      if (results.length === 0) {
        return SkillOk(`No knowledge found for "${query}". Consider knowledge_remember if the user just stated something worth remembering, or knowledge_refresh if files may have moved.`);
      }
      const summary = `Found ${results.length}/${total} knowledge item(s):\n` +
        results.map((r, i) => {
          const date = r.happenedAt ? ` (${r.happenedAt.slice(0, 10)})` : '';
          const snippet = r.snippet ? `\n   ${r.snippet}` : '';
          return `${i + 1}. [${r.type}] ${r.title}${date}\n   ${r.summary}${snippet}`;
        }).join('\n');
      return SkillOk(summary, { results, total });
    } catch (e) {
      return SkillFail(`knowledge_search failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── knowledge_remember handler ──

  private async handleRemember(params: Record<string, unknown>): Promise<SkillResult> {
    const content = (params['content'] as string | undefined)?.trim();
    if (!content) return SkillFail('knowledge_remember: content is required.');
    try {
      const kb = getKnowledgeBase();
      const id = await kb.remember({
        content,
        title: params['title'] as string | undefined,
        type: params['type'] as string | undefined,
        path: params['path'] as string | undefined,
        tags: params['tags'] as string[] | undefined,
      });
      if (id == null) return SkillFail('knowledge_remember: failed to persist.');
      return SkillOk(`Knowledge saved (id=${id}).`, { id });
    } catch (e) {
      return SkillFail(`knowledge_remember failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ── knowledge_refresh handler ──

  private async handleRefresh(params: Record<string, unknown>): Promise<SkillResult> {
    const root = params['root'] as string | undefined;
    const scope = (params['scope'] as string | undefined) ?? 'files';
    try {
      const kb = getKnowledgeBase();
      const messages: string[] = [];

      if (scope === 'files' || scope === 'all') {
        const res = await kb.refresh({ scope: 'files', root });
        if (!res.ok) return SkillFail(`knowledge_refresh failed: ${res.error ?? 'unknown error'}`);
        messages.push(`File index: ${res.total} upserted, ${res.missing} missing, ${res.archived} archived.`);
      }
      if (scope === 'content' || scope === 'all') {
        const res = await kb.indexContentBatch({ limit: 500 });
        messages.push(`Content index: ${res.indexed} item(s) indexed (${res.chunks} chunks), ${res.skipped} skipped, ${res.failed} failed.`);
        if (res.errors.length > 0) {
          messages.push(`Errors: ${res.errors.slice(0, 3).map(e => `${e.title}(${e.reason})`).join('; ')}`);
        }
      }
      return SkillOk(messages.join('\n'), { scope });
    } catch (e) {
      return SkillFail(`knowledge_refresh failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
