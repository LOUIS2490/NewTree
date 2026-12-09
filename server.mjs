import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4173);
const allowed = new Set(['index.html', 'workspace.mjs', 'qr-scanner.mjs', 'vendor/jsQR.js', 'model.mjs', 'delivery-task.mjs', 'counting-task.mjs', 'counting-ui.mjs', 'backup.mjs', 'storage.mjs', 'employee-ui.mjs', 'employee-delivery-ui.mjs', 'remote-repository.mjs', 'styles.css', 'offline.css', 'employee.css', 'Browser-check.html']);
const mime = { '.js': 'text/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8' };
const server = http.createServer(async (req, res) => {
  try {
    if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405, { Allow: 'GET, HEAD' }); res.end(); return; }
    const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const relative = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!allowed.has(relative)) { res.writeHead(404); res.end('Not found'); return; }
    const filename = path.join(root, relative);
    await stat(filename);
    res.writeHead(200, {
      'Content-Type': mime[path.extname(filename)], 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': `default-src 'self'; script-src 'self'${relative === 'Browser-check.html' ? " 'unsafe-inline'" : ''}; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
    });
    res.end(req.method === 'HEAD' ? undefined : await readFile(filename));
  } catch { res.writeHead(400); res.end('Bad request'); }
});
server.on('error', err => { console.error(err.code === 'EADDRINUSE' ? `端口 ${port} 已被占用。可设置 PORT 后重试。` : err.message); process.exit(1); });
server.listen(port, '127.0.0.1', () => console.log(`NewTree 已启动：http://127.0.0.1:${port}`));
