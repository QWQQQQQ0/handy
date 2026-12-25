#!/usr/bin/env node
// handy-updater.cjs — 7d 发布轨旁路 helper（升级/回滚的换目录执行体）。
//
// 为什么是旁路进程：Windows 下运行中 exe 无法覆盖，主程序退出后由本 helper
// 执行「旧版 → app-previous/、新版 → app 目录」的原子换名，再拉起新版。
// 本脚本会被主程序复制到 %TEMP% 后从临时位置启动（自身不在被换目录里，绕文件锁）。
//
// 用法（由 update_apply / update_rollback 生成计划后调用）：
//   node handy-updater.cjs <plan.json 路径>
//
// plan.json 结构（self-update.ts 生成）：
// {
//   mode: "upgrade" | "rollback",
//   mainPid: number,            // 主程序 pid（等待退出）
//   appDir: string,             // 安装目录
//   stagingDir: string,         // upgrade: 解压目录；rollback: 当前版本暂存目录
//   previousDir: string,        // app-previous/
//   entries: string[],          // 参与换目录的顶层条目（exe、dist/、dist-backend/...）
//   zipPath?: string,           // upgrade: 待解压升级包
//   verify?: { sha256: string, signature: string, publicKey: string, canonical: string },
//   exeName: string,            // 换完后拉起的可执行文件名
//   relaunch: boolean
// }

const { spawnSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function log(...a) { console.log('[handy-updater]', ...a); }
function die(msg) { console.error('[handy-updater] FAILED:', msg); process.exit(1); }

const planPath = process.argv[2];
if (!planPath || !fs.existsSync(planPath)) die(`plan not found: ${planPath}`);
const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
log(`mode=${plan.mode} appDir=${plan.appDir}`);

async function main() {
  // ── 1) 等主程序退出（最多 30s）──
  // 超时且主程序**还活着**就直接放弃：Windows 下 exe 仍被占用时 rename 会半途失败，
  // 留下新旧目录混杂的不一致状态，比「这次没升成」糟得多。
  if (plan.mainPid) {
    const deadline = Date.now() + 30000;
    let alive = true;
    while (Date.now() < deadline) {
      try {
        process.kill(plan.mainPid, 0); // 探活
        await new Promise((r) => setTimeout(r, 250));
      } catch {
        alive = false; // 已退出
        break;
      }
    }
    if (alive) die(`main process ${plan.mainPid} still running after 30s — aborting to avoid a half-swapped install`);
    log(`main process ${plan.mainPid} exited`);
  }

  run();
}

function run() {
// ── 2) 验签（ed25519，canonical 序列化与 make-release/self-update 同构） ──
//
// 信任锚与被验数据都必须来自**不可被 plan 篡改**的地方：
//   - 公钥：spawnHelper 复制本脚本时注入下面的占位符，不是从 plan.json 读。
//     （plan.json 就写在 update-staging/ 里，可被本地任意进程改写；从 plan 读公钥
//      等于让攻击者自己指定信任锚，「signature OK」什么也证明不了。）
//   - entries / sha256：从**验过的 manifest** 里解出来，不是从 plan.entries / plan.verify 读。
//     先前 plan.verify 块自证式通过后，实际 swap 的却是 plan.entries —— 保留 verify
//     换掉 entries 就能换入任意内容。
const BAKED_PUBLIC_KEY = '__HANDY_UPDATE_PUBLIC_KEY__';

function resolvePublicKey() {
  if (!BAKED_PUBLIC_KEY || BAKED_PUBLIC_KEY.startsWith('__')) {
    die('update public key not baked into helper — refusing to run (fail closed)');
  }
  return BAKED_PUBLIC_KEY;
}

function canonicalManifest(m) {
  // 与 scripts/make-release.cjs / self-update.ts 的 canonical 顺序严格一致（不含 signature 字段）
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

/** 顶层条目名白名单：单个名字，禁分隔符 / `..` / NUL —— 防换目录穿越 */
function assertSafeEntryName(name) {
  if (typeof name !== 'string' || !name) die(`bad entry name: ${JSON.stringify(name)}`);
  if (name.includes('/') || name.includes('\\') || name === '..' || name === '.' || name.includes('\0')) {
    die(`entry name not allowed (must be a single top-level name): ${JSON.stringify(name)}`);
  }
}

if (plan.mode === 'upgrade') {
  // 2a) 从原始 manifest 重新推导一切 —— 不信任 plan.verify / plan.entries
  if (!plan.manifestPath || !fs.existsSync(plan.manifestPath)) die(`manifest not found: ${plan.manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(plan.manifestPath, 'utf8'));
  const canonical = canonicalManifest(manifest);
  const signature = manifest.signature;
  if (!signature) die('manifest has no signature');

  // 2b) 验签（篡改即拒）
  try {
    const ok = crypto.verify(
      null,
      Buffer.from(canonical, 'utf8'),
      crypto.createPublicKey({ key: Buffer.from(resolvePublicKey(), 'base64'), format: 'der', type: 'spki' }),
      Buffer.from(signature, 'base64'),
    );
    if (!ok) die('signature verification FAILED — package rejected');
    log('ed25519 signature OK (key baked into helper, manifest re-derived)');
  } catch (e) {
    die(`signature verification error: ${e.message}`);
  }

  // 2c) entries / sha256 从验过的 manifest 解出来
  const entries = Array.isArray(manifest.entries) && manifest.entries.length
    ? manifest.entries
    : ['dist', 'dist-backend'];
  for (const e of entries) assertSafeEntryName(e);
  const expectedSha = manifest.artifacts && manifest.artifacts[0] && manifest.artifacts[0].sha256;
  if (!expectedSha) die('manifest has no artifacts[0].sha256');

  const zipBuf = fs.readFileSync(plan.zipPath);
  const sha = crypto.createHash('sha256').update(zipBuf).digest('hex');
  if (sha !== expectedSha) die(`sha256 mismatch: ${sha} != ${expectedSha}`);
  log('sha256 OK');

  // ── 3) 解压到 stagingDir（Windows 用 PowerShell Expand-Archive，零依赖） ──
  // 先枚举包内条目拒绝 zip-slip（`..`/绝对路径/盘符），再解压。
  const listScript =
    `Add-Type -AssemblyName System.IO.Compression.FileSystem;` +
    `$z=[System.IO.Compression.ZipFile]::OpenRead('${plan.zipPath.replace(/'/g, "''")}');` +
    `$z.Entries | ForEach-Object { $_.FullName }; $z.Dispose()`;
  const listed = spawnSync('powershell.exe', ['-NoProfile', '-Command', listScript], { encoding: 'utf8' });
  if (listed.status !== 0) die('failed to list zip entries');
  for (const raw of String(listed.stdout || '').split(/\r?\n/)) {
    const name = raw.trim();
    if (!name) continue;
    const norm = name.replace(/\\/g, '/');
    if (norm.startsWith('/') || /^[A-Za-z]:/.test(norm) || norm.split('/').includes('..')) {
      die(`zip entry escapes destination (zip-slip): ${name}`);
    }
  }

  fs.rmSync(plan.stagingDir, { recursive: true, force: true });
  fs.mkdirSync(plan.stagingDir, { recursive: true });
  const expand = spawnSync('powershell.exe', [
    '-NoProfile', '-Command',
    `Expand-Archive -LiteralPath '${plan.zipPath.replace(/'/g, "''")}' -DestinationPath '${plan.stagingDir.replace(/'/g, "''")}' -Force`,
  ], { stdio: 'inherit' });
  if (expand.status !== 0) die('Expand-Archive failed');
  log('package expanded →', plan.stagingDir);

  // 换目录用验过的 entries，不是 plan.entries
  plan.entries = entries;
}

// ── 4) 换目录（逐顶层条目；旧条目进 previousDir） ──
function swapEntries(fromDir, toDir, backupDir, entries) {
  fs.mkdirSync(backupDir, { recursive: true });
  for (const entry of entries) {
    assertSafeEntryName(entry);
    const from = path.join(fromDir, entry);
    if (!fs.existsSync(from)) continue;
    const to = path.join(toDir, entry);
    const bak = path.join(backupDir, entry);
    fs.rmSync(bak, { recursive: true, force: true });   // 清掉上次备份残留
    if (fs.existsSync(to)) {
      fs.renameSync(to, bak);                            // 旧 → 备份
    }
    fs.renameSync(from, to);                             // 新 → 目标
    log(`swapped: ${entry}`);
  }
}

try {
  if (plan.mode === 'upgrade') {
    swapEntries(plan.stagingDir, plan.appDir, plan.previousDir, plan.entries);
    // 升级包残片清理
    try { fs.rmSync(plan.zipPath, { force: true }); } catch { /* ignore */ }
    log('upgrade swap done');
  } else {
    // rollback：app-previous/ 的条目换回 app 目录（当前版本进 stagingDir 留档）
    swapEntries(plan.previousDir, plan.appDir, plan.stagingDir, plan.entries);
    log('rollback swap done');
  }
} catch (e) {
  die(`swap failed: ${e.message}`);
}

// ── 5) 拉起新版 ──
if (plan.relaunch) {
  const exe = path.join(plan.appDir, plan.exeName);
  if (fs.existsSync(exe)) {
    spawn(exe, [], { cwd: plan.appDir, detached: true, stdio: 'ignore' }).unref();
    log('relaunched:', exe);
  } else {
    log('exe not found, skip relaunch:', exe);
  }
}
log('done');
process.exit(0);
}

main().catch((e) => die(e && e.stack || e));
