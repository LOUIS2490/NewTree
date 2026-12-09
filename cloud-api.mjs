import { receiptRecord, deliveryRecord, plateRecord, fileMetadata, FILE_LIMIT, ValidationError } from './model.mjs';
import { BACKUP_STORES, backupState, validateSnapshotMetadata } from './backup.mjs';
import { handleStaffRoutes,resolveStaffActor,StaffError } from './staff-auth.mjs';
import { createDeliveryTask,advanceDeliveryTask } from './delivery-task.mjs';
import { createCountingTask,completeCountingTask } from './counting-task.mjs';

const JSON_LIMIT=16*1024*1024, STATE_LIMIT=6*1024*1024, DAY=86400000;
const encoder=new TextEncoder();
class ApiError extends Error { constructor(status,message){super(message);this.status=status;} }
function check(value,message,status=400){if(!value)throw new ApiError(status,message);}
function identifier(value){check(typeof value==='string'&&value.length>0&&value.length<=100&&!/[\u0000-\u001f]/.test(value),'资料编号无效。');return value;}
function uuid(value){check(typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),'请求编号无效。');return value;}
export async function sha256(value){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',value))].map(n=>n.toString(16).padStart(2,'0')).join('');}
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const empty=()=>Object.fromEntries(BACKUP_STORES.map(name=>[name,[]]));
function publicState(state){return Object.fromEntries(BACKUP_STORES.map(name=>[name,state[name].map(row=>name==='files'?(({object_key,sha256,...meta})=>meta)(row):row)]));}
function stmt(db,sql,...args){return db.prepare(sql).bind(...args);}
async function bytes(request,limit){
  check(!request.headers.get('content-length')||Number(request.headers.get('content-length'))<=limit,'上传内容超过大小限制。',413);
  check(request.body,'请求内容为空。');
  const reader=request.body.getReader(),chunks=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit){await reader.cancel();throw new ApiError(413,'上传内容超过大小限制。');}chunks.push(value);}}finally{reader.releaseLock();}
  const result=new Uint8Array(size);let offset=0;for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length;}return result;
}
async function readJson(request){check(request.headers.get('content-type')?.split(';')[0]==='application/json','请求格式无效。');try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await bytes(request,JSON_LIMIT)));}catch(error){if(error instanceof ApiError)throw error;throw new ApiError(400,'请求资料格式无效。');}}
async function load(db,owner){
  await stmt(db,'INSERT OR IGNORE INTO nt_spaces (owner) VALUES (?)',owner).run();
  const result=await db.batch([stmt(db,'SELECT revision FROM nt_spaces WHERE owner=?',owner),stmt(db,'SELECT kind,payload FROM nt_records WHERE owner=? ORDER BY kind,id',owner)]);
  const state=empty();for(const row of result[1].results){check(BACKUP_STORES.includes(row.kind),'服务器资料类型异常。',500);state[row.kind].push(JSON.parse(row.payload));}
  return {state,revision:result[0].results[0].revision};
}
async function operation(db,owner,id,hash=null,actor=null){const row=await stmt(db,'SELECT hash,response,actor_id,actor_role FROM nt_operations WHERE owner=? AND id=?',owner,id).first();if(!row)return null;if(actor&&actor.role!=='admin')check(row.actor_id===actor.id&&row.actor_role===actor.role,'不能读取其他岗位或员工的操作记录。',403);check(!hash||row.hash===hash,'同一请求编号不能用于不同资料。',409);return JSON.parse(row.response);}
function equal(a,b){return JSON.stringify(a)===JSON.stringify(b);}
function ensureAppendOnly(before,after){
  for(const name of BACKUP_STORES){const wanted=new Map(after[name].map(row=>[row.id,row]));for(const row of before[name]){const one=empty(),two=empty();one[name]=[row];two[name]=wanted.has(row.id)?[wanted.get(row.id)]:[];check(backupState(one)===backupState(two),'恢复不能覆盖或删除现有资料。',409);}}
}
function chunkRows(rows){const groups=[];let group=[],size=2;for(const row of rows){const length=encoder.encode(JSON.stringify(row)).length;check(length<=500000,'单笔资料过大，请减少本次条码或附件信息。',413);if(size+length>500000&&group.length){groups.push(group);group=[];size=2;}group.push(row);size+=length+1;}if(group.length)groups.push(group);return groups;}
async function upload(request,env,owner){
  let meta;try{meta=JSON.parse(decodeURIComponent(request.headers.get('x-newtree-file')||''));}catch{throw new ApiError(400,'附件信息无效。');}
  identifier(meta.id);const clean={...fileMetadata({name:meta.original_name,size:meta.size_bytes,type:meta.mime_type},meta.kind),id:meta.id};check(equal(clean,meta),'附件信息无效。');
  const token=uuid(request.headers.get('x-newtree-upload')),digest=request.headers.get('x-content-sha256');check(/^[0-9a-f]{64}$/.test(digest||''),'附件校验码无效。');
  const db=env.DB,existing=await stmt(db,'SELECT * FROM nt_uploads WHERE owner=? AND token=?',owner,token).first();
  if(existing){check(existing.digest===digest&&existing.meta===JSON.stringify(clean),'上传编号与附件不一致。',409);if(['ready','live'].includes(existing.status)&& (existing.status==='live'||existing.expires>Date.now()))return json({upload_token:token});check(existing.status==='pending'&&existing.expires>Date.now(),'这份临时附件已过期，请重新选择文件。',409);}
  const content=await bytes(request,FILE_LIMIT);check(content.length===meta.size_bytes&&await sha256(content)===digest,'附件上传不完整或校验失败，请重试。');
  const key=existing?.object_key||`files/${await sha256(encoder.encode(owner))}/${token}`;
  if(!existing)await stmt(db,"INSERT INTO nt_uploads (owner,token,object_key,meta,digest,status,expires) VALUES (?,?,?,?,?,'pending',?)",owner,token,key,JSON.stringify(clean),digest,Date.now()+DAY).run();
  // Keys are immutable: a token can only ever carry this exact metadata/hash.
  await env.BUCKET.put(key,content,{httpMetadata:{contentType:clean.mime_type},sha256:Uint8Array.from(digest.match(/../g),v=>parseInt(v,16)).buffer});
  const ready=await stmt(db,"UPDATE nt_uploads SET status='ready',expires=? WHERE owner=? AND token=? AND status='pending'",Date.now()+DAY,owner,token).run();
  if(!ready.meta.changes){const row=await stmt(db,'SELECT status FROM nt_uploads WHERE owner=? AND token=?',owner,token).first();check(row&&['ready','live'].includes(row.status),'临时附件已失效，请重新上传。',409);}
  return json({upload_token:token});
}
async function mutate(request,env,owner,context=null){
  const body=await readJson(request),id=uuid(body.operation_id),hash=await sha256(encoder.encode(JSON.stringify(body))),actor=context?.actor;
  if(actor){const allowed=actor.role==='admin'?['save-receipt','delete-receipt','save-delivery','delete-delivery','save-plate','restore','assign-task','publish-counting']:actor.role==='receiving'?['save-receipt']:actor.role==='counter'?['complete-counting']:actor.role==='driver'?['task-action']:[];check(allowed.includes(body.action),'当前岗位没有这项操作权限。',403);}
  const previous=await operation(env.DB,owner,id,hash,actor);if(previous)return json(previous);
  const {state,revision}=await load(env.DB,owner),before=publicState(state);let next=structuredClone(state),result;
  const input=body.input;
  if(body.action==='save-receipt'){
    check(input&&typeof input==='object','收货资料无效。');const existing=state.receipts.find(r=>r.id===input.id);
    check(body.revision===null?!existing:existing?.revision===body.revision,'这笔记录已在其他设备修改或删除，请重新打开后再操作。',409);
    if(actor?.role==='receiving'&&existing)check(existing.created_by===actor.id,'只能修改自己建立的收货记录及附件。',403);
    const record=receiptRecord(input,existing||null);if(!existing){record.id=uuid(input.id);if(actor){record.created_by=actor.id;record.created_by_name=actor.name;}}
    const old=new Map((existing?.files||[]).map(file=>[file.id,file]));for(const meta of record.files)if(old.has(meta.id))check(equal(meta,old.get(meta.id)),'已有附件信息不能修改。');
    next.receipts=next.receipts.filter(r=>r.id!==record.id);next.receipts.push(record);
    next.files=next.files.filter(f=>f.owner_id!==record.id||record.files.some(meta=>meta.id===f.id));
    for(const meta of record.files)if(!old.has(meta.id)){check(!next.files.some(f=>f.id===meta.id),'附件编号已存在。',409);next.files.push({...meta,owner_id:record.id});}result=record;
  }else if(body.action==='delete-receipt'){
    const existing=state.receipts.find(r=>r.id===identifier(input.id));check(existing?.revision===body.revision,'记录已变化，请重新打开后再删除。',409);
    check(existing.counting_task?.status!=='in_progress','这单货正在点货，完成任务后才能删除。',409);
    next.receipts=next.receipts.filter(r=>r.id!==input.id);next.files=next.files.filter(f=>f.owner_id!==input.id);result=true;
  }else if(body.action==='publish-counting'){
    check(actor?.role==='admin','只有管理员可以发布点货任务。',403);
    const record=next.receipts.find(row=>row.id===identifier(input.id));check(record,'收货订单不存在。',404);
    check(record.revision===input.receipt_revision,'订单已更新，请刷新后再发布。',409);check(!record.counting_task,'这单货已安排点货，不能重复发布。',409);
    const counter=await stmt(env.DB,"SELECT id,name,role,active FROM nt_staff_users WHERE id=? AND role='counter' AND active=1",identifier(input.counter_account_id)).first();check(counter,'请选择已启用的点货员账号。');
    record.counting_task=createCountingTask(actor,{...counter,active:true});record.revision++;record.updated_at=record.counting_task.published_at;result=record;
  }else if(body.action==='complete-counting'){
    const record=next.receipts.find(row=>row.id===identifier(input.id));check(record?.counting_task,'点货任务不存在。',404);
    check(record.counting_task.assignee_id===actor?.id,'只能完成分配给自己的点货任务。',403);
    const repeated=record.counting_task.status==='completed';record.counting_task=completeCountingTask(record.counting_task,actor,input.task_id);
    if(!repeated){record.revision++;record.updated_at=record.counting_task.completed_at;}result={receipt:record,repeated};
  }else if(body.action==='save-delivery'){
    let driver=null;if(actor){driver=await stmt(env.DB,"SELECT id,name,role,active FROM nt_staff_users WHERE id=? AND role='driver' AND active=1",identifier(input.driver_account_id)).first();check(driver,'请选择已启用的送货员账号。');}
    const record={...deliveryRecord({...input,...(driver?{driver_name:driver.name}:{})}),id:uuid(input.id)};check(!state.deliveries.some(r=>r.id===record.id||r.number_key===record.number_key),'送货单编号已存在，请重新核对。',409);if(driver)record.task=createDeliveryTask(record,actor,{...driver,active:true});next.deliveries.push(record);result=record;
  }else if(body.action==='assign-task'){
    const record=next.deliveries.find(row=>row.id===identifier(input.id));check(record,'送货单不存在。',404);check(!record.task||record.task.status==='assigned','进行中或已完成的任务不能重新分配。',409);check((record.task?.revision??null)===input.task_revision,'任务已更新，请刷新后重新核对。',409);
    const driver=await stmt(env.DB,"SELECT id,name,role,active FROM nt_staff_users WHERE id=? AND role='driver' AND active=1",identifier(input.driver_account_id)).first();check(driver,'请选择已启用的送货员账号。');const revision=record.task?.revision||0;record.task=createDeliveryTask(record,actor,{...driver,active:true});record.task.revision=revision+1;record.driver_name=driver.name;result=record;
  }else if(body.action==='task-action'){
    const record=next.deliveries.find(row=>row.id===identifier(input.id));check(record?.task,'送货任务不存在。',404);check(record.task.assignee_id===actor?.id,'只能操作分配给自己的送货任务。',403);const before=record.task.revision;record.task=advanceDeliveryTask(record,actor,input.action,{revision:input.task_revision,store_number:input.store_number,barcode:input.barcode});result={delivery:record,repeated:record.task.revision===before};
  }else if(body.action==='delete-delivery'){
    identifier(input.id);next.deliveries=next.deliveries.filter(r=>r.id!==input.id);result=true;
  }else if(body.action==='save-plate'){
    const record={...plateRecord(input.value),id:uuid(input.id)};check(!state.plates.some(r=>r.id===record.id||r.plate_key===record.plate_key),'车牌已存在。',409);next.plates.push(record);result=record;
  }else if(body.action==='restore'){
    check(body.cloud_revision===revision&&body.expected===backupState(before),'校验后服务器资料已变化，请重新选择备份并核对。',409);
    next=validateSnapshotMetadata(body.result);ensureAppendOnly(before,next);if(actor){for(const [rows,key,role,label] of [[next.deliveries,'task','driver','司机'],[next.receipts,'counting_task','counter','点货员']]){const assigned=[...new Set(rows.filter(row=>row[key]?.status==='in_progress').map(row=>row[key].assignee_id))];const users=assigned.length?(await stmt(env.DB,'SELECT id FROM nt_staff_users WHERE active=1 AND role=? AND id IN (SELECT value FROM json_each(?))',role,JSON.stringify(assigned)).all()).results:[];check(users.length===assigned.length,`备份含无法关联到当前有效${label}的进行中任务，请先核对员工账号。`);}}result=Object.fromEntries(BACKUP_STORES.map(name=>[name,next[name].length-state[name].length]));
  }else throw new ApiError(400,'操作类型无效。');
  const validated=validateSnapshotMetadata(publicState(next));
  check(encoder.encode(JSON.stringify(validated)).length<=STATE_LIMIT,'当前云端版本最多保存 6 MB 记录信息（不含附件原件）。请先导出备份并联系维护人员扩容。',413);
  // Reattach server-only object references. Clients cannot choose arbitrary R2 keys.
  const oldFiles=new Map(state.files.map(f=>[f.id,f])),tokens=[];
  check(!body.new_files||Array.isArray(body.new_files),'附件上传信息无效。');
  const newReferences=new Map((body.new_files||[]).map(f=>[identifier(f.id),uuid(f.upload_token)]));
  const needed=validated.files.filter(file=>!oldFiles.has(file.id));
  const stagedTokens=needed.map(file=>{check(newReferences.has(file.id),'新附件尚未完整上传，请重试。');return newReferences.get(file.id);});
  check(new Set(stagedTokens).size===stagedTokens.length,'附件上传编号重复。');
  const uploads=stagedTokens.length?(await stmt(env.DB,'SELECT * FROM nt_uploads WHERE owner=? AND token IN (SELECT value FROM json_each(?))',owner,JSON.stringify(stagedTokens)).all()).results:[];
  const byToken=new Map(uploads.map(row=>[row.token,row]));
  validated.files=validated.files.map(file=>{
    if(oldFiles.has(file.id)){const old=oldFiles.get(file.id);check(equal(publicState({ ...empty(),files:[old]}).files[0],file),'已有附件不可替换。',409);return old;}
    const token=newReferences.get(file.id),row=byToken.get(token),{owner_id,...meta}=file;
    check(row&&row.status==='ready'&&row.expires>Date.now()&&equal(JSON.parse(row.meta),meta),'新附件尚未完整上传或已过期，请重试。',409);tokens.push(token);return {...file,object_key:row.object_key,sha256:row.digest};
  });
  check(encoder.encode(JSON.stringify(validated)).length<=STATE_LIMIT,'云端记录信息达到当前容量上限，请先导出备份并联系维护人员扩容。',413);
  const removed=state.files.filter(file=>!validated.files.some(row=>row.id===file.id)).map(file=>file.object_key);
  const response={result,revision:revision+1},token=crypto.randomUUID(),now=Date.now(),db=env.DB;
  const guard='EXISTS (SELECT 1 FROM nt_spaces WHERE owner=? AND write_token=?)';
  const actorGuard=actor?' AND EXISTS (SELECT 1 FROM nt_staff_users member JOIN nt_staff_sessions session ON session.user_id=member.id WHERE member.id=? AND member.active=1 AND member.auth_version=? AND member.role=? AND session.token_hash=? AND session.auth_version=member.auth_version AND session.expires>?)':'';
  const assigneeGuard=body.action==='publish-counting'?" AND EXISTS (SELECT 1 FROM nt_staff_users WHERE id=? AND active=1 AND role='counter')":'';
  const statements=[stmt(db,"UPDATE nt_spaces SET revision=revision+1,write_token=? WHERE owner=? AND revision=? AND (SELECT COUNT(*) FROM nt_uploads WHERE owner=? AND token IN (SELECT value FROM json_each(?)) AND status='ready' AND expires>?)=?"+actorGuard+assigneeGuard,token,owner,revision,owner,JSON.stringify(tokens),now,tokens.length,...(actor?[actor.id,context.authVersion,actor.role,context.sessionHash,now]:[]),...(assigneeGuard?[input.counter_account_id]:[])),stmt(db,`DELETE FROM nt_records WHERE owner=? AND ${guard}`,owner,owner,token)];
  const rows=BACKUP_STORES.flatMap(kind=>validated[kind].map(row=>({kind,id:row.id,payload:JSON.stringify(row)})));
  for(const group of chunkRows(rows))statements.push(stmt(db,`INSERT INTO nt_records (owner,kind,id,payload) SELECT ?,json_extract(value,'$.kind'),json_extract(value,'$.id'),json_extract(value,'$.payload') FROM json_each(?) WHERE ${guard}`,owner,JSON.stringify(group),owner,token));
  statements.push(stmt(db,`UPDATE nt_uploads SET status='live' WHERE owner=? AND token IN (SELECT value FROM json_each(?)) AND ${guard}`,owner,JSON.stringify(tokens),owner,token));
  statements.push(stmt(db,`UPDATE nt_uploads SET status='garbage',expires=? WHERE owner=? AND object_key IN (SELECT value FROM json_each(?)) AND ${guard}`,now+DAY,owner,JSON.stringify(removed),owner,token));
  statements.push(stmt(db,`INSERT INTO nt_operations (owner,id,hash,response,actor_id,actor_role) SELECT ?,?,?,?,?,? WHERE ${guard}`,owner,id,hash,JSON.stringify(response),actor?.id||null,actor?.role||null,owner,token));
  const committed=await db.batch(statements);
  if(!committed[0].meta.changes){const duplicate=await operation(db,owner,id,hash,actor);if(duplicate)return json(duplicate);throw new ApiError(409,'其他设备刚更新了资料，或附件已过期。请刷新并核对后重试；本次未覆盖资料。');}
  return json(response);
}
// Activity-driven, bounded cleanup. A claimed object can never be attached to a
// record; failed R2 deletes retain their queue entry for a later retry.
export async function cleanupUploads(env,owner,now=Date.now()){
  const rows=(await stmt(env.DB,"SELECT token,object_key FROM nt_uploads WHERE owner=? AND status!='live' AND expires<? LIMIT 5",owner,now).all()).results;
  for(const row of rows){const claimed=await stmt(env.DB,"UPDATE nt_uploads SET status='deleting' WHERE owner=? AND token=? AND status!='live' AND expires<?",owner,row.token,now).run();if(!claimed.meta.changes)continue;try{await env.BUCKET.delete(row.object_key);await stmt(env.DB,"DELETE FROM nt_uploads WHERE owner=? AND token=? AND status='deleting'",owner,row.token).run();}catch{console.error('NewTree: attachment cleanup deferred');}}
}
let lastCleanup=0;
export async function handleCloudApi(request,env,ctx={}){
  try{
    let owner=request.headers.get('oai-authenticated-user-id'),context=null;
    const staffMode=env.EMPLOYEE_AUTH_ENABLED==='1';
    const url=new URL(request.url),origin=request.headers.get('origin');check(!origin||origin===url.origin,'不允许跨站操作。',403);
    check(request.headers.get('sec-fetch-site')!=='cross-site','不允许跨站操作。',403);
    if(!['GET','HEAD'].includes(request.method))check(request.headers.get('x-newtree-request')==='1','请求校验失败，请重新打开页面。',403);
    check(env.DB&&env.BUCKET,'云端资料库尚未连接，请稍后重试。',503);
    if(staffMode){const response=await handleStaffRoutes(request,env);if(response)return response;context=await resolveStaffActor(request,env);check(context,'请使用公司账号和密码登录。',401);owner=context.company.space_owner;}
    else check(owner&&owner.length<=200,'访问已失效，请重新打开网址并使用同一个 ChatGPT 账号。',401);
    if(Date.now()-lastCleanup>60000&&ctx.waitUntil){lastCleanup=Date.now();ctx.waitUntil(cleanupUploads(env,owner).catch(()=>console.error('NewTree: cleanup unavailable')));}
    if(request.method==='GET'&&url.pathname==='/api/state'){const {state,revision}=await load(env.DB,owner),data=publicState(state);if(context){check(!url.searchParams.has('backup')||context.actor.role==='admin','只有管理员可以下载整套备份。',403);if(context.actor.role==='driver'){data.receipts=[];data.files=[];data.plates=[];data.deliveries=data.deliveries.filter(row=>row.task?.assignee_id===context.actor.id);}else if(context.actor.role==='receiving'){data.deliveries=[];data.plates=[];}else if(context.actor.role==='counter'){data.receipts=data.receipts.filter(row=>row.counting_task?.assignee_id===context.actor.id);const visible=new Set(data.receipts.map(row=>row.id));data.files=data.files.filter(row=>visible.has(row.owner_id));data.deliveries=[];data.plates=[];}}return json({...data,cloud_revision:revision,server_time:new Date().toISOString()});}
    if(request.method==='GET'&&url.pathname==='/api/version'){const row=await stmt(env.DB,'SELECT revision FROM nt_spaces WHERE owner=?',owner).first();return json({revision:row?.revision||0,server_time:new Date().toISOString()});}
    if(request.method==='GET'&&url.pathname.startsWith('/api/operations/'))return json({operation:await operation(env.DB,owner,uuid(url.pathname.slice('/api/operations/'.length)),null,context?.actor)});
    if(request.method==='POST'&&url.pathname==='/api/uploads'){check(!context||['admin','receiving'].includes(context.actor.role),'当前岗位不能上传收货附件。',403);return await upload(request,env,owner);}
    if(request.method==='POST'&&url.pathname==='/api/mutate')return await mutate(request,env,owner,context);
    if(request.method==='GET'&&url.pathname.startsWith('/api/files/')){
      check(!context||['admin','receiving','counter'].includes(context.actor.role),'当前岗位不能读取收货附件。',403);
      const id=identifier(decodeURIComponent(url.pathname.slice('/api/files/'.length))),row=await stmt(env.DB,"SELECT payload FROM nt_records WHERE owner=? AND kind='files' AND id=?",owner,id).first();check(row,'附件已删除，请刷新后重试。',404);
      const file=JSON.parse(row.payload);
      if(context?.actor.role==='counter'){const receipt=await stmt(env.DB,"SELECT payload FROM nt_records WHERE owner=? AND kind='receipts' AND id=?",owner,file.owner_id).first();check(receipt&&JSON.parse(receipt.payload).counting_task?.assignee_id===context.actor.id,'只能读取分配给自己的点货订单附件。',403);}
      const object=await env.BUCKET.get(file.object_key);check(object&&object.size===file.size_bytes,'附件暂时无法读取，请稍后重试。',503);
      return new Response(object.body,{headers:{'Content-Type':file.mime_type,'Content-Length':String(file.size_bytes),'Content-Disposition':`attachment; filename*=UTF-8''${encodeURIComponent(file.original_name)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Content-SHA256':file.sha256}});
    }
    throw new ApiError(404,'接口不存在。');
  }catch(error){if(error instanceof ApiError||error instanceof StaffError)return json({error:error.message},error.status);if(error instanceof ValidationError)return json({error:error.message},400);console.error('NewTree: storage request failed');return json({error:'服务器暂时无法完成操作，请稍后重试。未确认保存前请保留当前表单。'},503);}
}
