# feature-bundle — feature.json 功能包格式规格

> 已落地（SELF_CONTROL_PLAN STEP 5）：`feature_install` / `feature_uninstall` / `feature_list` 在 `src/skills/app-evolve.ts`。
> 本规格与实现冲突时以本规格为准并回改实现。
> 相关：`docs/specs/agent-prompt.md`（skills 内 prompt 规范）、`docs/specs/task-config.md`（tasks 字段格式）。

## 1. 功能包 = 一个目录

```
my-feature/
├── feature.json          # 清单（必须）
├── skills/               # 技能文件（可选）
│   ├── my-skill.md       #   SKILL.md 格式技能定义
│   └── my-skill.js       #   技能级 JS 实现（可选，对应 implementation）
└── ...                   # 其他资源（暂不支持，预留）
```

## 2. feature.json 格式

```jsonc
{
  "name": "邮件助手",              // 必填。功能包唯一标识（与 version 一起做幂等键）
  "version": "1.0.0",             // 必填。语义化版本
  "description": "定时检查邮箱并摘要", // 必填。一句话说明

  "skills": [                     // 可选。要安装的技能
    {
      "md": "skills/mail-check.md",  // 必填。SKILL.md 路径（相对包根）
      "js": "skills/mail-check.js"   // 可选。JS 实现路径（skill 级 implementation）
    }
  ],

  "promptOverrides": {            // 可选。系统提示覆盖（依赖 STEP 6 能力，未就绪时跳过并警告）
    "chat": "在 chat 场景提示词正文上的覆盖文本"
  },

  "tasks": [                      // 可选。调度任务，格式 = docs/specs/task-config.md 的 TaskConfig
    {
      "name": "每小时查邮件",
      "enabled": true,
      "trigger": { "type": "timer", "intervalMs": 3600000, "cooldownMs": 0 },
      "action": { "type": "agent_execute", "goalTemplate": "检查收件箱并摘要未读邮件" }
    }
  ]
}
```

### 字段约束

| 字段 | 约束 |
|---|---|
| name | 非空字符串；同 name+version 视为同一功能包（幂等键） |
| version | 非空字符串 |
| skills[].md | 必须是合法 SKILL.md（YAML frontmatter 含 name/description；解析失败整包拒装） |
| skills[].js | JS 函数体（`new Function(params, skill, executor)` 沙箱），出现 `eval`/`Function`/`fetch`/`require`/`invoke` 字样时要求确认 |
| promptOverrides | key 必须是 system-prompts.json 已有的场景 key（见 docs/specs/system-prompt-structure.md），否则警告跳过 |
| tasks | 必须符合 task-config.md 判别联合；非法任务跳过并报告，不阻断其他组件安装 |

## 3. 安装语义（feature_install）

1. 解析 feature.json → 校验（name/version 必填、skills 的 md 可解析、tasks 合法）。
2. **幂等**：`feature_installs` 表已有同 name+version → 返回 `already_installed`，不重复装。
3. 逐组件安装：skills → `createSkill` + executor 注册；tasks → `scheduledTaskManager.create`；promptOverrides → 写 `system_prompt_overrides` 表（STEP 6 未就绪则跳过并警告）。
4. 记账：`feature_installs(name, version, installed_at, manifest_json)` 表（STEP 5 建）。
5. 危险等级：`self-modify`（走 runSelfAdmin，需用户确认）。

## 4. 卸载语义（feature_uninstall）

1. **保护**：内置技能（skill id 在内置清单内）拒绝卸载，提示改用 `toggle_skill`。
2. **引用检查**：被自定义 Agent 的 toolNames 引用时，返回引用清单，要求先改 Agent。
3. 逆序卸载：tasks（按装入逆序删除）→ promptOverrides（删覆盖行）→ skills（`deleteSkill` + executor 注销）。
4. 删除 `feature_installs` 记录。危险等级：`dangerous`。

## 5. 最小可装包示例

```json
{
  "name": "hello-feature",
  "version": "0.0.1",
  "description": "最小功能包示例",
  "skills": [{ "md": "skills/hello.md" }]
}
```

`skills/hello.md` = 一份含 name/description/tools 的标准 SKILL.md 即可（见 src/skills/definitions/ 任意样例）。

## 6. 边界（明确不支持）

- 不支持包间依赖、不支持子目录以外的网络资源。
- 不支持覆盖/替换内置技能（name 撞内置 id 时拒绝）。
- `promptOverrides` 只替换正文段，不改协议段（{menu}/工具协议强制注入，见 system-prompt-structure.md）。
