import { useState, useEffect, useCallback, useRef } from 'react';
import {
  AppWindow, Play, Code, Trash2, RefreshCw, Eye, EyeOff,
  Save, Plus, Search, Folder, File, ChevronRight, ChevronDown,
  PanelLeftClose, PanelLeft, FolderOpen, Import,
  Send, Bot, User, LoaderCircle, Wrench,
  Archive, ArchiveRestore, Pencil,
} from 'lucide-react';
import { useT } from '@/i18n/strings';
import { getDB } from '@/db';
import { codeSandboxService } from '@/services/code-sandbox';
import { appEvents, APP_EVENTS } from '@/services/app-events';
import { useProjectStore } from '@/stores/project-store';
import type { ActiveProject } from '@/stores/project-store';
import { useModelConfigStore } from '@/stores/model-config-store';
import { AgentEndpoint } from '@/api/types';
import { runAgentLoop } from '@/services/agent-loop';
import type { ISkillExecutor } from '@/interfaces/skill-executor';
import { ChatPanel } from '@/components/chat/chat-panel';
import { ToolSelectorPanel } from '@/components/chat/tool-selector-panel';
import type { SkillTool } from '@/skills/skill';
import type { DisplayMessage, ToolCallEntry, UserInputFormState } from '@/types/chat';
import type { LLMMessage, MessageContent } from '@/types/message';
import { extractText } from '@/utils/content';
import { createWorkspaceProject, ensureWorkspaceScaffold, loadWorkspaceContext, writeProjectTools, parseSessionMd } from '@/services/project-workspace';
import { readTextFile } from '@/services/project-workspace/fs';
import { createProjectSession, createSessionFile, ensureProjectSessions, listProjectSessions, deleteProjectSessions, deleteProjectSessionDeep, renameProjectSession, renameSessionFile, setProjectSessionStatus } from '@/services/project-workspace/sessions';
import type { ProjectSession } from '@/services/project-workspace/sessions';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Save a project chat message to DB (conversation_id = session ID). */
async function saveProjectChatMsg(
  sessionId: string,
  msg: { id?: string; role: string; content: string; toolCalls?: string[] },
) {
  try {
    const db = await getDB();
    const id = msg.id ?? crypto.randomUUID();
    const now = new Date().toISOString();
    const toolCallsJson = msg.toolCalls?.length ? JSON.stringify(msg.toolCalls) : null;
    await db.execute(
      `INSERT INTO messages (id, conversation_id, role, content, timestamp, tool_calls, agent_internal, agent_type)
       VALUES (?, ?, ?, ?, ?, ?, 0, '')`,
      [id, sessionId, msg.role, msg.content, now, toolCallsJson],
    );
  } catch { /* non-critical */ }
}

