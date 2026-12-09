import { mkdir, copyFile, readFile, writeFile, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Script } from 'node:vm';
const root = new URL('./', import.meta.url);
await mkdir(new URL('dist/vendor/', root), { recursive: true });
for (const legacy of ['app.mjs','domain.mjs','demo.mjs','server/index.js','.openai/hosting.json']) await unlink(new URL(`dist/${legacy}`,root)).catch(error=>{if(error.code!=='ENOENT')throw error;});
for (const name of ['index.html', 'styles.css', 'offline.css', 'employee.css', 'model.mjs', 'delivery-task.mjs','counting-task.mjs', 'backup.mjs', 'storage.mjs', 'employee-ui.mjs', 'employee-delivery-ui.mjs','counting-ui.mjs', 'remote-repository.mjs', 'workspace.mjs', 'qr-scanner.mjs', 'vendor/jsQR.js', 'vendor/LICENSE-jsQR.txt']) await copyFile(new URL(name, root), new URL(`dist/${name}`, root));
const html = await readFile(new URL('index.html', root), 'utf8');
const css = await readFile(new URL('styles.css', root), 'utf8');
const offlineCss = await readFile(new URL('offline.css', root), 'utf8');
const employeeCss=await readFile(new URL('employee.css',root),'utf8');
let script = '';
for (const name of ['model.mjs', 'delivery-task.mjs','counting-task.mjs', 'backup.mjs', 'storage.mjs', 'employee-ui.mjs', 'employee-delivery-ui.mjs','counting-ui.mjs', 'remote-repository.mjs', 'qr-scanner.mjs', 'workspace.mjs']) {
  script += (await readFile(new URL(name, root), 'utf8')).replace(/^import .*?;\r?\n/gm, '').replace(/^export (?=(?:const|function|class|async function)\b)/gm, '') + '\n';
}
new Script(script, { filename: 'NewTree-standalone.js' });
const decoder = await readFile(new URL('vendor/jsQR.js', root), 'utf8');
const license = await readFile(new URL('vendor/LICENSE-jsQR.txt', root), 'utf8');
new Script(decoder, { filename: 'jsQR.js' });
const standalone = html.replace('<script src="./vendor/jsQR.js"></script>', () => `<script>/* jsQR 1.4.0 — Apache-2.0\n${license.replaceAll('*/', '* /')} */\n${decoder.replaceAll('</script', '<\\/script')}</script>`).replace('<link rel="stylesheet" href="./styles.css">', () => `<style>${css}</style>`).replace('<link rel="stylesheet" href="./offline.css">', () => `<style>${offlineCss}</style>`).replace('<link rel="stylesheet" href="./employee.css">',()=>'<style>'+employeeCss+'</style>').replace('<script type="module" src="./workspace.mjs"></script>', () => `<script type="module">${script.replaceAll('</script', '<\\/script')}</script>`);
await writeFile(new URL('NewTree.html', root), standalone);
let checkScript = '';
for (const name of ['model.mjs', 'delivery-task.mjs','counting-task.mjs', 'backup.mjs', 'storage.mjs', 'tests/browser-cases.mjs', 'acceptance/browser-runner.mjs']) {
  checkScript += (await readFile(new URL(name, root), 'utf8')).replace(/^import .*?;\r?\n/gm, '').replace(/^export (?=(?:const|function|class|async function)\b)/gm, '') + '\n';
}
new Script(checkScript, { filename: 'NewTree-browser-check.js' });
const checkTemplate = await readFile(new URL('acceptance/index.html', root), 'utf8');
await writeFile(new URL('Browser-check.html', root), checkTemplate.replace('<script type="module" src="./browser-runner.mjs"></script>', () => `<script type="module">${checkScript.replaceAll('</script', '<\\/script')}</script>`));
console.log(`静态站点已生成：${fileURLToPath(new URL('dist/', root))}`);
console.log('离线版已生成：NewTree.html（可直接双击打开）');
console.log('独立浏览器验收页已生成：Browser-check.html（不在正式业务页面中增加入口）');
