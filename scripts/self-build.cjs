#!/usr/bin/env node
// self-build.cjs — 统一自构建入口（SELF_CONTROL_PLAN STEP 7-pre / 7c）
//
// 用法：
//   node scripts/self-build.cjs              # 前端+后端构建 → staging 冒烟 → 原子换名（dist → dist-previous → dist）
//   node scripts/self-build.cjs --revert     # 从 dist-previous 回滚
//   node scripts/self-build.cjs --backend-only
//   node scripts/self-build.cjs --frontend-only
//
// 铁律（AGENTS.md）：**不跑 tsc**。
// 构建路径（前端）：
//   1) 有 node_modules（开发机）→ vite build（保真）
//   2) 无 node_modules（用户机）→ tools/esbuild.exe + tools/tailwindcss.exe 兜底
//      （import.meta.glob 预编译 + worker 拆分 + Tailwind v4 CLI，尽力而为）
// 构建路径（后端）：esbuild（require 或 tools/esbuild.exe），同 build-backend.cjs。

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TOOLS_DIR = path.join(path.dirname(process.execPath), 'tools'); // exe 旁 tools/（正式版）
const LOCAL_TOOLS = path.join(ROOT, 'tools');                          // 开发机可放 tools/
const STAGING = path.join(ROOT, 'dist-staging');
const DIST = path.join(ROOT, 'dist');
const PREVIOUS = path.join(ROOT, 'dist-previous');

const argv = process.argv.slice(2);
const REVERT = argv.includes('--revert');
const FRONTEND_ONLY = argv.includes('--frontend-only');
const BACKEND_ONLY = argv.includes('--backend-only');

function log(...a) { console.log('[self-build]', ...a); }
function warn(...a) { console.warn('[self-build]', ...a); }
function die(msg) { console.error('[self-build] FAILED:', msg); process.exit(1); }
function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }
function exists(p) { return fs.existsSync(p); }

function findTool(names) {
  for (const dir of [TOOLS_DIR, LOCAL_TOOLS]) {
    for (const n of names) {
      const p = path.join(dir, n);
      if (exists(p)) return p;
    }
  }
  return null;
}

function run(cmd, args, opts = {}) {
  log('$', cmd, args.join(' '));
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opts });
  if (r.status !== 0) die(`command failed (${r.status}): ${cmd} ${args.join(' ')}`);
}

// ── esbuild 解析：require（开发机）或 tools/esbuild.exe（用户机） ──
function resolveEsbuild() {
  try { return { kind: 'js', impl: require('esbuild') }; } catch { /* 无 node_modules */ }
  const exe = findTool(['esbuild.exe', 'esbuild', 'esbuild.cmd']);
  if (exe) return { kind: 'cli', exe };
  return null;
}

// ════════════════════════════════════════════════════════════════
// 前端构建
// ════════════════════════════════════════════════════════════════

function buildFrontend(outDir) {
  rmrf(outDir);
  fs.mkdirSync(outDir, { recursive: true });

  const viteBin = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (exists(viteBin)) {
    log('frontend: vite build (node_modules present)');
    run(process.execPath, [viteBin, 'build', '--outDir', outDir, '--emptyOutDir']);
    return;
  }
  log('frontend: vite unavailable → esbuild fallback pipeline (best-effort)');
  buildFrontendFallback(outDir);
}

// ── esbuild 兜底管线：glob 预编译 → 拆 worker → 打包 JS → Tailwind CSS → HTML ──

