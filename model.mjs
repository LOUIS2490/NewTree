export const STORES = [[3,'LC'],[4,'CH'],[5,'PO'],[6,'CHL'],[7,'LD'],[8,'LP'],[9,'BB'],[11,'VT'],[12,'MQ'],[13,'PS'],[14,'PN'],[15,'PA']].map(([store_number, abbreviation]) => ({ store_number, abbreviation }));
export const FILE_LIMIT = 10 * 1024 * 1024;
export const FILE_KINDS = ['photo', 'general', 'guia', 'factura'];
export const DOCUMENT_TYPES = { pdf:'application/pdf', doc:'application/msword', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls:'application/vnd.ms-excel', xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv:'text/csv' };
export const IMAGE_TYPES = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp' };
export class ValidationError extends Error {}
export function must(condition, message) { if (!condition) throw new ValidationError(message); }
export function textValue(value, label, max = 500, required = false) {
  must(typeof value === 'string', `${label}格式无效。`);
  const result = value.trim();
  must((!required || result.length > 0) && result.length <= max, `请填写${label}，最多 ${max} 个字符。`);
  return result;
}
export function newId() { return crypto.randomUUID(); }
export function storeLabel(number) { const store = STORES.find(s => s.store_number === Number(number)); return store ? `${store.store_number}-${store.abbreviation}` : String(number); }
export function knownStore(number) { return STORES.some(s => s.store_number === Number(number)); }
export function wholeNumber(value, label, minimum = 0, maximum = 2147483647) {
  must(value !== '' && value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === ''), `请填写${label}。`);
  const number = Number(value);
  must(Number.isSafeInteger(number) && number >= minimum && number <= maximum, `${label}须为 ${minimum}–${maximum} 的整数。`);
  return number;
}
export function clpAmount(value, label) { return value === '' || value === null || value === undefined ? null : wholeNumber(value, label, 0, Number.MAX_SAFE_INTEGER); }
export function money(value) { return value === null || value === undefined ? '—' : `CLP ${new Intl.NumberFormat('es-CL', { maximumFractionDigits:0 }).format(value)}`; }
export function chileDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone:'America/Santiago', year:'numeric', month:'2-digit', day:'2-digit' }).formatToParts(value);
  const part = key => parts.find(p => p.type === key).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function suggestedDeliveryNumber(stores) { return stores.length ? `${chileDate()}_${stores.map(storeLabel).join('_')}` : ''; }
