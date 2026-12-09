import {must,textValue,newId} from './model.mjs';

function countingTime(value){must(typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value,'点货任务时间无效。');return value;}
export function validateCountingTask(task){
 const keys=['version','id','revision','assignee_id','assignee_name','published_by','published_by_name','published_at','completed_at','status'];
 must(task&&typeof task==='object'&&!Array.isArray(task)&&Object.keys(task).length===keys.length&&keys.every(key=>Object.hasOwn(task,key)),'点货任务字段无效。');
 must(task.version===1,'点货任务版本无效。');
 for(const key of ['id','assignee_id','published_by'])must(textValue(task[key],'任务或员工编号',100,true)===task[key],'点货任务编号无效。');
 for(const key of ['assignee_name','published_by_name'])must(textValue(task[key],'员工姓名',80,true)===task[key],'点货员工姓名无效。');
 countingTime(task.published_at);
 must(['in_progress','completed'].includes(task.status),'点货任务状态无效。');
 must(task.revision===(task.status==='in_progress'?1:2),'点货任务状态与版本不一致。');
 if(task.status==='in_progress')must(task.completed_at===null,'点货中不能提前结束计时。');
 else{countingTime(task.completed_at);must(task.completed_at>=task.published_at,'点货完成时间早于发布时间。');}
 return structuredClone(task);
}
export function createCountingTask(administrator,counter,now=new Date().toISOString()){
 must(administrator?.role==='admin'&&administrator.active!==false,'只有管理员可以发布点货任务。');
 must(counter?.role==='counter'&&counter.active!==false,'请选择已启用的点货员账号。');
 return validateCountingTask({version:1,id:newId(),revision:1,assignee_id:counter.id,assignee_name:counter.name,published_by:administrator.id,published_by_name:administrator.name,published_at:countingTime(now),completed_at:null,status:'in_progress'});
}
export function completeCountingTask(current,actor,id,now=new Date().toISOString()){
 const task=validateCountingTask(current);
 must(actor?.role==='counter'&&actor.active!==false&&actor.id===task.assignee_id,'只能完成分配给自己的点货任务。');
 must(task.id===id,'点货任务已变化，请刷新后核对。');
 if(task.status==='completed')return task;
 countingTime(now);must(now>=task.published_at,'服务器时间暂时无法确认，请稍后重试。');
 task.status='completed';task.completed_at=now;task.revision=2;return validateCountingTask(task);
}
