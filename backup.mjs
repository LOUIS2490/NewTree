import { must, textValue, receiptRecord, deliveryRecord, plateRecord, fileMetadata, chileDate } from './model.mjs';
import { validateDeliveryTask } from './delivery-task.mjs';
import { validateCountingTask } from './counting-task.mjs';

export const BACKUP_LIMIT = 512 * 1024 * 1024;
export const BACKUP_MANIFEST_LIMIT = 16 * 1024 * 1024;
export const BACKUP_STORES = ['receipts', 'files', 'deliveries', 'plates'];
const backupMagic = new TextEncoder().encode('NEWTREE-BACKUP/1\n');
const backupHeaderSize = backupMagic.length + 4 + 32;
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])]));
  return value;
}
function same(a, b) { return JSON.stringify(ordered(a)) === JSON.stringify(ordered(b)); }
function identity(value) { must(typeof value === 'string' && textValue(value, '记录编号', 100, true) === value && !/[<>"'`\u0000-\u001f]/.test(value), '备份中的记录编号无效。'); return value; }
function dateValue(value) { must(typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value, '备份中的日期无效。'); return value; }
function fileInfo(value) {
  return { id:value.id, kind:value.kind, original_name:value.original_name, mime_type:value.mime_type, size_bytes:value.size_bytes };
}
function fileRowInfo(value) { return { ...fileInfo(value), owner_id:value.owner_id }; }
function uniqueRows(rows, label) {
  must(Array.isArray(rows) && rows.length <= 100000, `备份中的${label}列表无效或过大。`);
  const map = new Map();
  for (const row of rows) { must(row && typeof row === 'object' && !Array.isArray(row), `备份中的${label}格式无效。`); identity(row.id); must(!map.has(row.id), `备份中的${label}编号重复。`); map.set(row.id, row); }
  return map;
}
// Validate records through the same business rules as ordinary saves; preserve
// their actual IDs, timestamps and revisions rather than creating replacements.
export function validateBackupSnapshot(input) { return validateSnapshot(input, true); }
// Server-side metadata validation. Actual bytes are verified separately against
// immutable, authenticated uploads; browser backups always require real Blobs.
export function validateSnapshotMetadata(input) { return validateSnapshot(input, false); }
function validateSnapshot(input, requireBlobs) {
  must(input && typeof input === 'object', '备份资料格式无效。');
  for (const name of BACKUP_STORES) uniqueRows(input[name], name);
  const receipts = input.receipts.map(row => {
    identity(row.id); dateValue(row.created_at); dateValue(row.updated_at);
    must(Number.isSafeInteger(row.revision) && row.revision >= 1, '备份中的收货记录版本无效。');
    const clean = { ...receiptRecord(row, { ...row, revision:row.revision-1 }), updated_at:row.updated_at };
    if(Object.hasOwn(row,'counting_task'))clean.counting_task=validateCountingTask(row.counting_task);
    for (const meta of clean.files) {
      identity(meta.id);
      const checked = { ...fileMetadata({ name:meta.original_name, size:meta.size_bytes, type:meta.mime_type }, meta.kind), id:meta.id };
      must(same(checked, meta), '备份中的附件类型或文件名无效。');
    }
    must(same(clean, row), '备份中的收货记录字段无效。'); return clean;
  });
  const plates = input.plates.map(row => {
    dateValue(row.created_at);
    const clean = { ...plateRecord(row.plate_number), id:row.id, created_at:row.created_at };
    must(same(clean, row), '备份中的车牌字段无效。'); return clean;
  });
  const plateIds = new Map(plates.map(row => [row.id, row]));
  must(new Set(plates.map(row => row.plate_key)).size === plates.length, '备份中的车牌号码重复。');
  const deliveries = input.deliveries.map(row => {
    dateValue(row.created_at);
    const clean = { ...deliveryRecord(row), id:row.id, created_at:row.created_at };
    if(Object.hasOwn(row,'task'))clean.task=validateDeliveryTask(row.task,clean);
    must(same(clean, row), '备份中的送货单字段无效。');
    must(plateIds.get(row.vehicle_plate_id)?.plate_number === row.vehicle_plate, '备份中的送货单关联车牌无效。'); return clean;
  });
  must(new Set(deliveries.map(row => row.number_key)).size === deliveries.length, '备份中的送货单编号重复。');
  const owners = new Map();
  for (const receipt of receipts) for (const meta of receipt.files) { must(!owners.has(meta.id), '备份中多个收货记录使用了同一附件编号。'); owners.set(meta.id, { ...meta, owner_id:receipt.id }); }
  const files = input.files.map(row => {
    const meta = fileRowInfo(row);
    must(same(owners.get(row.id), meta), '备份中的附件与收货记录不匹配。');
    if(requireBlobs) must(row.blob instanceof Blob && row.blob.size === row.size_bytes && row.blob.type === row.mime_type, '备份中的真实附件内容缺失或类型不一致。');
    return requireBlobs ? { ...meta, blob:row.blob } : meta;
  });
  must(owners.size === files.length, '备份中的收货附件不完整。');
  return { receipts, files, deliveries, plates };
}
async function backupHash(blob) {
  must(globalThis.crypto?.subtle, '当前打开方式不支持备份校验，请使用 Chrome／Edge 普通窗口或 HTTPS／本机地址。');
  return new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
}
function hashText(bytes) { return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join(''); }
export function backupState(snapshot) {
  return JSON.stringify(ordered(Object.fromEntries(BACKUP_STORES.map(name => [name, snapshot[name].map(row => name === 'files' ? fileRowInfo(row) : row).sort((a,b) => a.id.localeCompare(b.id))]))));
}
export function backupDownloadName(now = new Date()) {
  const time = new Intl.DateTimeFormat('en-GB', { timeZone:'America/Santiago', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false }).format(now).replaceAll(':','');
  return `NewTree-backup-${chileDate(now)}-${time}.ntbackup`;
}
export async function createBackup(snapshot, progress = () => {}) {
  const data = validateBackupSnapshot(snapshot);
  must(data.files.reduce((sum, file) => sum + file.size_bytes, 0) + backupHeaderSize <= BACKUP_LIMIT, '备份超过 512 MB，当前浏览器版本暂不支持。');
  const files = [];
  for (const [index, file] of data.files.entries()) {
    progress(`正在打包附件 ${index+1}／${data.files.length}…`);
    files.push({ ...fileRowInfo(file), sha256:hashText(await backupHash(file.blob)) });
  }
  const manifest = { format:'newtree-backup', version:1, database:'newtree-original-offline-v1', created_at:new Date().toISOString(), receipts:data.receipts, deliveries:data.deliveries, plates:data.plates, files };
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  must(manifestBytes.length <= BACKUP_MANIFEST_LIMIT, '备份的记录信息超过 16 MB，当前版本暂不支持。');
  const header = new Uint8Array(backupHeaderSize); header.set(backupMagic);
  new DataView(header.buffer).setUint32(backupMagic.length, manifestBytes.length);
  header.set(await backupHash(new Blob([manifestBytes])), backupMagic.length + 4);
  const blob = new Blob([header, manifestBytes, ...data.files.map(file => file.blob)], { type:'application/octet-stream' });
  must(blob.size <= BACKUP_LIMIT, '备份超过 512 MB，当前浏览器版本暂不支持。');
  return blob;
}
export async function readBackup(blob, progress = () => {}) {
  must(blob instanceof Blob && blob.size >= backupHeaderSize && blob.size <= BACKUP_LIMIT, '请选择有效的 NewTree 备份文件，最多 512 MB。');
  const header = new Uint8Array(await blob.slice(0, backupHeaderSize).arrayBuffer());
  must(backupMagic.every((byte, index) => header[index] === byte), '这不是受支持的 NewTree 备份文件。');
  const length = new DataView(header.buffer).getUint32(backupMagic.length);
  must(length > 0 && length <= BACKUP_MANIFEST_LIMIT && backupHeaderSize + length <= blob.size, '备份文件不完整或记录信息过大。');
  const manifestBlob = blob.slice(backupHeaderSize, backupHeaderSize + length);
  must(hashText(await backupHash(manifestBlob)) === hashText(header.slice(backupMagic.length + 4)), '备份记录校验失败，文件可能损坏，资料没有恢复。');
  let manifest; try { manifest = JSON.parse(await manifestBlob.text()); } catch { throw new Error('备份记录格式无效，资料没有恢复。'); }
  must(manifest?.format === 'newtree-backup' && manifest.version === 1 && manifest.database === 'newtree-original-offline-v1', '备份版本或资料库格式不受支持。');
  dateValue(manifest.created_at); uniqueRows(manifest.files, '附件');
  let offset = backupHeaderSize + length; const files = [];
  for (const [index, row] of manifest.files.entries()) {
    must(Number.isSafeInteger(row.size_bytes) && row.size_bytes > 0 && row.size_bytes <= 10*1024*1024 && offset + row.size_bytes <= blob.size, '备份中的附件不完整或大小无效。');
    must(typeof row.sha256 === 'string' && /^[0-9a-f]{64}$/.test(row.sha256), '备份中的附件校验信息无效。');
    const content = blob.slice(offset, offset + row.size_bytes, row.mime_type); offset += row.size_bytes;
    progress(`正在校验附件 ${index+1}／${manifest.files.length}…`);
    must(hashText(await backupHash(content)) === row.sha256, '备份附件校验失败，文件可能损坏，资料没有恢复。');
    files.push({ ...fileRowInfo(row), blob:content });
  }
  must(offset === blob.size, '备份包含不匹配的额外内容，资料没有恢复。');
  const data = validateBackupSnapshot({ receipts:manifest.receipts, files, deliveries:manifest.deliveries, plates:manifest.plates });
  return { ...data, backup_created_at:manifest.created_at };
}
export async function prepareRestore(current, source, progress = () => {}) {
  const before = validateBackupSnapshot(current), incoming = validateBackupSnapshot(source);
  const result = Object.fromEntries(BACKUP_STORES.map(name => [name, [...before[name]]]));
  const added = Object.fromEntries(BACKUP_STORES.map(name => [name, 0])), skipped = { ...added };
  const maps = Object.fromEntries(BACKUP_STORES.map(name => [name, new Map(result[name].map(row => [row.id,row]))]));
  const plateNumbers = new Map(before.plates.map(row => [row.plate_key,row])), plateRemap = new Map();
  function add(name, row) { result[name].push(row); maps[name].set(row.id,row); added[name]++; }
  for (const row of incoming.plates) {
    const byId = maps.plates.get(row.id), byNumber = plateNumbers.get(row.plate_key);
    if (byId) { must(same(byId,row), '备份中的车牌记录与当前资料冲突，未恢复任何资料。'); plateRemap.set(row.id,row.id); skipped.plates++; }
    else if (byNumber) { plateRemap.set(row.id,byNumber.id); skipped.plates++; }
    else { add('plates',row); plateNumbers.set(row.plate_key,row); plateRemap.set(row.id,row.id); }
  }
  for (const row of incoming.receipts) {
    const existing = maps.receipts.get(row.id);
    if (existing) { must(same(existing,row), '备份中的收货记录与当前版本冲突，未恢复任何资料。请在空浏览器资料库中恢复这份备份。'); skipped.receipts++; }
    else add('receipts',row);
  }
  for (const [index,row] of incoming.files.entries()) {
    const existing = maps.files.get(row.id);
    if (existing) {
      must(same(fileRowInfo(existing),fileRowInfo(row)), '备份中的附件编号与当前资料冲突，未恢复任何资料。');
      progress(`正在核对已有附件 ${index+1}／${incoming.files.length}…`);
      must(hashText(await backupHash(existing.blob)) === hashText(await backupHash(row.blob)), '备份中的附件内容与当前资料冲突，未恢复任何资料。'); skipped.files++;
    } else add('files',row);
  }
  const deliveryNumbers = new Set(before.deliveries.map(row => row.number_key));
  for (const sourceRow of incoming.deliveries) {
    const row = { ...sourceRow, vehicle_plate_id:plateRemap.get(sourceRow.vehicle_plate_id) }, existing = maps.deliveries.get(row.id);
    if (existing) { must(same(existing,row), '备份中的送货单与当前资料冲突，未恢复任何资料。'); skipped.deliveries++; }
    else { must(!deliveryNumbers.has(row.number_key), '备份中的送货单编号已被其他记录使用，未恢复任何资料。'); add('deliveries',row); deliveryNumbers.add(row.number_key); }
  }
  validateBackupSnapshot(result);
  return { expected:backupState(before), result, added, skipped, ...(Number.isSafeInteger(current.cloud_revision)?{cloud_revision:current.cloud_revision}:{}) };
}
