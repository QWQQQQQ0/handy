// 来源: lib/providers/settings_provider.dart

import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import type { TrustMode } from '@/services/self-admin/permission';

type ThemeMode = 'system' | 'light' | 'dark';

interface AppSettings {
  themeMode: ThemeMode;
  defaultModelProviderId: string | null;
  disabledTools: Set<string>;
  favoriteTools: Set<string>;
  locale: string | null; // 'en', 'zh', or null for system
  enableGlobalListener: boolean; // 是否启用全局输入监听
  workspacePath: string | null; // 用户自定义工作目录（null = 使用默认项目根目录/workspace）
  pythonImportWhitelist: string[]; // execute_code 可用三方库白名单（模块名）
  selfControlTrustMode: TrustMode; // 自控信任模式（strict/normal/auto），默认 normal
  allowSelfCodeEdit: boolean; // 自改代码开关（7c）：dev 恒可用；正式版需开启此项，默认关
  updateManifestUrl: string; // 发布轨更新源（7d）：update-manifest.json 的 http(s) URL 或本地路径
  updatePublicKey: string; // 发布轨公钥覆盖（7d 测试用；正式用编译进包的 UPDATE_PUBLIC_KEY）
}

interface SettingsState extends AppSettings {
  loaded: boolean;

  load: () => void;
  setThemeMode: (mode: ThemeMode) => void;
  setDefaultModelProvider: (id: string) => void;
  disableTool: (toolName: string) => void;
  enableTool: (toolName: string) => void;
  toggleFavorite: (toolName: string) => void;
  setFavoriteTools: (tools: Set<string>) => void;
  isFavorite: (toolName: string) => boolean;
  setLocale: (locale: string | null) => void;
  setEnableGlobalListener: (enable: boolean) => void;
  setWorkspacePath: (path: string | null) => void;
  setPythonImportWhitelist: (list: string[]) => void;
  setSelfControlTrustMode: (mode: TrustMode) => void;
  setAllowSelfCodeEdit: (allow: boolean) => void;
  setUpdateManifestUrl: (url: string) => void;
  setUpdatePublicKey: (key: string) => void;
}

function readSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    if (raw) return new Set(JSON.parse(raw));
  } catch { /* ignore */ }
  return new Set();
}

function writeSet(key: string, value: Set<string>) {
  localStorage.setItem(key, JSON.stringify([...value]));
}

// 三方库目录：pip 包名 → import 名（部分不同，如 Pillow→PIL、python-docx→docx）。
// 对应 python-engine/requirements.txt，排除走 COM 的 win32*。
export const PYTHON_PACKAGE_CATALOG: Array<{ pip: string; module: string }> = [
  { pip: 'openpyxl', module: 'openpyxl' },
  { pip: 'python-docx', module: 'docx' },
  { pip: 'python-pptx', module: 'pptx' },
  { pip: 'httpx', module: 'httpx' },
  { pip: 'Pillow', module: 'PIL' },
  { pip: 'mss', module: 'mss' },
  { pip: 'psutil', module: 'psutil' },
  { pip: 'ddgs', module: 'ddgs' },
  { pip: 'websockets', module: 'websockets' },
  { pip: 'playwright', module: 'playwright' },
  { pip: 'pynput', module: 'pynput' },
  { pip: 'easyocr', module: 'easyocr' },
  { pip: 'pywinauto', module: 'pywinauto' },
];

export const DEFAULT_PYTHON_IMPORT_WHITELIST = PYTHON_PACKAGE_CATALOG.map((c) => c.module);

