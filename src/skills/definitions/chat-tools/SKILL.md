---
name: chat-tools
description: >-
  Chat utility tools: memory management, chat history search, long-term memory
  recall, and agent control (think, request_user_input, finalize,
  store_experience). This skill should be used when the AI needs to remember
  user preferences, search conversation history, recall past experiences, pause
  for user input, or mark a task as complete.
license: MIT
compatibility: Requires Tauri v2+
usage: |-
  ## Quick Start

  - **Remember**: agent_memory_update({action: "update", content, importance}) — save user fact
  - **Search history**: search_chat_history({keyword, days?}) — find past conversations
  - **Delete messages**: delete_chat_messages({message_ids, conversation_id?})
  - **Recall**: recall_memory({keyword, type?, days?}) — search long-term memory
  - **Compact context**: compact_context({keep_recent?, focus?}) — compress old history so long chats can continue
  - **Pause for input**: request_user_input({message, fields}) — wait for user response
  - **Think**: think({thought}) — record internal reasoning before action
  - **Finalize**: finalize({summary}) — mark task complete
  - **Propose project**: propose_project_plan({goal, kind, project_prompt, tools}) — submit a project plan
  - **Store experience**: store_experience({category, goal, importance, ...}) — save for future

tools:
  - name: agent_memory_update
    menu: inline
    description: >-
      Update the agent long-term memory. Use this to remember user preferences,
      facts, and important context for future conversations. Records are stored
      as user_profile type and persist permanently.
    parameters:
      type: object
      properties:
        action:
          type: string
          enum: [update, delete]
          description: Action — update (add/update) or delete (remove). Default is update.
        content:
          type: string
          description: Memory content describing the user preference or fact
        reason:
          type: string
          description: Why this memory is important to record
        importance:
          type: number
          description: Importance score 1–10 (default 8)
        memory_id:
          type: string
          description: Required for delete action — the memory ID to remove
    returns: '{"memory":{"id":"...","content":"...","importance":number}}'

  - name: search_chat_history
    menu: inline
    description: >-
      Search historical chat messages across all conversations. At least one
      filter (keyword, conversation_id, days, or date) is required.
    parameters:
      type: object
      properties:
        keyword:
          type: string
          description: Search keyword (fuzzy LIKE match)
        conversation_id:
          type: string
          description: Filter by specific conversation ID
        role:
          type: string
          enum: [user, assistant]
          description: Filter by message role
        days:
          type: number
          description: Only include messages from last N days
        date:
          type: string
          description: Search from a specific date, e.g. "2026-06-22"
        date_from:
          type: string
          description: Search from this date onwards
        date_to:
          type: string
          description: Search up to this date
        limit:
          type: number
          description: Max results (default 20, max 50)
    returns: '{"messages":[{"conversation_title":"...","role":"user/assistant","content":"...","timestamp":"..."}],"total":number}'

  - name: delete_chat_messages
    description: >-
      Delete specific chat messages or clear an entire conversation. Use
      message_ids to delete specific messages, or conversation_id + mode=
      "conversation" to clear all messages. Irreversible — use with caution.
    parameters:
      type: object
      properties:
        message_ids:
          type: array
          items:
            type: string
          description: IDs of messages to delete
        conversation_id:
          type: string
          description: Conversation ID to clear (with mode="conversation")
        mode:
          type: string
          enum: [messages, conversation]
          description: '"messages" for specific IDs, "conversation" to clear all'
    returns: '{"deleted_count":number}'

  - name: recall_memory
    menu: inline
    description: >-
      Search long-term memory for user profile info, task history, agent
      heuristics, task workflows, and task experiences. Use this to recall
      user preferences, past projects, lessons learned, and reusable patterns.
    parameters:
      type: object
      properties:
        keyword:
          type: string
          description: Search keyword (fuzzy match)
        type:
          type: string
          enum: [user_profile, task_history, agent_heuristic, task_workflow, task_experience, all]
          description: Memory type — all (default) or specific type
        days:
          type: number
          description: Only search recent N days
        limit:
          type: number
          description: Max results (default 10, max 30)
    returns: '{"memories":[{"type":"...","content":"...","importance":number}],"total":number}'

  - name: compact_context
    menu: inline
    description: >-
      Compress older conversation history into a summary to free context space,
      so long chats can continue. The most recent messages (default 20) stay
      intact; everything older is archived and replaced by one summary message.
      Originals are archived and restorable. Use when the conversation is long,
      tool outputs are large, or you are near the context limit.
    parameters:
      type: object
      properties:
        keep_recent:
          type: number
          description: How many of the most recent messages to keep intact (default 20, min 4, max 60)
        focus:
          type: string
          description: What the summary MUST preserve — current goal, hard constraints, open items, key facts
    returns: '{"compacted":boolean,"folded_count":number,"kept_count":number,"before_tokens":number,"after_tokens":number,"archive_id":"..."}'

  - name: think
    menu: inline
    description: >-
      Record internal reasoning before taking action. Use this to plan
      multi-step tasks, evaluate options, or verify your approach.
    parameters:
      type: object
      properties:
        thought:
          type: string
          description: Your internal reasoning and analysis
      required: [thought]

  - name: request_user_input
    menu: inline
    description: >-
      Ask the user for input when you encounter a login form, password prompt,
      captcha, payment page, or any situation requiring information only the
      user can provide. Do NOT use this if the user already told you what to
      enter.
    parameters:
      type: object
      properties:
        message:
          type: string
          description: Explain what input is needed and why
        fields:
          type: array
          items:
            type: object
            properties:
              label: { type: string, description: 'Field label (e.g. "Email", "Password")' }
              key: { type: string, description: Field identifier for the response }
              type: { type: string, enum: [text, password], description: Input type }
            required: [label, key]
          description: Fields to present to the user
      required: [message]

  - name: finalize
    menu: inline
    description: >-
      Mark the current task as complete and provide a summary of what was
      accomplished. Always call this when you have finished the user's request.
    parameters:
      type: object
      properties:
        summary:
          type: string
          description: Summary of what was accomplished, including key results and important context
      required: [summary]

  - name: propose_project_plan
    description: >-
      Submit a project creation plan. Call this after clarifying the user's
      needs: propose the project goal, kind, project-level prompt, suggested
      tool whitelist, and suggested session breakdown. The frontend will
      present this plan for the user to confirm.
      Prompt writing guide: spec_get("agent-prompt").
    parameters:
      type: object
      properties:
        goal:
          type: string
          description: One-line goal summary
        kind:
          type: string
          description: 'Project kind (free text: writing/research/automation/software/knowledge...)'
        project_prompt:
          type: string
          description: Project-level system prompt text (goal, constraints, style, rules)
        tools:
          type: array
          items:
            type: string
          description: Suggested tool whitelist (tool name array)
        sessions:
          type: array
          items:
            type: object
            properties:
              title: { type: string }
              goal: { type: string }
          description: Suggested session breakdown (phase list)
      required: [goal, kind, project_prompt, tools]

  - name: store_experience
    menu: inline
    description: >-
      Store a reusable experience for future tasks. Two categories — choose
      ONE: "agent_heuristic" (general cross-task behavior rule, importance
      >= 8, max 8 rules total) or "task_workflow" (specific workflow for a
      type of task — fill workflowSteps, toolSignature, triggerPatterns,
      tags carefully). If unsure, skip — most tasks should just finalize.
    parameters:
      type: object
      properties:
        category:
          type: string
          enum: [agent_heuristic, task_workflow]
          description: 'Experience category. agent_heuristic=general behavior rule, task_workflow=specific task workflow'
        goal:
          type: string
          description: One-line summary of what this task accomplished (experience title for retrieval)
        importance:
          type: number
          description: '1-10. agent_heuristic requires >= 8, task_workflow >= 5.'
        tags:
          type: array
          items:
            type: string
          description: Keywords for retrieval (be specific, use domain terms)
        heuristic:
          type: string
          description: '[agent_heuristic only] A concise behavioral rule'
        summary:
          type: string
          description: '[task_workflow only] Brief summary of the workflow (1 sentence)'
        toolSignature:
          type: array
          items:
            type: string
          description: '[task_workflow only] Tools used in this workflow — critical for retrieval'
        triggerPatterns:
          type: array
          items:
            type: string
          description: '[task_workflow only] User query patterns that should trigger this workflow (regex). At least 2 patterns.'
        domain:
          type: string
          description: '[task_workflow only] Domain: web, file, data, document, system, code'
        preconditions:
          type: array
          items:
            type: string
          description: '[task_workflow only] Prerequisites for this workflow'
        workflowSteps:
          type: array
          items:
            type: object
            properties:
              order: { type: number }
              action: { type: string }
              tool: { type: string }
              onFailure: { type: string }
          description: '[task_workflow only] Ordered steps'
        pitfalls:
          type: array
          items:
            type: string
          description: Pitfalls or issues to watch out for