/** Load project chat messages from DB (by session ID). */
async function loadProjectChatMsgs(sessionId: string): Promise<ChatMessage[]> {
  try {
    const db = await getDB();
    const rows = await db.query<{ id: string; role: string; content: string; tool_calls: string | null }>(
      'SELECT id, role, content, tool_calls FROM messages WHERE conversation_id = ? AND agent_internal = 0 ORDER BY timestamp ASC',
      [sessionId],
    );
    return rows.map((r) => ({
      id: r.id,
      role: (r.role === 'user' || r.role === 'assistant') ? r.role : 'assistant',
      content: r.content,
      toolCalls: (() => { try { return r.tool_calls ? JSON.parse(r.tool_calls) : []; } catch { return []; } })(),
    }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ChatMessage {
  id: string;   // messages 表主键（删除/编辑按它定位）
  role: 'user' | 'assistant';
  content: string;
  toolCalls: string[];  // tool call summaries shown inline
}

function toDisplayMessages(msgs: ChatMessage[]): DisplayMessage[] {
  return msgs.map((m, i) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    status: 'done' as const,
    toolCalls: m.toolCalls?.map((tc, j) => ({
      id: `${m.id}-tc-${j}`,
      name: tc,
      status: 'done' as const,
    })),
  }));
}

/** 从可见消息重建 LLM 历史（与 loadSessionChat 同款；删除/编辑消息后调用保持一致）。 */
function buildHistoryFromMessages(msgs: ChatMessage[]): LLMMessage[] {
  const history: LLMMessage[] = [];
  for (const m of msgs) {
    history.push({ role: m.role, content: m.content });
    if (m.toolCalls.length > 0) {
      history.push({ role: 'assistant', content: m.content, toolCalls: m.toolCalls.map((tc: string, i: number) => ({ id: `hist_${i}`, function: { name: tc, arguments: '{}' } })) as any });
    }
  }
  return history;
}

interface SavedProject {
  id: string;
  name: string;
  code: string;
  created_at: string;
  description?: string;
  project_type?: string;
  files_json?: string;
  entry_file?: string;
  source_type?: string;
  local_path?: string;
  goal?: string;
  kind?: string;
  project_dir?: string;
  tools_json?: string;
  override_base_prompt?: number;
}

/** 文件夹型项目（导入的目录 / workspace 项目）——用文件树渲染，不做 HTML 预览。 */
function isFolderProject(p: SavedProject | null | undefined): boolean {
  return p?.source_type === 'imported' || p?.source_type === 'workspace';
}

interface PreviewState {
  projectId: string | null;
  htmlContent: string;
  isolatedDocument: string;
  isFullscreen: boolean;
}

interface ProjectFiles {
  [path: string]: string;
}

// ---------------------------------------------------------------------------
// File Explorer Component (for imported projects — reads from disk)
// ---------------------------------------------------------------------------

interface DiskEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  isFile: boolean;
}

function DiskFileExplorer({
  localPath,
  activeFilePath,
  onFileSelect,
}: {
  localPath: string;
  activeFilePath: string;
  onFileSelect: (diskPath: string, fileName: string) => void;
}) {
  const [tree, setTree] = useState<DiskEntry[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set([localPath]));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDir = useCallback(async (dirPath: string): Promise<DiskEntry[]> => {
    try {
      const { readDir } = await import('@tauri-apps/plugin-fs');
      const entries = await readDir(dirPath);
      const result: DiskEntry[] = [];
      for (const e of entries) {
        const fullPath = `${dirPath.replace(/\\+$/, '').replace(/\/+$/, '')}/${e.name}`;
        result.push({
          name: e.name,
          path: fullPath,
          isDirectory: e.isDirectory ?? false,
          isFile: e.isFile ?? true,
        });
      }
      return result;
    } catch {
      // Fallback: use invoke
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const entries = await invoke<Array<{ name: string; path: string; is_directory: boolean; is_file: boolean }>>('list_dir', { path: dirPath });
        return entries.map((e) => ({
          name: e.name,
          path: e.path,
          isDirectory: e.is_directory,
          isFile: e.is_file,
        }));
      } catch {
        throw new Error(`Cannot read directory: ${dirPath}`);
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const entries = await loadDir(localPath);
      // Sort: directories first, then files (both alphabetically)
      entries.sort((a, b) => {
        if (a.isDirectory && !b.isDirectory) return -1;
        if (!a.isDirectory && b.isDirectory) return 1;
        return a.name.localeCompare(b.name);
      });
      // Filter hidden files
      const filtered = entries.filter((e) => !e.name.startsWith('.'));
      setTree(filtered);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setLoading(false);
  }, [localPath, loadDir]);

  useEffect(() => { refresh(); }, [refresh]);

  const toggleDir = async (dirPath: string) => {
    if (expandedDirs.has(dirPath)) {
      setExpandedDirs((prev) => { const n = new Set(prev); n.delete(dirPath); return n; });
    } else {
      setExpandedDirs((prev) => new Set(prev).add(dirPath));
    }
  };

  const renderTree = (entries: DiskEntry[], depth: number) => (
    entries.map((entry) => (
      <div key={entry.path}>
        <button
          onClick={() => {
            if (entry.isDirectory) {
              toggleDir(entry.path);
            } else {
              onFileSelect(entry.path, entry.name);
            }
          }}
          className={`w-full flex items-center gap-1.5 px-2 py-1 text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
            activeFilePath === entry.path ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400' : ''
          }`}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
        >
          {entry.isDirectory ? (
            <>
              {expandedDirs.has(entry.path) ? (
                <ChevronDown size={10} className="text-zinc-400" />
              ) : (
                <ChevronRight size={10} className="text-zinc-400" />
              )}
              <Folder size={12} className="text-yellow-500" />
            </>
          ) : (
            <>
              <span className="w-[10px]" />
              <File size={12} className="text-zinc-400" />
            </>
          )}
          <span className="truncate">{entry.name}</span>
        </button>
        {entry.isDirectory && expandedDirs.has(entry.path) && (
          <SubDirLoader
            dirPath={entry.path}
            depth={depth + 1}
            activeFilePath={activeFilePath}
            onFileSelect={onFileSelect}
            loadDir={loadDir}
          />
        )}
      </div>
    ))
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center py-8 text-zinc-400">
        <RefreshCw size={14} className="animate-spin mr-2" />
        Loading...
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-3 text-[11px] text-red-500">
        {error}
        <button onClick={refresh} className="ml-2 text-blue-500 hover:underline">Retry</button>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-zinc-50 dark:bg-zinc-900 border-r border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between px-3 py-2 border-b border-zinc-200 dark:border-zinc-800">
        <span className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider">Files</span>
        <button onClick={refresh} className="p-0.5 rounded hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-400" title="Refresh">
          <RefreshCw size={10} />
        </button>
      </div>
      {tree.length === 0 ? (
        <p className="p-3 text-[11px] text-zinc-400">Empty directory</p>
      ) : (
        renderTree(tree, 0)
      )}
    </div>
  );
}

/** Lazy-loads subdirectory contents when expanded. */
function SubDirLoader({
  dirPath, depth, activeFilePath, onFileSelect, loadDir,
}: {
  dirPath: string; depth: number; activeFilePath: string;
  onFileSelect: (diskPath: string, fileName: string) => void;
  loadDir: (dirPath: string) => Promise<DiskEntry[]>;
}) {
  const [entries, setEntries] = useState<DiskEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    loadDir(dirPath).then((result) => {
      if (cancelled) return;
      result.sort((a, b) => {
        if (a.isDirectory && !b.isDirectory) return -1;
        if (!a.isDirectory && b.isDirectory) return 1;
        return a.name.localeCompare(b.name);
      });
      setEntries(result.filter((e) => !e.name.startsWith('.')));
      setLoading(false);
    }).catch(() => {
      if (!cancelled) { setEntries([]); setLoading(false); }
    });
    return () => { cancelled = true; };
  }, [dirPath, loadDir]);

  if (loading) return <p className="text-[10px] text-zinc-400" style={{ paddingLeft: `${depth * 12 + 20}px` }}>...</p>;
  if (entries.length === 0) return null;

  return (
    <>
      {entries.map((entry) => (
        <div key={entry.path}>
          <button
            onClick={() => {
              if (entry.isDirectory) {
                // For sub-dirs we'd need recursive expansion; for simplicity treat as leaf
              } else {
                onFileSelect(entry.path, entry.name);
              }
            }}
            className={`w-full flex items-center gap-1.5 px-2 py-1 text-[11px] hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
              activeFilePath === entry.path ? 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400' : ''
            }`}
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
          >
            {entry.isDirectory ? (
              <>
                <span className="w-[10px]" />
                <Folder size={12} className="text-yellow-500" />
              </>
            ) : (
              <>
                <span className="w-[10px]" />
                <File size={12} className="text-zinc-400" />
              </>
            )}
            <span className="truncate">{entry.name}</span>
          </button>
        </div>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// Code Editor Component
// ---------------------------------------------------------------------------

function CodeEditor({
  code,
  onChange,
  language = 'text',
}: {
  code: string;
  onChange: (code: string) => void;
  language?: string;
}) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const textarea = textareaRef.current;
      if (!textarea) return;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const newValue = code.substring(0, start) + '  ' + code.substring(end);
      onChange(newValue);
      requestAnimationFrame(() => {
        textarea.selectionStart = textarea.selectionEnd = start + 2;
      });
    }
  };

  // Detect language from file extension
  const ext = language.split('.').pop()?.toLowerCase() || language;
  const langLabel: Record<string, string> = {
    ts: 'TypeScript', tsx: 'TSX', js: 'JavaScript', jsx: 'JSX',
    py: 'Python', html: 'HTML', css: 'CSS', json: 'JSON',
    md: 'Markdown', rs: 'Rust', sql: 'SQL',
  };

  return (
    <div className="relative w-full h-full">
      <div className="absolute top-2 right-2 flex items-center gap-1 px-2 py-1 bg-zinc-800 dark:bg-zinc-700 rounded text-[10px] text-zinc-400 z-10">
        <Code size={10} />
        {langLabel[ext] || ext.toUpperCase() || 'Plain'}
      </div>
      <textarea
        ref={textareaRef}
        value={code}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        className="w-full h-full p-4 pt-8 font-mono text-[13px] leading-relaxed bg-zinc-900 text-zinc-100 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500/50"
        spellCheck={false}
        placeholder="Select a file to edit..."
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// HTML Preview Component (for generated projects)
// ---------------------------------------------------------------------------

function HTMLPreview({
  isolatedDocument,
  onConsoleLog,
}: {
  htmlContent: string;
  isolatedDocument: string;
  onConsoleLog?: (logs: string[]) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    iframe.srcdoc = isolatedDocument;

    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type === 'sandbox-log' && onConsoleLog) {
        onConsoleLog(event.data.logs);
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [isolatedDocument, onConsoleLog]);

  return (
    <iframe
      ref={iframeRef}
      title="HTML Preview"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
      className="w-full h-full border-0 bg-white"
      style={{ minHeight: '400px' }}
    />
  );
}

// ---------------------------------------------------------------------------
// Project Card Component
// ---------------------------------------------------------------------------

function ProjectCard({
  project,
  isSelected,
  isActive,
  onSelect,
  onDelete,
}: {
  project: SavedProject;
  isSelected: boolean;
  isActive: boolean;
  onSelect: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  const createdDate = new Date(project.created_at).toLocaleDateString();
  const isGenerated = !isFolderProject(project);
  const isWorkspace = project.source_type === 'workspace';
  const isMultiFile = project.project_type === 'multi';

  return (
    <div
      onClick={onSelect}
      className={`group relative p-3 rounded-lg border cursor-pointer transition-all ${
        isSelected
          ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 shadow-sm'
          : isActive
          ? 'border-green-400 bg-green-50 dark:bg-green-900/10'
          : 'border-zinc-200 dark:border-zinc-700 hover:border-zinc-300 dark:hover:border-zinc-600 hover:bg-zinc-50 dark:hover:bg-zinc-800/50'
      }`}
    >
      <div className="flex items-start gap-3">
        <div className={`p-2 rounded-lg ${isSelected ? 'bg-blue-100 dark:bg-blue-800' : 'bg-zinc-100 dark:bg-zinc-800'}`}>
          {isGenerated ? (
            isMultiFile ? (
              <Folder size={16} className={isSelected ? 'text-blue-600 dark:text-blue-400' : 'text-yellow-500'} />
            ) : (
              <AppWindow size={16} className={isSelected ? 'text-blue-600 dark:text-blue-400' : 'text-zinc-500'} />
            )
          ) : (
            <FolderOpen size={16} className={isSelected ? 'text-blue-600 dark:text-blue-400' : 'text-green-500'} />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
              {project.name}
            </h3>
            <span className={`px-1.5 py-0.5 rounded text-[9px] ${
              isWorkspace
                ? 'bg-indigo-100 dark:bg-indigo-900 text-indigo-600 dark:text-indigo-400'
                : isGenerated
                ? 'bg-purple-100 dark:bg-purple-900 text-purple-600 dark:text-purple-400'
                : 'bg-green-100 dark:bg-green-900 text-green-600 dark:text-green-400'
            }`}>
              {isWorkspace ? '工作空间' : isGenerated ? t('projects.sourceGenerated') : t('projects.sourceImported')}
            </span>
            {isActive && (
              <span className="px-1.5 py-0.5 rounded text-[9px] bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400">
                {t('projects.active')}
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
            {createdDate}
          </p>
          {!isGenerated && (project.local_path || project.project_dir) && (
            <p className="text-[10px] text-zinc-400 dark:text-zinc-500 mt-0.5 truncate">
              {project.local_path || project.project_dir}
            </p>
          )}
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
          className="opacity-0 group-hover:opacity-100 p-1.5 rounded hover:bg-red-100 dark:hover:bg-red-900/30 text-zinc-400 hover:text-red-500 transition-all"
          title={isGenerated ? 'Delete project' : 'Remove from list (files stay on disk)'}
        >
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Executor cache — lazy-init once, reused across chat sends
// ---------------------------------------------------------------------------

let _executorCache: ISkillExecutor | null = null;

async function getOrCreateExecutor(provider?: { id: string; name: string; type: string; baseUrl: string; model: string }, apiKey?: string): Promise<ISkillExecutor> {
  const { useSkillStore } = await import('@/stores/skill-store');
  const skillStore = useSkillStore.getState();
  await skillStore.initializeSkills();

  const { initBuiltinExecutor, setCodeToolsModelService } = await import('@/skills/builtin-executor');
  const dbConfigs = skillStore.allConfigs.filter((c) => c.builtin);
  const executor = await initBuiltinExecutor(dbConfigs);

  // Apply disabled tools
  const { useSettingsStore } = await import('@/stores/settings-store');
  executor.disabledTools = useSettingsStore.getState().disabledTools;

  // Configure CodeTools with ModelService (needed for generate_code, etc.)
  if (provider && apiKey) {
    const { getModelService } = await import('@/services/model-service-singleton');
    setCodeToolsModelService(getModelService(), {
      id: provider.id,
      name: provider.name,
      type: provider.type as 'openai' | 'anthropic' | 'google',
      baseUrl: provider.baseUrl,
      model: provider.model,
      encryptedApiKey: apiKey,
      isDefault: false,
      supportsTools: true,
      createdAt: '',
    }, apiKey);
  }

  // Register user-defined skills
  for (const skill of skillStore.getUserSkillInstances()) {
    if (skill.config.exposedToAI === false) continue;
    skill.setExecutor(executor);
    executor.register(skill);
  }

  _executorCache = executor;
  return executor;
}

// ---------------------------------------------------------------------------
// Main Projects Page
// ---------------------------------------------------------------------------

export default function AppsPage() {
  const t = useT();
  const setActiveProject = useProjectStore((s) => s.setActiveProject);
  const clearActiveProject = useProjectStore((s) => s.clearActiveProject);
  const activeProject = useProjectStore((s) => s.activeProject);

  const [projects, setProjects] = useState<SavedProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProject, setSelectedProject] = useState<SavedProject | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [editedCode, setEditedCode] = useState('');
  const [activeFileRelPath, setActiveFileRelPath] = useState(''); // relative path within imported project
  const [preview, setPreview] = useState<PreviewState>({
    projectId: null,
    htmlContent: '',
    isolatedDocument: '',
    isFullscreen: false,
  });
  const [consoleLogs, setConsoleLogs] = useState<string[]>([]);
  const [showConsole, setShowConsole] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [isCreatingWorkspace, setIsCreatingWorkspace] = useState(false);
  const [workspaceName, setWorkspaceName] = useState('');
  const [workspaceGoal, setWorkspaceGoal] = useState('');
  const [interviewLoading, setInterviewLoading] = useState(false);
  const [showToolSelector, setShowToolSelector] = useState(false);
  const [toolDraft, setToolDraft] = useState<Set<string>>(new Set());
  const [allToolsCache, setAllToolsCache] = useState<SkillTool[]>([]);
  const [toolSelectorMode, setToolSelectorMode] = useState<'project' | 'create'>('project');
  const [createTools, setCreateTools] = useState<Set<string>>(new Set());
  const [isImporting, setIsImporting] = useState(false);
  const [importPath, setImportPath] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importAsWorkspace, setImportAsWorkspace] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  // ── Chat state ──
  const [chatMessages, setChatMessages] = useState<Record<string, ChatMessage[]>>({});
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [activeSessionId, setActiveSessionId] = useState('');
  const [sessions, setSessions] = useState<ProjectSession[]>([]);
  const [openSessionIds, setOpenSessionIds] = useState<string[]>([]);
  const [showArchivedSessions, setShowArchivedSessions] = useState(false);
  const [renamingSessionId, setRenamingSessionId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  /** workspace 主区视图：会话（聊天）/ 文档（文件树+编辑器），两套导航彻底分开。 */
  const [workspaceView, setWorkspaceView] = useState<'chat' | 'docs'>('chat');

  // ── AI 访谈（内联表单）状态 ──
  const [interviewLog, setInterviewLog] = useState<Array<{ role: 'ai' | 'user'; text: string }>>([]);
  const [interviewAsk, setInterviewAsk] = useState<{ message: string; fields: Array<{ label: string; key: string; type?: string }> } | null>(null);
  const [interviewAnswers, setInterviewAnswers] = useState<Record<string, string>>({});
  const [interviewPlan, setInterviewPlan] = useState<{
    name: string; goal: string; kind: string; promptBody: string;
    tools: string[]; sessions: Array<{ title: string; goal?: string }>;
  } | null>(null);
  const interviewResolveRef = useRef<((v: Record<string, string>) => void) | null>(null);
  const interviewRejectRef = useRef<((e: Error) => void) | null>(null);
  const interviewAbortRef = useRef<AbortController | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // ── request_user_input 表单（聊天链路）：agent 暂停等待用户填写 ──
  const [chatUserInputForm, setChatUserInputForm] = useState<UserInputFormState | undefined>();
  const chatUserInputRejectRef = useRef<((e: Error) => void) | null>(null);

  // Per-session LLM message history (accumulates across sends for conversation context)
  const chatHistoriesRef = useRef<Record<string, LLMMessage[]>>({});

  // ── Load projects from DB ──
  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const db = await getDB();
      const rows = await db.query<SavedProject>(
        'SELECT id, name, code, description, project_type, source_type, local_path, files_json, entry_file, goal, kind, project_dir, tools_json, override_base_prompt, created_at FROM savedApps ORDER BY created_at DESC'
      );
      setProjects(rows);
    } catch (err) {
      console.error('Failed to load projects:', err);
    }
    setLoading(false);
  }, []);

  useEffect(() => { loadProjects(); }, [loadProjects]);

  // ── Process HTML preview (generated projects only) ──
  const processForPreview = useCallback(async (project: SavedProject) => {
    try {
      let htmlContent = project.code;

      if (project.project_type === 'multi' && project.files_json) {
        try {
          const files = JSON.parse(project.files_json);
          const entry = project.entry_file || Object.keys(files).find((f: string) => f.endsWith('.html')) || Object.keys(files)[0];
          if (entry && files[entry]) htmlContent = files[entry];
        } catch { /* use raw code */ }
      }

      const result = await codeSandboxService.execute('html', htmlContent, undefined, {
        allowExternalResources: true,
      });

      if (result.success && result.isolatedDocument) {
        setPreview({
          projectId: project.id,
          htmlContent: result.htmlContent || htmlContent,
          isolatedDocument: result.isolatedDocument,
          isFullscreen: false,
        });
        setConsoleLogs([]);
      }
    } catch (err) {
      console.error('Failed to process HTML:', err);
    }
  }, []);

  // ── Listen for real-time app updates ──
  useEffect(() => {
    const handleAppCreated = (event: unknown) => {
      const { id, name, code, created_at } = event as {
        id: string; name: string; code: string; created_at: string;
      };
      const newProject: SavedProject = { id, name, code, created_at, source_type: 'generated' };
      setProjects((prev) => [newProject, ...prev]);
      setSelectedProject(newProject);
      setEditedCode(code);
      processForPreview(newProject);
    };

    const handleHTMLGenerated = () => { loadProjects(); };

    const unsubCreated = appEvents.on(APP_EVENTS.APP_CREATED, handleAppCreated);
    const unsubHTML = appEvents.on(APP_EVENTS.HTML_GENERATED, handleHTMLGenerated);

    return () => { unsubCreated(); unsubHTML(); };
  }, [loadProjects, processForPreview]);

  // ── Load a session's chat history into state (messages + LLM history) ──
  const loadSessionChat = useCallback(async (sessionId: string) => {
    if (chatMessages[sessionId]) return;
    const msgs = await loadProjectChatMsgs(sessionId);
    if (msgs.length > 0) {
      setChatMessages((prev) => ({ ...prev, [sessionId]: msgs }));
      chatHistoriesRef.current[sessionId] = buildHistoryFromMessages(msgs);
    }
  }, [chatMessages]);

  // ── Select a project ──
  const handleSelectProject = useCallback(async (project: SavedProject) => {
    setSelectedProject(project);
    setEditMode(false);
    setActiveFileRelPath('');
    setWorkspaceView('chat');

    // Set as active project in global store
    const ap: ActiveProject = {
      id: project.id,
      name: project.name,
      sourceType: project.source_type === 'workspace' ? 'workspace' : (isFolderProject(project) ? 'imported' : 'generated'),
      localPath: project.local_path || project.project_dir || '',
      projectDir: project.project_dir || '',
      goal: project.goal || '',
      kind: project.kind || '',
      tools: (() => { try { return project.tools_json ? JSON.parse(project.tools_json) : []; } catch { return []; } })(),
    };
    setActiveProject(ap);

    // 确定当前会话：workspace 项目取第一个会话；generated/imported 用 projectId 作默认会话（保持现状）
    let sessionId = project.id;
    let projectSessions: ProjectSession[] = [];
    if (project.source_type === 'workspace') {
      projectSessions = await ensureProjectSessions(project.id, project.project_dir);
      sessionId = projectSessions[0]?.id ?? project.id;
    }
    setActiveSessionId(sessionId);
    setSessions(projectSessions);
    setOpenSessionIds(projectSessions.length > 0 ? [sessionId] : []);

    await loadSessionChat(sessionId);

    if (isFolderProject(project)) {
      // Imported / workspace project: clear preview, show file explorer
      setPreview({ projectId: null, htmlContent: '', isolatedDocument: '', isFullscreen: false });
    } else {
      // Generated project: HTML preview
      setEditedCode(project.code);
      await processForPreview(project);
    }
  }, [setActiveProject, processForPreview, loadSessionChat]);

  // ── Read file from disk (imported project) ──
  const handleOpenFile = useCallback(async (diskPath: string, fileName: string) => {
    if (!selectedProject || !isFolderProject(selectedProject)) return;
    setActiveFileRelPath(diskPath);
    try {
      const { readTextFile } = await import('@tauri-apps/plugin-fs');
      const content = await readTextFile(diskPath);
      setEditedCode(content);
      setEditMode(true);
    } catch {
      // Fallback: invoke
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const content = await invoke<string>('read_file', { path: diskPath });
        setEditedCode(content);
        setEditMode(true);
      } catch (e) {
        setEditedCode(`// Error reading file: ${e instanceof Error ? e.message : String(e)}`);
        setEditMode(true);
      }
    }
  }, [selectedProject]);

  // ── Refresh preview ──
  const handleRefreshPreview = useCallback(async () => {
    if (selectedProject) await processForPreview(selectedProject);
  }, [selectedProject, processForPreview]);

  // ── Save edited code ──
  const handleSaveCode = useCallback(async () => {
    if (!selectedProject) return;

    try {
      if (isFolderProject(selectedProject) && activeFileRelPath) {
        // Write to disk
        try {
          const { writeTextFile } = await import('@tauri-apps/plugin-fs');
          await writeTextFile(activeFileRelPath, editedCode);
        } catch {
          const { invoke } = await import('@tauri-apps/api/core');
          await invoke('write_file', { path: activeFileRelPath, content: editedCode });
        }
        setSaveMessage({ type: 'ok', text: `Saved: ${activeFileRelPath}` });
      } else {
        // Update DB
        const db = await getDB();
        await db.execute('UPDATE savedApps SET code = ? WHERE id = ?', [editedCode, selectedProject.id]);
        const updated = { ...selectedProject, code: editedCode };
        setSelectedProject(updated);
        setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
        await processForPreview(updated);
        setSaveMessage({ type: 'ok', text: 'Code saved successfully' });
      }
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setSaveMessage({ type: 'err', text: `Failed to save: ${err}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [selectedProject, activeFileRelPath, editedCode, processForPreview]);

  // ── Delete project ──
  const handleDeleteProject = useCallback(async (projectId: string) => {
    const project = projects.find((p) => p.id === projectId);
    const isFolder = isFolderProject(project);
    const msg = isFolder
      ? 'Remove this project from the list? Files on disk will NOT be deleted.'
      : 'Are you sure you want to delete this project?';
    if (!confirm(msg)) return;

    try {
      const db = await getDB();
      await db.execute('DELETE FROM savedApps WHERE id = ?', [projectId]);
      // 先收集会话 id（清理内存用），再删会话索引
      const sessionIds = (await listProjectSessions(projectId)).map((s) => s.id);
      await deleteProjectSessions(projectId);
      setProjects((prev) => prev.filter((p) => p.id !== projectId));

      if (selectedProject?.id === projectId) {
        setSelectedProject(null);
        setActiveSessionId('');
        setPreview({ projectId: null, htmlContent: '', isolatedDocument: '', isFullscreen: false });
        setEditedCode('');
        setActiveFileRelPath('');
      }
      if (activeProject?.id === projectId) {
        clearActiveProject();
      }
      // Clean up chat state for all sessions + default project key
      const staleKeys = [...sessionIds, projectId];
      setChatMessages((prev) => { const n = { ...prev }; for (const k of staleKeys) delete n[k]; return n; });
      for (const k of staleKeys) delete chatHistoriesRef.current[k];
      setSaveMessage({ type: 'ok', text: 'Project removed' });
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setSaveMessage({ type: 'err', text: `Failed to delete: ${err}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [projects, selectedProject, activeProject, clearActiveProject]);

  // ── Create new generated project ──
  const handleCreateProject = useCallback(async () => {
    if (!newProjectName.trim()) return;
    const defaultCode = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${newProjectName}</title>
  <style>
    body {
      font-family: system-ui, sans-serif;
      max-width: 800px;
      margin: 0 auto;
      padding: 2rem;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      color: white;
    }
    h1 { font-size: 2.5rem; margin-bottom: 1rem; }
    p { font-size: 1.2rem; opacity: 0.9; }
    .card {
      background: rgba(255,255,255,0.1);
      backdrop-filter: blur(10px);
      border-radius: 12px;
      padding: 2rem;
      margin-top: 2rem;
    }
  </style>
</head>
<body>
  <h1>Welcome to ${newProjectName}</h1>
  <p>This is your new project. Start editing to customize it!</p>
  <div class="card">
    <h2>Getting Started</h2>
    <p>Edit the HTML, CSS, and JavaScript to build your project.</p>
  </div>
</body>
</html>`;

    try {
      const db = await getDB();
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await db.execute(
        'INSERT INTO savedApps (id, name, code, source_type, created_at) VALUES (?, ?, ?, ?, ?)',
        [id, newProjectName.trim(), defaultCode, 'generated', now]
      );
      const newProject: SavedProject = { id, name: newProjectName.trim(), code: defaultCode, created_at: now, source_type: 'generated' };
      setProjects((prev) => [newProject, ...prev]);
      setSelectedProject(newProject);
      setEditedCode(defaultCode);
      setIsCreating(false);
      setNewProjectName('');
      await processForPreview(newProject);

      // Set as active
      setActiveProject({ id: newProject.id, name: newProject.name, sourceType: 'generated', localPath: '' });

      setSaveMessage({ type: 'ok', text: 'Project created successfully' });
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setSaveMessage({ type: 'err', text: `Failed to create: ${err}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [newProjectName, processForPreview, setActiveProject]);

  // ── 落盘 workspace 项目（手动 + AI 访谈共用） ──
  const persistWorkspaceProject = useCallback(async (input: {
    name: string;
    goal: string;
    kind: string;
    tools: string[];
    promptBody?: string;
    sessions?: Array<{ title: string; goal?: string }>;
  }): Promise<SavedProject> => {
    const paths = await createWorkspaceProject({
      name: input.name,
      goal: input.goal || undefined,
      kind: input.kind || 'generic',
      tools: input.tools,
      promptBody: input.promptBody,
      sessions: input.sessions,
    });
    const db = await getDB();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const toolsJson = JSON.stringify(input.tools);
    await db.execute(
      'INSERT INTO savedApps (id, name, code, source_type, local_path, project_dir, prompt_path, goal, kind, tools_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, input.name, '', 'workspace', '', paths.projectDir, 'project.md', input.goal, input.kind || 'generic', toolsJson, now]
    );
    for (let i = 0; i < paths.sessions.length; i++) {
      await createProjectSession({
        projectId: id,
        title: paths.sessions[i].title,
        promptPath: `sessions/${paths.sessions[i].fileName}`,
        sortOrder: i,
      });
    }
    const newProject: SavedProject = {
      id, name: input.name, code: '', created_at: now, source_type: 'workspace',
      project_dir: paths.projectDir, goal: input.goal, kind: input.kind || 'generic', tools_json: toolsJson,
    };
    setProjects((prev) => [newProject, ...prev]);
    setSelectedProject(newProject);
    setActiveFileRelPath('');
    setPreview({ projectId: null, htmlContent: '', isolatedDocument: '', isFullscreen: false });
    setActiveProject({
      id, name: input.name, sourceType: 'workspace', localPath: '',
      projectDir: paths.projectDir, goal: input.goal, kind: input.kind || 'generic', tools: input.tools,
    });
    return newProject;
  }, [setActiveProject]);

  // ── Create new workspace project (manual) ──
  const handleCreateWorkspace = useCallback(async () => {
    const name = workspaceName.trim();
    if (!name) return;
    try {
      await persistWorkspaceProject({ name, goal: workspaceGoal.trim(), kind: 'generic', tools: [...createTools] });
      setIsCreatingWorkspace(false);
      setWorkspaceName('');
      setWorkspaceGoal('');
      setCreateTools(new Set());
      setSaveMessage({ type: 'ok', text: 'Workspace created' });
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setSaveMessage({ type: 'err', text: `Failed to create workspace: ${err instanceof Error ? err.message : String(err)}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [workspaceName, workspaceGoal, createTools, persistWorkspaceProject]);

  // ── Create workspace via AI interview (向导：内联表单问答 + 计划确认) ──
  const handleStartInterview = useCallback(async () => {
    const requirement = workspaceGoal.trim() || workspaceName.trim();
    if (!requirement) return;

    const modelStore = useModelConfigStore.getState();
    const defaultProv = modelStore.providers.find((p) => p.isDefault) || modelStore.providers[0];
    if (!defaultProv) {
      setSaveMessage({ type: 'err', text: '请先在「模型」页面配置模型提供商' });
      setTimeout(() => setSaveMessage(null), 3000);
      return;
    }
    let apiKey: string;
    try { apiKey = await modelStore.getApiKey(defaultProv.id, ''); } catch {
      setSaveMessage({ type: 'err', text: '无法解密 API Key，请在模型设置中重新保存' });
      setTimeout(() => setSaveMessage(null), 3000);
      return;
    }
    let executor: ISkillExecutor;
    try { executor = await getOrCreateExecutor(defaultProv, apiKey); } catch (e) {
      setSaveMessage({ type: 'err', text: `初始化失败: ${e instanceof Error ? e.message : String(e)}` });
      setTimeout(() => setSaveMessage(null), 3000);
      return;
    }

    setInterviewLoading(true);
    setInterviewPlan(null);
    setInterviewAsk(null);
    setInterviewLog([{ role: 'ai', text: `访谈开始，请回答我的问题，我会据此生成项目创建计划。\n需求：${requirement}` }]);
    const abortController = new AbortController();
    interviewAbortRef.current = abortController;

    try {
      const messages: LLMMessage[] = [
        { role: 'user', content: `请通过多轮提问澄清需求，为以下项目制定创建计划：${requirement}\n\n需要向用户提问时，必须调用 request_user_input 工具（可用 fields 结构化字段）；澄清充分后，调用 propose_project_plan 提交计划（goal / kind / project_prompt / tools / sessions）。` },
      ];
      let planArgs: Record<string, unknown> | null = null;
      await runAgentLoop(messages, {
        endpoint: AgentEndpoint.projectAgent,
        provider: defaultProv,
        apiKey,
        executor,
        maxRounds: 30,
        abortSignal: abortController.signal,
        toolFilter: new Set(['think', 'request_user_input', 'propose_project_plan', 'finalize']),
        onToolCall: (name, args) => { if (name === 'propose_project_plan') planArgs = args; },
        onUserInput: async (message, fields) => {
          setInterviewLog((prev) => [...prev, { role: 'ai', text: message }]);
          setInterviewAnswers({});
          setInterviewAsk({ message, fields: fields ?? [] });
          return new Promise<Record<string, string>>((resolve, reject) => {
            interviewResolveRef.current = resolve;
            interviewRejectRef.current = reject;
          });
        },
      });

      if (!planArgs) {
        if (!abortController.signal.aborted) {
          setInterviewLog((prev) => [...prev, { role: 'ai', text: '访谈结束，但未产出计划（未调用 propose_project_plan）。可重试或改用手动创建。' }]);
        }
        return;
      }

      const goal = String(planArgs['goal'] ?? '');
      const kind = String(planArgs['kind'] ?? 'generic');
      const promptBody = String(planArgs['project_prompt'] ?? '');
      const rawTools = planArgs['tools'];
      const tools = Array.isArray(rawTools) ? (rawTools as unknown[]).filter((t): t is string => typeof t === 'string') : [];
      const rawSessions = planArgs['sessions'];
      const planSessions = Array.isArray(rawSessions)
        ? (rawSessions as Array<{ title?: string; goal?: string }>).filter((s) => !!s && typeof s === 'object')
          .map((s) => ({ title: String(s.title ?? '会话'), goal: String(s.goal ?? '') }))
        : [];
      const name = workspaceName.trim() || goal || requirement.slice(0, 30);

      setInterviewPlan({ name, goal, kind, promptBody, tools, sessions: planSessions });
      setInterviewLog((prev) => [...prev, { role: 'ai', text: '计划已生成，请在下方确认或放弃。' }]);
    } catch (e) {
      setInterviewLog((prev) => [...prev, { role: 'ai', text: `访谈中断: ${e instanceof Error ? e.message : String(e)}` }]);
    } finally {
      setInterviewLoading(false);
      interviewAbortRef.current = null;
    }
  }, [workspaceName, workspaceGoal]);

  /** 提交访谈回答（内联表单，支持 request_user_input 的 fields 结构化字段）。 */
  const submitInterviewAnswer = useCallback(() => {
    if (!interviewAsk) return;
    const fields = interviewAsk.fields;
    const values: Record<string, string> = {};
    if (fields.length > 0) {
      for (const f of fields) values[f.key] = interviewAnswers[f.key] ?? '';
    } else {
      values['answer'] = interviewAnswers['answer'] ?? '';
    }
    setInterviewLog((prev) => [...prev, {
      role: 'user',
      text: fields.length > 0
        ? fields.map((f) => `${f.label}: ${values[f.key] || '（空）'}`).join('\n')
        : values['answer'],
    }]);
    setInterviewAsk(null);
    interviewResolveRef.current?.(values);
    interviewResolveRef.current = null;
    interviewRejectRef.current = null;
  }, [interviewAsk, interviewAnswers]);

  /** 取消访谈 / 放弃计划：中断 agent loop 并复位面板。 */
  const cancelInterview = useCallback(() => {
    interviewAbortRef.current?.abort();
    interviewRejectRef.current?.(new Error('用户取消访谈'));
    interviewResolveRef.current = null;
    interviewRejectRef.current = null;
    setInterviewAsk(null);
    setInterviewPlan(null);
    setInterviewLoading(false);
  }, []);

  /** 确认访谈产出的计划 → 落盘创建。 */
  const handleConfirmInterviewPlan = useCallback(async () => {
    if (!interviewPlan) return;
    try {
      await persistWorkspaceProject({
        name: interviewPlan.name,
        goal: interviewPlan.goal,
        kind: interviewPlan.kind,
        tools: interviewPlan.tools,
        promptBody: interviewPlan.promptBody,
        sessions: interviewPlan.sessions,
      });
      setIsCreatingWorkspace(false);
      setWorkspaceName('');
      setWorkspaceGoal('');
      setInterviewLog([]);
      setInterviewPlan(null);
      setSaveMessage({ type: 'ok', text: 'Workspace created (AI)' });
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setSaveMessage({ type: 'err', text: `创建失败: ${err instanceof Error ? err.message : String(err)}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [interviewPlan, persistWorkspaceProject]);

  /** 关闭新建工作空间表单（含访谈中断与状态复位）。 */
  const closeWorkspaceForm = useCallback(() => {
    interviewAbortRef.current?.abort();
    interviewRejectRef.current?.(new Error('用户取消访谈'));
    interviewResolveRef.current = null;
    interviewRejectRef.current = null;
    setIsCreatingWorkspace(false);
    setWorkspaceName('');
    setWorkspaceGoal('');
    setInterviewLog([]);
    setInterviewAsk(null);
    setInterviewPlan(null);
    setInterviewLoading(false);
  }, []);

  // ── Open native folder picker ──
  const selectFolderDialog = useCallback(async () => {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const selected = await open({ directory: true, title: 'Select project folder' });
      if (selected && typeof selected === 'string') {
        setImportPath(selected);
        setImportError(null);
      }
    } catch {
      // plugin-dialog not available (web fallback) — user types path manually
    }
  }, []);

  // ── Import folder ──
  const handleImportFolder = useCallback(async () => {
    const trimmed = importPath.trim();
    if (!trimmed) return;
    setImportError(null);

    // Validate path exists
    try {
      const { readDir } = await import('@tauri-apps/plugin-fs');
      await readDir(trimmed);
    } catch {
      setImportError('Folder not found or cannot be read. Please check the path.');
      return;
    }

    // Extract folder name as project name
    const folderName = trimmed.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || trimmed;

    try {
      const db = await getDB();
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await db.execute(
        'INSERT INTO savedApps (id, name, code, description, source_type, local_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [id, folderName, '', `Imported from ${trimmed}`, 'imported', trimmed, now]
      );
      const newProject: SavedProject = {
        id, name: folderName, code: '', created_at: now,
        source_type: 'imported', local_path: trimmed, description: `Imported from ${trimmed}`,
      };
      setProjects((prev) => [newProject, ...prev]);
      setSelectedProject(newProject);
      setEditedCode('');
      setActiveFileRelPath('');
      setPreview({ projectId: null, htmlContent: '', isolatedDocument: '', isFullscreen: false });
      setIsImporting(false);
      setImportPath('');

      // Set as active
      setActiveProject({ id: newProject.id, name: newProject.name, sourceType: 'imported', localPath: trimmed });

      setSaveMessage({ type: 'ok', text: `Imported: ${folderName}` });
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setImportError(`Failed to import: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [importPath, setActiveProject]);

  // ── Import folder as workspace project（补建脚手架，已有文件不覆盖） ──
  const handleImportWorkspace = useCallback(async () => {
    const trimmed = importPath.trim();
    if (!trimmed) return;
    setImportError(null);

    try {
      const { readDir } = await import('@tauri-apps/plugin-fs');
      await readDir(trimmed);
    } catch {
      setImportError('Folder not found or cannot be read. Please check the path.');
      return;
    }

    const folderName = trimmed.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || trimmed;
    try {
      const paths = await ensureWorkspaceScaffold(trimmed, folderName);
      const db = await getDB();
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      await db.execute(
        'INSERT INTO savedApps (id, name, code, source_type, local_path, project_dir, prompt_path, goal, kind, tools_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [id, folderName, '', 'workspace', trimmed, paths.projectDir, 'project.md', '', 'generic', '[]', now]
      );
      const newProject: SavedProject = {
        id, name: folderName, code: '', created_at: now,
        source_type: 'workspace', local_path: trimmed, project_dir: paths.projectDir,
        goal: '', kind: 'generic', tools_json: '[]',
      };
      setProjects((prev) => [newProject, ...prev]);
      setIsImporting(false);
      setImportPath('');
      setImportAsWorkspace(false);
      await handleSelectProject(newProject);
      setSaveMessage({ type: 'ok', text: `已注册为工作空间: ${folderName}` });
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setImportError(`Failed to import: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [importPath, handleSelectProject]);

  // ── Send chat message to code agent (multi-turn, user-stoppable) ──
  // opts.skipAddUserMessage：编辑消息后重发用——历史已以编辑后的 user 消息结尾，不再追加
  const sendChat = useCallback(async (content: MessageContent, opts?: { skipAddUserMessage?: boolean }) => {
    const text = extractText(content);
    if (!text || !selectedProject) return;
    setChatLoading(true);

    // Create abort controller so user can stop mid-run
    const abortController = new AbortController();
    chatAbortRef.current = abortController;

    const sid = activeSessionId || selectedProject.id;

    // ── Get API key ──
    const modelStore = useModelConfigStore.getState();
    const providers = modelStore.providers;
    const defaultProv = providers.find((p) => p.isDefault) || providers[0];
    if (!defaultProv) {
      setChatMessages((prev) => ({
        ...prev, [sid]: [...(prev[sid] || []), { id: crypto.randomUUID(), role: 'assistant', content: '❌ 没有配置模型，请先在「模型」页面添加一个模型提供商。', toolCalls: [] }],
      }));
      setChatLoading(false);
      return;
    }
    let apiKey: string;
    try { apiKey = await modelStore.getApiKey(defaultProv.id, ''); } catch {
      setChatMessages((prev) => ({
        ...prev, [sid]: [...(prev[sid] || []), { id: crypto.randomUUID(), role: 'assistant', content: '❌ 无法解密 API Key，请在模型设置中重新保存。', toolCalls: [] }],
      }));
      setChatLoading(false);
      return;
    }

    // ── Build project context (only on first message of a conversation) ──
    const isFolder = isFolderProject(selectedProject);
    const existingHistory = chatHistoriesRef.current[sid];
    const isFirstMessage = !existingHistory || existingHistory.length === 0;

    let userContent: string;
    if (isFirstMessage && !opts?.skipAddUserMessage) {
      const typeLabel = selectedProject.source_type === 'workspace'
        ? '工作空间项目'
        : (isFolder ? '导入的外部项目' : '生成的项目');
      userContent = `[当前项目]\n项目名: ${selectedProject.name}\n类型: ${typeLabel}`;
      const workDir = selectedProject.local_path || selectedProject.project_dir;
      if (isFolder && workDir) {
        userContent += `\n工作目录: ${workDir}`;
      }
      userContent += `\n\n${text}`;
    } else {
      userContent = text;
    }

    // ── LLM messages — reuse existing history, append new user message ──
    const llmMessages: LLMMessage[] = opts?.skipAddUserMessage
      ? [...(existingHistory || [])]
      : [...(existingHistory || []), { role: 'user', content: userContent }];

    // ── Add user message to visible UI + DB（编辑重发时跳过，消息已在） ──
    if (!opts?.skipAddUserMessage) {
      const userMsg: ChatMessage = { id: crypto.randomUUID(), role: 'user', content: content, toolCalls: [] };
      setChatMessages((prev) => {
        const msgs = [...(prev[sid] || []), userMsg];
        return { ...prev, [sid]: msgs };
      });
      saveProjectChatMsg(sid, userMsg);  // fire-and-forget persist
    }

    // ── Set up executor ──
    let executor: ISkillExecutor;
    try {
      executor = await getOrCreateExecutor(defaultProv, apiKey);
    } catch (e) {
      setChatMessages((prev) => ({
        ...prev, [sid]: [...(prev[sid] || []), { id: crypto.randomUUID(), role: 'assistant', content: `❌ 初始化工具执行器失败: ${e instanceof Error ? e.message : String(e)}`, toolCalls: [] }],
      }));
      setChatLoading(false);
      return;
    }

    // ── workspace 项目：注入 project.md 正文 + 工具白名单（项目 agent） ──
    // override_base_prompt 开启时项目 prompt 完全替换静态 base，默认追加到 base 末尾。
    let systemPromptExtra: string | undefined;
    let systemPromptOverride: string | undefined;
    let toolFilter: Set<string> | undefined;
    const workDir = selectedProject.project_dir || selectedProject.local_path || '';
    // 路径规则置顶：防止产物写到应用工作空间根（而非项目目录）
    const pathRule = workDir
      ? `【文件路径规则】\n本项目工作目录（绝对路径）：${workDir}\nread_file / write_file / run_command 等文件操作一律使用以该绝对路径开头的路径；项目产物写入工作目录下或其 docs/ 子目录。`
      : '';
    if (selectedProject.project_dir) {
      try {
        const ctx = await loadWorkspaceContext(selectedProject.project_dir);
        // 会话级 prompt 叠加（见 DESIGN §6.2）：
        // frontmatter 的 title/goal（阶段元数据）+ 正文（阶段指令）都注入——
        // 会话文件通常只有 title+goal（访谈/创建时生成），只取正文会丢掉阶段目标。
        let sessionBody = '';
        const sess = sessions.find((s) => s.id === sid && s.promptPath);
        if (sess?.promptPath) {
          try {
            const manifest = parseSessionMd(
              await readTextFile(`${selectedProject.project_dir}/${sess.promptPath}`),
            );
            const head = [
              manifest.title ? `会话：${manifest.title}${sess.promptPath ? `（prompt 文件：${sess.promptPath}）` : ''}` : '',
              manifest.goal ? `阶段目标：${manifest.goal}` : '',
            ].filter(Boolean).join('\n');
            const parts: string[] = [];
            if (head) parts.push(`【当前阶段】\n${head}`);
            if (manifest.body) parts.push(manifest.body);
            sessionBody = parts.join('\n\n');
          } catch (e) {
            console.warn('[apps] 会话 prompt 读取失败:', sess.promptPath, e);
          }
        }
        const combined = [pathRule, ctx.promptBody, sessionBody].filter(Boolean).join('\n\n');
        if (combined) {
          if (selectedProject.override_base_prompt) systemPromptOverride = combined;
          else systemPromptExtra = combined;
        }
        if (ctx.tools.length > 0) toolFilter = new Set(ctx.tools);
      } catch { /* 工作空间上下文加载失败不阻塞对话 */ }
    } else if (pathRule) {
      // imported 文件夹项目：至少注入路径规则
      systemPromptExtra = pathRule;
    }

    // 工具描述里的"工作区绝对路径"临时指向项目目录（只影响本次请求的工具 schema；结束后恢复，主聊天不受影响）
    let restoreToolsWs: (() => void) | null = null;
    if (workDir) {
      try {
        const { applyWorkspacePath } = await import('@/skills/builtin-executor');
        restoreToolsWs = await applyWorkspacePath(workDir);
      } catch { /* 描述切换失败不阻塞对话 */ }
    }

    // ── Assistant placeholder for real-time streaming ──
    const assistantMsg: ChatMessage = { id: crypto.randomUUID(), role: 'assistant', content: '', toolCalls: [] };
    setChatMessages((prev) => ({ ...prev, [sid]: [...(prev[sid] || []), assistantMsg] }));

    // Track tool calls + final content for DB save
    const allToolLabels: string[] = [];
    let lastContent = '';

    try {
      await runAgentLoop(llmMessages, {
        endpoint: AgentEndpoint.projectAgent,
        provider: defaultProv,
        apiKey,
        executor,
        maxRounds: 999,   // project dev needs many rounds; user stops manually
        abortSignal: abortController.signal,
        systemPromptExtra,
        systemPromptOverride,
        toolFilter,
        // request_user_input：在 ChatPanel 内渲染表单，暂停等待用户填写
        onUserInput: (message, fields) => {
          return new Promise<Record<string, string>>((resolve, reject) => {
            chatUserInputRejectRef.current = reject;
            setChatUserInputForm({
              message,
              fields,
              onSubmit: (values) => {
                setChatUserInputForm(undefined);
                chatUserInputRejectRef.current = null;
                resolve(values);
              },
            });
          });
        },
        onText: (cumulative) => {
          lastContent = cumulative;
          // Real-time streaming update
          setChatMessages((prev) => {
            const msgs = [...(prev[sid] || [])];
            const last = msgs[msgs.length - 1];
            if (last && last.role === 'assistant') {
              last.content = cumulative;
            }
            return { ...prev, [sid]: msgs };
          });
        },
        onToolCall: (name, args) => {
          const label = `🔧 ${name} ${JSON.stringify(args).substring(0, 80)}`;
          allToolLabels.push(label);
          setChatMessages((prev) => {
            const msgs = [...(prev[sid] || [])];
            const last = msgs[msgs.length - 1];
            if (last && last.role === 'assistant') {
              last.toolCalls = [...last.toolCalls, label];
            }
            return { ...prev, [sid]: msgs };
          });
        },
      });
    } catch (e) {
      setChatMessages((prev) => {
        const msgs = [...(prev[sid] || [])];
        const last = msgs[msgs.length - 1];
        if (last && last.role === 'assistant') {
          last.content = last.content || `❌ 请求失败: ${e instanceof Error ? e.message : String(e)}`;
        }
        return { ...prev, [sid]: msgs };
      });
    } finally {
      restoreToolsWs?.();
    }

    // Ensure content is never empty
    setChatMessages((prev) => {
      const msgs = [...(prev[sid] || [])];
      const last = msgs[msgs.length - 1];
      if (last && last.role === 'assistant' && !last.content) {
        last.content = '(无响应)';
      }
      return { ...prev, [sid]: msgs };
    });

    // Persist LLM history for next message (runAgentLoop appends to the array)
    chatHistoriesRef.current[sid] = llmMessages;

    // Save assistant message to DB
    if (lastContent) {
      saveProjectChatMsg(sid, { id: assistantMsg.id, role: 'assistant', content: lastContent, toolCalls: allToolLabels });
    }

    chatAbortRef.current = null;
    setChatLoading(false);
    setTimeout(() => chatEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
  }, [selectedProject, activeSessionId, sessions]);

  /** ChatPanel onSend 入口（签名兼容 agentContext 参数）。 */
  const handleChatSend = useCallback(async (content: MessageContent) => {
    await sendChat(content);
  }, [sendChat]);

  /** 删除消息：user 消息连带其后的回复轮次一起删（与主聊天 chat-store 语义一致）。 */
  const handleDeleteChatMessage = useCallback(async (msgId: string) => {
    if (chatLoading) return;
    const sid = activeSessionId || selectedProject?.id;
    if (!sid) return;
    const msgs = chatMessages[sid] || [];
    const idx = msgs.findIndex((m) => m.id === msgId);
    if (idx < 0) return;
    const ids = new Set<string>([msgId]);
    if (msgs[idx].role === 'user') {
      for (let i = idx + 1; i < msgs.length; i++) {
        if (msgs[i].role === 'user') break;
        ids.add(msgs[i].id);
      }
    }
    const remaining = msgs.filter((m) => !ids.has(m.id));
    setChatMessages((prev) => ({ ...prev, [sid]: remaining }));
    chatHistoriesRef.current[sid] = buildHistoryFromMessages(remaining);
    try {
      const db = await getDB();
      const placeholders = [...ids].map(() => '?').join(',');
      await db.execute(`DELETE FROM messages WHERE id IN (${placeholders})`, [...ids]);
    } catch { /* DB 清理失败不阻塞 UI */ }
  }, [chatMessages, chatLoading, activeSessionId, selectedProject]);

  /** 编辑消息：更新内容 + 截断其后所有消息 + 自动重发（与主聊天 chat-store 语义一致）。 */
  const handleEditChatMessage = useCallback(async (msgId: string, newContent: string) => {
    if (chatLoading) return;
    const sid = activeSessionId || selectedProject?.id;
    if (!sid) return;
    const msgs = chatMessages[sid] || [];
    const idx = msgs.findIndex((m) => m.id === msgId);
    if (idx < 0 || !newContent.trim()) return;
    const subsequentIds = msgs.slice(idx + 1).map((m) => m.id);
    const remaining = msgs.slice(0, idx + 1).map((m) => (m.id === msgId ? { ...m, content: newContent } : m));
    setChatMessages((prev) => ({ ...prev, [sid]: remaining }));
    chatHistoriesRef.current[sid] = buildHistoryFromMessages(remaining);
    try {
      const db = await getDB();
      await db.execute('UPDATE messages SET content = ? WHERE id = ?', [newContent, msgId]);
      if (subsequentIds.length > 0) {
        const placeholders = subsequentIds.map(() => '?').join(',');
        await db.execute(`DELETE FROM messages WHERE id IN (${placeholders})`, subsequentIds);
      }
    } catch { /* DB 同步失败不阻塞 */ }
    await sendChat(newContent as MessageContent, { skipAddUserMessage: true });
  }, [chatMessages, chatLoading, activeSessionId, selectedProject, sendChat]);

  // ── Session window management (workspace 多标签) ──
  const handleOpenSession = useCallback(async (sessionId: string) => {
    setActiveSessionId(sessionId);
    setOpenSessionIds((prev) => (prev.includes(sessionId) ? prev : [...prev, sessionId]));
    await loadSessionChat(sessionId);
  }, [loadSessionChat]);

  const handleCloseSession = useCallback((sessionId: string) => {
    const next = openSessionIds.filter((id) => id !== sessionId);
    setOpenSessionIds(next);
    if (sessionId === activeSessionId && next.length > 0) {
      setActiveSessionId(next[next.length - 1]);
    }
  }, [openSessionIds, activeSessionId]);

  const handleNewSession = useCallback(async () => {
    if (!selectedProject?.project_dir) return;
    const { fileName, title } = await createSessionFile(selectedProject.project_dir, '新会话');
    const s = await createProjectSession({
      projectId: selectedProject.id,
      title,
      promptPath: `sessions/${fileName}`,
      sortOrder: sessions.length,
    });
    setSessions((prev) => [...prev, s]);
    setOpenSessionIds((prev) => [...prev, s.id]);
    setActiveSessionId(s.id);
  }, [selectedProject, sessions]);

  /** 会话改名提交（侧栏双击进入内联编辑）。 */
  const commitSessionRename = useCallback(async (session: ProjectSession, newTitle: string) => {
    const title = newTitle.trim();
    if (!title || title === session.title) return;
    await renameProjectSession(session.id, title);
    if (selectedProject?.project_dir && session.promptPath) {
      try {
        await renameSessionFile(selectedProject.project_dir, session.promptPath, title);
      } catch { /* 文件更新失败不阻塞表记录更新 */ }
    }
    setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, title } : s)));
  }, [selectedProject]);

  /** 删除会话：project_sessions 记录 + messages（防孤儿）+ session 文件一并清理。 */
  const handleDeleteSession = useCallback(async (session: ProjectSession) => {
    if (!confirm(`删除会话「${session.title}」？\n其对话记录与 session 文件将一并删除，不可恢复。`)) return;
    try {
      await deleteProjectSessionDeep({
        sessionId: session.id,
        projectDir: selectedProject?.project_dir,
        promptPath: session.promptPath,
      });
      const rest = sessions.filter((s) => s.id !== session.id && s.status !== 'archived');
      setSessions((prev) => prev.filter((s) => s.id !== session.id));
      setOpenSessionIds((prev) => prev.filter((id) => id !== session.id));
      setChatMessages((prev) => { const n = { ...prev }; delete n[session.id]; return n; });
      delete chatHistoriesRef.current[session.id];
      if (activeSessionId === session.id) {
        const nextId = rest[0]?.id || selectedProject?.id || '';
        setActiveSessionId(nextId);
        if (nextId && nextId !== selectedProject?.id) await loadSessionChat(nextId);
      }
      setSaveMessage({ type: 'ok', text: '会话已删除' });
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setSaveMessage({ type: 'err', text: `删除失败: ${err instanceof Error ? err.message : String(err)}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [selectedProject, activeSessionId, sessions, loadSessionChat]);

  /** 归档 / 恢复会话（project_sessions.status）。 */
  const handleToggleArchiveSession = useCallback(async (session: ProjectSession) => {
    const next = session.status === 'archived' ? 'active' : 'archived';
    try {
      await setProjectSessionStatus(session.id, next);
      setSessions((prev) => prev.map((s) => (s.id === session.id ? { ...s, status: next } : s)));
    } catch (err) {
      setSaveMessage({ type: 'err', text: `操作失败: ${err instanceof Error ? err.message : String(err)}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, []);

  /** 切换 override_base_prompt：项目 prompt 追加 / 完全替换静态 base。 */
  const handleToggleOverrideBase = useCallback(async () => {
    if (!selectedProject) return;
    const next = selectedProject.override_base_prompt ? 0 : 1;
    try {
      const db = await getDB();
      await db.execute('UPDATE savedApps SET override_base_prompt = ? WHERE id = ?', [next, selectedProject.id]);
      setSelectedProject((prev) => (prev ? { ...prev, override_base_prompt: next } : prev));
      setProjects((prev) => prev.map((p) => (p.id === selectedProject.id ? { ...p, override_base_prompt: next } : p)));
      setSaveMessage({ type: 'ok', text: next ? '项目 Prompt 将完全替换 base' : '项目 Prompt 追加到 base 末尾' });
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (err) {
      setSaveMessage({ type: 'err', text: `保存失败: ${err instanceof Error ? err.message : String(err)}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [selectedProject]);

  // ── 工具白名单编辑（project 项目级 / create 创建时） ──
  const openToolSelector = useCallback(async (mode: 'project' | 'create') => {
    try {
      const executor = await getOrCreateExecutor();
      setAllToolsCache(executor.allTools);
      if (mode === 'project' && selectedProject?.project_dir) {
        const ctx = await loadWorkspaceContext(selectedProject.project_dir);
        setToolDraft(new Set(ctx.tools));
      } else {
        setToolDraft(new Set(createTools));
      }
      setToolSelectorMode(mode);
      setShowToolSelector(true);
    } catch (e) {
      setSaveMessage({ type: 'err', text: `加载工具列表失败: ${e instanceof Error ? e.message : String(e)}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [selectedProject, createTools]);

  const saveTools = useCallback(async (tools: Set<string>) => {
    const list = [...tools];
    if (toolSelectorMode === 'create') {
      setCreateTools(new Set(list));
      setShowToolSelector(false);
      return;
    }
    if (!selectedProject?.project_dir) return;
    try {
      await writeProjectTools(selectedProject.project_dir, list);
      const toolsJson = JSON.stringify(list);
      setSelectedProject((prev) => (prev ? { ...prev, tools_json: toolsJson } : prev));
      setProjects((prev) => prev.map((p) => (p.id === selectedProject.id ? { ...p, tools_json: toolsJson } : p)));
      setSaveMessage({ type: 'ok', text: '工具白名单已保存' });
      setTimeout(() => setSaveMessage(null), 3000);
    } catch (e) {
      setSaveMessage({ type: 'err', text: `保存失败: ${e instanceof Error ? e.message : String(e)}` });
      setTimeout(() => setSaveMessage(null), 3000);
    }
  }, [toolSelectorMode, selectedProject]);

  // ── Stop running chat ──
  const handleChatStop = useCallback(() => {
    chatAbortRef.current?.abort();
    // 有挂起的 request_user_input 表单时一并取消，避免 promise 永远 pending
    if (chatUserInputRejectRef.current) {
      chatUserInputRejectRef.current(new Error('用户取消输入'));
      chatUserInputRejectRef.current = null;
      setChatUserInputForm(undefined);
    }
  }, []);

  // ── Filter ──
  const filteredProjects = projects.filter((p) =>
    p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    (p.local_path || '').toLowerCase().includes(searchQuery.toLowerCase())
  );

  const isGenerated = !isFolderProject(selectedProject);
  const folderPath = selectedProject?.local_path || selectedProject?.project_dir || '';
  const currentSession = sessions.find((s) => s.id === activeSessionId);
  const visibleSessions = showArchivedSessions ? sessions : sessions.filter((s) => s.status !== 'archived');

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setSidebarOpen(!sidebarOpen)}
            className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-500 transition-colors"
            title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          >
            {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeft size={16} />}
          </button>
          <h1 className="text-[16px] font-bold text-zinc-900 dark:text-zinc-100">
            {t('projects.title')}
          </h1>
          <span className="px-2 py-0.5 rounded-full text-[11px] bg-zinc-100 dark:bg-zinc-800 text-zinc-500">
            {projects.length}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => { setIsImporting(true); setIsCreating(false); setIsCreatingWorkspace(false); }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-green-500 hover:bg-green-600 text-white transition-colors"
          >
            <Import size={14} />
            {t('projects.import')}
          </button>
          <button
            onClick={() => { setIsCreatingWorkspace(true); setIsCreating(false); setIsImporting(false); }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-purple-500 hover:bg-purple-600 text-white transition-colors"
            title="新建工作空间（folder-based：project.md / tools.json / sessions）"
          >
            <Folder size={14} />
            工作空间
          </button>
          <button
            onClick={() => { setIsCreating(true); setIsImporting(false); setIsCreatingWorkspace(false); }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-blue-500 hover:bg-blue-600 text-white transition-colors"
            title="轻量单文件 HTML 原型（存 DB，不建文件夹）；需要 LLM 长期协作请用「工作空间」"
          >
            <Plus size={14} />
            {t('projects.newProject')}
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 flex min-h-0">
        {/* Left Sidebar - Project List */}
        {sidebarOpen && (
        <div className="w-72 border-r border-zinc-200 dark:border-zinc-800 flex flex-col shrink-0">
          {/* Search */}
          <div className="p-3 border-b border-zinc-200 dark:border-zinc-800">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search projects..."
                className="w-full pl-9 pr-3 py-2 text-[12px] bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50"
              />
            </div>
          </div>

          {/* New Project Form */}
          {isCreating && (
            <div className="p-3 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900">
              <input
                type="text"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder={t('projects.projectName') + '...'}
                className="w-full px-3 py-2 text-[12px] bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreateProject();
                  if (e.key === 'Escape') { setIsCreating(false); setNewProjectName(''); }
                }}
              />
              <div className="flex gap-2 mt-2">
                <button
                  onClick={handleCreateProject}
                  className="flex-1 px-3 py-1.5 text-[11px] font-medium bg-blue-500 hover:bg-blue-600 text-white rounded-lg transition-colors"
                >
                  Create
                </button>
                <button
                  onClick={() => { setIsCreating(false); setNewProjectName(''); }}
                  className="flex-1 px-3 py-1.5 text-[11px] font-medium bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 rounded-lg transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* New Workspace Form */}
          {isCreatingWorkspace && (
            <div className="p-3 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900">
              <input
                type="text"
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                placeholder="工作空间名称..."
                className="w-full px-3 py-2 text-[12px] bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500/50"
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreateWorkspace();
                  if (e.key === 'Escape') closeWorkspaceForm();
                }}
              />
              <input
                type="text"
                value={workspaceGoal}
                onChange={(e) => setWorkspaceGoal(e.target.value)}
                placeholder="目标（可选，一句话）"
                className="w-full px-3 py-2 mt-2 text-[12px] bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500/50"
                onKeyDown={(e) => { if (e.key === 'Enter') handleCreateWorkspace(); }}
              />
              <div className="flex items-center justify-between mt-2">
                <span className="text-[10px] text-zinc-400">
                  工具白名单：{createTools.size > 0 ? `${createTools.size} 个已选` : '默认全量'}
                </span>
                <button
                  onClick={() => openToolSelector('create')}
                  className="px-2 py-1 rounded text-[10px] bg-zinc-100 dark:bg-zinc-800 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                >
                  选择工具
                </button>
              </div>
              {showToolSelector && toolSelectorMode === 'create' && (
                <ToolSelectorPanel
                  tools={allToolsCache}
                  selected={toolDraft}
                  setSelected={saveTools}
                  onClose={() => setShowToolSelector(false)}
                  compact
                />
              )}
              <div className="flex gap-2 mt-2">
                <button
                  onClick={handleCreateWorkspace}
                  className="flex-1 px-3 py-1.5 text-[11px] font-medium bg-purple-500 hover:bg-purple-600 text-white rounded-lg transition-colors"
                >
                  创建
                </button>
                <button
                  onClick={handleStartInterview}
                  disabled={interviewLoading || !!interviewAsk || !!interviewPlan}
                  className={`flex-1 px-3 py-1.5 text-[11px] font-medium rounded-lg transition-colors ${
                    interviewLoading || !!interviewAsk || !!interviewPlan
                      ? 'bg-zinc-300 dark:bg-zinc-600 text-zinc-500 cursor-not-allowed'
                      : 'bg-indigo-500 hover:bg-indigo-600 text-white'
                  }`}
                >
                  {interviewLoading ? '访谈中...' : 'AI 访谈'}
                </button>
                <button
                  onClick={closeWorkspaceForm}
                  className="flex-1 px-3 py-1.5 text-[11px] font-medium bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 rounded-lg transition-colors"
                >
                  取消
                </button>
              </div>

              {/* AI 访谈面板：对话日志 + 内联问答表单 + 计划确认 */}
              {(interviewLog.length > 0 || interviewLoading || interviewPlan) && (
                <div className="mt-2 border border-indigo-200 dark:border-indigo-800 rounded-lg p-2 bg-white dark:bg-zinc-800">
                  {/* 访谈日志 */}
                  <div className="max-h-40 overflow-y-auto space-y-1.5 mb-2">
                    {interviewLog.map((turn, i) => (
                      <div
                        key={i}
                        className={`text-[11px] px-2 py-1 rounded whitespace-pre-wrap ${
                          turn.role === 'ai'
                            ? 'bg-indigo-50 dark:bg-indigo-900/30 text-zinc-700 dark:text-zinc-200'
                            : 'bg-zinc-100 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300 ml-4'
                        }`}
                      >
                        {turn.text}
                      </div>
                    ))}
                    {interviewLoading && !interviewAsk && !interviewPlan && (
                      <div className="flex items-center gap-1.5 text-[10px] text-zinc-400 px-2">
                        <LoaderCircle size={10} className="animate-spin" />
                        AI 思考中…
                      </div>
                    )}
                  </div>

                  {/* 当前提问（request_user_input 的 fields / 自由文本） */}
                  {interviewAsk && (
                    <div className="border-t border-zinc-100 dark:border-zinc-700 pt-2">
                      {interviewAsk.fields.length > 0 ? (
                        <div className="space-y-1.5">
                          {interviewAsk.fields.map((f) => (
                            <div key={f.key}>
                              <label className="block text-[10px] text-zinc-500 mb-0.5">{f.label}</label>
                              <input
                                type={f.type === 'password' ? 'password' : 'text'}
                                value={interviewAnswers[f.key] ?? ''}
                                onChange={(e) => setInterviewAnswers((prev) => ({ ...prev, [f.key]: e.target.value }))}
                                onKeyDown={(e) => { if (e.key === 'Enter') submitInterviewAnswer(); }}
                                className="w-full px-2 py-1 text-[11px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-600 rounded focus:outline-none focus:ring-1 focus:ring-indigo-500/50"
                                autoFocus={interviewAsk.fields[0]?.key === f.key}
                              />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <textarea
                          value={interviewAnswers['answer'] ?? ''}
                          onChange={(e) => setInterviewAnswers({ answer: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitInterviewAnswer(); }
                          }}
                          rows={2}
                          placeholder="输入回答…（Enter 发送，Shift+Enter 换行）"
                          className="w-full px-2 py-1 text-[11px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-600 rounded focus:outline-none focus:ring-1 focus:ring-indigo-500/50 resize-none"
                          autoFocus
                        />
                      )}
                      <div className="flex gap-2 mt-1.5">
                        <button
                          onClick={submitInterviewAnswer}
                          className="px-2.5 py-1 text-[11px] font-medium bg-indigo-500 hover:bg-indigo-600 text-white rounded transition-colors"
                        >
                          发送
                        </button>
                        <button
                          onClick={cancelInterview}
                          className="px-2.5 py-1 text-[11px] font-medium bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 rounded transition-colors"
                        >
                          取消访谈
                        </button>
                      </div>
                    </div>
                  )}

                  {/* 计划确认（替代 window.confirm） */}
                  {interviewPlan && (
                    <div className="border-t border-zinc-100 dark:border-zinc-700 pt-2 space-y-1">
                      <p className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-200">项目计划（确认后创建）</p>
                      <div className="text-[10px] text-zinc-500 dark:text-zinc-400 space-y-0.5">
                        <p><b>名称：</b>{interviewPlan.name}</p>
                        <p><b>目标：</b>{interviewPlan.goal || '（空）'}</p>
                        <p><b>类型：</b>{interviewPlan.kind}</p>
                        <p><b>工具：</b>{interviewPlan.tools.join(', ') || '（默认全量）'}</p>
                        <p><b>会话：</b>{interviewPlan.sessions.map((s) => s.title).join('、') || '默认'}</p>
                      </div>
                      {interviewPlan.promptBody && (
                        <pre className="max-h-24 overflow-y-auto p-2 rounded bg-zinc-50 dark:bg-zinc-900 text-[10px] text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap">
                          {interviewPlan.promptBody}
                        </pre>
                      )}
                      <div className="flex gap-2">
                        <button
                          onClick={handleConfirmInterviewPlan}
                          className="px-2.5 py-1 text-[11px] font-medium bg-purple-500 hover:bg-purple-600 text-white rounded transition-colors"
                        >
                          确认创建
                        </button>
                        <button
                          onClick={cancelInterview}
                          className="px-2.5 py-1 text-[11px] font-medium bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 rounded transition-colors"
                        >
                          放弃
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Import Folder Form */}
          {isImporting && (
            <div className="p-3 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900">
              <p className="text-[11px] text-zinc-500 mb-2">{t('projects.importDesc')}</p>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={importPath}
                  onChange={(e) => { setImportPath(e.target.value); setImportError(null); }}
                  placeholder={t('projects.folderPath') + ' (e.g. D:\\my-project)'}
                  className="flex-1 px-3 py-2 text-[12px] bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/50 font-mono"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleImportFolder();
                    if (e.key === 'Escape') { setIsImporting(false); setImportPath(''); setImportError(null); }
                  }}
                />
                <button
                  onClick={selectFolderDialog}
                  className="px-3 py-2 text-[11px] font-medium bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 rounded-lg transition-colors whitespace-nowrap"
                  title="Browse folders"
                >
                  <FolderOpen size={14} />
                </button>
              </div>
              {importError && (
                <p className="text-[11px] text-red-500 mt-1">{importError}</p>
              )}
              <label className="flex items-start gap-2 mt-2 text-[11px] text-zinc-500 dark:text-zinc-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={importAsWorkspace}
                  onChange={(e) => setImportAsWorkspace(e.target.checked)}
                  className="mt-0.5 rounded"
                />
                <span>
                  作为<b className="text-indigo-500">工作空间项目</b>导入（补建 project.md / tools.json / sessions，已有文件不覆盖）
                </span>
              </label>
              <div className="flex gap-2 mt-2">
                <button
                  onClick={() => { if (importAsWorkspace) handleImportWorkspace(); else handleImportFolder(); }}
                  disabled={!importPath.trim()}
                  className={`flex-1 px-3 py-1.5 text-[11px] font-medium rounded-lg transition-colors ${
                    importPath.trim()
                      ? 'bg-green-500 hover:bg-green-600 text-white'
                      : 'bg-zinc-300 dark:bg-zinc-600 text-zinc-500 cursor-not-allowed'
                  }`}
                >
                  {t('projects.importConfirm')}
                </button>
                <button
                  onClick={() => { setIsImporting(false); setImportPath(''); setImportError(null); }}
                  className="flex-1 px-3 py-1.5 text-[11px] font-medium bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 rounded-lg transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Project List */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {loading ? (
              <div className="flex items-center justify-center py-8 text-zinc-400">
                <RefreshCw size={16} className="animate-spin mr-2" />
                Loading...
              </div>
            ) : filteredProjects.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-8 text-zinc-400">
                <FolderOpen size={32} className="mb-2 opacity-30" />
                <p className="text-[12px]">
                  {searchQuery ? 'No matching projects' : t('projects.noProjects')}
                </p>
                {!searchQuery && (
                  <button
                    onClick={() => setIsCreating(true)}
                    className="mt-2 text-[11px] text-blue-500 hover:text-blue-600"
                  >
                    {t('projects.createFirst')}
                  </button>
                )}
              </div>
            ) : (
              filteredProjects.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  isSelected={selectedProject?.id === project.id}
                  isActive={activeProject?.id === project.id}
                  onSelect={() => handleSelectProject(project)}
                  onDelete={() => handleDeleteProject(project.id)}
                />
              ))
            )}
          </div>
        </div>
        )}

        {/* Right Content */}
        <div className="flex-1 flex flex-col min-h-0">
          {selectedProject ? (
            <>
              {/* Toolbar */}
              <div className="flex items-center justify-between px-4 py-2 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900">
                <div className="flex items-center gap-3">
                  <h2 className="text-[13px] font-semibold text-zinc-700 dark:text-zinc-300">
                    {selectedProject.name}
                  </h2>
                  {!isGenerated && folderPath && (
                    <span className="text-[10px] text-zinc-400 font-mono truncate max-w-[300px]">
                      {folderPath}
                    </span>
                  )}
                  {saveMessage && (
                    <span className={`text-[11px] px-2 py-0.5 rounded ${
                      saveMessage.type === 'ok'
                        ? 'bg-green-100 dark:bg-green-900 text-green-600 dark:text-green-400'
                        : 'bg-red-100 dark:bg-red-900 text-red-600 dark:text-red-400'
                    }`}>
                      {saveMessage.text}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {isGenerated && (
                    <>
                      <button
                        onClick={() => setEditMode(!editMode)}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                          editMode
                            ? 'bg-blue-100 dark:bg-blue-900 text-blue-600 dark:text-blue-400'
                            : 'bg-zinc-200 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-300 dark:hover:bg-zinc-600'
                        }`}
                      >
                        <Code size={12} />
                        {editMode ? 'Editing' : 'Edit'}
                      </button>
                      {editMode && (
                        <button
                          onClick={handleSaveCode}
                          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-green-500 hover:bg-green-600 text-white transition-colors"
                        >
                          <Save size={12} />
                          Save
                        </button>
                      )}
                      <button
                        onClick={handleRefreshPreview}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-zinc-200 dark:bg-zinc-700 hover:bg-zinc-300 dark:hover:bg-zinc-600 text-zinc-600 dark:text-zinc-400 transition-colors"
                      >
                        <RefreshCw size={12} />
                        Refresh
                      </button>
                      <button
                        onClick={() => setShowConsole(!showConsole)}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                          showConsole
                            ? 'bg-purple-100 dark:bg-purple-900 text-purple-600 dark:text-purple-400'
                            : 'bg-zinc-200 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-300 dark:hover:bg-zinc-600'
                        }`}
                      >
                        {showConsole ? <EyeOff size={12} /> : <Eye size={12} />}
                        Console
                      </button>
                    </>
                  )}
                  {!isGenerated && editMode && (
                    <button
                      onClick={handleSaveCode}
                      className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-green-500 hover:bg-green-600 text-white transition-colors"
                    >
                      <Save size={12} />
                      Save to Disk
                    </button>
                  )}
                </div>
              </div>

              {/* Content Area */}
              <div className="flex-1 flex min-h-0">
                {isGenerated ? (
                  <>
                    {/* Generated: Editor + Preview */}
                    {editMode && (
                      <div className="w-1/2 border-r border-zinc-200 dark:border-zinc-800">
                        <CodeEditor
                          code={editedCode}
                          onChange={setEditedCode}
                          language="html"
                        />
                      </div>
                    )}
                    <div className={`flex flex-col ${editMode ? 'w-1/2' : 'w-full'}`}>
                      <div className="flex-1 min-h-0">
                        {preview.projectId === selectedProject.id && preview.isolatedDocument ? (
                          <HTMLPreview
                            htmlContent={preview.htmlContent}
                            isolatedDocument={preview.isolatedDocument}
                            onConsoleLog={setConsoleLogs}
                          />
                        ) : (
                          <div className="flex items-center justify-center h-full text-zinc-400">
                            <div className="text-center">
                              <Play size={32} className="mx-auto mb-2 opacity-30" />
                              <p className="text-[12px]">Click Refresh to preview</p>
                            </div>
                          </div>
                        )}
                      </div>
                      {showConsole && (
                        <div className="h-48 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-900 text-zinc-100 overflow-auto">
                          <div className="sticky top-0 flex items-center justify-between px-3 py-1.5 bg-zinc-800 border-b border-zinc-700">
                            <span className="text-[11px] font-medium text-zinc-400">Console</span>
                            <button onClick={() => setConsoleLogs([])} className="text-[10px] text-zinc-500 hover:text-zinc-300">Clear</button>
                          </div>
                          <div className="p-3 font-mono text-[11px] space-y-1">
                            {consoleLogs.length === 0 ? (
                              <p className="text-zinc-500">No console output</p>
                            ) : (
                              consoleLogs.map((log, i) => (
                                <div key={i} className={`${
                                  log.startsWith('[ERROR]') ? 'text-red-400' : log.startsWith('[WARN]') ? 'text-yellow-400' : log.startsWith('[INFO]') ? 'text-blue-400' : 'text-zinc-300'
                                }`}>{log}</div>
                              ))
                            )}
                          </div>
                        </div>
                      )}
                      {/* Chat Panel — below preview */}
                      <div className="shrink-0 border-t border-zinc-200 dark:border-zinc-800">
                        <ChatPanel
                          messages={toDisplayMessages(chatMessages[activeSessionId || selectedProject.id] || [])}
                          onSend={handleChatSend}
                          userInputForm={chatUserInputForm}
                          allowDelete
                          allowEdit
                          onDeleteMessage={handleDeleteChatMessage}
                          onEditMessage={handleEditChatMessage}
                          isStreaming={chatLoading}
                          onStop={handleChatStop}
                          allowStop
                          showStreaming
                          layout="compact"
                          maxHeight="140px"
                          inputPlaceholder={`Tell code agent about ${selectedProject.name}...`}
                          emptyTitle="与 code agent 对话，操作当前项目"
                          header={
                            <div className="flex items-center gap-2 px-3 py-1.5 border-b border-zinc-100 dark:border-zinc-800">
                              <Bot size={13} className="text-blue-500" />
                              <span className="text-[11px] font-medium text-zinc-500">Chat</span>
                              {chatLoading && (
                                <span className="flex items-center gap-1 text-[10px] text-zinc-400">
                                  <LoaderCircle size={10} className="animate-spin" />
                                </span>
                              )}
                            </div>
                          }
                        />
                      </div>
                    </div>
                  </>
                ) : selectedProject.source_type === 'workspace' ? (
                  /* workspace：视图切换（会话视图 / 文档视图）——切会话与点文件两套导航彻底分开 */
                  <div className="flex-1 flex flex-col min-h-0">
                    {/* 视图切换栏 + 项目配置入口（两个视图共用） */}
                    <div className="flex items-center gap-1 px-2 py-1 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900">
                      <button
                        onClick={() => setWorkspaceView('chat')}
                        className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                          workspaceView === 'chat'
                            ? 'bg-blue-500 text-white'
                            : 'text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                        }`}
                      >
                        会话
                      </button>
                      <button
                        onClick={() => setWorkspaceView('docs')}
                        className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors ${
                          workspaceView === 'docs'
                            ? 'bg-blue-500 text-white'
                            : 'text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                        }`}
                      >
                        文档
                      </button>
                      <div className="ml-auto flex items-center gap-1">
                        <button
                          onClick={() => { setWorkspaceView('docs'); handleOpenFile(`${selectedProject.project_dir}/project.md`, 'project.md'); }}
                          className="px-1.5 py-0.5 rounded text-[10px] bg-zinc-100 dark:bg-zinc-800 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                          title="编辑 project.md（项目级 prompt）"
                        >
                          项目 Prompt
                        </button>
                        {currentSession?.promptPath && (
                          <button
                            onClick={() => { setWorkspaceView('docs'); handleOpenFile(`${selectedProject.project_dir}/${currentSession.promptPath}`, currentSession.promptPath.split('/').pop() || 'session.md'); }}
                            className="px-1.5 py-0.5 rounded text-[10px] bg-zinc-100 dark:bg-zinc-800 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                            title="编辑当前会话的 session.md"
                          >
                            会话 Prompt
                          </button>
                        )}
                        <button
                          onClick={handleToggleOverrideBase}
                          className={`px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                            selectedProject.override_base_prompt
                              ? 'bg-amber-100 dark:bg-amber-900/30 text-amber-600 dark:text-amber-400'
                              : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                          }`}
                          title={selectedProject.override_base_prompt
                            ? '开启中：项目 Prompt 完全替换静态 base（点击改为追加）'
                            : '默认：项目 Prompt 追加到 base 末尾（点击改为完全替换）'}
                        >
                          {selectedProject.override_base_prompt ? '替换 base' : '追加 base'}
                        </button>
                        <button
                          onClick={() => { setWorkspaceView('chat'); openToolSelector('project'); }}
                          className="px-1.5 py-0.5 rounded text-[10px] bg-zinc-100 dark:bg-zinc-800 text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700"
                          title="编辑项目工具白名单"
                        >
                          工具
                        </button>
                      </div>
                    </div>

                    {workspaceView === 'chat' ? (
                      /* 会话视图：会话侧栏 + 多标签聊天（撑满高度） */
                      <div className="flex-1 flex min-h-0">
                        {/* 会话纵向侧栏：选中 / 双击改名 / 悬停归档、删除 */}
                        <div className="w-44 shrink-0 border-r border-zinc-200 dark:border-zinc-800 flex flex-col bg-zinc-50 dark:bg-zinc-900">
                          <div className="flex items-center justify-between px-2 py-1.5 border-b border-zinc-200 dark:border-zinc-800">
                            <span className="text-[10px] font-semibold text-zinc-500 uppercase tracking-wider">会话</span>
                            <div className="flex items-center gap-0.5">
                              <button
                                onClick={() => setShowArchivedSessions((v) => !v)}
                                className={`p-0.5 rounded transition-colors ${
                                  showArchivedSessions
                                    ? 'text-amber-500 bg-amber-100 dark:bg-amber-900/30'
                                    : 'text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                                }`}
                                title={showArchivedSessions ? '隐藏已归档' : '显示已归档'}
                              >
                                <Archive size={11} />
                              </button>
                              <button
                                onClick={handleNewSession}
                                className="p-0.5 rounded hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-500"
                                title="新建会话"
                              >
                                <Plus size={11} />
                              </button>
                            </div>
                          </div>
                          <div className="flex-1 overflow-y-auto p-1 space-y-0.5">
                            {visibleSessions.length === 0 ? (
                              <p className="p-2 text-[10px] text-zinc-400">
                                {sessions.length === 0 ? '暂无会话' : '无进行中的会话（可显示已归档）'}
                              </p>
                            ) : (
                              visibleSessions.map((s) => {
                                const isActive = s.id === activeSessionId;
                                const isRenaming = renamingSessionId === s.id;
                                return (
                                  <div
                                    key={s.id}
                                    onClick={() => { if (!isRenaming) handleOpenSession(s.id); }}
                                    onDoubleClick={() => { setRenamingSessionId(s.id); setRenameDraft(s.title); }}
                                    title="双击重命名"
                                    className={`group flex items-center gap-1 px-1.5 py-1 rounded cursor-pointer transition-colors ${
                                      isActive
                                        ? 'bg-blue-100 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400'
                                        : 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
                                    } ${s.status === 'archived' ? 'opacity-50' : ''}`}
                                  >
                                    {isRenaming ? (
                                      <input
                                        value={renameDraft}
                                        onChange={(e) => setRenameDraft(e.target.value)}
                                        onClick={(e) => e.stopPropagation()}
                                        onKeyDown={(e) => {
                                          e.stopPropagation();
                                          if (e.key === 'Enter') { commitSessionRename(s, renameDraft); setRenamingSessionId(''); }
                                          if (e.key === 'Escape') setRenamingSessionId('');
                                        }}
                                        onBlur={() => { commitSessionRename(s, renameDraft); setRenamingSessionId(''); }}
                                        className="w-full px-1 py-0.5 text-[11px] bg-white dark:bg-zinc-900 border border-blue-300 dark:border-blue-700 rounded focus:outline-none"
                                        autoFocus
                                      />
                                    ) : (
                                      <>
                                        <span className="flex-1 truncate text-[11px]">{s.title}</span>
                                        {s.status === 'archived' && (
                                          <span className="text-[8px] text-amber-500 shrink-0">归档</span>
                                        )}
                                        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                                          <button
                                            onClick={(e) => { e.stopPropagation(); setRenamingSessionId(s.id); setRenameDraft(s.title); }}
                                            className="p-0.5 rounded hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-400"
                                            title="重命名"
                                          >
                                            <Pencil size={10} />
                                          </button>
                                          <button
                                            onClick={(e) => { e.stopPropagation(); handleToggleArchiveSession(s); }}
                                            className="p-0.5 rounded hover:bg-amber-100 dark:hover:bg-amber-900/30 text-zinc-400 hover:text-amber-500"
                                            title={s.status === 'archived' ? '恢复会话' : '归档会话'}
                                          >
                                            {s.status === 'archived' ? <ArchiveRestore size={10} /> : <Archive size={10} />}
                                          </button>
                                          <button
                                            onClick={(e) => { e.stopPropagation(); handleDeleteSession(s); }}
                                            className="p-0.5 rounded hover:bg-red-100 dark:hover:bg-red-900/30 text-zinc-400 hover:text-red-500"
                                            title="删除会话"
                                          >
                                            <Trash2 size={10} />
                                          </button>
                                        </div>
                                      </>
                                    )}
                                  </div>
                                );
                              })
                            )}
                          </div>
                        </div>
                        {/* 聊天列：工具面板（可选）+ 会话标签栏 + ChatPanel */}
                        <div className="flex-1 flex flex-col min-w-0 min-h-0">
                          {showToolSelector && (
                            <ToolSelectorPanel
                              tools={allToolsCache}
                              selected={toolDraft}
                              setSelected={saveTools}
                              onClose={() => setShowToolSelector(false)}
                              compact
                            />
                          )}
                          {/* 会话标签栏（打开中的会话窗口） */}
                          <div className="flex items-center gap-1 px-2 py-1.5 border-b border-zinc-200 dark:border-zinc-800 overflow-x-auto">
                            {openSessionIds.map((sid) => {
                              const s = sessions.find((x) => x.id === sid);
                              const isActive = sid === activeSessionId;
                              return (
                                <button
                                  key={sid}
                                  onClick={() => handleOpenSession(sid)}
                                  className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] whitespace-nowrap transition-colors ${
                                    isActive
                                      ? 'bg-blue-500 text-white'
                                      : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                                  }`}
                                >
                                  <span>{s?.title || '会话'}</span>
                                  {isActive && chatLoading && <LoaderCircle size={10} className="animate-spin" />}
                                  <span
                                    onClick={(e) => { e.stopPropagation(); handleCloseSession(sid); }}
                                    className="ml-1 px-0.5 rounded opacity-60 hover:opacity-100 hover:bg-black/10 dark:hover:bg-white/10"
                                    title="关闭会话"
                                  >×</span>
                                </button>
                              );
                            })}
                            <button
                              onClick={handleNewSession}
                              className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-500 shrink-0"
                              title="新建会话"
                            >
                              <Plus size={12} />
                            </button>
                          </div>
                          {/* 当前会话 ChatPanel（撑满剩余高度） */}
                          <div className="flex-1 min-h-0">
                            <ChatPanel
                              messages={toDisplayMessages(chatMessages[activeSessionId] || [])}
                              onSend={handleChatSend}
                              userInputForm={chatUserInputForm}
                              allowDelete
                              allowEdit
                              onDeleteMessage={handleDeleteChatMessage}
                              onEditMessage={handleEditChatMessage}
                              isStreaming={chatLoading}
                              onStop={handleChatStop}
                              allowStop
                              showStreaming
                              inputPlaceholder={`Tell project agent about ${selectedProject.name}...`}
                              emptyTitle="与项目 agent 对话，操作当前会话"
                              header={
                                <div className="flex items-center gap-2 px-3 py-1.5 border-b border-zinc-100 dark:border-zinc-800">
                                  <Bot size={13} className="text-blue-500" />
                                  <span className="text-[11px] font-medium text-zinc-500">{currentSession?.title || '会话'}</span>
                                  {chatLoading && (
                                    <span className="flex items-center gap-1 text-[10px] text-zinc-400">
                                      <LoaderCircle size={10} className="animate-spin" />
                                    </span>
                                  )}
                                </div>
                              }
                            />
                          </div>
                        </div>
                      </div>
                    ) : (
                      /* 文档视图：文件树 + 编辑器 */
                      <div className="flex-1 flex min-h-0">
                        {folderPath && (
                          <div className="w-56 shrink-0">
                            <DiskFileExplorer
                              localPath={folderPath}
                              activeFilePath={activeFileRelPath}
                              onFileSelect={(diskPath) => handleOpenFile(diskPath, diskPath.split(/[\\/]/).pop() || diskPath)}
                            />
                          </div>
                        )}
                        <div className="flex-1 min-h-0">
                          {activeFileRelPath ? (
                            <CodeEditor
                              code={editedCode}
                              onChange={setEditedCode}
                              language={activeFileRelPath.split('.').pop() || 'text'}
                            />
                          ) : (
                            <div className="flex flex-col items-center justify-center h-full text-zinc-400">
                              <FolderOpen size={48} className="mb-3 opacity-30" />
                              <p className="text-[13px] font-medium text-zinc-500 mb-1">
                                {selectedProject.name}
                              </p>
                              <p className="text-[12px] text-zinc-400">
                                从左侧文件树选择文件编辑
                              </p>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  /* imported：文件树 + 编辑器 + 底部聊天（保持原布局） */
                  <>
                    {folderPath && (
                      <div className="w-56 shrink-0">
                        <DiskFileExplorer
                          localPath={folderPath}
                          activeFilePath={activeFileRelPath}
                          onFileSelect={(diskPath) => handleOpenFile(diskPath, diskPath.split(/[\\/]/).pop() || diskPath)}
                        />
                      </div>
                    )}
                    <div className="flex-1 min-h-0">
                      {activeFileRelPath ? (
                        <CodeEditor
                          code={editedCode}
                          onChange={setEditedCode}
                          language={activeFileRelPath.split('.').pop() || 'text'}
                        />
                      ) : (
                        <div className="flex flex-col items-center justify-center h-full text-zinc-400">
                          <FolderOpen size={48} className="mb-3 opacity-30" />
                          <p className="text-[13px] font-medium text-zinc-500 mb-1">
                            {selectedProject.name}
                          </p>
                          <p className="text-[12px] text-zinc-400">
                            Select a file from the explorer to edit
                          </p>
                        </div>
                      )}
                    </div>
                    {/* imported 单会话聊天 */}
                    <div className="shrink-0 border-t border-zinc-200 dark:border-zinc-800">
                      <ChatPanel
                        messages={toDisplayMessages(chatMessages[activeSessionId || selectedProject.id] || [])}
                        onSend={handleChatSend}
                        userInputForm={chatUserInputForm}
                        allowDelete
                        allowEdit
                        onDeleteMessage={handleDeleteChatMessage}
                        onEditMessage={handleEditChatMessage}
                        isStreaming={chatLoading}
                        onStop={handleChatStop}
                        allowStop
                        showStreaming
                        layout="compact"
                        maxHeight="140px"
                        inputPlaceholder={`Tell code agent about ${selectedProject.name}...`}
                        emptyTitle="与 code agent 对话，操作当前项目"
                        header={
                          <div className="flex items-center gap-2 px-3 py-1.5 border-b border-zinc-100 dark:border-zinc-800">
                            <Bot size={13} className="text-blue-500" />
                            <span className="text-[11px] font-medium text-zinc-500">Chat</span>
                            {chatLoading && (
                              <span className="flex items-center gap-1 text-[10px] text-zinc-400">
                                <LoaderCircle size={10} className="animate-spin" />
                              </span>
                            )}
                          </div>
                        }
                      />
                    </div>
                  </>
                )}
              </div>
            </>
          ) : (
            /* Empty State */
            <div className="flex-1 flex flex-col items-center justify-center text-zinc-400 dark:text-zinc-500">
              <FolderOpen size={56} className="mb-4 opacity-30" />
              <h2 className="text-lg font-semibold text-zinc-500 dark:text-zinc-400 mb-2">
                {t('projects.title')}
              </h2>
              <p className="text-[13px] text-center max-w-xs">
                Select a project from the list, import a folder, or create a new one.
              </p>
              <div className="flex items-center gap-3 mt-4">
                <button
                  onClick={() => setIsImporting(true)}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-[12px] font-medium bg-green-500 hover:bg-green-600 text-white transition-colors"
                >
                  <Import size={14} />
                  {t('projects.import')}
                </button>
                <button
                  onClick={() => setIsCreating(true)}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-[12px] font-medium bg-blue-500 hover:bg-blue-600 text-white transition-colors"
                >
                  <Plus size={14} />
                  {t('projects.newProject')}
                </button>
              </div>
            </div>
          )}
        </div>

      </div>
    </div>
  );
}