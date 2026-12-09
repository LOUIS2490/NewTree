import { readFile,writeFile,mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('./',import.meta.url));
await import('./build.mjs');
const names=['index.html','styles.css','offline.css','employee.css','model.mjs','delivery-task.mjs','counting-task.mjs','counting-ui.mjs','employee-ui.mjs','employee-delivery-ui.mjs','backup.mjs','storage.mjs','remote-repository.mjs','workspace.mjs','qr-scanner.mjs','vendor/jsQR.js','vendor/LICENSE-jsQR.txt'];
const assets={};for(const name of names){let text=await readFile(resolve(root,name),'utf8');if(name==='index.html')text=text.replace('<meta charset="UTF-8">','<meta charset="UTF-8"><meta name="newtree-storage" content="cloud">').replace("connect-src 'none'","connect-src 'self'").replace('本机保存版','多设备同步版').replace('正在打开本机资料','正在连接云端资料');assets['/'+name]=text;}
let shared='';for(const name of ['model.mjs','delivery-task.mjs','counting-task.mjs','backup.mjs','vendor/password-kdf.mjs','staff-auth.mjs','cloud-api.mjs'])shared+=(await readFile(resolve(root,name),'utf8')).replace(/^import .*?;\r?\n/gm,'').replace(/^export (?=(?:const|function|class|async function)\b)/gm,'').replace(/^export \{[^}]+\};?\r?\n?/gm,'')+'\n';
const worker=`${shared}\nconst staticAssets=${JSON.stringify(assets)};
export default {async fetch(request,env,ctx){
 const url=new URL(request.url);if(url.pathname.startsWith('/api/'))return handleCloudApi(request,env,ctx);
 if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405});
 const path=url.pathname==='/'?'/index.html':url.pathname;
 if(!Object.hasOwn(staticAssets,path))return new Response('Not found',{status:404});
 const type=path.endsWith('.html')?'text/html':path.endsWith('.css')?'text/css':path.endsWith('.txt')?'text/plain':'text/javascript';
 let body=staticAssets[path];if(path==='/index.html'&&env.EMPLOYEE_AUTH_ENABLED==='1')body=body.replace('<meta charset="UTF-8">','<meta charset="UTF-8"><meta name="newtree-employees" content="1">');
 return new Response(request.method==='HEAD'?null:body,{headers:{'Content-Type':type+'; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(self), microphone=()','Content-Security-Policy':"default-src 'self' data: blob:; connect-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'"}});
}};`;
await mkdir(resolve(root,'dist/server'),{recursive:true});await mkdir(resolve(root,'dist/.openai'),{recursive:true});
await writeFile(resolve(root,'dist/server/index.js'),worker);
await writeFile(resolve(root,'dist/.openai/hosting.json'),await readFile(resolve(root,'.openai/hosting.json')));
console.log('同步版 Worker 已生成；离线版继续保留。');
