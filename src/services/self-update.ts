// 发布轨自升级（SELF_CONTROL_PLAN STEP 7d）——manifest 拉取 / 版本比对 / 下载 / 旁路 helper 计划。
//
// 安全模型：manifest 整体 ed25519 签名（canonical 序列化与 make-release / handy-updater 同构）。
// 签名与 sha256 的最终校验在旁路 helper（node crypto）执行——renderer 侧先做 sha256 快筛早拒。
// 公钥编译进包（下方 UPDATE_PUBLIC_KEY）；settings.updatePublicKey 可覆盖（测试用）。

import { UPDATE_PUBLIC_KEY } from './update-keys';

export { UPDATE_PUBLIC_KEY };

export interface UpdateArtifact {
  path: string;
  url: string;
  sha256: string;
  size: number;
}

export interface UpdateManifest {
  version: string;
  channel?: string;
  min_version?: string;
  build_id?: string;
  notes?: string;
  entries?: string[];
  artifacts?: UpdateArtifact[];
  signature?: string;
}

export interface UpdateCheckResult {
  current_version: string;
  current_build_id: string;
  latest_version: string;
  latest_build_id: string;
  channel: string;
  notes: string;
  upgradable: boolean;
  artifact: UpdateArtifact | null;
}

/** canonical 序列化（三处同构，勿单独改动） */
export function canonicalManifest(m: UpdateManifest): string {
  return JSON.stringify({
    version: m.version,
    channel: m.channel ?? 'stable',
    min_version: m.min_version ?? '0.0.0',
    build_id: m.build_id ?? '',
    notes: m.notes ?? '',
    entries: m.entries ?? [],
    artifacts: (m.artifacts ?? []).map((a) => ({
      path: a.path, url: a.url, sha256: a.sha256, size: a.size,
    })),
  });
}

export function cmpSemver(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  return 0;
}

async function getSettings(): Promise<{ manifestUrl: string; publicKey: string }> {
  try {
    const { useSettingsStore } = await import('@/stores/settings-store');
    const s = useSettingsStore.getState();
    return {
      manifestUrl: (s as unknown as { updateManifestUrl?: string }).updateManifestUrl ?? '',
      publicKey: (s as unknown as { updatePublicKey?: string }).updatePublicKey ?? '',
    };
  } catch {
    return { manifestUrl: '', publicKey: '' };
  }
}

