import { fileMetadata, receiptRecord, deliveryRecord, plateRecord } from '../model.mjs';

export function emptyBackupData() { return { receipts:[], files:[], deliveries:[], plates:[] }; }
export function backupFixture() {
  const contents = [
    ['photo','收货照片.png',Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQzA78DwADKwHN5t/W6gAAAABJRU5ErkJggg=='),v=>v.charCodeAt(0)),'image/png'],
    ['general','货物清单.csv','barcode,store,boxes\nBACKUP-001,3,8\n','text/csv'],
    ['guia','guia.pdf','%PDF-1.4\n备份 Guía 原始文件\n%%EOF','application/pdf'],
    ['factura','factura.pdf','%PDF-1.4\n备份 Factura 原始文件\n%%EOF','application/pdf']
  ];
  const staged=contents.map(([kind,name,bytes,type])=>{const blob=new Blob([bytes],{type});return {meta:fileMetadata({name,size:blob.size,type},kind),blob};});
  const receipt=receiptRecord({supplier_name:'备份测试 <img src=x onerror=alert(1)>',store_number:3,boxes:12,pallets:1,guia_amount:120000,factura_amount:150000,notes:'用于备份验收的模拟资料',files:staged.map(f=>f.meta)});
  receipt.revision=4;
  const plate=plateRecord('TEST12');
  const delivery=deliveryRecord({delivery_number:'BACKUP-DELIVERY-001',driver_name:'备份测试员',vehicle_plate_id:plate.id,vehicle_plate:plate.plate_number,stores:[5,3],items:[{barcode:'BACKUP-001',store_number:3,quantity:8},{barcode:'BACKUP-002',store_number:5,quantity:6}],notes:'保留门店原顺序'});
  return {receipts:[receipt],files:staged.map(f=>({...f.meta,owner_id:receipt.id,blob:f.blob})),deliveries:[delivery],plates:[plate]};
}