async function buildFrontendFallback(outDir) {
  const esb = resolveEsbuild();
  if (!esb) die('no esbuild available (node_modules or tools/esbuild.exe)');

  const TMP = path.join(ROOT, '.self-build-cache');
  rmrf(TMP);
  copyDir(path.join(ROOT, 'src'), path.join(TMP, 'src'));

  // 1) 预编译 import.meta.glob（仅支持 eager + ?raw，其余报错）+ 摘掉 CSS import（Tailwind 单独出）
  //
  // 选项只认字面量，绝不 eval：self-build 是 code_apply_change 的下游（先写 src/ 文件再跑构建），
  // eval 等于给写进来的源码一个构建期的 node 全能力。
  const parseGlobOpts = (raw, file) => {
    const body = String(raw ?? '').trim().replace(/^\{/, '').replace(/\}$/, '');
    const parts = [];
    let depth = 0, quote = '', cur = '';
    for (const ch of body) {
      if (quote) { cur += ch; if (ch === quote) quote = ''; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
      if (ch === '{' || ch === '[') depth++;
      if (ch === '}' || ch === ']') depth--;
      cur += ch;
    }
    if (cur.trim()) parts.push(cur);

    const opts = {};
    for (const part of parts) {
      const s = part.trim();
      if (!s) continue;
      const m = s.match(/^([A-Za-z_$][\w$]*)\s*:\s*([\s\S]+)$/);
      if (!m) throw new Error(`import.meta.glob at ${file}: unsupported option syntax "${s}"`);
      const key = m[1], val = m[2].trim();
      if (key === 'eager') {
        if (val !== 'true' && val !== 'false') throw new Error(`import.meta.glob at ${file}: eager must be a boolean literal`);
        opts.eager = val === 'true';
      } else if (key === 'query') {
        const q = val.match(/^(['"])([\s\S]*)\1$/);
        if (!q) throw new Error(`import.meta.glob at ${file}: query must be a string literal`);
        opts.query = q[2];
      } else {
        throw new Error(`import.meta.glob at ${file}: unsupported option "${key}" (only eager / query)`);
      }
    }
    return opts;
  };

  let rewritten = 0;
  walkFiles(path.join(TMP, 'src'), (file) => {
    if (!/\.[tj]sx?$/.test(file)) return;
    let text = fs.readFileSync(file, 'utf8');
    const before = text;
    text = text.replace(
      /import\.meta\.glob(?:\s*<[^>]*>)?\(\s*(['"])([^'"]+)\1\s*(?:,\s*(\{[\s\S]*?\}))?\s*\)/g,
      (_m, _q, pattern, optsRaw) => {
        const opts = optsRaw ? parseGlobOpts(optsRaw, file) : {};
        if (!opts.eager || opts.query !== '?raw') {
          throw new Error(`import.meta.glob at ${file}: only {eager:true, query:'?raw'} is supported by self-build`);
        }
        const files = expandGlob(path.dirname(file), pattern);
        const entries = files.map((f) => {
          const rel = './' + path.relative(path.dirname(file), f).replace(/\\/g, '/');
          return `${JSON.stringify(rel)}: ${JSON.stringify(fs.readFileSync(f, 'utf8'))}`;
        });
        rewritten++;
        return `({ ${entries.join(', ')} })`;
      },
    );
    // CSS 由 tailwind 单独产出（esbuild 解析不了 tailwindcss 包）
    text = text.replace(/^\s*import\s+['"][^'"]*\.css['"];?\s*$/gm, '/* css handled separately (tailwind) */');
    if (text !== before) fs.writeFileSync(file, text);
  });
  log(`glob rewritten: ${rewritten}`);

  // 2) worker 拆分（embedding-worker 等）：new URL('./x.ts', import.meta.url) → './x.js'，worker 作为独立入口
  const workerEntries = [];
  walkFiles(path.join(TMP, 'src'), (file) => {
    if (!/\.[tj]sx?$/.test(file)) return;
    let text = fs.readFileSync(file, 'utf8');
    const before = text;
    text = text.replace(
      /new URL\(\s*(['"])(\.\/[^'"]+)\1\s*,\s*import\.meta\.url\s*\)/g,
      (_m, _q, rel) => {
        const abs = path.resolve(path.dirname(file), rel);
        const jsRel = rel.replace(/\.[tj]sx?$/, '.js');
        const entryRel = './' + path.relative(path.join(TMP, 'src'), abs).replace(/\\/g, '/');
        if (!workerEntries.includes(entryRel)) workerEntries.push(entryRel);
        return `new URL(${JSON.stringify(jsRel)}, import.meta.url)`;
      },
    );
    if (text !== before) fs.writeFileSync(file, text);
  });

  // 3) esbuild 打包（ESM + splitting，动态 import 变 chunk）
  const entryPoints = [path.join(TMP, 'src', 'main.tsx'), ...workerEntries.map((e) => path.join(TMP, 'src', e.slice(2)))];
  const buildOpts = {
    entryPoints,
    bundle: true,
    format: 'esm',
    splitting: true,
    outdir: path.join(outDir, 'assets'),
    entryNames: '[name]',
    chunkNames: 'chunk-[hash]',
    assetNames: 'asset-[hash]',
    target: 'esnext',
    minify: true,
    sourcemap: false,
    jsx: 'automatic',
    alias: { '@': path.join(TMP, 'src') },
    loader: { '.json': 'json', '.png': 'file', '.svg': 'file', '.woff2': 'file' },
    define: {
      'process.env.NODE_ENV': '"production"',
      'import.meta.env.DEV': 'false',
      'import.meta.env.PROD': 'true',
      'import.meta.env.MODE': '"production"',
    },
  };

  if (esb.kind === 'js') {
    await esb.impl.build(buildOpts);
  } else {
    const args = [];
    for (const e of entryPoints) args.push(e);
    args.push('--bundle', '--format=esm', '--splitting', `--outdir=${buildOpts.outdir}`,
      '--entry-names=[name]', '--target=esnext', '--minify', '--jsx=automatic',
      `--alias:@=${path.join(TMP, 'src')}`,
      '--define:import.meta.env.DEV=false', '--define:import.meta.env.PROD=true',
      '--loader:.json=json', '--loader:.png=file', '--loader:.svg=file');
    run(esb.exe, args);
  }
  log('js bundled');

  // 4) Tailwind CSS（v4 CLI）
  const cssOut = path.join(outDir, 'assets', 'index.css');
  const tw = findTool(['tailwindcss.exe', 'tailwindcss', 'tailwindcss.cmd']);
  const twCliJs = path.join(ROOT, 'node_modules', '@tailwindcss', 'cli', 'dist', 'index.mjs');
  try {
    if (tw) {
      run(tw, ['-i', path.join(ROOT, 'src', 'index.css'), '-o', cssOut, '--minify']);
    } else if (exists(twCliJs)) {
      run(process.execPath, [twCliJs, '-i', path.join(ROOT, 'src', 'index.css'), '-o', cssOut, '--minify']);
    } else {
      warn('tailwind CLI not found — emitting placeholder css (UI will be unstyled)');
      fs.writeFileSync(cssOut, '/* tailwind CLI missing: run with tools/tailwindcss.exe for styled UI */\n');
    }
  } catch (e) {
    warn('tailwind failed:', e && e.message);
  }

  // 5) HTML 重写 + public/ 资产
  let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  html = html
    .replace(/<script\s+type="module"\s+src="\/src\/main\.tsx"><\/script>/, '<script type="module" src="/assets/main.js"></script>')
    .replace('</head>', '  <link rel="stylesheet" href="/assets/index.css" />\n  </head>');
  if (!html.includes('/assets/main.js')) die('index.html rewrite failed (unexpected template)');
  fs.writeFileSync(path.join(outDir, 'index.html'), html);
  if (exists(path.join(ROOT, 'public'))) copyDir(path.join(ROOT, 'public'), outDir);
  rmrf(TMP);
  log('frontend fallback build done →', outDir);
}

// ── glob 展开（支持 * 单段与 ** 多段，*/ 与 **/ 两种写法） ──
function expandGlob(baseDir, pattern) {
  const norm = pattern.replace(/^\.\//, '');
  const parts = norm.split('/');
  const results = [];
  const walk = (dir, idx) => {
    if (idx === parts.length) { results.push(dir); return; }
    const seg = parts[idx];
    if (seg === '**') {
      walk(dir, idx + 1);
      for (const d of safeReaddir(dir)) walk(path.join(dir, d), idx);
      return;
    }
    if (seg.includes('*')) {
      const re = new RegExp('^' + seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');
      for (const d of safeReaddir(dir)) if (re.test(d)) walk(path.join(dir, d), idx + 1);
      return;
    }
    const next = path.join(dir, seg);
    if (fs.existsSync(next)) walk(next, idx + 1);
  };
  walk(baseDir, 0);
  return results.filter((f) => fs.statSync(f).isFile()).sort();
}

function safeReaddir(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}

function walkFiles(dir, fn) {
  for (const d of safeReaddir(dir)) {
    const p = path.join(dir, d);
    const st = fs.statSync(p);
    if (st.isDirectory()) walkFiles(p, fn);
    else fn(p);
  }
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const d of safeReaddir(src)) {
    const s = path.join(src, d), t = path.join(dst, d);
    if (fs.statSync(s).isDirectory()) copyDir(s, t);
    else fs.copyFileSync(s, t);
  }
}

// ════════════════════════════════════════════════════════════════
// 后端构建（同 build-backend.cjs）
// ════════════════════════════════════════════════════════════════

function buildBackend() {
  const out = path.join(ROOT, 'dist-backend', 'server.cjs');
  const esb = resolveEsbuild();
  if (esb && esb.kind === 'js') {
    // 同步等待（esbuild.build 是异步的，用 spawnSync 的 node -e 不便——这里直接阻塞等）
    const r = spawnSync(process.execPath, ['-e', `
      const esbuild = require(${JSON.stringify(require.resolve('esbuild'))});
      esbuild.build({
        entryPoints: [${JSON.stringify(path.join(ROOT, 'src', 'backend', 'server-entry.ts'))}],
        bundle: true, platform: 'node', target: 'node20',
        outfile: ${JSON.stringify(out)}, format: 'cjs',
        external: ['@tauri-apps/*'],
      }).catch((e) => { console.error(e); process.exit(1); });
    `], { stdio: 'inherit', cwd: ROOT });
    if (r.status !== 0) die('backend build failed');
  } else if (esb) {
    run(esb.exe, [path.join(ROOT, 'src', 'backend', 'server-entry.ts'),
      '--bundle', '--platform=node', '--target=node20', `--outfile=${out}`, '--format=cjs', '--external:@tauri-apps/*']);
  } else {
    die('no esbuild for backend build');
  }
  // 复制到 cargo target 目录（若存在）
  for (const target of ['release', 'debug']) {
    const dst = path.join(ROOT, 'src-tauri', 'target', target, 'dist-backend');
    try {
      if (exists(path.dirname(dst))) fs.cpSync(path.join(ROOT, 'dist-backend'), dst, { recursive: true });
    } catch { /* 无所谓 */ }
  }
  log('backend built →', out);
}

// ════════════════════════════════════════════════════════════════
// 冒烟校验 + 原子换名
// ════════════════════════════════════════════════════════════════

function smokeCheck(dir) {
  const indexPath = path.join(dir, 'index.html');
  if (!exists(indexPath)) die(`smoke: ${dir}/index.html missing`);
  const html = fs.readFileSync(indexPath, 'utf8');
  const m = /<script[^>]+src="(\/assets\/[^"]+\.js)"/.exec(html);
  if (!m) die('smoke: no entry script referenced in index.html');
  const entry = path.join(dir, m[1].replace(/^\//, ''));
  if (!exists(entry)) die(`smoke: entry script missing: ${m[1]}`);
  const size = fs.statSync(entry).size;
  if (size < 1024) die(`smoke: entry script suspiciously small (${size} bytes)`);
  log(`smoke OK (entry ${m[1]}, ${size} bytes)`);
}

function atomicSwap() {
  if (!exists(STAGING)) die('no dist-staging to swap in');
  smokeCheck(STAGING);
  rmrf(PREVIOUS);
  const hadDist = exists(DIST);
  if (hadDist) fs.renameSync(DIST, PREVIOUS);
  try {
    fs.renameSync(STAGING, DIST);
  } catch (e) {
    if (hadDist) { try { fs.renameSync(PREVIOUS, DIST); } catch { /* 尽力还原 */ } }
    die(`swap failed (dist restored if possible): ${e.message}`);
  }
  log(`swap OK: dist-staging → dist${hadDist ? '（旧版在 dist-previous，可 --revert）' : ''}`);
}

function revert() {
  if (!exists(PREVIOUS)) die('no dist-previous to revert to');
  smokeCheck(PREVIOUS);
  rmrf(STAGING);
  const broken = path.join(ROOT, `dist-broken-${Date.now()}`);
  if (exists(DIST)) fs.renameSync(DIST, broken);
  fs.renameSync(PREVIOUS, DIST);
  log(`revert OK: dist-previous → dist${exists(broken) ? `（坏版本留在 ${path.basename(broken)}，可手删）` : ''}`);
}

// ════════════════════════════════════════════════════════════════

function bumpBuildId() {
  // 7d 版本记账：每次自构建 bump build_id（app_status / update_check 比对用）
  const p = path.join(ROOT, 'build-id.json');
  let prev = 0;
  try { prev = JSON.parse(fs.readFileSync(p, 'utf8')).build_id | 0; } catch { /* 首次 */ }
  const id = Math.max(prev + 1, Math.floor(Date.now() / 1000) - 1700000000);
  fs.writeFileSync(p, JSON.stringify({ build_id: id, builtAt: new Date().toISOString() }, null, 2));
  log('build_id →', id);
}

(async () => {
  if (REVERT) { revert(); return; }
  if (!BACKEND_ONLY) buildFrontend(STAGING);
  if (!FRONTEND_ONLY) buildBackend();
  if (!BACKEND_ONLY) atomicSwap();
  bumpBuildId();
  log('done');
})().catch((e) => die(e && e.stack || e));
