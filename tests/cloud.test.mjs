import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { environment,apiFetcher } from './cloud-harness.mjs';
import { RemoteRepository } from '../remote-repository.mjs';
import { fileMetadata, receiptRecord } from '../model.mjs';
import { backupFixture,emptyBackupData } from './backup-fixture.mjs';
import { createBackup,readBackup,prepareRestore,backupState } from '../backup.mjs';
import { cleanupUploads,sha256,handleCloudApi } from '../cloud-api.mjs';
const receipt=(name='供应商')=>({supplier_name:name,store_number:3,boxes:2,pallets:0,files:[]});
const repo=(env,owner='test-owner',hook)=>new RemoteRepository(apiFetcher(env,owner,hook));
const jsonHeaders={'Content-Type':'application/json','X-NewTree-Request':'1'};
const body=(action,rest={})=>JSON.stringify({operation_id:crypto.randomUUID(),action,...rest});
async function attachment(){const blob=new Blob(['cloud-file-original-bytes'],{type:'application/pdf'}),meta=fileMetadata({name:'收货原件.pdf',size:blob.size,type:blob.type},'general');return {blob,meta};}

test('two independent devices share receipts and original attachments; identities remain isolated',async()=>{
 const env=await environment();try{const a=repo(env),b=repo(env),file=await attachment();const saved=await a.saveReceipt({...receipt(),files:[file.meta]},null,[{id:file.meta.id,blob:file.blob}]);
 assert.equal((await b.read('receipts'))[0].id,saved.id);const copy=await b.read('files',file.meta.id);assert.equal(await copy.blob.text(),await file.blob.text());assert.equal((await repo(env,'other-owner').read('receipts')).length,0);
 assert.equal((await apiFetcher(env,'other-owner')(`/api/files/${file.meta.id}`)).status,404);
 }finally{env.DB.close();}
});
test('stale edits and stale deletes fail without losing the newer revision or files',async()=>{
 const env=await environment();try{const a=repo(env),b=repo(env),saved=await a.saveReceipt(receipt());await b.read('receipts');await a.saveReceipt({...saved,boxes:7},saved.revision);
 await assert.rejects(b.saveReceipt({...saved,boxes:99},saved.revision),/其他设备/);await assert.rejects(b.deleteReceipt(saved.id,saved.revision),/变化/);assert.equal((await a.read('receipts'))[0].boxes,7);
 }finally{env.DB.close();}
});
test('concurrent commits never replace each other; failed compare-and-swap rolls back every table',async()=>{
 const env=await environment();try{const a=repo(env),b=repo(env);await a.read('receipts');const results=await Promise.allSettled([a.saveReceipt(receipt('A')),b.saveReceipt(receipt('B'))]);const records=await a.read('receipts');assert.equal(records.length,results.filter(r=>r.status==='fulfilled').length);assert.ok(records.length>=1);assert.equal(new Set(records.map(r=>r.id)).size,records.length);
 const before=backupState(await a.snapshot());env.DB.failBatchAt=3;const failed=await apiFetcher(env)('/api/mutate',{method:'POST',headers:jsonHeaders,body:body('save-receipt',{input:{...receipt('rollback'),id:crypto.randomUUID()},revision:null})});assert.equal(failed.status,503);assert.equal(backupState(await a.snapshot()),before);
 }finally{env.DB.close();}
});
test('R2 upload failure cannot save a receipt with missing attachments; retry succeeds',async()=>{
 const env=await environment();try{const a=repo(env),file=await attachment();env.BUCKET.failPut=true;await assert.rejects(a.saveReceipt({...receipt(),files:[file.meta]},null,[{id:file.meta.id,blob:file.blob}]),/服务器/);assert.equal((await a.read('receipts')).length,0);env.BUCKET.failPut=false;await a.saveReceipt({...receipt(),files:[file.meta]},null,[{id:file.meta.id,blob:file.blob}]);assert.equal((await a.read('files',file.meta.id)).blob.size,file.blob.size);
 }finally{env.DB.close();}
});
test('a lost successful response is resolved by operation ID without duplicate records or revisions',async()=>{
 const env=await environment();try{let dropped=false;const a=repo(env,'test-owner',(request,response)=>{if(request.url.endsWith('/mutate')&&response.ok&&!dropped){dropped=true;throw new Error('connection lost after commit');}return response;});const saved=await a.saveReceipt(receipt());assert.ok(dropped);assert.equal((await a.read('receipts')).length,1);assert.equal((await a.read('receipts'))[0].id,saved.id);assert.equal(saved.revision,1);
 const payload=body('save-plate',{input:{id:crypto.randomUUID(),value:'ABCD12'}}),fetcher=apiFetcher(env);const first=await fetcher('/api/mutate',{method:'POST',headers:jsonHeaders,body:payload}),second=await fetcher('/api/mutate',{method:'POST',headers:jsonHeaders,body:payload});assert.deepEqual(await first.json(),await second.json());assert.equal((await a.read('plates')).length,1);
 const changed=JSON.parse(payload);changed.input.value='ZZZZ99';assert.equal((await fetcher('/api/mutate',{method:'POST',headers:jsonHeaders,body:JSON.stringify(changed)})).status,409);
 }finally{env.DB.close();}
});
test('offline failure preserves an uncertain request and blocks a different new mutation',async()=>{
 const env=await environment();try{let online=false;const a=new RemoteRepository(async(...args)=>{if(!online)throw new Error('offline');return apiFetcher(env)(...args);});await assert.rejects(a.saveReceipt(receipt()),/无法连接/);await assert.rejects(a.saveReceipt(receipt('different')),/上次保存/);online=true;await a.saveReceipt(receipt());assert.equal((await a.read('receipts')).length,1);
 }finally{env.DB.close();}
});
test('cloud backup import preserves all four attachment kinds, amounts, revisions and delivery destination order',async()=>{
 const env=await environment();try{const a=repo(env),source=backupFixture(),plan=await prepareRestore(await a.snapshot(),source);assert.equal(plan.cloud_revision,0);const added=await a.restoreBackup(plan);assert.equal(added.files,4);const copied=await a.snapshot();assert.equal(backupState(copied),backupState(source));for(const f of source.files)assert.equal(await copied.files.find(row=>row.id===f.id).blob.text(),await f.blob.text());
 const archive=await readBackup(await createBackup(copied));assert.equal(backupState(archive),backupState(source));const duplicate=await prepareRestore(await a.snapshot(),source);assert.equal((await a.restoreBackup(duplicate)).receipts,0);
 }finally{env.DB.close();}
});
test('stale restore and forged overwrites or file references are rejected atomically',async()=>{
 const env=await environment();try{const a=repo(env),b=repo(env),plan=await prepareRestore(await a.snapshot(),backupFixture());await b.saveReceipt(receipt('newer'));await assert.rejects(a.restoreBackup(plan),/变化/);
 const current=await a.snapshot(),forged=structuredClone(current);forged.receipts[0].boxes=999;const response=await apiFetcher(env)('/api/mutate',{method:'POST',headers:jsonHeaders,body:body('restore',{cloud_revision:current.cloud_revision,expected:backupState(current),result:forged})});assert.equal(response.status,409);assert.equal((await a.read('receipts'))[0].boxes,2);
 const source=backupFixture(),fake=await prepareRestore(await a.snapshot(),source),metadata={...fake.result,files:fake.result.files.map(({blob,...meta})=>meta)};const missing=await apiFetcher(env)('/api/mutate',{method:'POST',headers:jsonHeaders,body:body('restore',{cloud_revision:fake.cloud_revision,expected:fake.expected,result:metadata})});assert.equal(missing.status,400);assert.equal((await a.read('receipts')).length,1);
 }finally{env.DB.close();}
});
test('API requires trusted identity, same origin and mutation request header',async()=>{
 const env=await environment();try{assert.equal((await apiFetcher(env,null)('/api/state')).status,401);assert.equal((await apiFetcher(env)('/api/state',{headers:{Origin:'https://evil.test'}})).status,403);assert.equal((await apiFetcher(env)('/api/mutate',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);assert.equal((await apiFetcher(env)('/api/state',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);assert.equal((await repo(env).read('receipts')).length,0);
 }finally{env.DB.close();}
});
test('malformed and oversized uploads fail before metadata can reference them',async()=>{
 const env=await environment();try{const file=await attachment(),fetcher=apiFetcher(env),headers={'X-NewTree-Request':'1','X-NewTree-File':encodeURIComponent(JSON.stringify(file.meta)),'X-NewTree-Upload':crypto.randomUUID(),'X-Content-SHA256':'0'.repeat(64)};assert.equal((await fetcher('/api/uploads',{method:'POST',headers,body:file.blob})).status,400);headers['Content-Length']=String(11*1024*1024);assert.equal((await fetcher('/api/uploads',{method:'POST',headers,body:file.blob})).status,413);assert.equal(env.BUCKET.objects.size,0);
 }finally{env.DB.close();}
});
test('deleted files become inaccessible immediately; garbage collection retries failures and never removes live files',async()=>{
 const env=await environment();try{const a=repo(env),file=await attachment(),saved=await a.saveReceipt({...receipt(),files:[file.meta]},null,[{id:file.meta.id,blob:file.blob}]);await cleanupUploads(env,'test-owner',Date.now()+2*86400000);assert.equal(env.BUCKET.objects.size,1);await a.deleteReceipt(saved.id,saved.revision);assert.equal((await apiFetcher(env)(`/api/files/${file.meta.id}`)).status,404);env.BUCKET.failDelete=true;await cleanupUploads(env,'test-owner',Date.now()+2*86400000);assert.equal(env.BUCKET.objects.size,1);env.BUCKET.failDelete=false;await cleanupUploads(env,'test-owner',Date.now()+2*86400000);assert.equal(env.BUCKET.objects.size,0);
 }finally{env.DB.close();}
});
test('expired staged uploads cannot be attached; corrupted downloads fail verification',async()=>{
 const env=await environment();try{const a=repo(env),file=await attachment(),uploaded=await a.upload(file.meta,file.blob);env.DB.database.prepare('UPDATE nt_uploads SET expires=0').run();const response=await apiFetcher(env)('/api/mutate',{method:'POST',headers:jsonHeaders,body:body('save-receipt',{input:{...receipt(),id:crypto.randomUUID(),files:[file.meta]},revision:null,new_files:[uploaded]})});assert.equal(response.status,409);assert.equal((await a.read('receipts')).length,0);await cleanupUploads(env,'test-owner');assert.equal(env.BUCKET.objects.size,0);
 const fresh=await attachment();await a.saveReceipt({...receipt(),files:[fresh.meta]},null,[{id:fresh.meta.id,blob:fresh.blob}]);const object=[...env.BUCKET.objects.values()][0];object.content[0]^=1;await assert.rejects(a.read('files',fresh.meta.id),/校验失败/);
 }finally{env.DB.close();}
});
test('cloud records survive a database close/reopen and transport response omits internal storage keys',async()=>{
 const folder=await mkdtemp(join(tmpdir(),'newtree-cloud-')),filename=join(folder,'db.sqlite');let env=await environment(filename);const bucket=env.BUCKET;try{const a=repo(env),file=await attachment();await a.saveReceipt({...receipt(),files:[file.meta]},null,[{id:file.meta.id,blob:file.blob}]);env.DB.close();env=await environment(filename,bucket);const state=await (await apiFetcher(env)('/api/state')).json();assert.equal(state.receipts.length,1);assert.equal(Object.hasOwn(state.files[0],'object_key'),false);assert.equal(Object.hasOwn(state.files[0],'sha256'),false);assert.equal(await (await repo(env).read('files',file.meta.id)).blob.text(),await file.blob.text());}finally{env.DB.close();await rm(folder,{recursive:true});}
});
test('delivery creation validates saved plate, case-insensitive uniqueness and preserves selected stop order',async()=>{
 const env=await environment();try{const a=repo(env),plate=await a.savePlate('abcd12'),input={delivery_number:'TRIP-01',driver_name:'司机',vehicle_plate_id:plate.id,vehicle_plate:plate.plate_number,stores:[5,3],items:[{barcode:'B1',store_number:5,quantity:3}]};const saved=await a.saveDelivery(input);assert.deepEqual(saved.stores,[5,3]);await assert.rejects(a.saveDelivery({...input,delivery_number:'trip-01'}),/已存在/);await assert.rejects(a.saveDelivery({...input,delivery_number:'TRIP-02',vehicle_plate_id:'missing'}),/关联车牌/);assert.equal((await a.read('deliveries')).length,1);
 }finally{env.DB.close();}
});

test('a bulk migration spans multiple SQL payload chunks and commits a consistent complete dataset',async()=>{
 const env=await environment();try{const a=repo(env),source=emptyBackupData();source.receipts=Array.from({length:220},(_,n)=>receiptRecord({...receipt('bulk-'+n),notes:'完整备注'.repeat(950)}));const plan=await prepareRestore(await a.snapshot(),source);const result=await a.restoreBackup(plan);assert.equal(result.receipts,220);assert.equal(backupState(await a.snapshot()),backupState(source));}finally{env.DB.close();}
});
