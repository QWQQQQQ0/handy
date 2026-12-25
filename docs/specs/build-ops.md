# build-ops — 构建运维地图（改哪层跑哪个脚本）

> 权威源：`AGENTS.md`（构建注意事项）、`package.json` scripts、`src-tauri/tauri.conf.json`、`scripts/`。

## 1. 铁律（违反必踩坑）

- **不要跑 `tsc`**：前端有类型错误。构建用 `npx vite build`（注意 `npm run build` 脚本里带 tsc，**别用**）。
- **不要跑 `rustBuild*` Gradle 任务**（Android）：Tauri 的 android-studio-script 需连 Android Studio WebSocket，命令行必败。复用上次 `.so` 放 `app/src/main/jniLibs/<arch>/libapp_lib.so`。
- **静态系统提示不许硬编码**：一律进 `src/config/system-prompts.json`。

## 2. 常用命令

| 目的 | 命令 | 产物/说明 |
|---|---|---|
| 前端构建 | `npx vite build` | `dist/`（会被 Tauri 内嵌进 exe） |
| 后端构建 | `node scripts/build-backend.cjs`（npm run build:backend） | `src-tauri/dist-backend/server.cjs`（sidecar，端口 5174） |
| 桌面 dev | `npm run tauri:dev` | 需先 `source scripts/android-env.sh`（脚本已内置） |
| Android debug APK | `npm run android:build:debug` | `src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk` |

## 3. 改哪层 → 生效方式（配合 SELF_CONTROL_PLAN 7c 矩阵）

| 变更层 | 构建动作 | 生效方式 | 停主程序？ |
|---|---|---|---|
| `python-engine/**` | 无需构建 | 重启 Python 子进程（engine-restart） | 否 |
| `src/backend/**` | `node scripts/build-backend.cjs` | 重启 sidecar（sidecar-restart） | 否 |
| `src/**`（dev） | 无需构建（Vite 按需编译） | 刷新 webview | 否 |
| `src/**`（正式版） | 需 `vite build`（当前内嵌 exe，见 7-pre 改造） | 重打包/热更 | — |
| `src-tauri/**` | cargo build（经 tauri 打包） | 发布轨升级（7d） | 是 |

## 4. 环境要点（Windows）

- Android 环境变量：每次新窗口先 `source scripts/android-env.sh`（rustup/cargo/Android SDK 都靠它）。
- `ANDROID_HOME` = `D:/software/android_studio/JDK`（名叫 JDK 实为 SDK）。
- Rust 已迁出中文路径：`CARGO_HOME` = `C:/.cargo`，`RUSTUP_HOME` = `C:/.rustup`。
- Python 引擎：`python-engine/`，由 Rust bridge 子进程拉起（`HANDY_PYTHON` 环境变量可指定解释器，默认 `python`）。

## 5. 运行拓扑（7-pre 后）

```
app.exe (Tauri)
├── 内嵌 dist/（frontendDist 编译期内嵌，降级兜底）
├── sidecar: node dist-backend/server.cjs   -- 127.0.0.1:5174（Agent API + 静态托管 dist/）
└── python-engine 子进程                    -- 桌面/浏览器自动化桥（bridge.rs 管理）
```

- **前端资产外部化（7-pre）**：正式版主窗口启动后 navigate 到 `http://127.0.0.1:5174/`（sidecar 静态托管 exe 目录的 `dist/`）。内嵌 dist 保留为兜底——`/healthz` 探测 `serving:true` 才导航，失败留在内嵌 UI 并弹修复提示（`frontend-source` 事件）。
- **远程域 IPC**：`src-tauri/capabilities/default.json` 的 `remote.urls` 授权 `http://127.0.0.1:5174/*`（外部化页面用 Tauri API 的依据，勿删）。
- **设置迁移**：origin 切换会让 localStorage 按域隔离——`app-init-wrapper.tsx` 经 sidecar `/settings-dump` 做一次性搬运。
- **打包资源**：`dist/ dist-backend/ src/ scripts/ docs/` 随 NSIS 装进安装目录（自构建需要 src/ + scripts/）。
- sidecar 启动带 5174 端口探测；文件式 `server.cjs`，可独立重启。构建不停应用。

## 6. 自构建（self-build，7-pre/7c 的统一入口）

```
node scripts/self-build.cjs              # 前端+后端构建 → dist-staging 冒烟 → 原子换名
node scripts/self-build.cjs --revert     # dist-previous → dist 回滚
node scripts/self-build.cjs --backend-only / --frontend-only
```

- **不跑 tsc**（铁律）。前端两条路：有 node_modules → `vite build`（保真）；用户机无依赖 → `tools/esbuild.exe` + `tools/tailwindcss.exe` 兜底（import.meta.glob 预编译 + worker 拆分 + Tailwind v4 CLI，尽力而为）。
- **staging 原子换名**：产物先落 `dist-staging/`，冒烟（index.html 存在 + 入口脚本存在且 >1KB）通过后 `dist → dist-previous`、`dist-staging → dist`；换名失败自动还原。`--revert` 一键回滚（坏版本隔离到 `dist-broken-<ts>/`）。
- **tools/ 随包分发**：`esbuild.exe`（esbuild 单文件）与 `tailwindcss`（v4 standalone）放到安装目录 `tools/`（或开发机项目根 `tools/`）。二进制不入库——打包前手动放入。

## 7. 发布轨（7d：原生层/整包自升级）

```
# 开发机（一次性）：生成 ed25519 密钥对，publicKey 填进 src/services/update-keys.ts
node scripts/make-release.cjs --gen-key

# 出升级包：release-out/handy-<ver>.zip + update-manifest.json（整体签名）
node scripts/make-release.cjs --version 0.0.2 --url-base https://host/releases --notes "变更摘要"

# 发布：zip 与 manifest 放同一静态目录；应用侧 settings_set updateManifestUrl 指向 manifest
```

- **验签链**：manifest 整体 canonical 序列化 → ed25519 签名（privateKey 勿提交，.gitignore 已挡）；应用侧 `update_apply` 先 sha256 快筛，旁路 helper（handy-updater.cjs）再验签+校验，篡改即拒。
- **换目录**：helper 从 %TEMP% 启动（绕文件锁）→ 等主程序退出 → 逐顶层条目换目录（旧版 → `app-previous/`）→ 拉起新版；`update_rollback` 反向换回。
- **版本记账**：self-build 每次 bump `build-id.json` 的 build_id；发布轨 bump version。两轨统一进 `app_status` / `update_check`。

## 8. 验收/回归常用

- 单独验证前端可构建：`npx vite build`（约 10s）。
- SKILL.md 健康检查：js-yaml 解析 `src/skills/definitions/*/SKILL.md`，工具数与技能类一致、无重名（历史坑：description 未引号的「冒号+空格」会让整技能被静默跳过）。
