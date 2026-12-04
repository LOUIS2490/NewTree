import { chromium, webkit, devices } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { backupFixture, emptyBackupData } from '../tests/backup-fixture.mjs';
import { receiptRecord, plateRecord } from '../model.mjs';
import { readBackup, backupState } from '../backup.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),output=path.join(root,'browser-results'),origin='http://127.0.0.1:4191/';
await mkdir(output,{recursive:true});
const webkitMode=process.argv.includes('--webkit'),browserEngine=webkitMode?webkit:chromium;
const report={platform:process.platform,browser:webkitMode?'WebKit':'Chromium',scenarios:[]};
const server=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:'4191'},stdio:'pipe',windowsHide:true});
let browser;
async function serialise(data){return {...data,files:await Promise.all(data.files.map(async({blob,...meta})=>({...meta,bytes:[...new Uint8Array(await blob.arrayBuffer())]})))};}
async function seed(page,data){
  await page.evaluate(async data=>{
    const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('newtree-original-offline-v1',1);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    try{await new Promise((resolve,reject)=>{const tx=db.transaction(['receipts','files','deliveries','plates'],'readwrite');for(const name of ['receipts','files','deliveries','plates'])for(const row of data[name]){const value={...row};if(name==='files'){value.blob=new Blob([new Uint8Array(value.bytes)],{type:value.mime_type});delete value.bytes;}tx.objectStore(name).add(value);}tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}
  },await serialise(data));
}
async function snapshot(page){return page.evaluate(async()=>{
  const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('newtree-original-offline-v1',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  let data;try{data=await new Promise((resolve,reject)=>{const tx=db.transaction(['receipts','files','deliveries','plates'],'readonly'),data={};for(const name of ['receipts','files','deliveries','plates']){const r=tx.objectStore(name).getAll();r.onsuccess=()=>data[name]=r.result;}tx.oncomplete=()=>resolve(data);tx.onabort=()=>reject(tx.error);});}finally{db.close();}
  data.files=await Promise.all(data.files.map(async({blob,...meta})=>({...meta,bytes:[...new Uint8Array(await blob.arrayBuffer())]})));return data;
});}
async function boot(page,url){await page.goto(url);await page.locator('#receiptForm').waitFor();}
async function openBackup(page){await page.locator('[data-action="backups"]').click();await page.locator('#backupInput').waitFor();}
async function choose(page,bytes){await page.locator('#backupInput').setInputFiles({name:'test.ntbackup',mimeType:'application/octet-stream',buffer:bytes});await page.waitForFunction(()=>document.getElementById('app').getAttribute('aria-busy')!=='true');}
async function closeBackup(page){await page.locator('[data-action="close-dialog"]').click();}
async function message(page,needle){await page.waitForFunction(needle=>document.querySelector('#backupError')?.textContent.includes(needle),needle);}
function marked(scenario,title){scenario.checks.push(title);console.log('BACKUP PASS: '+scenario.name+' / '+title);}
try{
  for(let count=0;;count++){try{if((await fetch(origin)).ok)break;}catch{}if(count>100)throw new Error('Backup server unavailable');await new Promise(resolve=>setTimeout(resolve,100));}
  browser=await browserEngine.launch({headless:true});
  for(const mode of [{name:'desktop-http',options:{viewport:{width:1440,height:900}}},{name:'phone-http',options:devices['iPhone 13']},{name:'offline-file',options:{viewport:{width:390,height:844}},file:true}].filter(mode=>!webkitMode||!mode.file)){
    const scenario={name:mode.name,checks:[],pageErrors:[],externalRequests:[]};report.scenarios.push(scenario);
    const appUrl=mode.file?pathToFileURL(path.join(root,'NewTree.html')).href:origin;
    const newContext=async()=>{const context=await browser.newContext({...mode.options,acceptDownloads:true});if(mode.file)await context.setOffline(true);context.on('page',page=>{page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(20000);page.on('pageerror',error=>scenario.pageErrors.push(error.message));page.on('request',request=>{if(/^https?:/.test(request.url())&&!request.url().startsWith(origin))scenario.externalRequests.push(request.url());});});return context;};
    const source=backupFixture(),sourceContext=await newContext(),sourcePage=await sourceContext.newPage();await boot(sourcePage,appUrl);await seed(sourcePage,source);await sourcePage.reload();await sourcePage.locator('#supplier').fill('未保存的草稿');
    await openBackup(sourcePage);const [download]=await Promise.all([sourcePage.waitForEvent('download',{timeout:20000}),sourcePage.locator('[data-action="export-backup"]').click()]);
    assert.match(download.suggestedFilename(),/^NewTree-backup-\d{4}-\d{2}-\d{2}-\d{6}\.ntbackup$/);
    const archive=await readFile(await download.path()),parsed=await readBackup(new Blob([archive]));assert.equal(backupState(parsed),backupState(source));
    for(const file of source.files)assert.deepEqual(Buffer.from(await parsed.files.find(row=>row.id===file.id).blob.arrayBuffer()),Buffer.from(await file.blob.arrayBuffer()));
    await closeBackup(sourcePage);assert.equal(await sourcePage.locator('#supplier').inputValue(),'未保存的草稿');marked(scenario,'download archive contains saved records and original bytes; excludes and preserves draft');
    const targetContext=await newContext(),target=await targetContext.newPage();await boot(target,appUrl);
    const existing=emptyBackupData();existing.plates=[plateRecord('TEST12')];existing.receipts=[receiptRecord({supplier_name:'原有资料须保留',store_number:5,boxes:2,pallets:0})];await seed(target,existing);await target.reload();await target.locator('#supplier').fill('恢复后保留的草稿');
    await openBackup(target);assert.equal(await target.locator('#restoreBackup').isDisabled(),true);const before=await snapshot(target);await choose(target,archive);
    assert.match(await target.locator('#backupPreview').innerText(),/新增 4/);assert.equal(await target.locator('#restoreBackup').isEnabled(),true);assert.deepEqual(await snapshot(target),before);
    const metrics=await target.locator('#modal').evaluate(dialog=>{const restore=document.getElementById('restoreBackup').getBoundingClientRect(),close=dialog.querySelector('.close').getBoundingClientRect();return {width:dialog.scrollWidth,client:dialog.clientWidth,viewport:innerWidth,dialogWidth:dialog.getBoundingClientRect().width,restoreWidth:restore.width,closeWidth:close.width};});
    assert.ok(metrics.width<=metrics.client+1);assert.ok(metrics.dialogWidth<=metrics.viewport);assert.ok(metrics.restoreWidth>0&&metrics.closeWidth>=24);
    await target.screenshot({path:path.join(output,`backup-${mode.name}.png`)});marked(scenario,'preview validates all content before writes, shows merge counts and fits screen');
    await target.locator('#restoreBackup').click();await target.waitForFunction(()=>!document.getElementById('modal').open&&document.getElementById('app').getAttribute('aria-busy')!=='true');
    assert.equal(await target.locator('#supplier').inputValue(),'恢复后保留的草稿');let restored=await snapshot(target);
    assert.equal(restored.receipts.length,2);assert.equal(restored.files.length,4);assert.equal(restored.plates.length,1);assert.equal(restored.deliveries.length,1);
    assert.equal(restored.deliveries[0].vehicle_plate_id,existing.plates[0].id);assert.deepEqual(restored.deliveries[0].stores,[5,3]);
    assert.deepEqual(restored.receipts.find(r=>r.id===existing.receipts[0].id),existing.receipts[0]);assert.equal(restored.receipts.find(r=>r.id===source.receipts[0].id).revision,4);
    for(const file of restored.files)assert.deepEqual(file.bytes,[...new Uint8Array(await source.files.find(row=>row.id===file.id).blob.arrayBuffer())]);
    target.on('dialog',dialog=>dialog.accept());await target.reload();assert.deepEqual(await snapshot(target),restored);marked(scenario,'atomic merge restores real files, keeps original rows and draft, remaps plate and survives reload');
    await openBackup(target);await choose(target,archive);assert.match(await target.locator('#backupPreview').innerText(),/新增 0 · 已有 4/);await target.locator('#restoreBackup').click();await target.waitForFunction(()=>!document.getElementById('modal').open);assert.deepEqual(await snapshot(target),restored);marked(scenario,'reimport is idempotent without duplicate rows or files');
    await openBackup(target);const broken=Buffer.from(archive);broken[broken.length-1]^=1;await choose(target,broken);await message(target,'附件校验失败');assert.equal(await target.locator('#restoreBackup').isDisabled(),true);assert.deepEqual(await snapshot(target),restored);marked(scenario,'corrupt archive cannot be restored and leaves database intact');
    await choose(target,archive);const another=await targetContext.newPage();await boot(another,appUrl);await another.locator('#supplier').fill('其他页面新建记录');await another.locator('#store').selectOption('3');await another.locator('#boxes').fill('1');await another.locator('#pallets').fill('0');await another.locator('#receiptForm button[type="submit"]').click();await another.waitForFunction(()=>document.getElementById('supplier').value==='');
    const concurrent=await snapshot(target);await target.locator('#restoreBackup').click();await message(target,'本机资料已变化');assert.deepEqual(await snapshot(target),concurrent);await another.close();marked(scenario,'another page saving after preview blocks stale restore without overwrites');
    // Existing receipt revision has changed since the backup: preview must stop.
    await target.evaluate(async id=>{const db=await new Promise(resolve=>{const r=indexedDB.open('newtree-original-offline-v1',1);r.onsuccess=()=>resolve(r.result);});await new Promise((resolve,reject)=>{const tx=db.transaction('receipts','readwrite'),store=tx.objectStore('receipts'),r=store.get(id);r.onsuccess=()=>store.put({...r.result,boxes:r.result.boxes+1,revision:r.result.revision+1});tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});db.close();},source.receipts[0].id);
    const newer=await snapshot(target);await choose(target,archive);await message(target,'当前版本冲突');assert.equal(await target.locator('#restoreBackup').isDisabled(),true);assert.deepEqual(await snapshot(target),newer);marked(scenario,'changed existing record blocks conflicting backup without replacing newer data');
    const quotaContext=await newContext(),quotaPage=await quotaContext.newPage();await boot(quotaPage,appUrl);await seed(quotaPage,existing);await quotaPage.reload();await openBackup(quotaPage);await choose(quotaPage,archive);
    await quotaPage.evaluate(()=>{const original=IDBObjectStore.prototype.add;IDBObjectStore.prototype.add=function(...args){if(this.name==='files')throw new DOMException('Test quota failure','QuotaExceededError');return original.apply(this,args);};});
    const quotaBefore=await snapshot(quotaPage);await quotaPage.locator('#restoreBackup').click();await quotaPage.waitForFunction(()=>document.getElementById('backupError').textContent.length>0);assert.deepEqual(await snapshot(quotaPage),quotaBefore);marked(scenario,'write failure in real IndexedDB transaction rolls back all added tables');
    assert.deepEqual(scenario.pageErrors,[]);assert.deepEqual(scenario.externalRequests,[]);
    await quotaContext.close();await targetContext.close();await sourceContext.close();
  }
}catch(error){report.failure=error.stack;throw error;}
finally{await browser?.close();server.kill();await writeFile(path.join(output,'backup-report.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify(report,null,2));
