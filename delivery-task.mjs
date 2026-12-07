import { must, textValue, knownStore, storeLabel } from './model.mjs';

const taskStatuses=['assigned','in_progress','completed'];
function taskIdentity(value,label='员工编号'){return textValue(value,label,200,true);}
function taskTime(value){must(typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value,'任务时间格式无效。');return value;}
function taskSameKeys(value,keys){must(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key)),'任务资料字段无效。');}
export function createDeliveryTask(delivery,administrator,driver,now=new Date().toISOString()){
  must(administrator?.role==='admin'&&administrator.active!==false,'只有可用的管理员可以关联送货任务。');
  must(driver?.role==='driver'&&driver.active!==false,'请选择可用的送货员账号。');
  must(Array.isArray(delivery.stores)&&delivery.stores.length>0&&delivery.stores.every(knownStore),'送货目的门店无效。');
  const task={version:1,revision:1,assignee_id:taskIdentity(driver.id),assignee_name:textValue(driver.name,'送货员姓名',80,true),assigned_by:taskIdentity(administrator.id),assigned_at:taskTime(now),status:'assigned',started_at:null,completed_at:null,stops:delivery.stores.map(store_number=>({store_number,started_at:null,completed_at:null})),checks:[]};
  return validateDeliveryTask(task,delivery);
}
export function validateDeliveryTask(task,delivery){
  taskSameKeys(task,['version','revision','assignee_id','assignee_name','assigned_by','assigned_at','status','started_at','completed_at','stops','checks']);
  must(task.version===1&&Number.isSafeInteger(task.revision)&&task.revision>=1,'任务版本无效。');
  taskIdentity(task.assignee_id);taskIdentity(task.assigned_by);textValue(task.assignee_name,'送货员姓名',80,true);taskTime(task.assigned_at);
  must(taskStatuses.includes(task.status),'送货任务状态无效。');
  must(Array.isArray(task.stops)&&task.stops.length===delivery.stores.length,'任务门店与送货单不一致。');
  if(task.started_at!==null){taskTime(task.started_at);must(task.started_at>=task.assigned_at,'任务开始时间早于关联时间。');}
  if(task.completed_at!==null){taskTime(task.completed_at);must(task.started_at!==null&&task.completed_at>=task.started_at,'任务完成时间无效。');}
  must(task.status==='assigned'?(task.started_at===null&&task.completed_at===null):task.started_at!==null,'任务状态与开始时间不一致。');
  must((task.status==='completed')===(task.completed_at!==null),'任务状态与完成时间不一致。');
  let previousEnd=task.started_at,waiting=false;
  for(const [index,stop] of task.stops.entries()){
    taskSameKeys(stop,['store_number','started_at','completed_at']);
    must(stop.store_number===delivery.stores[index],'任务目的门店顺序不一致。');
    if(task.status==='assigned'){must(stop.started_at===null&&stop.completed_at===null,'未接受任务不能记录门店计时。');continue;}
    if(waiting){must(stop.started_at===null&&stop.completed_at===null,'不能提前开始后续门店计时。');continue;}
    must(stop.started_at===previousEnd,'门店计时起点不一致。');
    if(stop.completed_at!==null){taskTime(stop.completed_at);must(stop.completed_at>=stop.started_at,'门店完成时间无效。');previousEnd=stop.completed_at;}
    else waiting=true;
  }
  must(task.status==='assigned'||(task.status==='completed')===!waiting,'整单状态与门店完成情况不一致。');
  if(task.status==='completed')must(task.completed_at===previousEnd,'整单结束时间不一致。');
  must(Array.isArray(task.checks)&&task.checks.length<=delivery.items.length,'扫码核对记录数量无效。');
  const checked=new Set();
  for(const check of task.checks){
    taskSameKeys(check,['barcode','store_number','checked_at','checked_by']);
    const item=delivery.items.find(item=>item.barcode.toUpperCase()===String(check.barcode).toUpperCase());
    must(item&&item.barcode===check.barcode&&item.store_number===check.store_number&&!checked.has(item.barcode.toUpperCase()),'扫码核对记录与本单货物不一致。');checked.add(item.barcode.toUpperCase());
    taskIdentity(check.checked_by);taskTime(check.checked_at);must(task.started_at!==null&&check.checked_at>=task.started_at&&(task.completed_at===null||check.checked_at<=task.completed_at),'扫码核对时间无效。');
  }
  return structuredClone(task);
}
export function advanceDeliveryTask(delivery,actor,action,input={},now=new Date().toISOString()){
  const current=validateDeliveryTask(delivery.task,delivery),task=structuredClone(current);taskTime(now);
  must(input&&typeof input==='object'&&!Array.isArray(input),'任务操作资料无效。');
  must(actor?.active!==false,'账号已停用。');
  must(actor?.role==='driver'&&actor.id===task.assignee_id,'只能操作分配给自己的送货任务。');
  must(input.revision===task.revision,'任务已更新，请刷新后重新核对。');
  must(now>=(task.completed_at||[...task.stops].reverse().find(stop=>stop.completed_at)?.completed_at||task.started_at||task.assigned_at),'服务器时间暂时无法确认，请稍后重试。');
  if(action==='accept'){
    must(task.status==='assigned','任务已接受或完成，不能重新开始计时。');task.status='in_progress';task.started_at=now;task.stops[0].started_at=now;
  }else if(action==='complete-stop'){
    must(task.status==='in_progress','请先接受任务；已完成的任务不能再次操作。');
    const index=task.stops.findIndex(stop=>stop.completed_at===null),stop=task.stops[index];must(stop&&Number(input.store_number)===stop.store_number,'请按本单既定顺序完成当前门店。');
    stop.completed_at=now;if(index+1<task.stops.length)task.stops[index+1].started_at=now;else{task.status='completed';task.completed_at=now;}
  }else if(action==='scan'){
    must(task.status==='in_progress','请先接受任务；已完成的任务不能再加入清单。');
    const stop=task.stops.find(stop=>stop.completed_at===null);must(stop&&Number(input.store_number)===stop.store_number,'请在当前待送门店的清单中扫码。');
    const barcode=textValue(input.barcode,'标签编号',100,true),item=delivery.items.find(item=>item.barcode.toUpperCase()===barcode.toUpperCase());
    must(item,'这个编号尚未登记在本送货单中，请管理员核对。实际标签编号解析将在后续接入。');
    must(item.store_number===stop.store_number,`当前清单送往 ${storeLabel(stop.store_number)}，这个编号送往 ${storeLabel(item.store_number)}，未加入清单。`);
    if(task.checks.some(check=>check.barcode.toUpperCase()===item.barcode.toUpperCase()))return current;
    task.checks.push({barcode:item.barcode,store_number:item.store_number,checked_at:now,checked_by:actor.id});
  }else must(false,'送货任务操作无效。');
  task.revision++;return validateDeliveryTask(task,delivery);
}
export function taskElapsedSeconds(start,end=null,now=new Date().toISOString()){
  if(start===null)return 0;taskTime(start);taskTime(end||now);return Math.max(0,Math.floor((Date.parse(end||now)-Date.parse(start))/1000));
}
