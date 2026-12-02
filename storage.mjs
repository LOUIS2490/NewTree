import { must, receiptRecord, validateAttachments, deliveryRecord, plateRecord } from './model.mjs';
import { BACKUP_STORES, backupState, validateBackupSnapshot } from './backup.mjs';

export function openLocalDatabase(factory = globalThis.indexedDB, name = 'newtree-original-offline-v1') {
  return new Promise((resolve,reject) => {
    if (!factory) { reject(new Error('当前浏览器不支持本机附件保存，请使用 Chrome 或 Edge，或通过 start.bat 打开。')); return; }
    let request;try{request=factory.open(name,1);}catch{reject(new Error('此浏览器暂不允许保存本机资料，请使用普通窗口，或通过 start.bat 打开。'));return;}let blocked=false;
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('receipts',{ keyPath:'id' });
      db.createObjectStore('files',{ keyPath:'id' }).createIndex('owner','owner_id');
      db.createObjectStore('deliveries',{ keyPath:'id' }).createIndex('number','number_key',{ unique:true });
      db.createObjectStore('plates',{ keyPath:'id' }).createIndex('number','plate_key',{ unique:true });
    };
    request.onerror = () => reject(new Error('无法打开本机资料库，请使用普通浏览模式，并允许保存本机数据。'));
    request.onblocked = () => {blocked=true;reject(new Error('资料库升级被其他页面阻挡，请关闭其他 NewTree 页面后重试。'));};
    request.onsuccess = () => { const db = request.result;if(blocked){db.close();return;}db.onversionchange = () => db.close(); resolve(new LocalRepository(db)); };
  });
}
export class LocalRepository {
  constructor(database) { this.database = database; }
  transaction(stores,mode) {
    try{return this.database.transaction(stores,mode);}catch{throw new Error('本机资料连接已关闭或暂不可用，请重新打开页面后继续；已保存资料不受影响。');}
  }
  read(store,id = null) {
    return new Promise((resolve,reject) => {
      const tx = this.transaction(store,'readonly'), request = id === null ? tx.objectStore(store).getAll() : tx.objectStore(store).get(id);
      let result; request.onsuccess = () => { result = request.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(new Error('无法读取本机资料，请重新打开页面。'));
    });
  }
  snapshot() {
    return new Promise((resolve,reject) => {
      const tx = this.transaction(BACKUP_STORES,'readonly'), result = {};
      for (const name of BACKUP_STORES) { const request = tx.objectStore(name).getAll(); request.onsuccess = () => { result[name] = request.result; }; }
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(new Error('无法完整读取本机资料，未生成备份。请重新打开页面后重试。'));
    });
  }
  restoreBackup(plan) {
    const next = validateBackupSnapshot(plan.result);
    return this.mutate(BACKUP_STORES,(tx,done,fail) => {
      const current = {}; let pending = BACKUP_STORES.length;
      for (const name of BACKUP_STORES) {
        const request = tx.objectStore(name).getAll();
        request.onsuccess = () => {
          current[name] = request.result; if (--pending) return;
          try {
            must(backupState(current) === plan.expected, '校验后本机资料已变化，请重新选择备份文件并核对后再恢复。');
            const additions = {};
            for (const store of BACKUP_STORES) {
              const before = new Map(current[store].map(row => [row.id,row])), after = new Map(next[store].map(row => [row.id,row]));
              for (const row of before.values()) {
                const comparison = Object.fromEntries(BACKUP_STORES.map(key => [key,[]])); comparison[store] = [row];
                const wanted = { ...comparison, [store]:after.has(row.id)?[after.get(row.id)]:[] };
                must(backupState(comparison) === backupState(wanted), '恢复不能覆盖或删除现有资料。');
              }
              const rows = next[store].filter(row => !before.has(row.id)); additions[store] = rows.length;
              for (const row of rows) tx.objectStore(store).add(row);
            }
            done(additions);
          } catch(error) { fail(error); }
        };
      }
    });
  }
  mutate(stores,action) {
    return new Promise((resolve,reject) => {
      const tx = this.transaction(stores,'readwrite'); let result, failure;
      const fail = error => { failure = error; try { tx.abort(); } catch {} };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => {};
      tx.onabort = () => reject(failure?.name === 'QuotaExceededError' ? new Error('本机保存空间不足，资料没有保存。请释放空间后重试。') : failure || new Error(tx.error?.name === 'QuotaExceededError' ? '本机保存空间不足，资料没有保存。请释放空间后重试。' : tx.error?.name === 'ConstraintError' ? '编号已存在，请修改编号后重试。' : '本机保存失败，原有资料保持不变，请重试。'));
      try { action(tx,value => { result = value; },fail); } catch(error) { fail(error); }
    });
  }
  saveReceipt(input,expectedRevision = null,newFiles = []) {
    validateAttachments(input.files ?? []);
    const created = expectedRevision === null ? receiptRecord(input) : null, id = created?.id || input.id;
    return this.mutate(['receipts','files'],(tx,done,fail) => {
      const receipts = tx.objectStore('receipts'), files = tx.objectStore('files'), request = receipts.get(id);
      request.onsuccess = () => {
        try {
          const existing = request.result;
          must(expectedRevision === null ? !existing : existing?.revision === expectedRevision,'这笔记录已在其他页面修改或删除，请重新打开后再操作。');
          const next = created || receiptRecord(input,existing), pending = new Map(newFiles.map(f => [f.id,f])), oldIds = new Set((existing?.files ?? []).map(f => f.id));
          for (const meta of next.files) {
            if (oldIds.has(meta.id)) must(JSON.stringify(existing.files.find(f => f.id === meta.id)) === JSON.stringify(meta),'已有附件信息被修改，请重新打开记录。');
            else { const file = pending.get(meta.id); must(file && file.blob instanceof Blob && file.blob.size === meta.size_bytes,'附件内容缺失或大小不一致，请重新选择文件。'); files.add({ ...meta,owner_id:id,blob:file.blob }); }
          }
          for (const oldId of oldIds) if (!next.files.some(f => f.id === oldId)) files.delete(oldId);
          receipts.put(next); done(next);
        } catch(error) { fail(error); }
      };
    });
  }
  deleteReceipt(id,revision) {
    return this.mutate(['receipts','files'],(tx,done,fail) => {
      const receipts = tx.objectStore('receipts'), files = tx.objectStore('files'), request = receipts.get(id);
      request.onsuccess = () => { try { const record = request.result; must(record?.revision === revision,'记录已变化，请重新打开后再删除。'); for(const file of record.files) files.delete(file.id); receipts.delete(id); done(true); } catch(error) { fail(error); } };
    });
  }
  saveDelivery(input) {
    const record = deliveryRecord(input);
    return this.mutate(['deliveries','plates'],(tx,done,fail) => {
      const request = tx.objectStore('plates').get(record.vehicle_plate_id);
      request.onsuccess = () => { try { must(request.result?.plate_number === record.vehicle_plate,'请选择已保存的有效车牌。'); tx.objectStore('deliveries').add(record); done(record); } catch(error) { fail(error); } };
    });
  }
  deleteDelivery(id) { return this.mutate(['deliveries'],(tx,done) => { tx.objectStore('deliveries').delete(id); done(true); }); }
  savePlate(value) { const record = plateRecord(value); return this.mutate(['plates'],(tx,done) => { tx.objectStore('plates').add(record); done(record); }); }
  close() { this.database.close(); }
}
