// Backend server entry — starts Agent API on a local port.
// Bundled by esbuild → dist-backend/server.cjs for production sidecar.
//
// 7-pre（SELF_CONTROL_PLAN STEP 7-pre）：
//   - 静态托管 dist/（前端资产外部化，主窗口 navigate 到 http://127.0.0.1:5174）
//   - /healthz 健康探测（serving 指示 dist/index.html 是否可服务，导航决策依据）
//   - /settings-dump 设置迁移（嵌入 origin ↔ 127.0.0.1 origin 的 localStorage 一次性搬运）
//   - 仅绑定 127.0.0.1（静态资源与 API 都不对外暴露）

import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promises as fsp, createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { handleRequest } from './middleware';

const PORT = Number(process.env.BACKEND_PORT) || 5174;
const HOST = '127.0.0.1';

// dist 目录：sidecar 以 exe 目录为 cwd 启动（lib.rs current_dir=exe_dir），
// 自构建/开发机可用 HANDY_DIST_DIR 覆盖。
const DIST_DIR = process.env.HANDY_DIST_DIR
  ? path.resolve(process.env.HANDY_DIST_DIR)
  : path.resolve(process.cwd(), 'dist');

// 设置迁移快照（嵌入 origin → 外部 origin 的 localStorage 搬运）
const SETTINGS_DUMP_PATH = path.resolve(process.cwd(), 'settings-migration.json');

// ── 全局错误处理：防止进程静默崩溃 ──
process.on('uncaughtException', (err) => tauriSafeLog('UNCAUGHT EXCEPTION', err));
process.on('unhandledRejection', (reason) => tauriSafeLog('UNHANDLED REJECTION', reason));

function tauriSafeLog(tag: string, e: unknown): void {
  console.error(`[backend] ${tag}:`, e instanceof Error ? e.message : String(e));
  if (e instanceof Error && e.stack) console.error('[backend] stack:', e.stack);
  // 不退出进程，保持服务运行
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

function distServing(): boolean {
  return existsSync(path.join(DIST_DIR, 'index.html'));
}

/** 静态托管 dist/：路径穿越防护 + SPA fallback 到 index.html */
async function tryServeStatic(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;

  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  let rel = path.posix.normalize(urlPath.replace(/\\/g, '/')).replace(/^\/+/, '');
  if (rel.includes('..')) return false;
  if (rel === '' || rel === '.') rel = 'index.html';

  let filePath = path.join(DIST_DIR, rel);
  if (!filePath.startsWith(DIST_DIR)) return false;

  let st = statSync(filePath, { throwIfNoEntry: false });
  if (!st || st.isDirectory()) {
    // SPA fallback：非静态文件路由一律回 index.html
    filePath = path.join(DIST_DIR, 'index.html');
    st = statSync(filePath, { throwIfNoEntry: false });
    if (!st) return false;
  }

  const type = MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  await new Promise<void>((resolve) => {
    const stream = createReadStream(filePath);
    stream.on('error', () => { res.end(); resolve(); });
    stream.on('end', resolve);
    stream.pipe(res);
  });
  return true;
}

async function readBody(req: IncomingMessage, limit = 2_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = createServer(async (req, res) => {
  // CORS — allow Tauri WebView (tauri:// / https://tauri.localhost) to call this server
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const urlPath = (req.url || '/').split('?')[0];

  try {
    // ── 健康探测（7-pre 导航决策依据）──
    if (urlPath === '/healthz') {
      const serving = distServing();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, serving, dist: DIST_DIR }));
      return;
    }

    // ── 设置迁移（嵌入 origin ↔ 127.0.0.1 origin 的 localStorage 一次性搬运）──
    if (urlPath === '/settings-dump') {
      if (req.method === 'POST') {
        const body = await readBody(req);
        await fsp.writeFile(SETTINGS_DUMP_PATH, body, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'GET') {
        const raw = await fsp.readFile(SETTINGS_DUMP_PATH, 'utf8').catch(() => null);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(raw ?? '{}');
        return;
      }
    }

    // ── Agent API ──
    const handled = await handleRequest(req, res);
    if (handled) return;

    // ── 静态托管 dist/（前端外部化资产）──
    if (await tryServeStatic(req, res)) return;

    res.writeHead(404);
    res.end('Not Found');
  } catch (e) {
    tauriSafeLog('request error', e);
    if (!res.headersSent) {
      res.writeHead(500);
      res.end('Internal Server Error');
    }
  }
});

server.on('error', (err) => {
  console.error('[backend] server error:', err.message);
});

server.listen(PORT, HOST, () => {
  console.log(`[backend] http://${HOST}:${PORT} (dist=${DIST_DIR}, serving=${distServing()})`);
});
