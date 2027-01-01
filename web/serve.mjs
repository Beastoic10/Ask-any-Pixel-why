// A small web server for working on the page: node web/serve.mjs [port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..'), port = Number(process.argv[2] || 8123), TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.c': 'text/plain' };
// where each address really lives; nothing else is served
const find = (p) => (p === '/' ? 'web/index.html' : p === '/style.css' ? 'web/style.css' : p === '/layout.json' ? 'build/layout.json' : /^\/(src|programs)\/[\w-]+\.(js|c)$/.test(p) ? p.slice(1) : null);
// the rules a page has to live with as an artifact on claude.ai, so that nothing works only here
const RULES = ["default-src 'self'", "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:", "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "font-src https://fonts.gstatic.com data:", "img-src 'self' data: blob:", "connect-src 'self'"].join('; ');
createServer(async (q, r) => { const f = find(normalize(new URL(q.url, 'http://x').pathname).replaceAll('\\', '/')); if (!f) { r.writeHead(404).end(); return; } try { const b = await readFile(join(root, f)); r.writeHead(200, { 'content-type': `${TYPES[extname(f)]}; charset=utf-8`, 'cache-control': 'no-store', 'content-security-policy': RULES }).end(b); } catch { r.writeHead(404).end(); } }).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));
