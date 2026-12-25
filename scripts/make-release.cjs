#!/usr/bin/env node
// make-release.cjs — 7d 发布轨打包工具（开发机/CI 侧，用户机无 Rust 工具链不跑这个）。
//
// 用法：
//   node scripts/make-release.cjs --gen-key                      # 生成 ed25519 密钥对 → release-keys.json（妥善保管，勿提交）
//   node scripts/make-release.cjs --version 0.0.2                # 打升级包 + 签名 manifest → release-out/
//   node scripts/make-release.cjs --version 0.0.2 --url-base https://host/releases
//
// 产物：
//   release-out/handy-<version>.zip        —— app 目录级升级包（exe、dist/、dist-backend/、python-engine/、tools/、src/、scripts/、docs/ 里实际存在的条目）
//   release-out/update-manifest.json      —— {version, channel, min_version, build_id, notes, entries, artifacts, signature}
//
// 签名：manifest 整体 canonical 序列化后 ed25519 签名（signature 字段不入签）。
// 公钥需编译进应用（src/services/self-update.ts 的 UPDATE_PUBLIC_KEY，或 settings updatePublicKey 覆盖用于测试）。

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'release-out');

function log(...a) { console.log('[make-release]', ...a); }
function die(msg) { console.error('[make-release] FAILED:', msg); process.exit(1); }

const argv = process.argv.slice(2);
function argOf(name, def) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}

// ── canonical 序列化（与 handy-updater.cjs / self-update.ts 严格同构） ──
function canonicalManifest(m) {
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

// ── 1) 生成密钥对 ──
if (argv.includes('--gen-key')) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const out = {
    alg: 'ed25519',
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    created: new Date().toISOString(),
  };
  const keyPath = path.join(ROOT, 'release-keys.json');
  fs.writeFileSync(keyPath, JSON.stringify(out, null, 2));
  log('keypair written →', keyPath);
  log('把 publicKey 填进 src/services/self-update.ts 的 UPDATE_PUBLIC_KEY；privateKey 妥善保管（勿提交仓库）。');
  process.exit(0);
}

// ── 2) 打包 ──
const version = argOf('--version', null) ?? die('--version x.y.z is required');
const urlBase = argOf('--url-base', '').replace(/\/+$/, '');
const notes = argOf('--notes', '');
const channel = argOf('--channel', 'stable');
const minVersion = argOf('--min-version', '0.0.0');
const buildId = argOf('--build-id', String(Date.now()));

// 密钥
const keyPath = process.env.HANDY_RELEASE_KEYS || path.join(ROOT, 'release-keys.json');
if (!fs.existsSync(keyPath)) die(`keys not found: ${keyPath}（先 --gen-key）`);
const keys = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
const privateKey = crypto.createPrivateKey({ key: Buffer.from(keys.privateKey, 'base64'), format: 'der', type: 'pkcs8' });

// 参与升级的顶层条目（存在才打包；与 7-pre 的安装目录布局一致）
const exeName = 'handy.exe';
const candidates = [exeName, 'dist', 'dist-backend', 'python-engine', 'tools', 'src', 'scripts', 'docs'];
const entries = candidates.filter((e) => fs.existsSync(path.join(ROOT, e)));
if (!entries.includes('dist')) die('dist/ missing — 先跑 node scripts/self-build.cjs');
log('entries:', entries.join(', '));

// 压缩（PowerShell Compress-Archive，Windows 零依赖；条目按 basename 入包）
fs.mkdirSync(OUT, { recursive: true });
const zipName = `handy-${version}.zip`;
const zipPath = path.join(OUT, zipName);
fs.rmSync(zipPath, { force: true });
const absPaths = entries.map((e) => path.join(ROOT, e));
const ps = `Compress-Archive -Path ${absPaths.map((p) => `'${p.replace(/'/g, "''")}'`).join(',')} -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`;
const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'inherit' });
if (r.status !== 0) die('Compress-Archive failed');
const size = fs.statSync(zipPath).size;
const sha256 = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
log(`zip: ${zipName} (${size} bytes, sha256=${sha256.substring(0, 16)}...)`);

// manifest + 签名
const artifact = {
  path: zipName,
  url: urlBase ? `${urlBase}/${zipName}` : `./${zipName}`,
  sha256,
  size,
};
const manifest = {
  version,
  channel,
  min_version: minVersion,
  build_id: buildId,
  notes,
  entries,
  artifacts: [artifact],
};
const signature = crypto.sign(null, Buffer.from(canonicalManifest(manifest), 'utf8'), privateKey).toString('base64');
const signed = { ...manifest, signature };

fs.writeFileSync(path.join(OUT, 'update-manifest.json'), JSON.stringify(signed, null, 2));
log('manifest →', path.join(OUT, 'update-manifest.json'));
log(`发布方式：把 ${zipName} 与 update-manifest.json 放到同一静态目录，应用侧 settings_set updateManifestUrl 指向 manifest URL`);
