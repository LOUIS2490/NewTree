import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('./', import.meta.url));
const out = resolve(root, 'dist/netlify-public');
await mkdir(resolve(out, 'vendor'), { recursive: true });
for (const name of ['styles.css', 'offline.css', 'employee.css', 'model.mjs', 'delivery-task.mjs','counting-task.mjs','counting-ui.mjs', 'employee-ui.mjs', 'employee-delivery-ui.mjs', 'backup.mjs', 'storage.mjs', 'remote-repository.mjs', 'workspace.mjs', 'qr-scanner.mjs', 'vendor/jsQR.js', 'vendor/LICENSE-jsQR.txt']) await copyFile(resolve(root, name), resolve(out, name));
let html = await readFile(resolve(root, 'index.html'), 'utf8');
html = html.replace('<meta charset="UTF-8">', '<meta charset="UTF-8"><meta name="newtree-storage" content="cloud"><meta name="newtree-employees" content="1">')
  .replace("connect-src 'none'", "connect-src 'self'")
  .replace('本机保存版', '公司云端版').replace('正在打开本机资料', '正在连接公司资料');
await writeFile(resolve(out, 'index.html'), html);
console.log('Netlify company website built: dist/netlify-public');
