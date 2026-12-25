'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Search } from 'lucide-react';
import type { SkillTool } from '@/skills/skill';
import { getBuiltinExecutor } from '@/skills/builtin-executor';
import { useSettingsStore } from '@/stores/settings-store';
import { useT } from '@/i18n/strings';

interface ToolSelectorPanelProps {
  tools: SkillTool[];
  selected: Set<string>;
  setSelected: (tools: Set<string>) => void;
  onClose: () => void;
  compact?: boolean;
  onSaveGroup?: (name: string, tools: Set<string>) => void;
  /** 当前选中的分组名，有则预填名称且保存为更新 */
  editingGroupName?: string;
}

// Group tools by category for the tool selector panel.
// 分组单位 = skill（从 executor 注册表反查），不再维护手工工具名名单。
// Only includes actually registered tool names (stale aliases removed).

/** toolName → 分组 key（skill id）＋标签（skill 中文名），由 executor.allSkills 推导 */
function buildSkillGroupIndex(): { groupOf: (toolName: string) => string; labelOf: (group: string) => string } {
  const groupOfMap = new Map<string, string>();
  const labelOfMap = new Map<string, string>();
  try {
    for (const skill of getBuiltinExecutor().allSkills) {
      labelOfMap.set(skill.id, skill.nameCn || skill.name);
      for (const t of skill.tools) {
        if (!groupOfMap.has(t.name)) groupOfMap.set(t.name, skill.id);
      }
    }
  } catch { /* executor 未初始化 → 全部落到 other */ }
  return {
    groupOf: (name: string) => groupOfMap.get(name) || name.split('_')[0] || 'other',
    labelOf: (group: string) => labelOfMap.get(group) || `📌 ${group}`,
  };
}

function getGroupLabel(group: string, labelOf: (g: string) => string): string {
  return labelOf(group);
}