// 三方库用途描述（import 名 → 一句话说明它干什么）。未收录的库显示兜底文案。
export const PYTHON_PACKAGE_DESCRIPTIONS: Record<string, string> = {
  // 预装核心
  openpyxl: '读写 Excel 工作簿（单元格/样式/公式）',
  docx: '读写 Word 文档（段落/表格/样式）',
  pptx: '读写 PPT 演示文稿（幻灯片/形状）',
  httpx: '现代异步 HTTP 客户端（requests 的替代品）',
  PIL: '图像处理（缩放/裁剪/格式转换/滤镜）',
  mss: '跨平台高性能屏幕截图',
  psutil: '进程与系统资源监控（CPU/内存/磁盘/网络）',
  ddgs: 'DuckDuckGo 搜索（无需 API key）',
  websockets: 'WebSocket 客户端与服务端通信',
  playwright: '无头浏览器自动化（Chromium/Firefox/WebKit）',
  pynput: '全局键盘/鼠标监听与模拟输入',
  easyocr: 'OCR 光学字符识别（多语言）',
  pywinauto: 'Windows GUI 自动化（窗口/控件定位与操作）',
  // 常见三方库
  pandas: '数据分析与表格处理（DataFrame/读写 CSV/Excel）',
  numpy: 'N 维数组与数值计算（矩阵运算/科学计算基础）',
  scipy: '科学计算（优化/插值/信号/统计/稀疏矩阵）',
  requests: '简洁易用的 HTTP 请求库',
  torch: '深度学习框架（张量计算/自动求导/神经网络）',
  torchvision: 'PyTorch 视觉工具（数据集/预训练模型/图像变换）',
  cv2: 'OpenCV 图像与视频处理（边缘检测/目标识别）',
  lxml: '高性能 XML/HTML 解析与 XPath 查询',
  yaml: 'YAML 配置文件解析与生成',
  qrcode: '生成二维码图片',
  pyautogui: '基于屏幕坐标的 GUI 自动化（鼠标/键盘/找图）',
  moviepy: '视频剪辑/合成/转码（FFmpeg 封装）',
  imageio: '多格式图像与视频读写',
  networkx: '图结构建模与网络分析（最短路径/社区发现）',
  sympy: '符号数学（微积分/方程求解/化简）',
  shapely: '平面几何计算（点线面的空间运算）',
  skimage: 'scikit-image 图像处理算法（分割/滤波/特征）',
  tifffile: 'TIFF 图像文件读写',
  pyperclip: '跨平台剪贴板读写',
  slugify: '字符串转 URL 友好 slug（中文转拼音）',
  dotenv: '从 .env 文件加载环境变量',
  cookiecutter: '基于模板生成项目脚手架',
  fake_useragent: '生成随机 User-Agent（反爬虫）',
  flet: 'Flutter 风格的 Python UI 框架（桌面/Web）',
  primp: '基于 Rust 的高性能 HTTP 客户端',
  pydantic: '数据模型校验与序列化（类型注解驱动）',
  xlsxwriter: '生成带格式的 Excel 文件（图表/公式）',
  watchdog: '监听文件系统变化（文件新增/修改/删除）',
  modelscope: '阿里 ModelScope 模型仓库（下载/调用模型）',
  paddleocr: '百度 PaddleOCR 文字识别',
  paddlex: '百度 PaddleX 一站式 AI 工具链',
  huggingface_hub: 'HuggingFace 模型下载/上传与管理',
  pypdfium2: 'PDF 渲染/提取文本与图片',
  ujson: '极速 JSON 编解码（C 实现）',
  Crypto: 'pycryptodome 加密算法（AES/RSA/哈希）',
  baidubce: '百度云 BCE 服务 SDK',
  duckduckgo_search: 'DuckDuckGo 搜索（无需 API key）',
  aistudio_sdk: '百度 AI Studio 平台 SDK',
  // 依赖 / 子模块（一般不需要主动 import）
  fsspec: '统一文件系统接口（本地/云存储，依赖）',
  functorch: 'PyTorch 函数式变换（依赖）',
  torchgen: 'PyTorch 算子代码生成（依赖）',
  isympy: 'SymPy 的 IPython 交互接口（依赖）',
  imagesize: '读取图片尺寸（依赖）',
  flet_cli: 'Flet 命令行工具（依赖）',
  'ujson-stubs': 'ujson 类型存根（依赖）',
  pypdfium2_cfg: 'pypdfium2 配置（依赖）',
  pypdfium2_cli: 'pypdfium2 命令行（依赖）',
  pypdfium2_raw: 'pypdfium2 原生绑定（依赖）',
  bidi: '双向文本排版算法（依赖）',
  authorization: '认证辅助（依赖）',
  annotated_doc: '文档注解处理（依赖）',
};

function readStringArray(key: string): string[] | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((x): x is string => typeof x === 'string');
  } catch { /* ignore */ }
  return null;
}

