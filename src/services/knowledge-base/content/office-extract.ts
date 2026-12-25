// 内容抽取 — Office 文档纯文本抽取（python-engine 桥，python-docx/openpyxl/python-pptx）
// 桥不可用（Web 模式/Python 未启动）时降级跳过，不影响文本类抽取。
// 设计原则：只抽原文不摘要不改写。

/** 单次抽取上限（字符），防超大文档撑爆内存/上下文 */
const MAX_EXTRACT_CHARS = 200_000;

interface DocExecResult {
  success: boolean;
  output: string;
  error: string;
  result: unknown;
}

/**
 * 抽取 Office 文档纯文本。返回 null = 不可抽取（桥不可用/文件损坏）。
 */
export async function extractOfficeText(path: string, ext: string): Promise<string | null> {
  const code = buildExtractCode(path, ext);
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const res = await invoke<DocExecResult>('doc_code_exec', { code, timeout_sec: 60 });
    if (!res?.success) return null;
    const text = typeof res.result === 'string' ? res.result : null;
    if (!text) return null;
    return text.length > MAX_EXTRACT_CHARS ? text.slice(0, MAX_EXTRACT_CHARS) : text;
  } catch {
    return null; // Web 模式无 Tauri / Python 引擎未启动
  }
}

/** 生成抽取代码（路径经 JSON 编码防注入/转义问题） */
function buildExtractCode(path: string, ext: string): string {
  const p = JSON.stringify(path);
  if (ext === 'docx') {
    return `
from docx import Document
doc = Document(${p})
parts = []
for para in doc.paragraphs:
    if para.text.strip():
        parts.append(para.text)
for table in doc.tables:
    for row in table.rows:
        cells = [c.text.strip() for c in row.cells]
        if any(cells):
            parts.append(" | ".join(cells))
result = "\\n".join(parts)
`;
  }
  if (ext === 'xlsx') {
    return `
from openpyxl import load_workbook
wb = load_workbook(${p}, read_only=True, data_only=True)
parts = []
for ws in wb.worksheets:
    parts.append(f"# {ws.title}")
    for row in ws.iter_rows(values_only=True):
        cells = [str(c) if c is not None else "" for c in row]
        if any(c.strip() for c in cells):
            parts.append(" | ".join(cells))
result = "\\n".join(parts)
`;
  }
  // pptx
  return `
from pptx import Presentation
prs = Presentation(${p})
parts = []
for i, slide in enumerate(prs.slides):
    parts.append(f"# Slide {i + 1}")
    for shape in slide.shapes:
        if shape.has_text_frame:
            for para in shape.text_frame.paragraphs:
                t = para.text.strip()
                if t:
                    parts.append(t)
result = "\\n".join(parts)
`;
}