/** 读取文本（http 或本地路径） */
async function fetchText(url: string): Promise<string> {
  if (/^https?:\/\//i.test(url)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`);
    return await r.text();
  }
  const local = url.replace(/^file:\/\//, '');
  const { tryReadFile } = await import('@/skills/code-tools/helpers');
  const r = await tryReadFile(local);
  if (!r.ok) throw new Error(`读取失败: ${local} — ${r.error ?? ''}`);
  return r.content;
}

/** 解析相对 artifact URL（相对 manifest 位置） */
function resolveArtifactUrl(manifestUrl: string, artifactUrl: string): string {
  if (/^(https?|file):\/\//i.test(artifactUrl) || /^[a-zA-Z]:/.test(artifactUrl)) return artifactUrl;
  const base = manifestUrl.replace(/[\\/][^\\/]*$/, '');
  return `${base}/${artifactUrl.replace(/^\.\//, '')}`;
}

async function fetchManifest(): Promise<{ manifest: UpdateManifest; manifestUrl: string }> {
  const { manifestUrl } = await getSettings();
  if (!manifestUrl) {
    throw new Error('未配置更新源。settings_set({key:"updateManifestUrl", value:"<manifest 的 http(s) URL 或本地路径>"})');
  }
  const manifest = JSON.parse(await fetchText(manifestUrl)) as UpdateManifest;
  if (!manifest.version || !Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
    throw new Error('manifest 不合法（缺 version 或 artifacts）');
  }
  return { manifest, manifestUrl };
}

/** 当前版本（package.json）与 build_id（self-build 写的 build-id.json） */
export async function getCurrentVersion(): Promise<{ version: string; buildId: string }> {
  let version = '0.0.0';
  try {
    const pkg = (await import('../../package.json')) as { default?: { version?: string }; version?: string };
    version = pkg.default?.version ?? pkg.version ?? '0.0.0';
  } catch { /* ignore */ }
  let buildId = '';
  try {
    const { tryReadFile } = await import('@/skills/code-tools/helpers');
    const r = await tryReadFile('build-id.json');
    if (r.ok) buildId = (JSON.parse(r.content) as { build_id?: string }).build_id ?? '';
  } catch { /* ignore */ }
  return { version, buildId };
}

/** update_check：拉 manifest 比对版本 */
export async function checkForUpdate(): Promise<UpdateCheckResult> {
  const { manifest } = await fetchManifest();
  const current = await getCurrentVersion();
  return {
    current_version: current.version,
    current_build_id: current.buildId,
    latest_version: manifest.version,
    latest_build_id: manifest.build_id ?? '',
    channel: manifest.channel ?? 'stable',
    notes: manifest.notes ?? '',
    upgradable: cmpSemver(manifest.version, current.version) > 0,
    artifact: manifest.artifacts![0],
  };
}

interface UpdaterPlan {
  mode: 'upgrade' | 'rollback';
  mainPid: number;
  appDir: string;
  stagingDir: string;
  previousDir: string;
  entries: string[];
  zipPath?: string;
  verify?: { sha256: string; signature: string; publicKey: string; canonical: string };
  exeName: string;
  relaunch: boolean;
}

async function getRuntimeInfo(): Promise<{ exeDir: string; exeName: string; pid: number }> {
  const { invoke } = await import('@tauri-apps/api/core');
  return await invoke<{ exeDir: string; exeName: string; pid: number }>('get_app_runtime_info');
}

/** 二进制下载到本地（http / 本地路径双支持） */
async function downloadToFile(url: string, destPath: string): Promise<void> {
  const { writeFile } = await import('@tauri-apps/plugin-fs');
  if (/^https?:\/\//i.test(url)) {
    const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
    await writeFile(destPath, buf);
    return;
  }
  const local = url.replace(/^file:\/\//, '');
  const { readFile } = await import('@tauri-apps/plugin-fs');
  await writeFile(destPath, await readFile(local));
}

async function sha256Hex(buf: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buf as unknown as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 写 plan + 从临时目录拉起旁路 helper（helper 不在被换目录里，绕文件锁） */
async function spawnHelper(plan: UpdaterPlan): Promise<void> {
  const { writeFile, readFile, mkdir } = await import('@tauri-apps/plugin-fs');
  const { tempDir } = await import('@tauri-apps/api/path');

  await mkdir(plan.stagingDir, { recursive: true });
  const planPath = `${plan.stagingDir.replace(/\/+$/, '')}/plan.json`;
  await writeFile(planPath, new TextEncoder().encode(JSON.stringify(plan, null, 2)));

  // helper 复制到临时目录后启动（源文件在 appDir/scripts 内，会被换目录波及）
  const helperSrc = (await (await import('@/skills/code-tools/helpers')).tryReadFile('scripts/handy-updater.cjs')).content;
  const helperTmp = `${(await tempDir()).replace(/[\\/]+$/, '')}/handy-updater.cjs`;
  await writeFile(helperTmp, new TextEncoder().encode(helperSrc));

  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('spawn_updater_helper', { helperPath: helperTmp, planPath });
}

/** update_apply 准备：下载 → sha256 快筛 → 生成升级计划 → 拉起 helper */
export async function prepareUpgrade(version: string): Promise<{ message: string; plan: UpdaterPlan }> {
  const { manifest, manifestUrl } = await fetchManifest();
  if (cmpSemver(manifest.version, version) !== 0) {
    throw new Error(`manifest 最新版本是 ${manifest.version}，与请求的 ${version} 不一致`);
  }
  const artifact = manifest.artifacts![0];
  const runtime = await getRuntimeInfo();
  const appDir = runtime.exeDir.replace(/[\\/]+$/, '');
  const stagingDir = `${appDir}/update-staging`;

  // 下载 + sha256 快筛
  const zipPath = `${stagingDir}/${artifact.path}`;
  await downloadToFile(resolveArtifactUrl(manifestUrl, artifact.url), zipPath);
  const { readFile } = await import('@tauri-apps/plugin-fs');
  const sha = await sha256Hex(await readFile(zipPath));
  if (sha !== artifact.sha256) {
    throw new Error(`sha256 不匹配（下载损坏或被篡改）：${sha} != ${artifact.sha256}`);
  }

  // 公钥（编译常量 / settings 测试覆盖）
  const { publicKey: keyOverride } = await getSettings();
  const publicKey = keyOverride || UPDATE_PUBLIC_KEY;
  if (!publicKey) {
    throw new Error('更新公钥未配置（编译进包的 UPDATE_PUBLIC_KEY 为空，且 settings.updatePublicKey 未设）');
  }
  if (!manifest.signature) throw new Error('manifest 缺 signature 字段');

  const plan: UpdaterPlan = {
    mode: 'upgrade',
    mainPid: runtime.pid,
    appDir,
    stagingDir,
    previousDir: `${appDir}/app-previous`,
    entries: manifest.entries ?? ['dist', 'dist-backend'],
    zipPath,
    verify: { sha256: artifact.sha256, signature: manifest.signature, publicKey, canonical: canonicalManifest(manifest) },
    exeName: runtime.exeName,
    relaunch: true,
  };
  await spawnHelper(plan);
  return { message: `升级 ${version} 已就绪：验签+换目录由旁路 helper 执行，应用即将退出并重启到新版本`, plan };
}

/** update_rollback 准备：从 app-previous/ 换回 + 重启 */
export async function prepareRollback(): Promise<{ message: string; plan: UpdaterPlan }> {
  const runtime = await getRuntimeInfo();
  const appDir = runtime.exeDir.replace(/[\\/]+$/, '');
  const previousDir = `${appDir}/app-previous`;

  const { readDir } = await import('@tauri-apps/plugin-fs');
  const entries = (await readDir(previousDir)).map((e) => e.name).filter(Boolean);
  if (entries.length === 0) throw new Error(`app-previous/ 为空或不存在：${previousDir}`);

  const plan: UpdaterPlan = {
    mode: 'rollback',
    mainPid: runtime.pid,
    appDir,
    stagingDir: `${appDir}/update-staging`,
    previousDir,
    entries,
    exeName: runtime.exeName,
    relaunch: true,
  };
  await spawnHelper(plan);
  return { message: `回滚已就绪：将换回 app-previous/ 中的 ${entries.length} 个条目并重启`, plan };
}

/** 主程序退出（升级/回滚生效前置） */
export async function exitAppForUpdate(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('exit_app');
}
