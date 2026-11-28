import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileMetadata, prepareFileBatch, receiptRecord, barcodeItem, deliveryRecord, plateRecord, receiptTotals, suggestedDeliveryNumber, chileDate, storeLabel, money } from '../model.mjs';
import { LocalRepository, openLocalDatabase } from '../storage.mjs';
import { MemoryIDB } from './memory-idb.mjs';

const receiptInput=()=>({supplier_name:'原版供应商',store_number:3,boxes:40,pallets:2,guia_amount:'120000',factura_amount:'',notes:'到货资料',files:[]});
const setup=()=>{const db=new MemoryIDB();return {db,repo:new LocalRepository(db)};};
function file(kind='photo',name='到货.png',content='original photo content') {const blob=new Blob([content],{type:kind==='photo'?'image/png':'application/pdf'});const meta=fileMetadata({name,size:blob.size,type:blob.type},kind);return {meta,blob};}

test('receipt fields follow the supplied panel, including zero counts and blank amounts',()=>{
  const r=receiptRecord({...receiptInput(),boxes:0,pallets:0});
  assert.equal(r.boxes,0);assert.equal(r.pallets,0);assert.equal(r.factura_amount,null);assert.equal(r.guia_amount,120000);
  assert.equal(r.supplier_name,'原版供应商');assert.equal(storeLabel(9),'9-BB');assert.equal(money(null),'—');
  assert.equal('purchase_order_id' in r,false);assert.equal('customer' in r,false);assert.equal('order_status' in r,false);
});
test('invalid store, fractional or negative counts, and fractional CLP are rejected',()=>{
  for(const changed of [{store_number:10},{boxes:-1},{boxes:1.5},{pallets:''},{boxes:' '},{guia_amount:'1.5'},{factura_amount:-1}])assert.throws(()=>receiptRecord({...receiptInput(),...changed}));
});
test('editing preserves ID and creation timestamp while advancing the revision',()=>{
  const a=receiptRecord(receiptInput()),b=receiptRecord({...a,notes:'更正'},a);
  assert.equal(a.id,b.id);assert.equal(a.created_at,b.created_at);assert.equal(b.revision,2);assert.equal(b.notes,'更正');
});
test('photos, general documents and financial attachments use original file rules',()=>{
  assert.equal(file('photo').meta.mime_type,'image/png');assert.equal(file('general','发票.pdf').meta.kind,'general');
  assert.equal(file('guia','guia.pdf').meta.kind,'guia');assert.equal(file('factura','factura.pdf').meta.kind,'factura');
  for(const name of ['采购.doc','采购.docx','采购.xls','采购.xlsx','采购.csv'])assert.ok(fileMetadata({name,size:4,type:''},'general'));
  assert.throws(()=>fileMetadata({name:'run.html',size:3,type:'text/html'},'general'));
  assert.throws(()=>fileMetadata({name:'a.png',size:3,type:'text/html'},'photo'));
  assert.throws(()=>fileMetadata({name:'a.png',size:0,type:'image/png'},'photo'));
  assert.throws(()=>fileMetadata({name:'a.png',size:10485761,type:'image/png'},'photo'));
});
test('each attachment category is independently limited to six files',()=>{
  const photos=Array.from({length:6},()=>file().meta),general=Array.from({length:6},()=>file('general','doc.pdf').meta);
  assert.equal(receiptRecord({...receiptInput(),files:[...photos,...general]}).files.length,12);
  assert.throws(()=>receiptRecord({...receiptInput(),files:[...photos,file().meta]}),/最多/);
});
test('selecting an already queued file again does not consume another attachment slot',()=>{
  const a=new File(['image'],'a.png',{type:'image/png',lastModified:100});
  const first=prepareFileBatch([a,a],'photo');assert.equal(first.added.length,1);assert.equal(first.duplicateCount,1);
  const again=prepareFileBatch([a],'photo',first.added);assert.equal(again.added.length,0);assert.equal(again.duplicateCount,1);
  const six=Array.from({length:6},(_,i)=>({meta:{...first.added[0].meta,id:`id-${i}`,original_name:`${i}.png`},blob:new File(['image'],`${i}.png`,{type:'image/png',lastModified:100})}));
  assert.equal(prepareFileBatch([six[0].blob],'photo',six).added.length,0);
  assert.throws(()=>prepareFileBatch([a],'photo',six),/最多保存/);
});
test('files with the same name but different modification times remain separate selections',()=>{
  const a=new File(['data'],'a.pdf',{type:'application/pdf',lastModified:100}),b=new File(['data'],'a.pdf',{type:'application/pdf',lastModified:200});
  assert.equal(prepareFileBatch([a,b],'general').added.length,2);
});
test('an invalid file batch does not change the existing staged attachments',()=>{
  const existing=prepareFileBatch([new File(['image'],'a.png',{type:'image/png'})],'photo').added;
  const invalid=new File(['html'],'invalid.html',{type:'text/html'});
  assert.throws(()=>prepareFileBatch([new File(['image'],'b.png',{type:'image/png'}),invalid],'photo',existing));
  assert.equal(existing.length,1);assert.equal(existing[0].meta.original_name,'a.png');
});
test('delivery is independent, supports multiple destinations and keeps their supplied order',()=>{
  const d=deliveryRecord({delivery_number:'2026-01-01_5-PO_3-LC',driver_name:'送货员',vehicle_plate_id:'plate',vehicle_plate:'ABCD12',stores:[5,3],items:[{barcode:'B001',store_number:5,quantity:12},{barcode:'B002',store_number:3,quantity:4}],notes:'这一趟送往指定门店'});
  assert.deepEqual(d.stores,[5,3]);assert.equal(d.items.length,2);assert.equal('status' in d,false);assert.equal('orderId' in d,false);assert.equal('accepted_at' in d,false);
});
test('batch barcodes cannot be repeated or sent outside the selected destinations',()=>{
  assert.throws(()=>barcodeItem({barcode:'AbC',store_number:3,quantity:1},[3],[{barcode:'abc'}]),/只能填写一次/);
  assert.throws(()=>barcodeItem({barcode:'x',store_number:5,quantity:1},[3]),/对应门店/);
  assert.throws(()=>barcodeItem({barcode:'x',store_number:3,quantity:0},[3]),/整数/);
});
test('Chile date is used for delivery number suggestions',()=>{
  assert.equal(chileDate(new Date('2026-01-01T01:00:00Z')),'2025-12-31');
  assert.ok(suggestedDeliveryNumber([3,5]).endsWith('_3-LC_5-PO'));assert.equal(suggestedDeliveryNumber([]),'');
});
test('plate input is normalized and receipt statistics preserve original units',()=>{
  assert.equal(plateRecord(' abcd12 ').plate_number,'ABCD12');assert.throws(()=>plateRecord('A'));
  assert.deepEqual(receiptTotals([receiptRecord(receiptInput())]),{count:1,boxes:40,pallets:2,guia:120000,factura:0});
});
test('CLP totals remain exact when the sum exceeds safe Number precision',()=>{
  const first=receiptRecord({...receiptInput(),guia_amount:Number.MAX_SAFE_INTEGER,factura_amount:Number.MAX_SAFE_INTEGER});
  const second=receiptRecord({...receiptInput(),guia_amount:2,factura_amount:4});
  const totals=receiptTotals([first,second]);
  assert.equal(totals.guia,9007199254740993n);assert.equal(totals.factura,9007199254740995n);
  assert.equal(money(totals.guia),'CLP 9.007.199.254.740.993');
  assert.equal(typeof receiptTotals([second]).guia,'number');
});
test('unsupported browser storage rejects explicitly instead of pretending to save',async()=>{
  await assert.rejects(()=>openLocalDatabase(null),/不支持/);
});
test('synchronous browser storage denial reports an actionable message',async()=>{
  await assert.rejects(()=>openLocalDatabase({open(){throw new DOMException('Blocked','SecurityError');}}),/不允许保存本机资料/);
});
test('closed database connections report a Chinese error and preserve existing records',async()=>{
  const {repo,db}=setup();const saved=await repo.saveReceipt(receiptInput()),originalTransaction=db.transaction;
  db.transaction=()=>{throw new DOMException('Connection closed','InvalidStateError');};
  await assert.rejects(()=>repo.read('receipts'),/连接已关闭/);
  await assert.rejects(()=>repo.saveReceipt(receiptInput()),/已保存资料不受影响/);
  assert.equal(db.tables.receipts.size,1);assert.equal(db.tables.receipts.get(saved.id).supplier_name,saved.supplier_name);
  db.transaction=originalTransaction;assert.equal((await repo.read('receipts')).length,1);
});
test('receipt and actual Blob are readable through a fresh repository instance',async()=>{
  const {repo,db}=setup(),f=file(),r=await repo.saveReceipt({...receiptInput(),files:[f.meta]},null,[{id:f.meta.id,blob:f.blob}]);
  const next=new LocalRepository(db),saved=await next.read('receipts',r.id),stored=await next.read('files',f.meta.id);
  assert.equal(saved.files[0].original_name,'到货.png');assert.equal(await stored.blob.text(),'original photo content');assert.equal(stored.owner_id,r.id);
});
test('adding financial attachments preserves the original photos and record ID',async()=>{
  const {repo}=setup(),photo=file(),financial=file('guia','guia.pdf','pdf bytes');
  const r=await repo.saveReceipt({...receiptInput(),files:[photo.meta]},null,[{id:photo.meta.id,blob:photo.blob}]);
  const updated=await repo.saveReceipt({...r,files:[...r.files,financial.meta]},r.revision,[{id:financial.meta.id,blob:financial.blob}]);
  assert.equal(updated.id,r.id);assert.equal(updated.files.length,2);assert.equal((await repo.read('files')).length,2);
  assert.equal(await (await repo.read('files',financial.meta.id)).blob.text(),'pdf bytes');
});
test('failed Blob write rolls back the entire receipt and all attachments',async()=>{
  const {repo,db}=setup(),f=file();db.failFileWrite=true;
  await assert.rejects(()=>repo.saveReceipt({...receiptInput(),files:[f.meta]},null,[{id:f.meta.id,blob:f.blob}]),/空间不足/);
  assert.equal((await repo.read('receipts')).length,0);assert.equal((await repo.read('files')).length,0);
});
test('failed edit keeps both existing receipt and existing attachments intact',async()=>{
  const {repo,db}=setup(),f=file(),r=await repo.saveReceipt({...receiptInput(),files:[f.meta]},null,[{id:f.meta.id,blob:f.blob}]);
  const other=file('general','other.pdf');db.failFileWrite=true;
  await assert.rejects(()=>repo.saveReceipt({...r,notes:'should not persist',files:[other.meta]},r.revision,[{id:other.meta.id,blob:other.blob}]),/空间不足/);
  assert.equal((await repo.read('receipts',r.id)).notes,r.notes);assert.ok(await repo.read('files',f.meta.id));assert.equal(await repo.read('files',other.meta.id),undefined);
});
test('missing file contents and stale edits are rejected without corrupting data',async()=>{
  const {repo}=setup(),f=file();await assert.rejects(()=>repo.saveReceipt({...receiptInput(),files:[f.meta]}),/附件内容缺失/);
  const r=await repo.saveReceipt(receiptInput());await repo.saveReceipt({...r,notes:'first edit'},r.revision);
  await assert.rejects(()=>repo.saveReceipt({...r,notes:'stale edit'},r.revision),/其他页面/);
  assert.equal((await repo.read('receipts',r.id)).notes,'first edit');
});
test('deleting a receipt removes its owned files atomically and checks revision',async()=>{
  const {repo}=setup(),f=file(),r=await repo.saveReceipt({...receiptInput(),files:[f.meta]},null,[{id:f.meta.id,blob:f.blob}]);
  await assert.rejects(()=>repo.deleteReceipt(r.id,99),/记录已变化/);assert.ok(await repo.read('files',f.meta.id));
  await repo.deleteReceipt(r.id,r.revision);assert.equal((await repo.read('receipts')).length,0);assert.equal((await repo.read('files')).length,0);
});
test('removing attachments on an edit deletes only the removed file',async()=>{
  const {repo}=setup(),a=file(),b=file('general','a.pdf'),r=await repo.saveReceipt({...receiptInput(),files:[a.meta,b.meta]},null,[{id:a.meta.id,blob:a.blob},{id:b.meta.id,blob:b.blob}]);
  await repo.saveReceipt({...r,files:[b.meta]},r.revision);assert.equal(await repo.read('files',a.meta.id),undefined);assert.ok(await repo.read('files',b.meta.id));
});
test('delivery IDs and plates are unique, and no task publishing is required',async()=>{
  const {repo}=setup(),p=await repo.savePlate('ABCD12');await assert.rejects(()=>repo.savePlate('abcd12'),/编号已存在/);
  const input={delivery_number:'route-01',driver_name:'送货员',vehicle_plate_id:p.id,vehicle_plate:p.plate_number,stores:[3],items:[{barcode:'LOT-01',store_number:3,quantity:6}],notes:''};
  const d=await repo.saveDelivery(input);await assert.rejects(()=>repo.saveDelivery({...input,delivery_number:'ROUTE-01'}),/编号已存在/);
  assert.equal((await repo.read('deliveries')).length,1);await repo.deleteDelivery(d.id);assert.equal((await repo.read('deliveries')).length,0);
});
