import { STORES, FILE_KINDS, storeLabel, money, prepareFileBatch, barcodeItem, suggestedDeliveryNumber, receiptTotals } from './model.mjs';
import { openLocalDatabase } from './storage.mjs';
import { RemoteRepository } from './remote-repository.mjs';
import { isPhoneDevice, MobileQrScanner } from './qr-scanner.mjs';
import { createBackup, readBackup, prepareRestore, backupDownloadName } from './backup.mjs';
import { EmployeeAccess } from './employee-ui.mjs';
import { employeeDeliveryCard,employeeDriverPage,formatTaskDuration } from './employee-delivery-ui.mjs';
import { taskElapsedSeconds } from './delivery-task.mjs';
import { countingOrderControl,countingPage } from './counting-ui.mjs';

const el = id => document.getElementById(id);
const html = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const stamp = value => new Intl.DateTimeFormat('zh-CN',{ timeZone:'America/Santiago',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false }).format(new Date(value));
const kinds = { photo:'收货照片', general:'电子文档', guia:'Guía 附件', factura:'Factura 附件' };
const fileSize = size => size < 1048576 ? `${Math.ceil(size/1024)} KB` : `${(size/1048576).toFixed(1)} MB`;
const pageNames = { receiving:'收货登记', orders:'订单管理', delivery:'送货任务' };
let repository, records = [], deliveries = [], plates = [], page = 'receiving', isBusy = false, fatal = '', toastTimer;
let receiptDraft = {}, receiptFiles = [], editing = null, receiptDirty = false;
let deliveryDraft = {}, deliveryItems = [], deliveryDirty = false, manualNumber = false;
let filters = { supplier:'', store:'' }, modalRevision = null, channel, imageObserver, plateDirty=false, imagePreviewURL=null, activeImageId=null, previewSequence=0;
const imageURLs = new Map();
const cloudMode=document.querySelector('meta[name="newtree-storage"]')?.content==='cloud';
const staffMode=cloudMode&&document.querySelector('meta[name="newtree-employees"]')?.content==='1';
let employeeAccess=null,driverQrReader=null,driverScanContext=null,taskTimer=null;
const driverScanDrafts=new Map(),countingAssignmentDrafts=new Map(),announcedTasks=new Set();
function activeCounters(){return employeeAccess?.members.filter(member=>member.role==='counter'&&member.active)||[];}
function currentPageLabel(id){return id==='orders'&&employeeAccess?.user?.role==='counter'?'点货任务':pageNames[id];}
function pendingEmployeeTasks(){const role=employeeAccess?.user?.role;return role==='counter'?records.filter(row=>row.counting_task?.status==='in_progress').map(row=>({id:row.counting_task.id,label:row.supplier_name})):role==='driver'?deliveries.filter(row=>row.task?.status==='assigned').map(row=>({id:row.id+':'+row.task.assigned_at,label:row.delivery_number})):[];}
function taskNotice(){const tasks=pendingEmployeeTasks();document.title=(tasks.length?'('+tasks.length+') ':'')+'NEWTREE';return tasks.length?'<div class="notice employee-task-notice" role="status" aria-live="polite">你有 '+tasks.length+' 项待完成任务。'+(employeeAccess.user.role==='counter'?'点货计时已从管理员发布时开始。':'请在送货任务中查看并接受任务。')+'</div>':'';}
function announceTasks(){const tasks=pendingEmployeeTasks(),fresh=tasks.filter(task=>!announcedTasks.has(task.id));for(const task of tasks)announcedTasks.add(task.id);if(fresh.length)toast('收到 '+fresh.length+' 项新任务：'+fresh.map(task=>task.label).join('、'));}
function activeDrivers(){return employeeAccess?.members.filter(member=>member.role==='driver'&&member.active)||[];}
function hasDriverDraft(){return driverScanDrafts.size>0;}
function updateTaskTimers(){if(document.hidden)return;const now=new Date(Date.now()+(repository?.serverOffset||0)).toISOString();document.querySelectorAll('[data-task-start]').forEach(node=>{node.textContent=formatTaskDuration(taskElapsedSeconds(node.dataset.taskStart||null,node.dataset.taskEnd||null,now));});}
let syncStatus='connecting',syncTimer,polling=false,seenRevision=null,notifiedRevision=null;
function syncLabel(){return {connecting:'正在连接',uploading:'正在上传附件',saving:'正在保存',online:'云端同步',offline:'网络未连接',expired:'访问已失效',error:'同步待重试'}[syncStatus]||'云端同步';}
function syncStatusChanged(value){syncStatus=value;const badge=document.getElementById('storageBadge');if(badge){badge.textContent=cloudMode?syncLabel():'本机保存';badge.dataset.status=value;}}
let qrReader;
let backupPlan = null;
function scanDeliveryQr() {
  if (!isPhoneDevice() || page !== 'delivery') return;
  qrReader ??= new MobileQrScanner(el('qrDialog'), value => {
    if (page !== 'delivery' || !el('deliveryBarcode')) return;
    deliveryDraft.deliveryBarcode = value; deliveryDirty = true;
    el('deliveryBarcode').value = value; el('deliveryError').textContent = '';
    toast('二维码已填入条码框，请选择门店和箱数后添加。');
  });
  qrReader.open();
}
try { if (typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel('newtree-original-offline-v1'); } catch {}
function field(label,id,{ type='text', value='', required=false, min, max, step, placeholder='', full=false, content='', extra='' }={}) {
  const attr = `id="${id}" name="${id}" ${required ? 'required' : ''} ${min !== undefined ? `min="${min}"` : ''} ${max !== undefined ? `max="${max}"` : ''} ${step !== undefined ? `step="${step}"` : ''} ${extra}`;
  return `<div class="field ${full ? 'wide' : ''}"><label for="${id}">${label}${!required ? ' <span class="optional">可留空</span>' : ''}</label>${type==='select' ? `<select ${attr}>${content}</select>` : type==='textarea' ? `<textarea ${attr} placeholder="${html(placeholder)}">${html(value)}</textarea>` : `<input ${attr} type="${type}" value="${html(value)}" placeholder="${html(placeholder)}">`}</div>`;
}
function storeOptions(value='',empty='请选择门店',subset=STORES.map(s=>s.store_number)) { return `<option value="">${empty}</option>`+subset.map(n=>`<option value="${n}" ${String(n)===String(value)?'selected':''}>${storeLabel(n)}</option>`).join(''); }
function toast(message) { clearTimeout(toastTimer); el('toast').textContent=message; el('toast').classList.add('show'); toastTimer=setTimeout(()=>el('toast').classList.remove('show'),4500); }
function setBusy(value) { isBusy=value; document.querySelectorAll('button,input,select,textarea').forEach(node=>{node.disabled=value;}); el('app').setAttribute('aria-busy',String(value)); if(!value&&el('restoreBackup'))el('restoreBackup').disabled=!backupPlan; }
function releaseImages() { for(const url of imageURLs.values()) URL.revokeObjectURL(url); imageURLs.clear(); }
async function refresh() {
  [records,deliveries,plates]=repository.readWorkspace?await repository.readWorkspace():await Promise.all(['receipts','deliveries','plates'].map(name=>repository.read(name)));
  if(repository.cloud)seenRevision=repository.cache?.cloud_revision??seenRevision;
  if(staffMode)await employeeAccess.loadMembers();
  if(staffMode)announceTasks();
  records.sort((a,b)=>b.created_at.localeCompare(a.created_at)); deliveries.sort((a,b)=>b.created_at.localeCompare(a.created_at)); plates.sort((a,b)=>a.plate_number.localeCompare(b.plate_number));
}
function changed() { channel?.postMessage({changed:true}); }
function backupsDialog() {
  if(!repository)return;
  backupPlan=null;
  showDialog('备份与恢复',`${cloudMode?'<section class="backup-section"><h3>迁移此浏览器旧资料</h3><p>先下载更新前保存在这个网址、这个浏览器里的旧资料，再在下方选择备份恢复到服务器。原资料继续保留。</p><button class="button secondary" type="button" data-action="export-local-backup">下载此浏览器旧备份</button></section>':''}<section class="backup-section"><h3>保存整套备份</h3><p>包含已保存的收货记录、全部照片与文档、送货单和车牌。未保存的表单不在备份内。</p><button class="button secondary" type="button" data-action="export-backup">下载整套备份</button><p class="hint">下载后请在浏览器的下载列表确认文件已保存。备份含原始业务资料与附件。</p></section><section class="backup-section"><h3>从备份恢复</h3><label class="backup-file-label" for="backupInput">选择 NewTree 备份文件</label><input id="backupInput" type="file" accept=".ntbackup,application/octet-stream" data-backup-file><p class="hint">最多 512 MB。先校验并预览，点击恢复后才写入。已有相同资料会跳过；有冲突则整份停止，不覆盖现有资料。${cloudMode?'恢复会写入服务器并同步到其他设备；旧浏览器资料可先导出备份，再在这里导入。':''}</p><div id="backupPreview" aria-live="polite"></div></section><p id="backupStatus" class="hint" role="status" aria-live="polite"></p><p id="backupError" class="form-error" role="alert"></p>`,`<button type="button" class="button primary" id="restoreBackup" data-action="restore-backup" disabled>恢复这份备份</button>`);
}
async function exportLocalBackup(){
  if(!cloudMode)return;let local;
  el('backupError').textContent='';setBusy(true);backupProgress('正在读取此浏览器的旧资料…');
  try{local=await openLocalDatabase();const saved=await local.snapshot();if(!Object.values(saved).some(rows=>rows.length))throw new Error('当前浏览器在这个网址没有旧本机资料。请到原浏览器或原文件位置导出备份。');
    const blob=await createBackup(saved,backupProgress),url=URL.createObjectURL(blob),anchor=document.createElement('a');
    anchor.href=url;anchor.download=backupDownloadName().replace('NewTree-backup-','NewTree-local-backup-');document.body.appendChild(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);
    backupProgress('旧资料备份已生成。请确认下载完成，再在下方选择这份文件恢复到服务器。旧资料没有删除。');
  }catch(error){el('backupError').textContent=error.message;}finally{local?.close();setBusy(false);}
}
function backupProgress(message) { if(el('backupStatus'))el('backupStatus').textContent=message; }
async function exportBackup() {
  if(!repository)return;
  el('backupError').textContent='';setBusy(true);backupProgress('正在完整读取已保存资料…');
  try {
    const blob=await createBackup(await repository.snapshot(),backupProgress),url=URL.createObjectURL(blob),anchor=document.createElement('a');
    anchor.href=url;anchor.download=backupDownloadName();document.body.appendChild(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);
    backupProgress('备份文件已生成，请在浏览器下载列表中确认保存完成。');
  } catch(error) { el('backupError').textContent=error.message;backupProgress(''); }
  finally { setBusy(false); }
}
async function inspectBackup(file) {
  if(isBusy||!repository)return;
  backupPlan=null;el('backupPreview').innerHTML='';el('backupError').textContent='';setBusy(true);backupProgress('正在读取并校验备份，请稍候…');
  try {
    const source=await readBackup(file,backupProgress),current=await repository.snapshot();
    backupPlan=await prepareRestore(current,source,backupProgress);
    const labels={receipts:'收货记录',files:'附件',deliveries:'送货单',plates:'车牌'};
    el('backupPreview').innerHTML=`<p class="backup-date">备份时间：${html(stamp(source.backup_created_at))}</p><dl class="backup-counts">${Object.entries(labels).map(([name,label])=>`<div><dt>${label}</dt><dd>新增 ${backupPlan.added[name]} · 已有 ${backupPlan.skipped[name]}</dd></div>`).join('')}</dl><p class="hint">确认后新增以上资料，当前未保存表单会保留。</p>`;
    backupProgress('校验完成，请核对后点击「恢复这份备份」。');
  } catch(error) { backupPlan=null;el('backupError').textContent=error.message;backupProgress('没有写入或更改资料。'); }
  finally { setBusy(false); }
}
async function restoreSelectedBackup() {
  if(!backupPlan||!repository)return;
  let restored=false;
  el('backupError').textContent='';setBusy(true);backupProgress('正在恢复资料和附件，请稍候…');
  try {
    const added=await repository.restoreBackup(backupPlan);restored=true;backupPlan=null;modalRevision=null;el('modal').close();
    const count=Object.values(added).reduce((sum,n)=>sum+n,0);
    await finishSave(count?'备份已恢复，原有资料与未保存表单已保留。':'备份资料已存在，没有重复添加。');
  } catch(error) { backupPlan=null;if(restored){changed();toast('备份已恢复，页面暂时无法刷新，请重新打开页面查看。');}else{el('backupError').textContent=error.message;backupProgress('本次恢复未完成，原有资料保持不变。');} }
  finally { setBusy(false); }
}
function restoreReceiptEditor(record) {
  editing=record;receiptDraft={supplier:record.supplier_name,store:record.store_number,boxes:record.boxes,pallets:record.pallets,guia:record.guia_amount??'',factura:record.factura_amount??'',notes:record.notes};
  receiptFiles=record.files.map(meta=>({meta}));receiptDirty=false;
}
async function finishSave(message) {
  let refreshed=true;try{await refresh();}catch{refreshed=false;}
  render();changed();toast(refreshed?message:'资料已保存，列表暂时无法刷新。请重新打开页面查看。');
}
function render() {
  if(staffMode&&!employeeAccess?.user)return;
  releaseImages();
  el('app').innerHTML=`<main class="wrap"><header class="topbar"><div class="topbar-main"><div class="brand"><div class="brand-mark">N</div><div><p>业务管理平台</p><h1>NEWTREE</h1></div></div><span class="local-badge" id="storageBadge" data-status="${cloudMode?syncStatus:'local'}" aria-live="polite">${cloudMode?syncLabel():'本机保存'}</span></div><div class="nav-row"><nav class="page-nav" aria-label="主要功能">${Object.entries(pageNames).filter(([id])=>!staffMode||employeeAccess.canPage(id)).map(([id,label])=>`<button class="button page-link ${page===id?'active':''}" data-action="navigate" data-page="${id}" ${page===id?'aria-current="page"':''}>${currentPageLabel(id)}</button>`).join('')}</nav></div>${staffMode?employeeAccess.header():''}</header><div class="workspace-context"><div class="workspace-context-title"><span>当前工作区</span><strong>${currentPageLabel(page)}</strong></div><p>${page==='receiving'?'直接填写供应商、门店与实际到货资料。':page==='orders'?(employeeAccess?.user?.role==='counter'?'查看分配给自己的点货订单，点完后完成任务。':'集中查看收货记录、附件和点货安排。'):'记录这一车货的送往门店、批次条码与箱数。'}</p></div>${staffMode?taskNotice():''}${fatal?`<div class="notice offline-error" role="alert">${html(fatal)}<p>${cloudMode?(staffMode?'请检查网络并重新登录公司账号。':'请检查网络并重新打开网址；使用同一个 ChatGPT 账号查看同步资料。'):'资料尚未保存。请使用 Chrome／Edge 的普通窗口，或双击 start.bat 后打开本机地址。'}</p></div>`:page==='receiving'?receivingPage():page==='orders'?(employeeAccess?.user?.role==='counter'?countingPage(records):ordersPage()):deliveryPage()}<footer class="local-footer">${cloudMode?(staffMode?'公司资料与附件保存到云端，按员工岗位授权。保存时需要联网。':'资料与附件保存到服务器。手机和电脑请使用同一网址、同一 ChatGPT 账号；保存时需要联网。'):'资料、照片与文档仅保存在当前浏览器，请固定使用同一浏览器与打开地址。'}<span class="footer-tools">${repository&&(!staffMode||employeeAccess.user.role==='admin')?'<button type="button" class="view backup-link" data-action="backups">备份与恢复</button>':''}<span>NEWTREE · 三面板版</span></span></footer></main>`;
  hydrateImages();if(staffMode)updateTaskTimers();
}
function stats(rows) { const t=receiptTotals(rows);return `<div class="stats">${[['收货记录',`${t.count} 笔`],['到货箱数',`${t.boxes} 箱`],['到货板数',`${t.pallets} 板`],['Guía 合计',money(t.guia)],['Factura 合计',money(t.factura)]].map(([label,value])=>`<div class="card stat"><span class="stat-label">${label}</span><span class="stat-value">${value}</span></div>`).join('')}</div>`; }
function uploadField(kind) {
  const photo=kind==='photo';
  return `<div class="field wide"><label for="${photo?'photosInput':'documentsInput'}">${kinds[kind]} <span class="optional">可留空</span></label><input id="${photo?'photosInput':'documentsInput'}" type="file" data-receipt-upload="${kind}" accept="${photo?'image/jpeg,image/png,image/webp':'.pdf,.doc,.docx,.xls,.xlsx,.csv'}" multiple ${photo?'capture="environment"':''}><p class="hint">${photo?'最多 6 张 JPG、PNG、WEBP 图片':'最多 6 份 PDF、Word、Excel 或 CSV 文档'}，每份最多 10 MB，${cloudMode?'保存时上传到服务器':'保存到此浏览器'}。</p><div id="${photo?'photoPreview':'documentPreview'}" class="${photo?'photos':'documents'}">${draftFiles(kind)}</div></div>`;
}
function draftFiles(kind) {
  return receiptFiles.filter(f=>f.meta.kind===kind).map(f=>kind==='photo'?`<div class="photo"><img data-file-image="${html(f.meta.id)}" alt="${html(f.meta.original_name)}"><button type="button" class="remove-photo" data-action="remove-file" data-id="${html(f.meta.id)}" aria-label="移除 ${html(f.meta.original_name)}">×</button></div>`:`<div class="document-item"><span class="document-badge">${html(f.meta.original_name.split('.').pop().toUpperCase())}</span><span class="document-name">${html(f.meta.original_name)}<small>${fileSize(f.meta.size_bytes)} · ${f.blob?'待保存':'已保存'}</small></span><button type="button" class="view" data-action="remove-file" data-id="${html(f.meta.id)}">移除</button></div>`).join('');
}
function receivingPage() {
  const d=receiptDraft;
  return `<div id="receivingPage" class="layout offline-receiving"><section class="card form-card"><div class="section-head"><h2>${editing?'修改收货记录':'新增收货'}</h2>${editing?'<span class="editing-tag">正在修改</span>':''}</div><form id="receiptForm"><div class="form-grid">${field('供应商名称','supplier',{required:true,value:d.supplier??'',full:true,placeholder:'输入供应商名称',extra:'maxlength="200" list="supplierSuggestions" autocomplete="organization"'})}<datalist id="supplierSuggestions">${[...new Set(records.map(r=>r.supplier_name))].map(name=>`<option value="${html(name)}"></option>`).join('')}</datalist>${field('发票归属门店','store',{type:'select',required:true,content:storeOptions(d.store??'')})}${field('到货箱数','boxes',{type:'number',required:true,min:0,max:2147483647,step:1,value:d.boxes??'',placeholder:'例如：40'})}${field('到货板数','pallets',{type:'number',required:true,min:0,max:2147483647,step:1,value:d.pallets??'',placeholder:'例如：2'})}${field('Guía 金额','guia',{type:'number',min:0,step:1,value:d.guia??'',placeholder:'例如：120000'})}${field('Factura 金额','factura',{type:'number',min:0,step:1,value:d.factura??'',placeholder:'例如：120000'})}${uploadField('photo')}${uploadField('general')}${field('备注','notes',{type:'textarea',full:true,value:d.notes??'',placeholder:'例如：部分货物待补送',extra:'maxlength="4000"'})}</div><p id="receiptError" class="form-error" role="alert"></p><div class="actions"><button class="button primary" type="submit">${editing?'保存修改':'保存收货记录'}</button><button class="button secondary" type="button" data-action="reset-receipt">${editing?'取消修改':'清空表单'}</button></div></form></section><section>${stats(records)}<section class="card records"><div class="records-head"><h2>快速查看</h2><span class="count">${records.length} 笔结果</span></div><div class="record-list">${records.length?records.map(r=>`<article class="record"><div class="date-tile"><strong>${new Date(r.created_at).toLocaleDateString('zh-CN',{timeZone:'America/Santiago',day:'2-digit'})}</strong>${new Date(r.created_at).toLocaleDateString('zh-CN',{timeZone:'America/Santiago',month:'short'})}</div><div class="record-main"><strong>${html(r.supplier_name)}</strong><span>${storeLabel(r.store_number)} · ${r.boxes} 箱 · ${r.pallets} 板</span></div><div class="meta">Guía ${money(r.guia_amount)}<br>Factura ${money(r.factura_amount)}</div><button class="view" data-action="detail" data-id="${r.id}">查看</button></article>`).join(''):'<div class="empty">还没有收货记录。<br><small>在左侧填写并保存第一笔收货。</small></div>'}</div></section></section></div>`;
}
function filteredRecords() { const q=filters.supplier.trim().toLowerCase();return records.filter(r=>(!q||r.supplier_name.toLowerCase().includes(q))&&(!filters.store||String(r.store_number)===filters.store)); }
function ordersPage() {
  const rows=filteredRecords();
  return `<section><div class="orders-page-head"><div><h2>订单管理</h2><p>收货记录保存后自动显示在这里。</p></div></div>
    <div id="orderStats">${stats(rows)}</div>
    <section class="card filter-card"><div class="filter-grid offline-filter">
      <div class="field"><label for="filterSupplier">供应商</label><input id="filterSupplier" type="search" value="${html(filters.supplier)}" placeholder="搜索供应商"></div>
      <div class="field"><label for="filterStore">门店</label><select id="filterStore">${storeOptions(filters.store,'全部门店')}</select></div>
      <button class="button secondary" data-action="clear-filters">清除筛选</button></div></section>
    <section class="card records order-table-card"><div class="records-head"><h2>订单表</h2><span class="count" id="orderCount" aria-live="polite">${rows.length} 笔订单</span></div>
      <div class="order-table-wrap desktop-orders"><table class="order-table offline-order-table"><thead><tr>${['序号','供应商','门店','箱数','板数','Guía','Factura','上传时间','附件','操作'].map(v=>`<th scope="col">${v}</th>`).join('')}</tr></thead><tbody id="orderTableBody">${orderRows(rows)}</tbody></table></div>
      <div id="orderCards" class="mobile-orders">${mobileOrderCards(rows)}</div>
    </section></section>`;
}
function attachmentButton(file) { return file.mime_type.startsWith('image/')?`<button type="button" class="attachment-image-button" data-action="image" data-id="${file.id}" aria-label="查看 ${html(file.original_name)}" title="${html(file.original_name)}"><img class="attachment-thumb" data-file-image="${file.id}" loading="lazy" alt="${html(file.original_name)}"></button>`:`<button class="attachment-file" data-action="download" data-id="${file.id}" title="${html(file.original_name)}">${html(file.original_name)}</button>`; }
function attachmentGroups(r,canUpload=false) {
  canUpload=canUpload&&(!staffMode||employeeAccess.canEditReceipt(r));
  return `<div class="table-attachments">${FILE_KINDS.map(kind=>{const files=r.files.filter(f=>f.kind===kind);return `<div class="attachment-row"><span class="attachment-label">${kinds[kind]}<small class="attachment-count">${files.length} / 6</small></span><div class="attachment-items">${files.map(attachmentButton).join('')||'<span class="attachment-none">无</span>'}${canUpload&&['guia','factura'].includes(kind)?`<label class="upload-chip">＋ 上传 ${kind==='guia'?'Guía':'Factura'}<input type="file" accept="image/jpeg,image/png,image/webp,application/pdf,.pdf" multiple data-financial-upload="${kind}" data-owner="${r.id}"></label>`:''}</div></div>`;}).join('')}</div>`;
}
function orderRows(rows=filteredRecords()) { return rows.length?rows.map((r,i)=>`<tr><td>${i+1}</td><td class="supplier-cell" title="${html(r.supplier_name)}">${html(r.supplier_name)}</td><td>${storeLabel(r.store_number)}</td><td>${r.boxes}</td><td>${r.pallets}</td><td class="amount">${money(r.guia_amount)}</td><td class="amount">${money(r.factura_amount)}</td><td>${stamp(r.created_at)}</td><td>${attachmentGroups(r,true)}</td><td><button class="view" data-action="detail" data-id="${r.id}">查看</button>${staffMode?countingOrderControl(r,employeeAccess.user,activeCounters(),countingAssignmentDrafts):''}</td></tr>`).join(''):'<tr><td colspan="10" class="order-empty">没有符合条件的订单。</td></tr>'; }
function mobileOrderCards(rows) {
  return rows.length?rows.map((r,i)=>`<article class="mobile-order-card">
    <header class="order-card-head"><div><span class="order-card-number">${i+1}</span><h3>${html(r.supplier_name)}</h3></div><button class="view" data-action="detail" data-id="${r.id}" aria-label="查看 ${html(r.supplier_name)}">查看</button></header>
    <div class="order-card-store">${storeLabel(r.store_number)}</div>
    <dl class="order-card-facts">${[['到货箱数',`${r.boxes} 箱`],['到货板数',`${r.pallets} 板`],['Guía',money(r.guia_amount)],['Factura',money(r.factura_amount)]].map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
    <p class="order-card-date">上传时间 <time datetime="${html(r.created_at)}">${stamp(r.created_at)}</time></p>
    ${attachmentGroups(r,true)}${staffMode?countingOrderControl(r,employeeAccess.user,activeCounters(),countingAssignmentDrafts):''}</article>`).join(''):'<div class="empty">没有符合条件的订单。</div>';
}
function refreshOrderView() {
  const rows=filteredRecords();el('orderTableBody').innerHTML=orderRows(rows);el('orderCards').innerHTML=mobileOrderCards(rows);
  el('orderCount').textContent=`${rows.length} 笔订单`;el('orderStats').innerHTML=stats(rows);hydrateImages();
}
function deliveryPage() {
  if(staffMode&&employeeAccess.user.role==='driver')return employeeDriverPage(deliveries,employeeAccess.user,driverScanDrafts);
  const d=deliveryDraft, selected=d.stores??[];
  return `<section><div class="orders-page-head"><div><h2>送货任务</h2><p>独立记录送货单、车牌、批次货物条码与箱数。</p></div><button class="button secondary" data-action="plates">车牌管理</button></div><div class="delivery-layout"><form id="deliveryForm" class="card delivery-form"><h3>建立送货单</h3><div class="login-form">${field('送货单 ID','deliveryOrderId',{required:true,value:d.deliveryOrderId??'',extra:'minlength="2" maxlength="100"',placeholder:'日期＋门店名称'})}<p class="hint">选择门店后自动填写，也可以手动修改。</p>${staffMode?field('送货员账号','deliveryDriver',{type:'select',required:true,content:'<option value="">请选择已启用的送货员</option>'+activeDrivers().map(person=>`<option value="${person.id}" ${person.id===d.deliveryDriver?'selected':''}>${html(person.name)} · ${html(person.username)}</option>`).join('')}):field('送货员','deliveryDriver',{required:true,value:d.deliveryDriver??'',extra:'maxlength="80" list="driverSuggestions"',placeholder:'填写送货员姓名'})}<datalist id="driverSuggestions">${[...new Set(deliveries.map(v=>v.driver_name))].map(v=>`<option value="${html(v)}"></option>`).join('')}</datalist>${field('车牌','deliveryPlate',{type:'select',required:true,content:'<option value="">请选择车牌</option>'+plates.map(p=>`<option value="${p.id}" ${p.id===d.deliveryPlate?'selected':''}>${html(p.plate_number)}</option>`).join('')})}<div class="field"><label>送往门店</label><div class="delivery-stores">${STORES.map(s=>`<label class="delivery-store-check"><input type="checkbox" data-delivery-store value="${s.store_number}" ${selected.includes(s.store_number)?'checked':''}>${storeLabel(s.store_number)}</label>`).join('')}</div></div><div class="field"><label for="deliveryBarcode">添加批次货物条码</label><div class="barcode-input-row"><input id="deliveryBarcode" type="text" value="${html(d.deliveryBarcode??'')}" maxlength="100" placeholder="扫描或输入这批货物的 Etiqueta 条码">${isPhoneDevice()?'<button type="button" class="button secondary scan-qr-button" data-action="scan-qr">扫描二维码</button>':''}</div><div class="form-grid barcode-entry"><select id="deliveryBarcodeStore" aria-label="条码对应门店">${storeOptions(d.deliveryBarcodeStore??'','对应门店',selected)}</select><input id="deliveryQuantity" type="number" min="1" max="2147483647" step="1" value="${html(d.deliveryQuantity??'1')}" aria-label="这批货物的箱数"></div><p class="hint">同一个条码只能对应一个门店，多箱请填写总箱数。</p><button type="button" class="button secondary add-barcode" data-action="add-barcode">＋ 添加条码到门店</button><div id="deliveryDraftItems" class="delivery-items">${deliveryItemRows()}</div></div>${field('备注','deliveryNotes',{type:'textarea',value:d.deliveryNotes??'',extra:'maxlength="500"',placeholder:'填写这一趟送货的备注'})}<p id="deliveryError" class="form-error" role="alert"></p><button class="button primary" type="submit">保存送货单</button></div></form><div class="task-list">${deliveries.length?deliveries.map(deliveryCard).join(''):'<div class="card empty">目前没有送货单。</div>'}</div></div></section>`;
}
function deliveryItemRows() { return deliveryItems.length?deliveryItems.map((i,index)=>`<div class="delivery-item"><span><strong>${html(i.barcode)}</strong><br><small>送往 ${storeLabel(i.store_number)} · ${i.quantity} 箱</small></span><button class="view" type="button" data-action="remove-barcode" data-index="${index}">移除</button></div>`).join(''):'<p class="hint">尚未添加批次货物条码。</p>'; }
function deliveryCard(order) { if(staffMode)return employeeDeliveryCard(order,employeeAccess.user,activeDrivers(),driverScanDrafts);return `<article class="card task-card offline-delivery-card"><div><h3>${html(order.delivery_number)} · ${html(order.vehicle_plate)}</h3><p>送货员：${html(order.driver_name)} · ${order.stores.length} 个门店 · ${order.items.length} 个批次条码 · ${order.items.reduce((s,i)=>s+i.quantity,0)} 箱</p><p>保存时间：${stamp(order.created_at)}</p>${order.notes?`<p>备注：${html(order.notes)}</p>`:''}${order.stores.map(n=>`<div class="delivery-stop"><strong>${storeLabel(n)}</strong><div class="delivery-barcodes">${order.items.filter(i=>i.store_number===n).map(i=>`${html(i.barcode)} × ${i.quantity} 箱`).join('、')||'无条码'}</div></div>`).join('')}</div><div class="delivery-card-actions"><button class="button danger" data-action="delete-delivery" data-id="${order.id}">删除送货单</button></div></article>`; }
function showDialog(title,body,actions='') { previewSequence++;modalRevision=null;el('modal').innerHTML=`<div class="modal"><div class="modal-top"><h2 id="dialogTitle">${html(title)}</h2><button class="close" data-action="close-dialog" aria-label="关闭">×</button></div>${body}${actions?`<div class="modal-actions">${actions}</div>`:''}</div>`; if(!el('modal').open)el('modal').showModal(); hydrateImages(); }
function detail(id) {
  const r=records.find(x=>x.id===id);if(!r)return;
  showDialog(r.supplier_name,`<p class="detail-date">${storeLabel(r.store_number)} · 上传时间 ${stamp(r.created_at)}</p><div class="detail-grid">${[['到货箱数',`${r.boxes} 箱`],['到货板数',`${r.pallets} 板`],['Guía 金额',money(r.guia_amount)],['Factura 金额',money(r.factura_amount)]].map(([label,value])=>`<div class="detail"><label>${label}</label><div>${value}</div></div>`).join('')}${r.notes?`<div class="detail wide"><label>备注</label><div>${html(r.notes)}</div></div>`:''}</div><section class="detail-attachments"><label>附件</label>${attachmentGroups(r)}</section>`,`${!staffMode||employeeAccess.user.role==='admin'?`<button class="button danger" data-action="delete-receipt" data-id="${r.id}">删除记录</button>`:''}${!staffMode||employeeAccess.canEditReceipt(r)?`<button class="button primary" data-action="edit-receipt" data-id="${r.id}">修改记录</button>`:''}`);
  modalRevision={id:r.id,revision:r.revision};
}
function platesDialog() { plateDirty=false;showDialog('车牌管理',`<p class="hint">添加后即可在建立送货单时选择。</p><form id="plateForm" class="login-form plate-entry">${field('车牌号码','vehiclePlateInput',{required:true,extra:'minlength="4" maxlength="12"',placeholder:'例如：ABCD12'})}<p class="form-error" id="plateError" role="alert"></p><button class="button primary" type="submit">添加车牌</button></form><div class="supplier-list">${plates.map(p=>`<div class="supplier-item">${html(p.plate_number)}</div>`).join('')||'<p class="hint">还没有车牌号码。</p>'}</div>`); }
function closeDialog() {
  if(isBusy)return false;
  if(plateDirty&&el('vehiclePlateInput')?.value.trim()&&!window.confirm('车牌还没有保存，确定放弃吗？'))return false;
  plateDirty=false;backupPlan=null;modalRevision=null;previewSequence++;el('modal').close();return true;
}
function resetReceipt() { receiptDraft={};receiptFiles=[];editing=null;receiptDirty=false; }
function discardCurrent() { if((receiptDirty||deliveryDirty||hasDriverDraft())&&!window.confirm('有尚未保存的资料，确定放弃并离开吗？'))return false;return true; }
async function hydrateImage(node) {
  const id=node.dataset.fileImage;
  try { if(!imageURLs.has(id)){const pending=receiptFiles.find(f=>f.meta.id===id)?.blob;const blob=pending||(await repository.read('files',id))?.blob;if(!blob)return;if(!imageURLs.has(id))imageURLs.set(id,URL.createObjectURL(blob));}if(node.isConnected)node.src=imageURLs.get(id); } catch { node.alt='图片暂时无法读取'; }
}
function hydrateImages() {
  imageObserver?.disconnect();
  const nodes=document.querySelectorAll('[data-file-image]');
  if(typeof IntersectionObserver==='undefined'){nodes.forEach(hydrateImage);return;}
  imageObserver=new IntersectionObserver(entries=>entries.forEach(entry=>{if(entry.isIntersecting){imageObserver.unobserve(entry.target);void hydrateImage(entry.target);}}),{rootMargin:'100px'});nodes.forEach(n=>imageObserver.observe(n));
}
async function fileAction(id,preview=false) {
  const sequence=preview?++previewSequence:null;
  const file=await repository.read('files',id);if(preview&&sequence!==previewSequence)return;if(!file)throw new Error('附件不存在，请刷新后重试。');
  const url=URL.createObjectURL(file.blob);
  if(preview){if(imagePreviewURL)URL.revokeObjectURL(imagePreviewURL);imagePreviewURL=url;activeImageId=id;el('imageDialog').innerHTML=`<div class="modal"><div class="modal-top"><h2 id="imageTitle">${html(file.original_name)}</h2><button class="close" data-action="close-image" aria-label="关闭图片">×</button></div><img class="full-photo" src="${url}" alt="${html(file.original_name)}"><div class="modal-actions"><button class="button secondary" data-action="download" data-id="${file.id}">下载原图</button></div></div>`;if(!el('imageDialog').open)el('imageDialog').showModal();}
  else { const a=document.createElement('a');a.href=url;a.download=file.original_name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),15000); }
}
function checkedStores() { return [...document.querySelectorAll('[data-delivery-store]:checked')].map(n=>Number(n.value)); }
function addCurrentBarcode() {
  const item=barcodeItem({barcode:el('deliveryBarcode').value,store_number:el('deliveryBarcodeStore').value,quantity:el('deliveryQuantity').value},checkedStores(),deliveryItems);
  deliveryItems.push(item);deliveryDirty=true;deliveryDraft.deliveryBarcode='';deliveryDraft.deliveryQuantity='1';
  el('deliveryBarcode').value='';el('deliveryQuantity').value='1';el('deliveryDraftItems').innerHTML=deliveryItemRows();el('deliveryError').textContent='';el('deliveryBarcode').focus?.();
}
async function stageFiles(list,kind) {
  const {added,duplicateCount}=prepareFileBatch([...list],kind,receiptFiles);
  receiptFiles.push(...added);if(added.length)receiptDirty=true;
  if(duplicateCount)toast(`已跳过 ${duplicateCount} 份重复选择的附件。`);
  el(kind==='photo'?'photoPreview':'documentPreview').innerHTML=draftFiles(kind);hydrateImages();
}
document.addEventListener('input',event=>{
  if(isBusy)return;
  const node=event.target;
  if(node.dataset?.driverScanInput){if(node.value)driverScanDrafts.set(node.dataset.driverScanInput,node.value);else driverScanDrafts.delete(node.dataset.driverScanInput);}
  if(node.id==='vehiclePlateInput')plateDirty=true;
  if(node.closest('#receiptForm')&&!node.type?.includes('file')){receiptDraft[node.id]=node.value;receiptDirty=true;}
  if(node.closest('#deliveryForm')&&node.id){deliveryDraft[node.id]=node.value;deliveryDirty=true;if(node.id==='deliveryOrderId')manualNumber=Boolean(node.value);}
  if(node.id==='filterSupplier'){filters.supplier=node.value;refreshOrderView();}
});
document.addEventListener('change',async event=>{
  const node=event.target;
  if(isBusy&&node.type!=='file')return;
  try {
    if(node.dataset.backupFile!==undefined){const file=node.files?.[0];if(file)await inspectBackup(file);return;}
    if(node.closest('#receiptForm')&&node.type!=='file'){receiptDraft[node.id]=node.value;receiptDirty=true;}
    if(node.dataset.receiptUpload){await stageFiles(node.files,node.dataset.receiptUpload);node.value='';}
    if(node.dataset.financialUpload){
      const selected=[...node.files];if(!selected.length)return;if(isBusy)throw new Error('正在保存资料，请完成后重新选择附件。');setBusy(true);
      try{const kind=node.dataset.financialUpload,r=await repository.read('receipts',node.dataset.owner);if(!r)throw new Error('记录已删除，请刷新后重试。');const {added}=prepareFileBatch(selected,kind,r.files.map(meta=>({meta})));const files=[...r.files,...added.map(a=>a.meta)];const saved=await repository.saveReceipt({...r,files},r.revision,added.map(a=>({id:a.meta.id,blob:a.blob})));records=records.map(old=>old.id===saved.id?saved:old);await finishSave(cloudMode?'附件已上传并保存到服务器。':'附件已保存到此浏览器。');}finally{setBusy(false);}
    }
    if(node.dataset.countingAssignee){const key=node.dataset.countingAssignee;if(node.value)countingAssignmentDrafts.set(key,node.value);else countingAssignmentDrafts.delete(key);document.querySelectorAll('[data-counting-assignee]').forEach(select=>{if(select.dataset.countingAssignee===key)select.value=node.value;});return;}
    if(node.id==='filterStore'){filters.store=node.value;refreshOrderView();}
    if(node.matches('[data-delivery-store]')){
      const selected=checkedStores(),before=deliveryItems.length;deliveryDraft.stores=selected;deliveryDirty=true;deliveryItems=deliveryItems.filter(i=>selected.includes(i.store_number));
      if(deliveryItems.length!==before)toast('已移除不属于所选门店的条码。');
      deliveryDraft.deliveryBarcodeStore='';el('deliveryBarcodeStore').innerHTML=storeOptions('','对应门店',selected);el('deliveryDraftItems').innerHTML=deliveryItemRows();
      if(!manualNumber){deliveryDraft.deliveryOrderId=suggestedDeliveryNumber(selected);el('deliveryOrderId').value=deliveryDraft.deliveryOrderId;}
    }
    if(node.closest('#deliveryForm')&&node.id){deliveryDraft[node.id]=node.value;deliveryDirty=true;}
  }catch(error){toast(error.message);}finally{if(node.type==='file')node.value='';}
});
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-action]');if(!button||isBusy)return;
  const {action,id}=button.dataset;
  try {
    if(action==='publish-counting'){
      if(employeeAccess?.user?.role!=='admin')throw new Error('只有管理员可以发布点货任务。');
      const record=records.find(row=>row.id===id),counter=countingAssignmentDrafts.get(id);if(!counter)throw new Error('请先选择这单货的点货员。');
      setBusy(true);try{await repository.publishCountingTask(id,counter,record?.revision);countingAssignmentDrafts.delete(id);await finishSave('点货任务已发布，已开始计时。');}finally{setBusy(false);}
    }
    if(action==='complete-counting'&&window.confirm('确认这单货已全部点完？完成后将结束计时。')){
      if(employeeAccess?.user?.role!=='counter')throw new Error('只有负责人可以完成点货任务。');
      const record=records.find(row=>row.id===id);setBusy(true);try{await repository.completeCountingTask(id,record?.counting_task?.id);await finishSave('点货任务已完成，计时已结束。');}finally{setBusy(false);}
    }
    if(action==='assign-task'){setBusy(true);try{const order=deliveries.find(row=>row.id===id),select=document.querySelector(`[data-task-driver="${id}"]`);await repository.assignTask(id,select?.value||'',order?.task?.revision??null);await finishSave('送货任务已关联到员工账号。');}finally{setBusy(false);}}
    if(action==='accept-task')await changeDriverTask(id,'accept');
    if(action==='complete-task-stop'&&window.confirm('确认已完成此门店送货？将保存本站用时。'))await changeDriverTask(id,'complete-stop',{store_number:Number(button.dataset.store)});
    if(action==='driver-scan')openDriverScanner(id,Number(button.dataset.store));
    if(action==='navigate'){
      if(staffMode&&!employeeAccess.canPage(button.dataset.page))throw new Error('当前岗位不能打开这个面板。');
      if(button.dataset.page===page)return;if(!discardCurrent()||!closeDialog())return;setBusy(true);
      try{await refresh();resetReceipt();deliveryDraft={};deliveryItems=[];deliveryDirty=false;manualNumber=false;page=button.dataset.page;render();window.scrollTo?.({top:0,left:0,behavior:'auto'});}finally{setBusy(false);}
    }
    if(action==='reset-receipt'){
      if(receiptDirty&&!window.confirm('确定放弃尚未保存的收货资料吗？'))return;setBusy(true);
      try{await refresh();resetReceipt();render();}finally{setBusy(false);}
    }
    if(action==='clear-filters'){filters={supplier:'',store:''};render();}
    if(action==='remove-file'){const f=receiptFiles.find(f=>f.meta.id===id);if(f){receiptFiles=receiptFiles.filter(f=>f.meta.id!==id);receiptDirty=true;el(f.meta.kind==='photo'?'photoPreview':'documentPreview').innerHTML=draftFiles(f.meta.kind);hydrateImages();}}
    if(action==='detail')detail(id);
    if(action==='edit-receipt'){
      if(!discardCurrent())return;setBusy(true);
      try{const r=await repository.read('receipts',id);if(!r)throw new Error('记录已删除，请刷新。');restoreReceiptEditor(r);page='receiving';modalRevision=null;previewSequence++;el('modal').close();render();el('supplier')?.focus?.({preventScroll:true});el('receivingPage')?.scrollIntoView?.({block:'start'});}finally{setBusy(false);}
    }
    if(action==='delete-receipt'&&window.confirm('确定删除这笔收货记录及全部附件吗？此操作无法恢复。')){
      if(receiptDirty&&editing?.id===id&&!discardCurrent())return;setBusy(true);try{await repository.deleteReceipt(id,modalRevision?.revision);if(editing?.id===id)resetReceipt();records=records.filter(r=>r.id!==id);el('modal').close();modalRevision=null;await finishSave('收货记录及附件已删除。');}finally{setBusy(false);}
    }
    if(action==='close-dialog')closeDialog();
    if(action==='close-image'){previewSequence++;el('imageDialog').close();}
    if(action==='plates')platesDialog();
    if(action==='backups')backupsDialog();
    if(action==='export-backup')await exportBackup();
    if(action==='export-local-backup')await exportLocalBackup();
    if(action==='restore-backup')await restoreSelectedBackup();
    if(action==='scan-qr')scanDeliveryQr();
    if(action==='add-barcode'){
      addCurrentBarcode();
    }
    if(action==='remove-barcode'){deliveryItems.splice(Number(button.dataset.index),1);deliveryDirty=true;el('deliveryDraftItems').innerHTML=deliveryItemRows();}
    if(action==='delete-delivery'&&window.confirm('确定删除这张送货单吗？此操作无法恢复。')){setBusy(true);try{await repository.deleteDelivery(id);deliveries=deliveries.filter(d=>d.id!==id);await finishSave('送货单已删除。');}finally{setBusy(false);}}
    if(action==='download'||action==='image')await fileAction(id,action==='image');
  }catch(error){toast(error.message);}
});
document.addEventListener('submit',async event=>{
  if(event.target.dataset?.driverScan){event.preventDefault();if(!isBusy){const form=event.target;try{await changeDriverTask(form.dataset.driverScan,'scan',{store_number:Number(form.dataset.store),barcode:String(new FormData(form).get('barcode')||'')});}catch(error){const node=form.querySelector('[data-driver-error]');if(node?.isConnected)node.textContent=error.message;else toast(error.message);}}return;}
  if(!['receiptForm','deliveryForm','plateForm'].includes(event.target.id))return;event.preventDefault();if(isBusy||!repository)return;
  const form=event.target, values=new FormData(form),value=id=>String(values.get(id)??'');
  const errorNode=el(form.id==='receiptForm'?'receiptError':form.id==='deliveryForm'?'deliveryError':'plateError');errorNode.textContent='';
  if(form.id==='deliveryForm'&&el('deliveryBarcode').value.trim()){errorNode.textContent='请先将当前输入的条码添加到门店，再保存送货单。';el('deliveryBarcode').focus?.();return;}
  setBusy(true);
  try{
    if(form.id==='receiptForm'){
      const saved=await repository.saveReceipt({id:editing?.id,supplier_name:value('supplier'),store_number:value('store'),boxes:value('boxes'),pallets:value('pallets'),guia_amount:value('guia'),factura_amount:value('factura'),notes:value('notes'),files:receiptFiles.map(f=>f.meta)},editing?.revision??null,receiptFiles.filter(f=>f.blob).map(f=>({id:f.meta.id,blob:f.blob})));
      records=[saved,...records.filter(r=>r.id!==saved.id)];resetReceipt();await finishSave(cloudMode?'收货资料和附件已保存到服务器。':'收货资料和附件已保存到此浏览器。');
    }
    if(form.id==='plateForm'){const saved=await repository.savePlate(value('vehiclePlateInput'));plates=[...plates,saved].sort((a,b)=>a.plate_number.localeCompare(b.plate_number));let refreshed=true;try{await refresh();}catch{refreshed=false;}platesDialog();const select=el('deliveryPlate');if(select)select.innerHTML='<option value="">请选择车牌</option>'+plates.map(p=>`<option value="${p.id}" ${p.id===deliveryDraft.deliveryPlate?'selected':''}>${html(p.plate_number)}</option>`).join('');changed();toast(refreshed?'车牌已添加。':'车牌已保存，列表暂时无法刷新，请重新打开页面。');}
    if(form.id==='deliveryForm'){
      const plate=plates.find(p=>p.id===value('deliveryPlate'));
      const saved=await repository.saveDelivery({delivery_number:value('deliveryOrderId'),driver_name:staffMode?(activeDrivers().find(person=>person.id===value('deliveryDriver'))?.name||''):value('deliveryDriver'),...(staffMode?{driver_account_id:value('deliveryDriver')}:{}),vehicle_plate_id:value('deliveryPlate'),vehicle_plate:plate?.plate_number??'',stores:checkedStores(),items:deliveryItems,notes:value('deliveryNotes')});
      deliveries=[saved,...deliveries];deliveryDraft={};deliveryItems=[];deliveryDirty=false;manualNumber=false;await finishSave(cloudMode?'送货单已保存到服务器。':'送货单已保存到此浏览器。');
    }
  }catch(error){errorNode.textContent=error.message;}finally{setBusy(false);}
});
document.addEventListener('keydown',event=>{if(event.key!=='Enter'||event.isComposing||!['deliveryBarcode','deliveryQuantity'].includes(event.target.id))return;event.preventDefault();if(isBusy)return;try{addCurrentBarcode();}catch(error){el('deliveryError').textContent=error.message;}});
el('modal').addEventListener('cancel',event=>{event.preventDefault();closeDialog();});
el('imageDialog').addEventListener('close',()=>{previewSequence++;if(imagePreviewURL)URL.revokeObjectURL(imagePreviewURL);imagePreviewURL=null;activeImageId=null;});
window.addEventListener('beforeunload',event=>{if(receiptDirty||deliveryDirty||plateDirty||hasDriverDraft()||isBusy){event.preventDefault();event.returnValue='';}});
window.addEventListener('pagehide',()=>{clearInterval(syncTimer);clearInterval(taskTimer);qrReader?.close();driverQrReader?.close();previewSequence++;releaseImages();if(imagePreviewURL)URL.revokeObjectURL(imagePreviewURL);imagePreviewURL=null;});
document.addEventListener('visibilitychange',()=>{if(document.hidden){qrReader?.pause();driverQrReader?.pause();}else void pollCloud();});
window.addEventListener('pageshow',event=>{if(!event.persisted)return;if(cloudMode&&repository){syncTimer=setInterval(()=>void pollCloud(),10000);if(staffMode)taskTimer=setInterval(updateTaskTimers,1000);void pollCloud();}hydrateImages();if(el('imageDialog').open&&activeImageId)void fileAction(activeImageId,true).catch(error=>toast(error.message));});
async function externalChange(){
  if(!repository||(staffMode&&!employeeAccess?.user))return;
  try{
    if(receiptDirty||deliveryDirty||plateDirty||hasDriverDraft()||isBusy){toast('另一页面更新了资料，请保存前重新核对；旧版本记录会被拦截。');return;}
    const detailId=el('modal').open?modalRevision?.id:null;await refresh();fatal='';
    if(receiptDirty||deliveryDirty||plateDirty||hasDriverDraft()||isBusy){toast('另一页面的资料已更新，当前未保存内容已保留；保存前请重新核对。');return;}
    if(editing){const current=records.find(r=>r.id===editing.id);if(current)restoreReceiptEditor(current);else{resetReceipt();toast('当前编辑的记录已在另一页面删除。');}}
    render();
    if(detailId&&el('modal').open&&modalRevision?.id===detailId){if(records.some(r=>r.id===detailId))detail(detailId);else{closeDialog();toast('这笔记录已在另一页面删除。');}}
  }catch(error){toast(error.message);}
};
if(channel)channel.onmessage=externalChange;
async function pollCloud(){
  if(!cloudMode||!repository||document.hidden||polling||isBusy)return;
  polling=true;
  try{const revision=await repository.version();if(revision!==seenRevision){
    if(receiptDirty||deliveryDirty||plateDirty||hasDriverDraft()||el('modal').open||el('qrDialog').open){if(notifiedRevision!==revision){notifiedRevision=revision;toast('其他设备更新了资料，当前填写内容已保留；保存前请重新核对。');}}
    else await externalChange();
  }}catch{}finally{polling=false;}
}
window.addEventListener('online',()=>void pollCloud());
async function changeDriverTask(id,action,details={}){
  if(!staffMode||employeeAccess.user?.role!=='driver'||isBusy)return;const order=deliveries.find(row=>row.id===id);if(!order?.task)throw new Error('任务不存在，请刷新后重试。');setBusy(true);
  try{const result=await repository.taskAction(id,action,order.task.revision,details);if(action==='scan')driverScanDrafts.delete(id+':'+details.store_number);const item=order.items.find(item=>item.barcode.toUpperCase()===String(details.barcode||'').trim().toUpperCase());await finishSave(action==='scan'?(result.repeated?'这批货已加入清单，没有重复增加箱数。':'已把这批 '+(item?.quantity||0)+' 箱加入 '+storeLabel(details.store_number)+' 清单。'):action==='accept'?'已接受任务并开始计时。':result.delivery.task.status==='completed'?'全部门店已完成，整单计时已结束。':'本门店已完成，下一门店开始计时。');}finally{setBusy(false);}
}
function openDriverScanner(id,store){
  if(!staffMode||!isPhoneDevice()||employeeAccess.user?.role!=='driver')return;driverScanContext={id,store};
  driverQrReader??=new MobileQrScanner(el('qrDialog'),barcode=>{const context=driverScanContext;if(context)void changeDriverTask(context.id,'scan',{store_number:context.store,barcode}).catch(error=>toast(error.message));});
  el('qrDialog').querySelector('.qr-modal > .hint').textContent='扫描已登记的单据或批次编号，核对送达门店后加入该批全部箱数。';driverQrReader.open();
}
async function openWorkspace(){
  fatal='';page=staffMode&&employeeAccess.user.role==='driver'?'delivery':staffMode&&employeeAccess.user.role==='counter'?'orders':'receiving';try{repository=cloudMode?new RemoteRepository(undefined,syncStatusChanged):await openLocalDatabase();if(staffMode){repository.staffMode=true;repository.onSessionExpired=()=>void employeeAccess.expired();}await refresh();}catch(error){fatal=error.message;}render();
  clearInterval(syncTimer);clearInterval(taskTimer);if(cloudMode&&repository){syncTimer=setInterval(()=>void pollCloud(),10000);if(staffMode)taskTimer=setInterval(updateTaskTimers,1000);}
}
async function boot(){
  if(staffMode){employeeAccess=new EmployeeAccess({onReady:openWorkspace,onChanged:async()=>{if(repository){await refresh();render();}},onSignedOut:async()=>{clearInterval(syncTimer);clearInterval(taskTimer);repository?.close();repository=null;records=[];deliveries=[];plates=[];resetReceipt();deliveryDraft={};deliveryItems=[];deliveryDirty=false;driverScanDrafts.clear();countingAssignmentDrafts.clear();announcedTasks.clear();document.title='NEWTREE';filters={supplier:'',store:''};seenRevision=null;notifiedRevision=null;qrReader?.close();driverQrReader?.close();driverScanContext=null;releaseImages();previewSequence++;el('modal').close();el('modal').replaceChildren();el('imageDialog').close();el('imageDialog').replaceChildren();if(imagePreviewURL)URL.revokeObjectURL(imagePreviewURL);imagePreviewURL=null;activeImageId=null;clearTimeout(toastTimer);el('toast').textContent='';el('toast').classList.remove('show');isBusy=false;},canLeave:()=>!isBusy&&discardCurrent()&&closeDialog()});
    try{if(!await employeeAccess.start())return;}catch(error){employeeAccess.loginPage();const node=document.querySelector('[data-employee-error]');if(node)node.textContent=error.message;return;}
  }
  await openWorkspace();
}
void boot();
