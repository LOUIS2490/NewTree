import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackup, readBackup, prepareRestore, backupState, validateBackupSnapshot, backupDownloadName, BACKUP_LIMIT } from '../backup.mjs';
import { receiptRecord, plateRecord } from '../model.mjs';
import { LocalRepository } from '../storage.mjs';
import { MemoryIDB } from './memory-idb.mjs';
import { backupFixture, emptyBackupData } from './backup-fixture.mjs';

async function byteEqual(a,b){assert.deepEqual(new Uint8Array(await a.arrayBuffer()),new Uint8Array(await b.arrayBuffer()));}
async function changeManifest(blob,change){
  const bytes=new Uint8Array(await blob.arrayBuffer()),start=new TextEncoder().encode('NEWTREE-BACKUP/1\n').length,headerSize=start+4+32;
  const length=new DataView(bytes.buffer).getUint32(start),manifest=JSON.parse(new TextDecoder().decode(bytes.slice(headerSize,headerSize+length)));change(manifest);
  const json=new TextEncoder().encode(JSON.stringify(manifest)),header=bytes.slice(0,headerSize);new DataView(header.buffer).setUint32(start,json.length);
  header.set(new Uint8Array(await crypto.subtle.digest('SHA-256',json)),start+4);
  return new Blob([header,json,bytes.slice(headerSize+length)]);
}
async function seed(repository,data){for(const name of Object.keys(data))await repository.mutate([name],(tx,done)=>{tx.objectStore(name).getAll();for(const row of data[name])tx.objectStore(name).add(row);done(true);});}