x-i18n:
  name_cn: 对话工具
  description_cn: 对话辅助工具：记忆管理、历史搜索、长期记忆回忆，以及智能体控制（think、request_user_input、finalize）。
  category_cn: 系统
  tools:
    agent_memory_update:
      name_cn: 更新记忆
      description_cn: 更新 Agent 长期记忆，用于记住用户偏好、个人信息和重要上下文。
    search_chat_history:
      name_cn: 搜索历史聊天记录
      description_cn: 搜索所有会话的历史聊天消息，查找过去讨论的内容。
    delete_chat_messages:
      name_cn: 删除聊天记录
      description_cn: 删除指定的聊天消息或清空整个会话。操作不可逆。
    recall_memory:
      name_cn: 回忆长期记忆
      description_cn: 搜索长期记忆中的用户画像、任务历史、行为准则等。
    compact_context:
      name_cn: 压缩上下文
      description_cn: 将较早的对话历史压缩为摘要以释放上下文空间，使长对话可以继续。原文已归档、可恢复。
    think:
      name_cn: 内部思考
      description_cn: 在执行操作前记录推理过程，用于规划多步任务或评估方案。
    request_user_input:
      name_cn: 请求用户输入
      description_cn: 暂停任务并向用户请求特定信息（登录、密码、验证码等）。
    finalize:
      name_cn: 完成任务
      description_cn: 标记当前任务完成并总结成果。
    propose_project_plan:
      name_cn: 提交项目计划
      description_cn: 提交项目创建计划（目标、类型、项目级 prompt、工具白名单、会话划分），前端呈现供用户确认。
    store_experience:
      name_cn: 存储经验
      description_cn: 将复杂/创新任务的执行方案存储为可复用的经验。
---
