---
name: knowledge-tools
description: >-
  Local knowledge base tools: search historical knowledge (facts, past work
  records, decisions, file/project locations, notes), remember new knowledge,
  and refresh the file index. This skill should be used when the user asks
  where a file or project is, what was done before, which approach was chosen,
  or any question about past context not present in the current conversation.
license: MIT
compatibility: Requires Tauri v2+ (file scan); search/remember work everywhere
usage: |-
  ## Quick Start

  - **Find a file**: knowledge_search({query: "季度报表 excel"}) — file locations
  - **Past work**: knowledge_search({query: "调度器重构", type: "work_record"})
  - **Remember**: knowledge_remember({content, type?, path?, tags?}) — save knowledge
  - **Re-index**: knowledge_refresh({root?}) — re-scan file locations

  ## When to use

  - Before blindly searching the filesystem or asking the user where something is
  - Before redoing work that may have been done before
  - Personal preferences → agent_memory_update; raw past messages → search_chat_history

tools:
  - name: knowledge_search
    menu: inline
    description: >-
      Search the local knowledge base for historical knowledge: file/project
      locations, past work records, decisions and lessons, facts and notes.
      Returns typed results with path/time/source.
    parameters:
      type: object
      properties:
        query:
          type: string
          description: Natural language query or keywords, e.g. "季度报表 excel 放哪了"
        type:
          type: string
          enum: [fact, work_record, decision, file, doc, note, all]
          description: Knowledge type filter — fact/work_record/decision/file/doc/note/all (default all)
        days:
          type: number
          description: Only search knowledge from the last N days
        limit:
          type: number
          description: Max results (default 8, max 30)
        mode:
          type: string
          enum: [hybrid, keyword, vector]
          description: Retrieval mode — hybrid=keyword+semantic fusion (default), keyword=exact tokens, vector=semantic only
      required: [query]
    returns: '{"results":[{"type":"...","title":"...","summary":"...","path":"...","happened_at":"...","source":"...","score":number,"snippet":"...","match_type":"keyword|vector|both"}],"total":number}'

  - name: knowledge_remember
    description: >-
      Record a piece of knowledge into the local knowledge base for future
      retrieval. Use for facts, decisions, file locations, work records.
    parameters:
      type: object
      properties:
        content:
          type: string
          description: Knowledge content (full description, matched during retrieval)
        title:
          type: string
          description: Short title (optional, defaults to first line of content)
        type:
          type: string
          enum: [fact, work_record, decision, file, doc, note]
          description: Knowledge type (default note; auto file when path given)
        path:
          type: string
          description: Associated file/directory absolute path (optional)
        tags:
          type: array
          items:
            type: string
          description: Tags — project name, entities (optional)
      required: [content]
    returns: '{"id":number}'

  - name: knowledge_refresh
    description: >-
      Refresh the knowledge base index. scope=files re-scans configured
      directories for file locations; scope=content (re)builds the vector
      index over file contents for semantic search. Use when search results
      look stale after files moved, or after adding many new documents.
    parameters:
      type: object
      properties:
        scope:
          type: string
          enum: [files, content, all]
          description: Refresh scope — files=location scan (default), content=vector content index, all=both
        root:
          type: string
          description: Scan only this root (optional, default all configured roots; scope=files only)
    returns: 'file scan: {"total":number,"missing":number,"archived":number}; content: {"indexed":number,"chunks":number,"failed":number}'

x-i18n:
  name_cn: 知识库工具
  description_cn: 本地历史知识库工具：检索历史知识（事实、过往工作记录、决策经验、文件位置、笔记），记录新知识，刷新索引。当用户询问文件/项目在哪、以前做过什么、或任何当前对话之外的历史上下文时使用。
  category_cn: 系统
  tools:
    knowledge_search:
      name_cn: 检索知识库
      description_cn: 检索本地历史知识库：文件/项目位置、过往工作记录、决策经验、事实与笔记。
    knowledge_remember:
      name_cn: 记录知识
      description_cn: 把一条知识写入本地知识库供未来检索。
    knowledge_refresh:
      name_cn: 刷新知识库索引
      description_cn: 重新扫描已配置目录的文件位置索引。
---