test('backup round trip preserves four real file payloads, record revisions, dates, IDs and delivery ordering',async()=>{
  const original=backupFixture(),progress=[];
  const blob=await createBackup(original,message=>progress.push(message)),copy=await readBackup(blob,message=>progress.push(message));
  assert.equal(backupState(copy),backupState(original));assert.equal(copy.receipts[0].revision,4);assert.deepEqual(copy.deliveries[0].stores,[5,3]);
  for(let i=0;i<original.files.length;i++)await byteEqual(original.files[i].blob,copy.files[i].blob);
  assert.equal(progress.length,8);assert.ok(copy.backup_created_at);
  assert.equal(backupDownloadName(new Date('2026-12-02T01:02:03Z')),'NewTree-backup-2026-12-01-220203.ntbackup');
});
test('an empty database can be backed up and restored without inventing business data',async()=>{
  const source=await readBackup(await createBackup(emptyBackupData())),plan=await prepareRestore(emptyBackupData(),source),repo=new LocalRepository(new MemoryIDB());
  assert.deepEqual(await repo.restoreBackup(plan),{receipts:0,files:0,deliveries:0,plates:0});assert.equal(backupState(await repo.snapshot()),backupState(emptyBackupData()));
});
test('backup rejects non-backup files, unsupported versions, truncated bodies and excess trailing bytes',async()=>{
  const blob=await createBackup(backupFixture());
  await assert.rejects(readBackup(new Blob(['not an archive'])),/有效/);
  await assert.rejects(readBackup(new Blob([new Uint8Array(100)])),/不受支持|不是受支持/);
  await assert.rejects(readBackup(blob.slice(0,blob.size-1)),/不完整/);
  await assert.rejects(readBackup(new Blob([blob,'extra'])),/额外内容/);
  await assert.rejects(readBackup(await changeManifest(blob,m=>{m.version=99;})),/版本/);
  const fake=new Blob([]);Object.defineProperty(fake,'size',{value:BACKUP_LIMIT+1});await assert.rejects(readBackup(fake),/512 MB/);
});
test('metadata and file corruption are detected before any restoration',async()=>{
  const blob=await createBackup(backupFixture()),bytes=new Uint8Array(await blob.arrayBuffer()),start=new TextEncoder().encode('NEWTREE-BACKUP/1\n').length+4+32;
  const metadata=bytes.slice();metadata[start+3]^=1;await assert.rejects(readBackup(new Blob([metadata])),/记录校验失败/);
  bytes[bytes.length-1]^=1;await assert.rejects(readBackup(new Blob([bytes])),/附件校验失败/);
});
test('even a checksummed archive must obey business fields, identifiers, file types and ownership',async()=>{
  const blob=await createBackup(backupFixture());
  for(const [change,pattern] of [
    [m=>{m.receipts[0].boxes=-1;},/到货箱数/],
    [m=>{m.receipts[0].revision=0;},/版本/],
    [m=>{m.receipts[0].created_at='invalid';},/日期/],
    [m=>{m.receipts.push(m.receipts[0]);},/编号重复/],
    [m=>{m.receipts[0].files[0].original_name='danger.html';},/图片支持/],
    [m=>{m.files[0].owner_id='another-receipt';},/不匹配/],
    [m=>{m.deliveries[0].vehicle_plate_id='missing';},/关联车牌/],
    [m=>{m.deliveries[0].number_key='WRONG';},/送货单字段/]
  ])await assert.rejects(readBackup(await changeManifest(blob,change)),pattern);
});
test('export refuses incomplete attachments and broken delivery references',async()=>{
  const source=backupFixture(),missing=structuredClone(source);missing.files.pop();await assert.rejects(createBackup(missing),/不完整/);
  const damaged=structuredClone(source);damaged.files[0].blob=new Blob(['wrong'],{type:'image/png'});await assert.rejects(createBackup(damaged),/内容缺失/);
  const foreign=structuredClone(source);foreign.deliveries[0].vehicle_plate='ABCD12';assert.throws(()=>validateBackupSnapshot(foreign),/关联车牌/);
});
test('restoring merges independent records and reuses the same plate without breaking delivery references',async()=>{
  const source=backupFixture(),current=emptyBackupData();current.plates=[plateRecord('TEST12')];
  current.receipts=[receiptRecord({supplier_name:'原有记录',store_number:5,boxes:1,pallets:0})];
  const before=backupState(current),plan=await prepareRestore(current,source),db=new MemoryIDB(),repo=new LocalRepository(db);await seed(repo,current);
  assert.deepEqual(plan.added,{receipts:1,files:4,deliveries:1,plates:0});assert.equal(plan.skipped.plates,1);
  assert.equal(plan.result.deliveries[0].vehicle_plate_id,current.plates[0].id);
  await repo.restoreBackup(plan);const saved=await repo.snapshot();assert.equal(saved.receipts.length,2);assert.equal(saved.plates.length,1);
  assert.equal(backupState(current),before);assert.deepEqual(saved.receipts.find(row=>row.id===current.receipts[0].id),current.receipts[0]);
  for(const file of saved.files)await byteEqual(file.blob,source.files.find(row=>row.id===file.id).blob);
  const again=await prepareRestore(saved,source);assert.equal(Object.values(again.added).reduce((a,b)=>a+b,0),0);await repo.restoreBackup(again);
  assert.equal(backupState(await repo.snapshot()),backupState(saved));
});
test('changed records, duplicate delivery numbers and conflicting attachment bytes block a whole import',async()=>{
  const source=backupFixture(),changed=structuredClone(source);changed.receipts[0].boxes++;
  await assert.rejects(prepareRestore(changed,source),/当前版本冲突/);
  const sameNumber=structuredClone(source);sameNumber.deliveries[0].id=crypto.randomUUID();await assert.rejects(prepareRestore(sameNumber,source),/编号已被/);
  const file=source.files[0],corrupt=structuredClone(source);corrupt.files[0].blob=new Blob([new Uint8Array(file.size_bytes)],{type:file.mime_type});
  await assert.rejects(prepareRestore(corrupt,source),/附件内容.*冲突/);
});
test('a concurrent save after the preview rejects restoration without changing saved records',async()=>{
  const repo=new LocalRepository(new MemoryIDB()),source=backupFixture(),plan=await prepareRestore(await repo.snapshot(),source);
  await repo.saveReceipt({supplier_name:'另一页面新记录',store_number:3,boxes:1,pallets:0});const before=backupState(await repo.snapshot());
  await assert.rejects(repo.restoreBackup(plan),/本机资料已变化/);assert.equal(backupState(await repo.snapshot()),before);
});
test('a real transaction failure during file restore rolls back all tables and preserves original rows',async()=>{
  const db=new MemoryIDB(),repo=new LocalRepository(db);await repo.saveReceipt({supplier_name:'保留资料',store_number:3,boxes:2,pallets:0});
  const before=backupState(await repo.snapshot()),plan=await prepareRestore(await repo.snapshot(),backupFixture());db.failFileWrite=true;
  await assert.rejects(repo.restoreBackup(plan),/空间不足/);assert.equal(backupState(await repo.snapshot()),before);
  db.failFileWrite=false;await repo.restoreBackup(plan);assert.equal((await repo.snapshot()).files.length,4);
});
test('restoration refuses plans that remove or replace existing data even if their expected state matches',async()=>{
  const repo=new LocalRepository(new MemoryIDB());await repo.saveReceipt({supplier_name:'不能覆盖',store_number:3,boxes:2,pallets:0});
  const current=await repo.snapshot(),expected=backupState(current),changed=structuredClone(current);changed.receipts[0].boxes=5;
  await assert.rejects(repo.restoreBackup({expected,result:changed}),/不能覆盖或删除/);
  await assert.rejects(repo.restoreBackup({expected,result:emptyBackupData()}),/不能覆盖或删除/);
  assert.equal(backupState(await repo.snapshot()),expected);
});
