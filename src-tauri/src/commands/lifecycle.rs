// 7c effect: sidecar-restart —— kill + respawn Node 后端子进程（src/backend/** 变更生效用）。
// 经 Tauri IPC 调用（不走被杀的 sidecar HTTP），主程序无感。

use std::process::{Child, Command, Stdio};

/// 解析 node 可执行文件：优先 exe 旁自带（发布包携带），其次 exe 旁 tools/，最后才回落 PATH。
/// 直接 `Command::new("node.exe")` 走 PATH 解析可被劫持（PATH 前面/当前目录放个 node.exe 即可），
/// 所以自带的必须优先。
fn resolve_node(exe_dir: &std::path::Path) -> String {
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    for candidate in [exe_dir.join(name), exe_dir.join("tools").join(name)] {
        if candidate.exists() {
            return candidate.to_string_lossy().to_string();
        }
    }
    name.to_string()
}

/// Kill the current backend child (if any) and spawn a fresh one.
/// Mirrors the spawn logic in lib.rs setup (exe_dir/dist-backend/server.cjs).
#[tauri::command]
pub fn restart_backend_server(
    state: tauri::State<'_, crate::BackendProcess>,
) -> Result<String, String> {
    // 1) 杀旧进程
    if let Ok(mut guard) = state.0.lock() {
        if let Some(mut old) = guard.take() {
            let _ = old.kill();
            let _ = old.wait();
        }
    }

    // 2) 起新进程（同 lib.rs setup 的路径解析）
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_default();
    let backend_path = exe_dir.join("dist-backend").join("server.cjs");
    if !backend_path.exists() {
        return Err(format!("server.cjs not found: {}", backend_path.display()));
    }
    let node = resolve_node(&exe_dir);
    let mut cmd = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let child: Child = cmd
        .args([&format!("{}", backend_path.display())])
        .current_dir(&exe_dir)
        .env("BACKEND_PORT", "5174")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn backend: {} (path={})", e, backend_path.display()))?;

    if let Ok(mut guard) = state.0.lock() {
        *guard = Some(child);
    }
    Ok("backend server restarted".to_string())
}

/// 7d：运行时信息（升级 helper 计划用）——安装目录 / exe 名 / 主进程 pid。
#[tauri::command]
pub fn get_app_runtime_info() -> Result<serde_json::Value, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = exe
        .parent()
        .map(|d| d.to_string_lossy().to_string())
        .unwrap_or_default();
    let exe_name = exe
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(serde_json::json!({
        "exeDir": exe_dir,
        "exeName": exe_name,
        "pid": std::process::id(),
    }))
}

/// 7d：拉起旁路升级 helper（detached，主程序退出后继续执行换目录）。
///
/// 这是一个「node 跑任意脚本」的原语，所以参数必须钉死：
///   - helper 只能是系统临时目录下的 `handy-updater.cjs`（主程序烘完公钥后拷过去的那份）
///   - plan 只能是安装目录下 `update-download/plan.json` 或 `update-staging/plan.json`
/// 否则任何拿到 IPC 的调用方（含被注入的页面）都能让 node 跑自己写的脚本 = RCE。
#[tauri::command]
pub fn spawn_updater_helper(helper_path: String, plan_path: String) -> Result<String, String> {
    let helper = std::path::PathBuf::from(&helper_path);
    let plan = std::path::PathBuf::from(&plan_path);

    // helper 必须在系统临时目录且名字固定
    let temp_dir = std::env::temp_dir().canonicalize().map_err(|e| e.to_string())?;
    let helper_canon = helper.canonicalize().map_err(|e| format!("helper not found: {e}"))?;
    if helper_canon.file_name().and_then(|n| n.to_str()) != Some("handy-updater.cjs") {
        return Err(format!("helper must be named handy-updater.cjs: {}", helper_canon.display()));
    }
    if helper_canon.parent() != Some(temp_dir.as_path()) {
        return Err(format!("helper must live in the system temp dir: {}", helper_canon.display()));
    }

    // plan 必须是安装目录下 update-download/ 或 update-staging/ 里的 plan.json
    let exe_dir = std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .map(|d| d.to_path_buf())
        .ok_or_else(|| "cannot resolve exe dir".to_string())?;
    let plan_canon = plan.canonicalize().map_err(|e| format!("plan not found: {e}"))?;
    if plan_canon.file_name().and_then(|n| n.to_str()) != Some("plan.json") {
        return Err(format!("plan must be named plan.json: {}", plan_canon.display()));
    }
    let plan_parent = plan_canon
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("");
    if plan_parent != "update-download" && plan_parent != "update-staging" {
        return Err(format!("plan must live in update-download/ or update-staging/: {}", plan_canon.display()));
    }
    let allowed_plan_dir = exe_dir.join(plan_parent);
    if plan_canon.parent() != Some(allowed_plan_dir.as_path()) {
        return Err(format!("plan must live under the install dir: {}", plan_canon.display()));
    }

    let node = resolve_node(&exe_dir);
    let mut cmd = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP —— 与主程序生命周期解耦
        cmd.creation_flags(0x00000008 | 0x00000200);
    }
    cmd.args([&helper_path, &plan_path])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("failed to spawn updater helper: {}", e))?;
    Ok("updater helper spawned".to_string())
}

/// 7d：主程序干净退出（升级/回滚前调用；helper 等到进程消失后换目录）。
#[tauri::command]
pub fn exit_app(app: tauri::AppHandle) -> Result<String, String> {
    // 给 IPC 响应一点送达时间再退
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(300));
        app.exit(0);
    });
    Ok("exiting".to_string())
}
