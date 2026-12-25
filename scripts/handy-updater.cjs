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
  // ── 1) 等主程序退出（最多 30s，超时继续——大概率已退） ──
  if (plan.mainPid) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        process.kill(plan.mainPid, 0); // 探活
        await new Promise((r) => setTimeout(r, 250));
      } catch {
        break; // 已退出
      }
    }
    log(`main process ${plan.mainPid} exited (or timeout)`);
  }

  run();
}

function run() {
// ── 2) 验签（ed25519，canonical 序列化与 make-release/self-update 同构） ──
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

if (plan.mode === 'upgrade') {
  const v = plan.verify;
  if (!v) die('missing verify block');
  // 签名校验（篡改即拒）
  try {
    const ok = crypto.verify(
      null,
      Buffer.from(v.canonical, 'utf8'),
      crypto.createPublicKey({ key: Buffer.from(v.publicKey, 'base64'), format: 'der', type: 'spki' }),
      Buffer.from(v.signature, 'base64'),
    );
    if (!ok) die('signature verification FAILED — package rejected');
    log('ed25519 signature OK');
  } catch (e) {
    die(`signature verification error: ${e.message}`);
  }
  // sha256 校验
  const zipBuf = fs.readFileSync(plan.zipPath);
  const sha = crypto.createHash('sha256').update(zipBuf).digest('hex');
  if (sha !== v.sha256) die(`sha256 mismatch: ${sha} != ${v.sha256}`);
  log('sha256 OK');

  // ── 3) 解压到 stagingDir（Windows 用 PowerShell Expand-Archive，零依赖） ──
  fs.rmSync(plan.stagingDir, { recursive: true, force: true });
  fs.mkdirSync(plan.stagingDir, { recursive: true });
  const expand = spawnSync('powershell.exe', [
    '-NoProfile', '-Command',
    `Expand-Archive -LiteralPath '${plan.zipPath.replace(/'/g, "''")}' -DestinationPath '${plan.stagingDir.replace(/'/g, "''")}' -Force`,
  ], { stdio: 'inherit' });
  if (expand.status !== 0) die('Expand-Archive failed');
  log('package expanded →', plan.stagingDir);
}

// ── 4) 换目录（逐顶层条目；旧条目进 previousDir） ──
function swapEntries(fromDir, toDir, backupDir, entries) {
  fs.mkdirSync(backupDir, { recursive: true });
  for (const entry of entries) {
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