export function fileMetadata(file, kind) {
  must(FILE_KINDS.includes(kind), '附件类别无效。');
  const name = textValue(file.name, '文件名', 255, true);
  must(Number.isSafeInteger(file.size) && file.size > 0 && file.size <= FILE_LIMIT, '每个附件须大于 0，且不超过 10 MB。');
  const extension = name.split('.').pop().toLowerCase();
  const allowed = kind === 'photo' ? IMAGE_TYPES : kind === 'general' ? DOCUMENT_TYPES : { ...IMAGE_TYPES, pdf:DOCUMENT_TYPES.pdf };
  must(Object.hasOwn(allowed, extension), kind === 'general' ? '文档支持 PDF、Word、Excel、CSV。' : '图片支持 JPG、PNG、WEBP；Guía 和 Factura 也支持 PDF。');
  const mime = allowed[extension];
  if (kind === 'photo' || Object.hasOwn(IMAGE_TYPES, extension)) must(file.type === mime, '图片内容类型与扩展名不一致。');
  return { id:newId(), kind, original_name:name, mime_type:mime, size_bytes:file.size };
}
export function prepareFileBatch(selected,kind,existing=[]) {
  const signature=file=>`${file.name}\u0000${file.size}\u0000${file.lastModified??''}`;
  const seen=new Set(existing.filter(entry=>entry.meta.kind===kind&&entry.blob).map(entry=>signature(entry.blob)));
  const unique=[];let duplicateCount=0;
  for(const file of selected){const key=signature(file);if(seen.has(key)){duplicateCount++;continue;}seen.add(key);unique.push(file);}
  must(existing.filter(entry=>entry.meta.kind===kind).length+unique.length<=6,'这一类附件最多保存 6 份，请减少选择的文件。');
  return {added:unique.map(file=>({meta:fileMetadata(file,kind),blob:file})),duplicateCount};
}
export function validateAttachments(files) {
  must(Array.isArray(files) && files.length <= 24, '附件数量无效。');
  const ids = new Set();
  for (const file of files) {
    must(file && typeof file.id === 'string' && file.id && !ids.has(file.id), '附件编号无效或重复。'); ids.add(file.id);
    must(FILE_KINDS.includes(file.kind) && typeof file.original_name === 'string' && file.original_name.length <= 255 && typeof file.mime_type === 'string', '附件信息无效。');
    must(Number.isSafeInteger(file.size_bytes) && file.size_bytes > 0 && file.size_bytes <= FILE_LIMIT, '附件大小无效。');
  }
  for (const kind of FILE_KINDS) must(files.filter(f => f.kind === kind).length <= 6, '每类附件最多保存 6 份。');
  return files;
}
export function receiptRecord(input, existing = null) {
  const store = wholeNumber(input.store_number, '门店', 1); must(knownStore(store), '请选择有效门店。');
  const record = { id:existing?.id || newId(), supplier_name:textValue(input.supplier_name,'供应商名称',200,true), store_number:store,
    boxes:wholeNumber(input.boxes,'到货箱数'), pallets:wholeNumber(input.pallets,'到货板数'),
    guia_amount:clpAmount(input.guia_amount,'Guía 金额'), factura_amount:clpAmount(input.factura_amount,'Factura 金额'),
    notes:textValue(input.notes ?? '','备注',4000), files:validateAttachments(input.files ?? existing?.files ?? []),
    created_at:existing?.created_at || new Date().toISOString(), updated_at:new Date().toISOString(), revision:(existing?.revision ?? 0)+1 };
  if(existing&&Object.hasOwn(existing,'created_by')){record.created_by=textValue(existing.created_by,'建立员工编号',100,true);record.created_by_name=textValue(existing.created_by_name,'建立员工姓名',80,true);}
  if(existing&&Object.hasOwn(existing,'counting_task'))record.counting_task=structuredClone(existing.counting_task);
  return record;
}
export function barcodeItem(input, stores, existingItems = []) {
  const barcode = textValue(input.barcode,'批次货物条码',100,true), store = wholeNumber(input.store_number,'对应门店',1);
  must(stores.includes(store) && knownStore(store), '请选择本车送往的对应门店。');
  must(!existingItems.some(i => i.barcode.toUpperCase() === barcode.toUpperCase()), '同一个批次条码只能填写一次，请直接填写这批货的总箱数。');
  return { barcode, store_number:store, quantity:wholeNumber(input.quantity,'箱数',1) };
}
export function deliveryRecord(input) {
  must(typeof input.delivery_number === 'string' && input.delivery_number.trim().length >= 2, '送货单 ID 至少 2 个字符。');
  must(Array.isArray(input.stores) && input.stores.length > 0 && input.stores.every(knownStore), '至少选择一个有效的送货门店。');
  const stores = [...new Set(input.stores.map(Number))];
  must(Array.isArray(input.items) && input.items.length > 0 && input.items.length <= 500, '请添加 1–500 个批次条码。');
  const items = []; for (const item of input.items) items.push(barcodeItem(item, stores, items));
  return { id:newId(), delivery_number:textValue(input.delivery_number,'送货单 ID',100,true), number_key:textValue(input.delivery_number,'送货单 ID',100,true).toUpperCase(),
    driver_name:textValue(input.driver_name,'送货员姓名',80,true), vehicle_plate_id:textValue(input.vehicle_plate_id,'车牌',100,true), vehicle_plate:textValue(input.vehicle_plate,'车牌',12,true),
    stores, items, notes:textValue(input.notes ?? '','备注',500), created_at:new Date().toISOString() };
}
export function plateRecord(value) { const plate = textValue(value,'车牌号码',12,true).toUpperCase(); must(plate.length >= 4,'车牌号码至少 4 个字符。'); return { id:newId(), plate_number:plate, plate_key:plate, created_at:new Date().toISOString() }; }
function addExactAmount(total,value) {
  const next=BigInt(total)+BigInt(value??0);
  return next<=BigInt(Number.MAX_SAFE_INTEGER)?Number(next):next;
}
export function receiptTotals(records) { return records.reduce((t,r) => ({ count:t.count+1, boxes:t.boxes+r.boxes, pallets:t.pallets+r.pallets, guia:addExactAmount(t.guia,r.guia_amount), factura:addExactAmount(t.factura,r.factura_amount) }), { count:0, boxes:0, pallets:0, guia:0, factura:0 }); }
