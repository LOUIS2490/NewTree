import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCountingTask,completeCountingTask,validateCountingTask} from '../counting-task.mjs';
import {receiptRecord,fileMetadata} from '../model.mjs';
import {createBackup,readBackup,backupState,prepareRestore} from '../backup.mjs';
import {netlifyEnvironment,netlifyAdmin,netlifyEmployee,netlifyClient,netlifyTestPassword} from './netlify-harness.mjs';
const admin={id:'admin',name:'管理员',role:'admin'},counter={id:'counter',name:'点货员',role:'counter'};
const start='2026-12-09T00:00:00.000Z',end='2026-12-09T01:20:00.000Z';
const receipt=name=>({supplier_name:name,store_number:4,boxes:10,pallets:1,files:[]});
const mutate=(client,action,input,extra={})=>client.fetcher('/api/mutate',{method:'POST',headers:{'X-NewTree-Request':'1','Content-Type':'application/json'},body:JSON.stringify({operation_id:crypto.randomUUID(),action,input,...extra})});
test('counting publication immediately starts one employee timer; only the assignee can finish, and repeated completion preserves both times',()=>{
 const task=createCountingTask(admin,counter,start);assert.equal(task.status,'in_progress');assert.equal(task.published_at,start);assert.equal(task.completed_at,null);
 assert.throws(()=>createCountingTask(counter,counter,start),/管理员/);assert.throws(()=>createCountingTask(admin,{...counter,active:false},start),/启用/);
 assert.throws(()=>completeCountingTask(task,{...counter,id:'other'},task.id,end),/自己/);
 const done=completeCountingTask(task,counter,task.id,end);assert.equal(done.published_at,start);assert.equal(done.completed_at,end);
 assert.deepEqual(completeCountingTask(done,counter,task.id,'2026-12-10T00:00:00.000Z'),done);
 assert.throws(()=>completeCountingTask(done,{...counter,id:'other'},task.id,end),/自己/);
 assert.throws(()=>validateCountingTask({...task,completed_at:end}),/提前/);assert.throws(()=>validateCountingTask({...done,revision:1}),/版本/);
 assert.throws(()=>completeCountingTask(task,counter,task.id,'2026-12-08T00:00:00.000Z'),/时间/);
});
test('receipt edits preserve the stored task, ignore forged input, and counting backup round trips preserve canonical history',async()=>{
 const first=receiptRecord(receipt('供应商'));first.counting_task=createCountingTask(admin,counter,start);
 const saved=receiptRecord({...first,boxes:20,counting_task:null},first);assert.deepEqual(saved.counting_task,first.counting_task);
 assert.equal(receiptRecord({...receipt('新单'),counting_task:first.counting_task}).counting_task,undefined);
 const state={receipts:[saved],files:[],deliveries:[],plates:[]};assert.equal(backupState(await readBackup(await createBackup(state))),backupState(state));
 await assert.rejects(createBackup({...state,receipts:[{...saved,counting_task:{...saved.counting_task,status:'completed'}}]}),/点货/);
});
test('Postgres migration enables counter accounts; publication, assignment-only records and attachment authorization are enforced',async()=>{
 const fixture=await netlifyEnvironment();try{
  const owner=await netlifyAdmin(fixture.env),a=await netlifyEmployee(fixture.env,owner,'counter_a','counter'),b=await netlifyEmployee(fixture.env,owner,'counter_b','counter'),receiver=await netlifyEmployee(fixture.env,owner,'receiver','receiving');
  const blob=new Blob(['counting original file'],{type:'application/pdf'}),meta={...fileMetadata({name:'counting.pdf',size:blob.size,type:blob.type},'general'),id:crypto.randomUUID()};
  const row=await receiver.repo.saveReceipt({...receipt('点货供应商'),files:[meta]},null,[{id:meta.id,blob}]);
  await owner.repo.saveReceipt(receipt('另一张订单'));
  assert.equal((await mutate(a,'publish-counting',{id:row.id,counter_account_id:a.user.id,receipt_revision:row.revision})).status,403);
  assert.equal((await mutate(owner,'publish-counting',{id:row.id,counter_account_id:receiver.user.id,receipt_revision:row.revision})).status,400);
  const before=Date.now(),published=await owner.repo.publishCountingTask(row.id,a.user.id,row.revision);
  assert.equal(published.counting_task.assignee_id,a.user.id);assert.equal(published.counting_task.status,'in_progress');assert.ok(Date.parse(published.counting_task.published_at)>=before);assert.equal(published.revision,row.revision+1);
  const state=await (await a.fetcher('/api/state')).json();assert.deepEqual(state.receipts.map(r=>r.id),[row.id]);assert.equal(state.files.length,1);assert.deepEqual(state.deliveries,[]);assert.deepEqual(state.plates,[]);
  assert.equal(await (await a.repo.read('files',meta.id)).blob.text(),await blob.text());assert.equal((await b.fetcher('/api/files/'+meta.id)).status,403);assert.equal((await (await b.fetcher('/api/state')).json()).receipts.length,0);
  for(const action of ['save-receipt','delete-receipt','save-delivery','assign-task','task-action','restore'])assert.equal((await mutate(a,action,{id:row.id})).status,403);
  assert.equal((await a.fetcher('/api/state?backup=1')).status,403);assert.equal((await a.call('users')).status,403);
  await assert.rejects(owner.repo.publishCountingTask(row.id,b.user.id,published.revision),/重复/);
  const edit=await receiver.repo.saveReceipt({...published,boxes:12,counting_task:null},published.revision);assert.deepEqual(edit.counting_task,published.counting_task);
  await assert.rejects(owner.repo.deleteReceipt(row.id,edit.revision),/正在点货/);
  assert.equal((await mutate(b,'complete-counting',{id:row.id,task_id:published.counting_task.id})).status,403);
  assert.equal((await mutate(owner,'complete-counting',{id:row.id,task_id:published.counting_task.id})).status,403);
  const change={id:a.user.id,name:a.user.name,role:'counter',active:false};assert.equal((await owner.call('update',change)).status,409);assert.equal((await owner.call('update',{...change,active:true,role:'receiving'})).status,409);
  const done=await a.repo.completeCountingTask(row.id,published.counting_task.id);assert.equal(done.receipt.counting_task.status,'completed');assert.equal(done.receipt.counting_task.published_at,published.counting_task.published_at);
  const again=await a.repo.completeCountingTask(row.id,published.counting_task.id);assert.equal(again.repeated,true);assert.deepEqual(again.receipt,done.receipt);
  const fresh=netlifyClient(fixture.env);assert.equal((await fresh.call('login',{username:a.user.username,password:netlifyTestPassword})).status,200);assert.deepEqual((await fresh.repo.read('receipts'))[0].counting_task,done.receipt.counting_task);
  const snapshot=await owner.repo.snapshot();assert.equal(backupState(await readBackup(await createBackup(snapshot))),backupState(snapshot));
  assert.equal((await owner.call('update',change)).status,200);assert.equal((await a.fetcher('/api/state')).status,401);
 }finally{await fixture.close();}
});
test('concurrent publication has one winner and preserves its employee and publication time',async()=>{
 const fixture=await netlifyEnvironment();try{
  const owner=await netlifyAdmin(fixture.env),a=await netlifyEmployee(fixture.env,owner,'counter_a','counter'),b=await netlifyEmployee(fixture.env,owner,'counter_b','counter'),row=await owner.repo.saveReceipt(receipt('并发单'));
  const responses=await Promise.all([a,b].map(person=>mutate(owner,'publish-counting',{id:row.id,counter_account_id:person.user.id,receipt_revision:row.revision})));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);const winner=await responses.find(r=>r.status===200).json();assert.deepEqual((await owner.repo.read('receipts'))[0],winner.result);
 }finally{await fixture.close();}
});
test('counting publication and completion reject revoked authority at commit; publication rejects a counter disabled during validation',async()=>{
 const fixture=await netlifyEnvironment();try{
  const owner=await netlifyAdmin(fixture.env),a=await netlifyEmployee(fixture.env,owner,'counter_a','counter'),row=await owner.repo.saveReceipt(receipt('权限单'));
  const original=fixture.env.DB.batch.bind(fixture.env.DB);let intercept=true;
  fixture.env.DB.batch=async statements=>{if(intercept&&statements[0]?.sql.startsWith('UPDATE nt_spaces SET')){intercept=false;await fixture.env.DB.prepare('UPDATE nt_staff_users SET active=0 WHERE id=?').bind(a.user.id).run();}return original(statements);};
  const denied=await mutate(owner,'publish-counting',{id:row.id,counter_account_id:a.user.id,receipt_revision:row.revision});assert.equal(denied.status,409);assert.equal((await owner.repo.read('receipts'))[0].counting_task,undefined);
  await fixture.env.DB.prepare('UPDATE nt_staff_users SET active=1 WHERE id=?').bind(a.user.id).run();const published=await owner.repo.publishCountingTask(row.id,a.user.id,row.revision);
  intercept=true;fixture.env.DB.batch=async statements=>{if(intercept&&statements[0]?.sql.startsWith('UPDATE nt_spaces SET')){intercept=false;await fixture.env.DB.prepare('UPDATE nt_staff_users SET auth_version=auth_version+1 WHERE id=?').bind(a.user.id).run();}return original(statements);};
  assert.equal((await mutate(a,'complete-counting',{id:row.id,task_id:published.counting_task.id})).status,409);assert.equal((await owner.repo.read('receipts'))[0].counting_task.status,'in_progress');
 }finally{await fixture.close();}
});
test('restoring active counting history requires a currently active counting employee',async()=>{
 const fixture=await netlifyEnvironment();try{
  const owner=await netlifyAdmin(fixture.env),a=await netlifyEmployee(fixture.env,owner,'counter_a','counter'),saved=receiptRecord(receipt('恢复单'));saved.counting_task=createCountingTask(owner.user,a.user);
  const before=await owner.repo.snapshot(),backup={receipts:[saved],files:[],deliveries:[],plates:[]};
  assert.equal((await owner.call('update',{id:a.user.id,name:a.user.name,role:'receiving',active:true})).status,200);
  await assert.rejects(owner.repo.restoreBackup(await prepareRestore(before,backup)),/有效点货员/);assert.equal((await owner.repo.read('receipts')).length,0);
 }finally{await fixture.close();}
});
