// Local acceptance bridge only: real PostgreSQL engine + in-memory blob service.
// Production imports neither this file nor the test harness.
import http from 'node:http';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { netlifyEnvironment } from '../tests/netlify-harness.mjs';
import { handleNetlifyRequest } from '../netlify/handler.mjs';
import { receiptRecord } from '../model.mjs';
const fixture = await netlifyEnvironment(), { env } = fixture;
await env.DB.prepare('INSERT INTO nt_spaces (owner) VALUES (?)').bind('newtree-company').run();
const record = receiptRecord({ supplier_name: '原有云端记录', store_number: 3, boxes: 5, pallets: 0 });
await env.DB.prepare('INSERT INTO nt_records (owner,kind,id,payload) VALUES (?,?,?,?)').bind('newtree-company', 'receipts', record.id, JSON.stringify(record)).run();
const files = new Set(['index.html', 'styles.css', 'offline.css', 'employee.css', 'model.mjs', 'delivery-task.mjs','counting-task.mjs','counting-ui.mjs', 'employee-ui.mjs', 'employee-delivery-ui.mjs', 'backup.mjs', 'storage.mjs', 'remote-repository.mjs', 'workspace.mjs', 'qr-scanner.mjs', 'vendor/jsQR.js', 'vendor/LICENSE-jsQR.txt']);
const port = Number(process.env.PORT || 4195);
const server = http.createServer(async (req, res) => {
  try {
    const headers = new Headers(); for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(',') : value);
    const options = { method: req.method, headers }; if (!['GET', 'HEAD'].includes(req.method)) { options.body = Readable.toWeb(req); options.duplex = 'half'; }
    const request = new Request(`http://127.0.0.1:${port}${req.url}`, options);
    let response;
    if (new URL(request.url).pathname.startsWith('/api/')) response = await handleNetlifyRequest(request, { ip: '127.0.0.1' }, env);
    else {
      const name = new URL(request.url).pathname === '/' ? 'index.html' : new URL(request.url).pathname.slice(1);
      if (!files.has(name)) response = new Response('Not found', { status: 404 });
      else response = new Response(await readFile(new URL('../dist/netlify-public/' + name, import.meta.url)), { headers: { 'Content-Type': name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('.css') ? 'text/css' : 'text/javascript', 'Cache-Control': 'no-store' } });
    }
    res.writeHead(response.status, Object.fromEntries(response.headers)); res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) { console.error(error); res.writeHead(500); res.end('Netlify test bridge failed'); }
});
server.listen(port, '127.0.0.1', () => console.log('NewTree isolated Netlify acceptance server ready'));
const close = () => server.close(async () => { await fixture.close(); process.exit(0); });
process.on('SIGTERM', close); process.on('SIGINT', close);
