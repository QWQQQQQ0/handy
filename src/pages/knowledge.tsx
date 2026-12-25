'use client';

// 知识库管理页 — 人工检索验证 + 条目管理 + 索引管理
// 检索主入口是 knowledge_search tool（chat/agent 自动调用），此页面为管理与人工浏览入口。

import { useState, useEffect, useCallback } from 'react';
import {
  BookOpen, Search, RefreshCw, Trash2, Plus, FolderOpen, Loader2,
  FileText, Briefcase, Lightbulb, StickyNote, File, Layers, Cpu, FilePlus2,
} from 'lucide-react';
import { getKnowledgeBase } from '@/services/knowledge-base';
import type { KbItem, KbSearchResult, KbType } from '@/services/knowledge-base';
import type { KbScanRootRow } from '@/db/types';

interface ContentStats {
  chunks: number;
  stale: number;
  modelId: string;
  modelStatus: string;
  indexedItems: number;
  totalItems: number;
}

const TYPE_META: Record<string, { label: string; icon: React.ReactNode; color: string }> = {
  fact: { label: '事实', icon: <Lightbulb size={14} />, color: 'bg-amber-100 text-amber-700 dark:bg-amber-900 dark:text-amber-300' },
  work_record: { label: '工作记录', icon: <Briefcase size={14} />, color: 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300' },
  decision: { label: '决策经验', icon: <Layers size={14} />, color: 'bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300' },
  file: { label: '文件位置', icon: <File size={14} />, color: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300' },
  doc: { label: '文档要点', icon: <FileText size={14} />, color: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-900 dark:text-cyan-300' },
  note: { label: '笔记', icon: <StickyNote size={14} />, color: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' },
};

export default function KnowledgePage() {
  const [tab, setTab] = useState<'search' | 'items' | 'index'>('search');
  const [busy, setBusy] = useState(false);

  // ── search ──
  const [query, setQuery] = useState('');
  const [searchType, setSearchType] = useState<KbType | 'all'>('all');
  const [results, setResults] = useState<KbSearchResult[]>([]);
  const [searched, setSearched] = useState(false);

  // ── items ──
  const [items, setItems] = useState<KbItem[]>([]);
  const [itemTotal, setItemTotal] = useState(0);
  const [itemType, setItemType] = useState<string>('all');
  const [itemKeyword, setItemKeyword] = useState('');

  // ── index ──
  const [stats, setStats] = useState<{ total: number; byType: Record<string, number>; fts: boolean } | null>(null);
  const [roots, setRoots] = useState<KbScanRootRow[]>([]);
  const [newRoot, setNewRoot] = useState('');
  const [scanMsg, setScanMsg] = useState('');
  const [contentStats, setContentStats] = useState<ContentStats | null>(null);
  const [contentMsg, setContentMsg] = useState('');
  const [embeddingProgress, setEmbeddingProgress] = useState<string>('');

  // ── remember ──
  const [showRemember, setShowRemember] = useState(false);
  const [rememberContent, setRememberContent] = useState('');
  const [rememberType, setRememberType] = useState<KbType>('note');
  const [rememberPath, setRememberPath] = useState('');

  const loadItems = useCallback(async () => {
    const kb = getKnowledgeBase();
    const { items, total } = await kb.listItems({ type: itemType, keyword: itemKeyword || undefined, limit: 100 });
    setItems(items);
    setItemTotal(total);
  }, [itemType, itemKeyword]);

  const loadIndex = useCallback(async () => {
    const kb = getKnowledgeBase();
    setStats(await kb.stats());
    setRoots(await kb.listRoots());
    try { setContentStats(await kb.contentStats()); } catch { /* 向量库未初始化 */ }
  }, []);

  useEffect(() => {
    if (tab === 'items') void loadItems();
    if (tab === 'index') void loadIndex();
  }, [tab, loadItems, loadIndex]);

  const doSearch = async () => {
    if (!query.trim()) return;
    setBusy(true);
    try {
      const kb = getKnowledgeBase();
      const { results } = await kb.search({ query: query.trim(), type: searchType, limit: 20 });
      setResults(results);
      setSearched(true);
    } finally {
      setBusy(false);
    }
  };

  const doRefresh = async (root?: string) => {
    setBusy(true);
    setScanMsg('扫描中…');
    try {
      const kb = getKnowledgeBase();
      const res = await kb.refresh({ scope: 'files', root });
      setScanMsg(res.ok
        ? `完成：${res.total} 条入库，${res.missing} 条标记失效，${res.archived} 条归档`
        : `失败：${res.error ?? '未知错误'}`);
      await loadIndex();
    } finally {
      setBusy(false);
    }
  };

  const doReindexContent = async (full: boolean) => {
    setBusy(true);
    setContentMsg('内容索引中…（首次需下载嵌入模型，请耐心等待）');
    setEmbeddingProgress('');
    try {
      const kb = getKnowledgeBase();
      const opts = {
        onEmbeddingProgress: (p: { message?: string; progress: number | null }) =>
          setEmbeddingProgress(p.message ?? (p.progress != null ? `模型准备中 ${Math.round(p.progress * 100)}%` : '')),
      };
      const res = full ? await kb.reindexContent(opts) : await kb.indexContentBatch({ ...opts, limit: 500 });
      setContentMsg(`完成：${res.indexed} 条已索引（${res.chunks} 分块），${res.skipped} 条跳过，${res.failed} 条失败`);
      if (res.errors.length > 0) {
        setContentMsg(m => `${m}\n失败明细：${res.errors.slice(0, 3).map(e => `${e.title}(${e.reason})`).join('; ')}`);
      }
      await loadIndex();
    } catch (e) {
      setContentMsg(`失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
      setEmbeddingProgress('');
    }
  };

  /** 单文件/多文件加入知识库并建内容索引（用户手动入口） */
  const doAddFiles = async () => {
    // Tauri：系统文件选择器（可多选）；Web 降级：手输路径
    let paths: string[] = [];
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({
        multiple: true,
        title: '选择要加入知识库的文件',
        filters: [
          { name: '可索引文件', extensions: ['txt', 'md', 'json', 'csv', 'log', 'yaml', 'yml', 'ts', 'js', 'py', 'docx', 'xlsx', 'pptx'] },
          { name: '全部文件', extensions: ['*'] },
        ],
      });
      if (!picked) return;
      paths = Array.isArray(picked) ? picked : [picked];
    } catch {
      const input = window.prompt('输入要加入知识库的文件绝对路径（多个用 | 分隔）：');
      if (!input) return;
      paths = input.split('|').map(s => s.trim()).filter(Boolean);
    }
    if (paths.length === 0) return;

    setBusy(true);
    setContentMsg(`处理中 0/${paths.length}…`);
    setEmbeddingProgress('');
    try {
      const kb = getKnowledgeBase();
      let ok = 0, chunks = 0;
      const failures: string[] = [];
      for (let i = 0; i < paths.length; i++) {
        setContentMsg(`处理中 ${i + 1}/${paths.length}：${paths[i].split(/[\\/]/).pop()}…`);
        try {
          const r = await kb.addFileToIndex(paths[i], p =>
            setEmbeddingProgress(p.message ?? (p.progress != null ? `模型准备中 ${Math.round(p.progress * 100)}%` : '')),
          );
          if (r.status === 'indexed') { ok++; chunks += r.chunks; }
          else failures.push(`${paths[i].split(/[\\/]/).pop()}(${r.reason ?? r.status})`);
        } catch (e) {
          failures.push(`${paths[i].split(/[\\/]/).pop()}(${e instanceof Error ? e.message : String(e)})`);
        }
      }
      setContentMsg(`完成：${ok}/${paths.length} 个文件已索引（${chunks} 分块）${failures.length ? `；失败：${failures.slice(0, 3).join('; ')}` : ''}`);
      await loadIndex();
    } finally {
      setBusy(false);
      setEmbeddingProgress('');
    }
  };

  const doRemember = async () => {
    if (!rememberContent.trim()) return;
    setBusy(true);
    try {
      const kb = getKnowledgeBase();
      await kb.remember({
        content: rememberContent.trim(),
        type: rememberType,
        path: rememberPath.trim() || undefined,
      });
      setRememberContent('');
      setRememberPath('');
      setShowRemember(false);
      if (tab === 'items') await loadItems();
    } finally {
      setBusy(false);
    }
  };

  const typeChip = (type: string) => {
    const meta = TYPE_META[type] ?? TYPE_META.note;
    return (
      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] ${meta.color}`}>
        {meta.icon}{meta.label}
      </span>
    );
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="flex items-center gap-3 px-6 py-4 border-b border-zinc-200 dark:border-zinc-800">
        <BookOpen size={24} className="text-blue-600 dark:text-blue-400" />
        <div className="flex-1">
          <h1 className="text-lg font-bold text-zinc-900 dark:text-zinc-100">知识库</h1>
          <p className="text-xs text-zinc-500">历史知识统一检索：文件位置、工作记录、决策经验、事实笔记</p>
        </div>
        <button
          onClick={doAddFiles}
          disabled={busy}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[13px] border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
          title="选择文件加入知识库并建立内容语义索引"
        >
          <FilePlus2 size={14} />加文件
        </button>
        <button
          onClick={() => setShowRemember(!showRemember)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[13px] bg-blue-600 text-white hover:bg-blue-700"
        >
          <Plus size={14} />记一条
        </button>
      </div>

      {/* Remember form */}
      {showRemember && (
        <div className="px-6 py-3 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 space-y-2">
          <textarea
            value={rememberContent}
            onChange={e => setRememberContent(e.target.value)}
            placeholder="要记住的知识内容…"
            rows={2}
            className="w-full px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[13px] resize-none"
          />
          <div className="flex items-center gap-2">
            <select
              value={rememberType}
              onChange={e => setRememberType(e.target.value as KbType)}
              className="px-2 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[12px]"
            >
              {Object.entries(TYPE_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
            <input
              value={rememberPath}
              onChange={e => setRememberPath(e.target.value)}
              placeholder="关联路径（可选）"
              className="flex-1 px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[12px]"
            />
            <button
              onClick={doRemember}
              disabled={busy || !rememberContent.trim()}
              className="px-4 py-1.5 rounded-lg text-[12px] bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              保存
            </button>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1 px-6 pt-3">
        {([['search', '检索'], ['items', `条目 (${itemTotal || stats?.total || 0})`], ['index', '索引管理']] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k as typeof tab)}
            className={`px-4 py-1.5 rounded-t-lg text-[13px] font-medium ${
              tab === k
                ? 'bg-blue-50 dark:bg-blue-950 text-blue-700 dark:text-blue-300'
                : 'text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4">
        {/* ── 检索 ── */}
        {tab === 'search' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <div className="flex-1 flex items-center gap-2 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950">
                <Search size={16} className="text-zinc-400" />
                <input
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && doSearch()}
                  placeholder="例如：季度报表 excel 放哪了 / 调度器重构 / 报表项目"
                  className="flex-1 bg-transparent text-[13px] outline-none"
                />
              </div>
              <select
                value={searchType}
                onChange={e => setSearchType(e.target.value as KbType | 'all')}
                className="px-2 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[12px]"
              >
                <option value="all">全部类型</option>
                {Object.entries(TYPE_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
              <button
                onClick={doSearch}
                disabled={busy || !query.trim()}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-[13px] bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {busy ? <Loader2 size={14} className="animate-spin" /> : <Search size={14} />}检索
              </button>
            </div>

            {searched && results.length === 0 && (
              <p className="text-[13px] text-zinc-500 py-8 text-center">没有找到相关知识。试试换个说法，或到「索引管理」刷新索引。</p>
            )}
            <div className="space-y-2">
              {results.map(r => (
                <div key={r.id} className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                  <div className="flex items-center gap-2">
                    {typeChip(r.type)}
                    <span className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">{r.title}</span>
                    {r.happenedAt && <span className="text-[10px] text-zinc-400">{r.happenedAt.slice(0, 10)}</span>}
                    {r.matchType && (
                      <span className={`px-1.5 py-0.5 rounded text-[10px] ${
                        r.matchType === 'both'
                          ? 'bg-purple-100 text-purple-700 dark:bg-purple-900 dark:text-purple-300'
                          : r.matchType === 'vector'
                            ? 'bg-cyan-100 text-cyan-700 dark:bg-cyan-900 dark:text-cyan-300'
                            : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800'
                      }`}>
                        {r.matchType === 'both' ? '双路命中' : r.matchType === 'vector' ? '语义' : '关键词'}
                      </span>
                    )}
                    <span className="text-[10px] text-zinc-400 ml-auto">score {r.score}</span>
                  </div>
                  <p className="mt-1 text-[12px] text-zinc-600 dark:text-zinc-400 break-all">{r.summary}</p>
                  {r.snippet && r.snippet !== r.summary && (
                    <p className="mt-1 text-[12px] text-zinc-700 dark:text-zinc-300 break-all border-l-2 border-purple-300 dark:border-purple-700 pl-2">
                      {r.snippet}
                    </p>
                  )}
                  {r.path && (
                    <p className="mt-1 text-[11px] text-zinc-400 flex items-center gap-1">
                      <FolderOpen size={11} />{r.path}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── 条目 ── */}
        {tab === 'items' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <input
                value={itemKeyword}
                onChange={e => setItemKeyword(e.target.value)}
                placeholder="按关键词过滤…"
                className="flex-1 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[13px]"
              />
              <select
                value={itemType}
                onChange={e => setItemType(e.target.value)}
                className="px-2 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[12px]"
              >
                <option value="all">全部类型</option>
                {Object.entries(TYPE_META).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </div>
            <p className="text-[11px] text-zinc-400">共 {itemTotal} 条</p>
            {items.map(item => (
              <div key={item.id} className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                <div className="flex items-center gap-2">
                  {typeChip(item.type)}
                  <span className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">{item.title}</span>
                  <span className="text-[10px] text-zinc-400">{item.source}</span>
                  <span className="text-[10px] text-zinc-400">热度 {item.useCount}</span>
                  {item.status === 'missing' && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] bg-red-100 text-red-600 dark:bg-red-900 dark:text-red-300">可能已移动</span>
                  )}
                  <button
                    onClick={async () => { await getKnowledgeBase().deleteItem(item.id); await loadItems(); }}
                    className="ml-auto p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-400"
                    title="删除"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                {item.content && (
                  <p className="mt-1 text-[12px] text-zinc-600 dark:text-zinc-400">{item.content.slice(0, 200)}</p>
                )}
                {item.path && (
                  <p className="mt-1 text-[11px] text-zinc-400 flex items-center gap-1"><FolderOpen size={11} />{item.path}</p>
                )}
              </div>
            ))}
            {items.length === 0 && <p className="text-[13px] text-zinc-500 py-8 text-center">暂无条目</p>}
          </div>
        )}

        {/* ── 索引管理 ── */}
        {tab === 'index' && (
          <div className="space-y-6">
            {/* 统计 */}
            <div className="p-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
                    共 {stats?.total ?? 0} 条知识
                    <span className="ml-2 text-[10px] text-zinc-400">
                      FTS5 {stats?.fts ? '已启用' : '不可用（LIKE 兜底）'}
                    </span>
                  </p>
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {Object.entries(stats?.byType ?? {}).map(([t, n]) => (
                      <span key={t} className="text-[10px] text-zinc-500">{TYPE_META[t]?.label ?? t} {n}</span>
                    ))}
                  </div>
                </div>
                <button
                  onClick={() => doRefresh()}
                  disabled={busy}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-[13px] bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {busy ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}全量刷新
                </button>
              </div>
              {scanMsg && <p className="mt-2 text-[11px] text-zinc-500">{scanMsg}</p>}
            </div>

            {/* 内容索引（向量库） */}
            <div className="p-4 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                    <Cpu size={14} className="text-purple-500" />内容语义索引
                    <span className={`px-1.5 py-0.5 rounded text-[10px] ${
                      contentStats?.modelStatus === 'ready'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300'
                        : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800'
                    }`}>
                      {contentStats?.modelStatus === 'ready' ? '模型就绪' : contentStats?.modelStatus === 'loading' ? '模型加载中' : '模型未加载'}
                    </span>
                  </p>
                  <p className="mt-1 text-[11px] text-zinc-500">
                    {contentStats
                      ? `已索引 ${contentStats.indexedItems}/${contentStats.totalItems} 条 · ${contentStats.chunks} 分块${contentStats.stale > 0 ? ` · ${contentStats.stale} 分块待重建` : ''}`
                      : '文件内容分块嵌入后可语义检索（"上次做报表的方案"这类模糊查询）'}
                  </p>
                  <p className="mt-0.5 text-[10px] text-zinc-400 break-all">模型：{contentStats?.modelId ?? '—'}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={doAddFiles}
                    disabled={busy}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[12px] border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                    title="选择单个/多个文件，立即抽取内容建立语义索引"
                  >
                    <FilePlus2 size={13} />加文件
                  </button>
                  <button
                    onClick={() => doReindexContent(false)}
                    disabled={busy}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[12px] bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50"
                  >
                    {busy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}增量索引
                  </button>
                  <button
                    onClick={() => {
                      if (!confirm('全量重建内容索引？将重新嵌入所有条目（首次需下载模型）。')) return;
                      void doReindexContent(true);
                    }}
                    disabled={busy}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[12px] border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <RefreshCw size={13} />全量重建
                  </button>
                </div>
              </div>
              {embeddingProgress && <p className="mt-2 text-[11px] text-purple-600 dark:text-purple-400">{embeddingProgress}</p>}
              {contentMsg && <p className="mt-2 text-[11px] text-zinc-500 whitespace-pre-line">{contentMsg}</p>}
            </div>

            {/* 扫描范围 */}
            <div>
              <h2 className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100 mb-2">扫描范围</h2>
              <div className="space-y-2">
                {roots.map(r => (
                  <div key={r.id} className="flex items-center gap-2 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                    <FolderOpen size={14} className="text-zinc-400" />
                    <span className="flex-1 text-[12px] text-zinc-700 dark:text-zinc-300 break-all">{r.root}</span>
                    {r.last_scanned_at && (
                      <span className="text-[10px] text-zinc-400">上次 {r.last_scanned_at.slice(0, 10)}</span>
                    )}
                    <button
                      onClick={async () => { await getKnowledgeBase().toggleRoot(r.id, !r.enabled); await loadIndex(); }}
                      className={`px-2 py-1 rounded text-[10px] ${r.enabled ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300' : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800'}`}
                    >
                      {r.enabled ? '启用中' : '已停用'}
                    </button>
                    <button
                      onClick={() => doRefresh(r.root)}
                      disabled={busy}
                      className="p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-400"
                      title="扫描此目录"
                    >
                      <RefreshCw size={13} />
                    </button>
                    <button
                      onClick={async () => { await getKnowledgeBase().removeRoot(r.id); await loadIndex(); }}
                      className="p-1 rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-400"
                      title="移除"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
                {roots.length === 0 && (
                  <p className="text-[12px] text-zinc-500">暂无扫描范围。添加目录后点「全量刷新」建立文件位置索引。</p>
                )}
                <div className="flex items-center gap-2">
                  <input
                    value={newRoot}
                    onChange={e => setNewRoot(e.target.value)}
                    placeholder="添加扫描根目录绝对路径，如 D:\\work"
                    className="flex-1 px-3 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[12px]"
                  />
                  <button
                    onClick={async () => {
                      if (!newRoot.trim()) return;
                      await getKnowledgeBase().addRoot(newRoot.trim());
                      setNewRoot('');
                      await loadIndex();
                    }}
                    className="flex items-center gap-1 px-3 py-2 rounded-lg text-[12px] bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                  >
                    <Plus size={13} />添加
                  </button>
                </div>
              </div>
            </div>

            {/* 危险操作 */}
            <div>
              <h2 className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100 mb-2">清空</h2>
              <button
                onClick={async () => {
                  if (!confirm('确定清空全部知识条目？此操作不可恢复。')) return;
                  await getKnowledgeBase().clearAll();
                  await loadIndex();
                }}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-[12px] bg-red-50 dark:bg-red-950 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-900"
              >
                <Trash2 size={13} />清空知识库
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
