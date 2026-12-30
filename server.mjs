import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchStatus, SOURCE } from './lib/status.mjs';

const ROOT = fileURLToPath(new URL('./public/', import.meta.url)), PORT = process.env.PORT ?? 8080, TTL = 60_000, MAX_STALE = 30 * 60_000;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
let cache = null, tried = 0, pending = null, error = null;

// 所有访客共用一份缓存：对官网每分钟最多请求一次
async function status() {
  if (Date.now() - tried > TTL) {
    pending ??= fetchStatus().then((r) => { if (!r.items.length) throw new Error('状态页中没有解析到任何条目'); cache = { ...r, fetchedAt: new Date().toISOString() }; error = null; })
      .catch((e) => { error = String(e.cause?.code ?? e.message); console.error('[status]', error); }).finally(() => { tried = Date.now(); pending = null; });
    await pending;
  }
  const usable = cache && Date.now() - Date.parse(cache.fetchedAt) < MAX_STALE;
  return usable ? { source: SOURCE, ...cache, stale: !!error, error } : { source: SOURCE, items: [], error: error ?? 'unavailable' };
}

http.createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/api/status') { res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end(JSON.stringify(await status())); }
    const f = path.join(ROOT, p.endsWith('/') ? p + 'index.html' : p); if (!f.startsWith(ROOT)) throw 0;
    const body = await fs.readFile(f); res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream', 'cache-control': 'no-cache' }); res.end(body);
  } catch { res.writeHead(404).end('Not found'); }
}).listen(PORT, () => console.log(`http://localhost:${PORT}`));