export function ToolSelectorPanel({ tools, selected, setSelected, onClose, compact, onSaveGroup, editingGroupName }: ToolSelectorPanelProps) {
  const t = useT();
  const storeLocale = useSettingsStore((s) => s.locale);
  const isZh = storeLocale === 'zh' || !storeLocale;
  const { disabledTools } = useSettingsStore();
  const groupNameRef = useRef<HTMLInputElement>(null);
  const [groupName, setGroupName] = useState(editingGroupName ?? '');

  const enabledTools = useMemo(() => tools.filter((tool) => !disabledTools.has(tool.name)), [tools, disabledTools]);

  // Filter selected against enabledTools to prune stale tool names
  const validNames = useMemo(() => new Set(enabledTools.map(t => t.name)), [enabledTools]);
  const [localSelected, setLocalSelected] = useState<Set<string>>(() => new Set([...selected].filter(n => validNames.has(n))));
  const [search, setSearch] = useState('');
  useEffect(() => {
    setLocalSelected(new Set([...selected].filter(n => validNames.has(n))));
  }, [selected, validNames]);

  const toggleLocal = (name: string) => {
    setLocalSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const toggleGroup = (groupTools: SkillTool[]) => {
    setLocalSelected((prev) => {
      const next = new Set(prev);
      const allChecked = groupTools.every(t => next.has(t.name));
      for (const t of groupTools) {
        if (allChecked) next.delete(t.name);
        else next.add(t.name);
      }
      return next;
    });
  };

  const selectAll = () => setLocalSelected(new Set(filteredTools.map((t) => t.name)));
  const clearAll = () => setLocalSelected(new Set());

  const handleConfirm = () => {
    setSelected(localSelected);
    onClose();
  };

  // Filter by search
  const filteredTools = useMemo(() => {
    if (!search.trim()) return enabledTools;
    const q = search.toLowerCase();
    return enabledTools.filter(t =>
      t.name.toLowerCase().includes(q) ||
      t.description.toLowerCase().includes(q) ||
      (t.nameCn && t.nameCn.includes(q)) ||
      (t.descriptionCn && t.descriptionCn.includes(q))
    );
  }, [enabledTools, search]);

  // Group filtered tools — 分组来自 executor 注册表（skill 即分组）
  const skillGroupIndex = useMemo(() => buildSkillGroupIndex(), []);
  const grouped = useMemo(() => {
    const map = new Map<string, SkillTool[]>();
    for (const tool of filteredTools) {
      const group = skillGroupIndex.groupOf(tool.name);
      if (!map.has(group)) map.set(group, []);
      map.get(group)!.push(tool);
    }
    return map;
  }, [filteredTools, skillGroupIndex]);

  if (enabledTools.length === 0) {
    return (
      <div className="px-3 py-2 text-[12px] text-zinc-400 dark:text-zinc-500 border-t border-zinc-100 dark:border-zinc-800">
        {t('skills.noTools')}
      </div>
    );
  }

  return (
    <div className="border-t border-zinc-100 dark:border-zinc-800">
      {/* Search + actions */}
      <div className="flex items-center gap-2 px-3 py-1.5">
        <div className="relative flex-1">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isZh ? '搜索工具...' : 'Search tools...'}
            className="w-full pl-6 pr-2 py-1 text-[11px] bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-md focus:outline-none focus:ring-1 focus:ring-blue-500 text-zinc-800 dark:text-zinc-200"
          />
        </div>
        <button
          onClick={selectAll}
          className="text-[11px] text-blue-500 hover:text-blue-600 dark:hover:text-blue-400 shrink-0"
        >
          {t('toolmode.selectAll') || 'All'}
        </button>
        <span className="text-zinc-300 dark:text-zinc-600">|</span>
        <button
          onClick={clearAll}
          className="text-[11px] text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300 shrink-0"
        >
          {t('toolmode.clearAll') || 'Clear'}
        </button>
        <span className="text-[11px] text-zinc-400 dark:text-zinc-500 shrink-0">
          {localSelected.size}/{enabledTools.length}
        </span>
        <button
          onClick={handleConfirm}
          className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-blue-500 text-white hover:bg-blue-600 dark:bg-blue-600 dark:hover:bg-blue-500 transition-colors shrink-0"
        >
          {t('common.confirm') || 'Confirm'}
        </button>
      </div>

      {/* Grouped tool list — 3 columns (2 in compact) */}
      <div className={`${compact ? 'max-h-40' : 'max-h-52'} overflow-y-auto px-2 pb-1`}>
        {[...grouped.entries()].map(([group, groupTools]) => {
          const allChecked = groupTools.every(t => localSelected.has(t.name));
          const someChecked = groupTools.some(t => localSelected.has(t.name));
          return (
          <div key={group} className="mb-1.5">
            <div
              className="flex items-center gap-1.5 px-1 py-0.5 cursor-pointer select-none"
              onClick={() => toggleGroup(groupTools)}
            >
              <input
                type="checkbox"
                checked={allChecked}
                ref={el => { if (el) el.indeterminate = someChecked && !allChecked; }}
                readOnly
                className="w-3 h-3 rounded"
              />
              <span className="text-[10px] font-semibold text-zinc-400 dark:text-zinc-500 uppercase tracking-wider">
                {getGroupLabel(group, skillGroupIndex.labelOf)}
              </span>
              <span className="text-[9px] text-zinc-300 dark:text-zinc-600">
                {groupTools.filter(t => localSelected.has(t.name)).length}/{groupTools.length}
              </span>
            </div>
            <div className={`grid ${compact ? 'grid-cols-2' : 'grid-cols-3'} gap-x-1 gap-y-0.5`}>
              {groupTools.map((tool) => {
                const displayName = (isZh && tool.nameCn) || tool.name;
                const isChecked = localSelected.has(tool.name);
                return (
                  <label
                    key={tool.name}
                    className={`flex items-center gap-1 py-1 px-1.5 rounded cursor-pointer transition-colors ${
                      isChecked
                        ? 'bg-blue-50 dark:bg-blue-900/30'
                        : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleLocal(tool.name)}
                      className="w-3 h-3 rounded shrink-0"
                    />
                    <span className="text-[11px] text-zinc-700 dark:text-zinc-300 truncate">{displayName}</span>
                  </label>
                );
              })}
            </div>
          </div>
          );
        })}
        {filteredTools.length === 0 && search && (
          <div className="px-2 py-3 text-[11px] text-zinc-400 dark:text-zinc-500 text-center">
            {isZh ? '没有匹配的工具' : 'No matching tools'}
          </div>
        )}
      </div>

      {/* Save as Group */}
      {onSaveGroup && localSelected.size > 0 && (
        <div className={`flex items-center gap-1.5 border-t border-zinc-100 dark:border-zinc-800 ${compact ? 'px-2 py-1' : 'px-3 py-1.5'}`}>
          <input
            ref={groupNameRef}
            type="text"
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && groupName.trim()) {
                onSaveGroup(groupName.trim(), localSelected);
                setGroupName('');
              }
            }}
            placeholder={t('toolmode.saveGroupName')}
            className={`flex-1 bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded focus:outline-none focus:ring-1 focus:ring-purple-500 text-zinc-800 dark:text-zinc-200 ${compact ? 'px-2 py-0.5 text-[10px]' : 'px-2 py-1 text-[11px]'}`}
          />
          <button
            onClick={() => {
              if (groupName.trim()) {
                onSaveGroup(groupName.trim(), localSelected);
                setGroupName('');
              }
            }}
            disabled={!groupName.trim()}
            className={`rounded font-medium bg-purple-500 text-white hover:bg-purple-600 disabled:opacity-40 transition-colors shrink-0 ${compact ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-1 text-[12px]'}`}
          >
            {editingGroupName ? t('toolmode.updateGroup') : t('toolmode.saveGroup')}
          </button>
        </div>
      )}
    </div>
  );
}
