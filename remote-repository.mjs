import { newId, must } from './model.mjs';
import { BACKUP_STORES, validateBackupSnapshot } from './backup.mjs';

async function contentHash(blob){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))].map(n=>n.toString(16).padStart(2,'0')).join('');}
function metadata(snapshot){return Object.fromEntries(BACKUP_STORES.map(name=>[name,snapshot[name].map(row=>{if(name!=='files')return row;const {blob,...meta}=row;return meta;})]));}
export class RemoteRepository {
  constructor(fetcher=globalThis.fetch.bind(globalThis),onStatus=()=>{}){this.fetcher=fetcher;this.onStatus=onStatus;this.cloud=true;this.cache=null;this.loading=null;this.pending=new Map();this.uploads=new Map();this.closed=false;this.staffMode=false;this.serverOffset=0;this.requests=new Set();}
  async request(path,options={}){
    must(!this.closed,'登录账号已切换，请在当前账号下重新操作。');let response;const controller=new AbortController();this.requests.add(controller);const cleanup=setTimeout(()=>this.requests.delete(controller),90000);cleanup?.unref?.();
    try{response=await this.fetcher(`/api/${path}`,{...options,credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(90000),controller.signal]),headers:{'X-NewTree-Request':'1',...options.headers}});}catch{this.requests.delete(controller);clearTimeout(cleanup);must(!this.closed,'登录账号已切换，请在当前账号下重新操作。');this.onStatus('offline');throw new Error('无法连接服务器，请检查网络。当前表单已保留；尚未确认保存，请联网后重试或刷新核对。');}
    must(!this.closed,'登录账号已切换，请在当前账号下重新操作。');
    if(!response.ok){if(response.status===401&&this.staffMode)this.onSessionExpired?.();let error;try{error=await response.json();}catch{}this.onStatus(response.status===401?'expired':'error');const failure=new Error(error?.error||(response.status===401?'访问已失效，请使用同一 ChatGPT 账号重新打开网址。':'服务器暂时无法完成操作，请保留表单后重试。'));failure.status=response.status;throw failure;}
    this.onStatus('online');return response;
  }
  async state(force=false,backup=false){
    if(!force&&this.loading)return this.loading;
    const task=this.request(backup?'state?backup=1':'state').then(response=>response.json()).then(value=>{must(!this.closed,'登录账号已切换。');this.cache=value;if(value.server_time)this.serverOffset=Date.parse(value.server_time)-Date.now();return value;});
    this.loading=task;try{return await task;}finally{if(this.loading===task)this.loading=null;}
  }
  async readWorkspace(){const state=await this.state();return ['receipts','deliveries','plates'].map(name=>state[name]);}
  async read(store,id=null){
    must(BACKUP_STORES.includes(store),'资料类型无效。');
    if(store==='files'&&id!==null){const state=await this.state(),meta=state.files.find(file=>file.id===id);if(!meta)return undefined;const response=await this.request(`files/${encodeURIComponent(id)}`),blob=await response.blob();must(blob.size===meta.size_bytes&&blob.type===meta.mime_type&&await contentHash(blob)===response.headers.get('x-content-sha256'),'附件下载校验失败，请重新下载。');must(!this.closed,'登录账号已切换。');return {...meta,blob};}
    const state=await this.state();return id===null?state[store]:state[store].find(row=>row.id===id);
  }
  async snapshot(){
    const state=await this.state(true,this.staffMode),files=[];
    for(const meta of state.files){const response=await this.request(`files/${encodeURIComponent(meta.id)}`),blob=await response.blob();must(blob.size===meta.size_bytes&&await contentHash(blob)===response.headers.get('x-content-sha256'),'附件下载校验失败，未生成备份。');files.push({...meta,blob});}
    const {revision}=await (await this.request('version')).json();must(revision===state.cloud_revision,'备份期间其他设备更新了资料，请重新下载备份。');
    return {...validateBackupSnapshot({...state,files}),cloud_revision:revision};
  }
  async upload(meta,blob){
    this.onStatus('uploading');
    must(blob instanceof Blob&&blob.size===meta.size_bytes,'附件内容缺失，请重新选择文件。');
    const digest=await contentHash(blob),key=JSON.stringify([meta,digest]);let token=this.uploads.get(key);if(!token){token=newId();this.uploads.set(key,token);}
    const response=await this.request('uploads',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-NewTree-Upload':token,'X-NewTree-File':encodeURIComponent(JSON.stringify(meta)),'X-Content-SHA256':digest},body:blob});
    return {id:meta.id,upload_token:(await response.json()).upload_token};
  }
  async write(action,body,files=[]){
    const signature=JSON.stringify([action,body]);let pending=this.pending.get(signature);
    if(!pending){must(this.pending.size===0,'上次保存结果尚未确认，请先用原表单重试，或刷新核对服务器记录后再填写新资料。');pending={operation_id:newId(),new_files:[],ids:new Map(),body:structuredClone(body)};this.pending.set(signature,pending);}
    if(pending.sent){const known=await (await this.request(`operations/${pending.operation_id}`)).json();if(known.operation){this.pending.delete(signature);this.cache=null;return known.operation.result;}}
    const requestBody=structuredClone(pending.body);
    if(['save-receipt','save-delivery','save-plate'].includes(action)&&!requestBody.input.id){requestBody.input.id=pending.recordId||=newId();}
    try{
      for(const file of files){const meta=(requestBody.input?.files||requestBody.result?.files||[]).find(row=>row.id===file.id);must(meta,'附件信息缺失。');const {owner_id,...clean}=meta;const uploaded=await this.upload(clean,file.blob);pending.ids.set(file.id,uploaded);}
      pending.new_files=[...pending.ids.values()];
    }catch(error){if(!pending.sent)this.pending.delete(signature);throw error;}
    const payload=JSON.stringify({operation_id:pending.operation_id,action,...requestBody,new_files:pending.new_files});
    let lastError,uncertain=Boolean(pending.sent);
    // A retry carries the exact same operation ID and bytes. A lost response can
    // never create a second receipt/delivery or apply the same edit twice.
    for(let attempt=0;attempt<2;attempt++){
      this.onStatus('saving');
      pending.sent=true;
      try{const response=await this.request('mutate',{method:'POST',headers:{'Content-Type':'application/json'},body:payload}),value=await response.json();must(!this.closed,'登录账号已切换。');this.pending.delete(signature);this.cache=null;return value.result;}catch(error){lastError=error;if(!error.status||error.status>=500)uncertain=true;}
      try{const value=await (await this.request(`operations/${pending.operation_id}`)).json();if(value.operation){this.pending.delete(signature);this.cache=null;return value.operation.result;}}
      catch{break;}
    }
    // If the server is reachable and confirms no commit, the user may correct
    // validation/conflict errors and submit a new request.
    try{const value=await (await this.request(`operations/${pending.operation_id}`)).json();if(value.operation){this.pending.delete(signature);this.cache=null;return value.operation.result;}if(!uncertain)this.pending.delete(signature);}catch{}
    throw lastError;
  }
  saveReceipt(input,revision=null,newFiles=[]){return this.write('save-receipt',{input,revision},newFiles);}
  deleteReceipt(id,revision){return this.write('delete-receipt',{input:{id},revision});}
  saveDelivery(input){return this.write('save-delivery',{input});}
  deleteDelivery(id){return this.write('delete-delivery',{input:{id}});}
  savePlate(value){return this.write('save-plate',{input:{value}});}
  assignTask(id,driver_account_id,task_revision=null){return this.write('assign-task',{input:{id,driver_account_id,task_revision}});}
  taskAction(id,action,task_revision,details={}){return this.write('task-action',{input:{id,action,task_revision,...details}});}
  publishCountingTask(id,counter_account_id,receipt_revision){return this.write('publish-counting',{input:{id,counter_account_id,receipt_revision}});}
  completeCountingTask(id,task_id){return this.write('complete-counting',{input:{id,task_id}});}
  async restoreBackup(plan){
    const checked=validateBackupSnapshot(plan.result),current=await this.state(true),oldFiles=new Set(current.files.map(row=>row.id));
    must(Number.isSafeInteger(plan.cloud_revision)&&current.cloud_revision===plan.cloud_revision,'校验后服务器资料已变化，请重新选择备份并核对。');
    return this.write('restore',{expected:plan.expected,cloud_revision:plan.cloud_revision,result:metadata(checked)},checked.files.filter(row=>!oldFiles.has(row.id)));
  }
  async version(){const value=await (await this.request('version')).json();if(value.server_time)this.serverOffset=Date.parse(value.server_time)-Date.now();return value.revision;}
  close(){this.closed=true;for(const controller of this.requests)controller.abort();this.requests.clear();this.pending.clear();this.uploads.clear();this.cache=null;}
}
