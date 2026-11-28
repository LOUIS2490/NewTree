import { fileMetadata, must } from '../model.mjs';
import { openLocalDatabase } from '../storage.mjs';

export const CHECK_DATABASE_PREFIX = 'newtree-acceptance-v1-';
const checkSupplier = 'NEWTREE 离线验收（测试资料）';
const checkCsv = 'barcode,store,boxes\nCHECK-A,3,8\nCHECK-B,5,6\n';
const checkPng = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQzA78DwADKwHN5t/W6gAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
function checkPdf() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>', '<< /Length 0 >>\nstream\n\nendstream'];
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((value, index) => { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${value}\nendobj\n`; });
  const xref = pdf.length;
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}
export function acceptanceDatabaseName(runId) {
  must(typeof runId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(runId), '验收编号无效，请重新开始检查。');
  return CHECK_DATABASE_PREFIX + runId.toLowerCase();
}
function checkAttachment(kind, name, contents, type) {
  const blob = new Blob([contents], { type });
  return { meta: fileMetadata({ name, size: blob.size, type }, kind), blob };
}
function checkInput(runId) {
  return { supplier_name: checkSupplier, store_number: 3, boxes: 12, pallets: 1, guia_amount: 120000, factura_amount: 150000, notes: runId, files: [] };
}
async function checkBytes(blob, expected, label) {
  must(blob instanceof Blob, `${label}没有恢复为真实文件。`);
  const actual = new Uint8Array(await blob.arrayBuffer()), wanted = new Uint8Array(await expected.arrayBuffer());
  must(actual.length === wanted.length && actual.every((value, index) => value === wanted[index]), `${label}文件内容不一致。`);
}
async function expectCheckFailure(action, message) {
  let failed = false;
  try { await action(); } catch (error) { failed = true; if (message) must(message.test(error.message), `错误提示不符合预期：${error.message}`); }
  must(failed, '本应拒绝的操作被保存了。');
}
async function checkStep(report, title, action) {
  report({ title, status: 'running' });
  try { const value = await action(); report({ title, status: 'passed' }); return value; }
  catch (error) { report({ title, status: 'failed', message: error.message }); throw error; }
}
async function inspectAcceptanceFixture(repository, runId) {
  const [receipts, files, deliveries, plates] = await Promise.all(['receipts', 'files', 'deliveries', 'plates'].map(name => repository.read(name)));
  must(receipts.length === 1 && files.length === 4 && deliveries.length === 1 && plates.length === 1, '测试记录或附件数量不一致。');
  const receipt = receipts[0];
  must(receipt.files.length === 4 && new Set(receipt.files.map(file => file.kind)).size === 4, '四类附件没有完整保留。');
  must(receipt.supplier_name === checkSupplier && receipt.notes === runId && receipt.store_number === 3 && receipt.boxes === 14 && receipt.pallets === 1 && receipt.revision === 2, '收货记录修改结果没有完整保留。');
  must(receipt.guia_amount === 120000 && receipt.factura_amount === 150000, '金额读取结果不一致。');
  for (const meta of receipt.files) {
    const file = files.find(value => value.id === meta.id);
    must(file?.owner_id === receipt.id && file.size_bytes === meta.size_bytes && file.blob?.size === meta.size_bytes && file.blob?.type === meta.mime_type, '附件与收货记录的关联不一致。');
    const expected = meta.kind === 'photo' ? new Blob([checkPng], { type: 'image/png' }) : meta.kind === 'general' ? new Blob([checkCsv], { type: 'text/csv' }) : new Blob([checkPdf()], { type: 'application/pdf' });
    await checkBytes(file.blob, expected, meta.original_name);
  }
  must(deliveries[0].driver_name === '验收送货员' && deliveries[0].vehicle_plate_id === plates[0].id && deliveries[0].vehicle_plate === 'TEST12', '送货员或车牌没有完整保留。');
  must(deliveries[0].delivery_number === `CHECK-${runId}` && deliveries[0].notes === '这一车送往 3-LC 和 5-PO', '送货单编号或备注没有完整保留。');
  must(JSON.stringify(deliveries[0].stores) === '[3,5]' && JSON.stringify(deliveries[0].items) === JSON.stringify([{ barcode: 'CHECK-A', store_number: 3, quantity: 8 }, { barcode: 'CHECK-B', store_number: 5, quantity: 6 }]), '本车目的地、条码或箱数没有完整保留。');
  must(!('status' in deliveries[0]) && !('purchase_order_id' in receipt), '出现了范围外的业务字段。');
  return { receipts: 1, files: 4, deliveries: 1, plates: 1 };
}
export async function writeAcceptanceFixture(runId, { factory = globalThis.indexedDB, report = () => {} } = {}) {
  const name = acceptanceDatabaseName(runId);
  let repository = await openLocalDatabase(factory, name);
  try {
    await checkStep(report, '建立独立测试资料库', async () => {
      for (const store of ['receipts', 'files', 'deliveries', 'plates']) must((await repository.read(store)).length === 0, '此验收编号已使用，请重新开始检查。');
    });
    const initialFiles = [checkAttachment('photo', 'check.png', checkPng, 'image/png'), ...['general', 'guia', 'factura'].map(kind => checkAttachment(kind, `${kind}.pdf`, checkPdf(), 'application/pdf'))];
    const original = await checkStep(report, '保存收货资料、真实图片和三类文档', async () => {
      const saved = await repository.saveReceipt({ ...checkInput(runId), files: initialFiles.map(value => value.meta) }, null, initialFiles.map(value => ({ id: value.meta.id, blob: value.blob })));
      for (const value of initialFiles) await checkBytes((await repository.read('files', value.meta.id)).blob, value.blob, value.meta.original_name);
      return saved;
    });
    await checkStep(report, '修改记录、替换文档并保留其他附件', async () => {
      const replacement = checkAttachment('general', 'check.csv', checkCsv, 'text/csv');
      const removed = original.files.find(value => value.kind === 'general');
      const saved = await repository.saveReceipt({ ...original, boxes: 14, files: [...original.files.filter(value => value.id !== removed.id), replacement.meta] }, original.revision, [{ id: replacement.meta.id, blob: replacement.blob }]);
      must(saved.id === original.id && saved.created_at === original.created_at && saved.revision === 2, '修改时编号、创建时间或版本异常。');
      must(!(await repository.read('files', removed.id)), '被替换的旧附件没有删除。');
    });
    await checkStep(report, '拦截另一页面的过期修改', async () => {
      await expectCheckFailure(() => repository.saveReceipt({ ...original, boxes: 99 }, original.revision), /其他页面/);
      must((await repository.read('receipts', original.id)).boxes === 14, '过期资料覆盖了新记录。');
    });
    await checkStep(report, '附件写入失败时整笔回滚', async () => {
      const collision = initialFiles[0];
      await expectCheckFailure(() => repository.saveReceipt({ ...checkInput(runId), files: [collision.meta] }, null, [{ id: collision.meta.id, blob: collision.blob }]), /编号已存在/);
      must((await repository.read('receipts')).length === 1 && (await repository.read('files')).length === 4, '写入失败后留下了部分资料。');
    });
    const plate = await checkStep(report, '添加车牌并拦截重复车牌', async () => {
      const saved = await repository.savePlate('TEST12');
      await expectCheckFailure(() => repository.savePlate('test12'), /编号已存在/);
      return saved;
    });
    await checkStep(report, '保存一车两店的条码与箱数，拦截重复单号', async () => {
      const input = { delivery_number: `CHECK-${runId}`, driver_name: '验收送货员', vehicle_plate_id: plate.id, vehicle_plate: plate.plate_number, stores: [3, 5], items: [{ barcode: 'CHECK-A', store_number: 3, quantity: 8 }, { barcode: 'CHECK-B', store_number: 5, quantity: 6 }], notes: '这一车送往 3-LC 和 5-PO' };
      await repository.saveDelivery(input);
      await expectCheckFailure(() => repository.saveDelivery({ ...input, delivery_number: input.delivery_number.toLowerCase() }), /编号已存在/);
    });
    return await checkStep(report, '关闭连接、重新打开并核对全部文件字节', async () => {
      repository.close(); repository = await openLocalDatabase(factory, name);
      return inspectAcceptanceFixture(repository, runId);
    });
  } finally { repository.close(); }
}
export async function readAcceptanceFixture(runId, { factory = globalThis.indexedDB, report = () => {} } = {}) {
  const repository = await openLocalDatabase(factory, acceptanceDatabaseName(runId));
  try { return await checkStep(report, '重新载入页面后核对资料、附件字节和送货单', () => inspectAcceptanceFixture(repository, runId)); }
  finally { repository.close(); }
}
export function deleteAcceptanceFixture(runId, factory = globalThis.indexedDB) {
  const name = acceptanceDatabaseName(runId);
  return new Promise((resolve, reject) => {
    let request;
    try { request = factory.deleteDatabase(name); } catch { reject(new Error('无法清理测试资料，请关闭其他验收页面后再试。')); return; }
    request.onsuccess = () => resolve();
    request.onerror = () => reject(new Error('测试资料清理失败，请重新打开验收页后再试。'));
    request.onblocked = () => reject(new Error('其他验收页面正在使用测试资料，请关闭后再清理。'));
  });
}
