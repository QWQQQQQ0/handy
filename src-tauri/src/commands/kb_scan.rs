// 知识库文件扫描 — 目录递归枚举产出元数据（knowledge-base file-scanner 的执行器）
// 设计文档: docs/KNOWLEDGE_BASE_DESIGN.md
//
// 返回全部条目（上限 MAX_ENTRIES），前端分批入库。
// 只读扫描，不跟随 symlink（Windows junction）以防环路。

use serde::Serialize;
use std::path::Path;

const MAX_ENTRIES: usize = 200_000;
const MAX_DEPTH: usize = 12;

#[derive(Serialize, Clone)]
pub struct KbFileMeta {
    pub path: String,
    pub name: String,
    pub ext: Option<String>,
    pub dir: String,
    pub size: u64,
    pub mtime: Option<String>,
    pub is_dir: bool,
}

/// 扫描 root 目录，返回文件/目录元数据列表。
/// excludes: 目录/文件名片段（大小写不敏感），命中即跳过整个子树。
#[tauri::command]
pub fn kb_scan(root: String, excludes: Vec<String>) -> Result<Vec<KbFileMeta>, String> {
    let root_path = Path::new(&root);
    if !root_path.is_dir() {
        return Err(format!("not a directory: {root}"));
    }
    let excludes_lower: Vec<String> = excludes.iter().map(|e| e.to_lowercase()).collect();
    let mut out = Vec::new();
    walk(root_path, &excludes_lower, 0, &mut out);
    log::info!("[kb_scan] {} -> {} entries", root, out.len());
    Ok(out)
}

/// 默认扫描根：Desktop / Documents / Downloads（存在才返回）
#[tauri::command]
pub fn kb_default_roots() -> Result<Vec<String>, String> {
    let mut roots = Vec::new();
    if let Some(home) = home_dir() {
        for name in ["Desktop", "Documents", "Downloads"] {
            let p = home.join(name);
            if p.is_dir() {
                roots.push(p.to_string_lossy().to_string());
            }
        }
    }
    Ok(roots)
}

fn home_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("USERPROFILE")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(std::path::PathBuf::from))
}

fn walk(dir: &Path, excludes: &[String], depth: usize, out: &mut Vec<KbFileMeta>) {
    if depth > MAX_DEPTH || out.len() >= MAX_ENTRIES {
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return, // 无权限等场景静默跳过
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_ENTRIES {
            log::warn!("[kb_scan] hit MAX_ENTRIES cap, truncating");
            return;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let name_lower = name.to_lowercase();
        if excludes.iter().any(|ex| name_lower.contains(ex)) {
            continue;
        }
        let path = entry.path();
        // 不跟随 symlink/junction，防环路
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_dir = meta.is_dir();
        if meta.file_type().is_symlink() {
            continue;
        }
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| {
                // ISO 8601 UTC
                let secs = d.as_secs() as i64;
                let datetime = time_from_unix(secs);
                datetime
            });
        out.push(KbFileMeta {
            dir: dir.to_string_lossy().to_string(),
            ext: if is_dir {
                None
            } else {
                path.extension().map(|e| e.to_string_lossy().to_lowercase())
            },
            name,
            size: if is_dir { 0 } else { meta.len() },
            mtime,
            is_dir,
            path: path.to_string_lossy().to_string(),
        });
        if is_dir {
            walk(&path, excludes, depth + 1, out);
        }
    }
}

/// 极简 unix 时间戳 → ISO 8601（不引新依赖）
fn time_from_unix(secs: i64) -> String {
    let days = secs / 86400;
    let rem = secs % 86400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // 1970-01-01 起的天数转年月日（民用历法近似算法）
    let mut y = 1970i64;
    let mut d = days;
    loop {
        let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
        let year_len = if leap { 366 } else { 365 };
        if d < year_len {
            break;
        }
        d -= year_len;
        y += 1;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let mdays = if leap {
        [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    } else {
        [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    };
    let mut mo = 0usize;
    while mo < 12 && d >= mdays[mo] {
        d -= mdays[mo];
        mo += 1;
    }
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        y,
        mo + 1,
        d + 1,
        h,
        m,
        s
    )
}