export const useSettingsStore = create<SettingsState>()(
  immer((set, get) => ({
    themeMode: 'system',
    defaultModelProviderId: null,
    disabledTools: new Set(),
    favoriteTools: new Set(),
    locale: null,
    enableGlobalListener: true, // 默认启用
    workspacePath: null, // null = 使用默认位置
    pythonImportWhitelist: DEFAULT_PYTHON_IMPORT_WHITELIST,
    selfControlTrustMode: 'normal',
    allowSelfCodeEdit: false,
    updateManifestUrl: '',
    updatePublicKey: '',
    loaded: false,

    load: () => {
      const theme = localStorage.getItem('theme_mode') as ThemeMode | null;
      const defaultProvider = localStorage.getItem('default_model_provider_id');
      const locale = localStorage.getItem('locale');
      const enableGlobalListener = localStorage.getItem('enable_global_listener');
      const workspacePath = localStorage.getItem('workspace_path') || null;
      const pythonImportWhitelist = readStringArray('python_import_whitelist') ?? DEFAULT_PYTHON_IMPORT_WHITELIST;
      const trustModeRaw = localStorage.getItem('self_control_trust_mode');
      const selfControlTrustMode: TrustMode =
        trustModeRaw === 'strict' || trustModeRaw === 'auto' ? trustModeRaw : 'normal';
      const allowSelfCodeEdit = localStorage.getItem('allow_self_code_edit') === 'true';
      const updateManifestUrl = localStorage.getItem('update_manifest_url') ?? '';
      const updatePublicKey = localStorage.getItem('update_public_key') ?? '';

      set({
        themeMode: theme === 'dark' || theme === 'light' ? theme : 'system',
        defaultModelProviderId: defaultProvider || null,
        disabledTools: readSet('disabled_tools'),
        favoriteTools: readSet('favorite_tools'),
        locale: locale || null,
        enableGlobalListener: enableGlobalListener !== 'false', // 默认 true
        workspacePath,
        pythonImportWhitelist,
        selfControlTrustMode,
        allowSelfCodeEdit,
        updateManifestUrl,
        updatePublicKey,
        loaded: true,
      });
    },

    setThemeMode: (mode) => {
      localStorage.setItem('theme_mode', mode);
      set({ themeMode: mode });
    },

    setSelfControlTrustMode: (mode) => {
      localStorage.setItem('self_control_trust_mode', mode);
      set({ selfControlTrustMode: mode });
    },

    setAllowSelfCodeEdit: (allow) => {
      localStorage.setItem('allow_self_code_edit', String(allow));
      set({ allowSelfCodeEdit: allow });
    },

    setUpdateManifestUrl: (url) => {
      localStorage.setItem('update_manifest_url', url);
      set({ updateManifestUrl: url });
    },

    setUpdatePublicKey: (key) => {
      localStorage.setItem('update_public_key', key);
      set({ updatePublicKey: key });
    },

    setDefaultModelProvider: (id) => {
      localStorage.setItem('default_model_provider_id', id);
      set({ defaultModelProviderId: id });
    },

    disableTool: (toolName) => {
      set((s) => {
        s.disabledTools.add(toolName);
        writeSet('disabled_tools', s.disabledTools);
      });
    },

    enableTool: (toolName) => {
      set((s) => {
        s.disabledTools.delete(toolName);
        writeSet('disabled_tools', s.disabledTools);
      });
    },

    toggleFavorite: (toolName) => {
      set((s) => {
        if (s.favoriteTools.has(toolName)) {
          s.favoriteTools.delete(toolName);
        } else {
          s.favoriteTools.add(toolName);
        }
        writeSet('favorite_tools', s.favoriteTools);
      });
    },

    setFavoriteTools: (tools) => {
      set({ favoriteTools: tools });
      writeSet('favorite_tools', tools);
    },

    isFavorite: (toolName) => get().favoriteTools.has(toolName),

    setLocale: (locale) => {
      localStorage.setItem('locale', locale ?? '');
      set({ locale });
    },

    setEnableGlobalListener: (enable) => {
      localStorage.setItem('enable_global_listener', String(enable));
      set({ enableGlobalListener: enable });
    },

    setWorkspacePath: (path) => {
      if (path) {
        localStorage.setItem('workspace_path', path);
      } else {
        localStorage.removeItem('workspace_path');
      }
      set({ workspacePath: path });
    },

    setPythonImportWhitelist: (list) => {
      localStorage.setItem('python_import_whitelist', JSON.stringify(list));
      set({ pythonImportWhitelist: list });
    },
  }))
);
