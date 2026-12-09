import {must,textValue,ValidationError} from './model.mjs';
import {NewTreePasswordKdf} from './vendor/password-kdf.mjs';

export const STAFF_ROLES=['admin','receiving','counter','driver'];
export const STAFF_PASSWORD_MIN_LENGTH=4;
const STAFF_SESSION_COOKIE='__Host-newtree_session',STAFF_SESSION_AGE=8*60*60*1000;
const staffEncode=new TextEncoder();
export class StaffError extends Error{constructor(status,message){super(message);this.status=status;}}
function staffRequire(ok,message,status=400){if(!ok)throw new StaffError(status,message);}
function staffSql(db,sql,...args){return db.prepare(sql).bind(...args);}
function staffJson(value,status=200,headers={}){return Response.json(value,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',...headers}});}
function staffHex(bytes){return [...bytes].map(n=>n.toString(16).padStart(2,'0')).join('');}
async function staffDigest(value){return staffHex(new Uint8Array(await crypto.subtle.digest('SHA-256',staffEncode.encode(value))));}
function staffRandom(){return staffHex(crypto.getRandomValues(new Uint8Array(32)));}
function staffCookie(token,age=STAFF_SESSION_AGE){return `${STAFF_SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(age/1000)}`;}
function staffToken(request){const matches=(request.headers.get('cookie')||'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(STAFF_SESSION_COOKIE+'='));return matches.length===1?matches[0].slice(STAFF_SESSION_COOKIE.length+1):null;}
function staffUsername(value){const name=textValue(value,'登录账号',40,true).toLowerCase();must(/^[a-z0-9][a-z0-9_.-]{2,39}$/.test(name),'账号需为 3–40 位英文字母、数字、点、下划线或短横线。');return name;}
function staffPassword(value){must(typeof value==='string'&&[...value].length>=STAFF_PASSWORD_MIN_LENGTH&&[...value].length<=128,`密码需为 ${STAFF_PASSWORD_MIN_LENGTH}–128 个字符。`);return value;}
export async function hashStaffPassword(value){
 const password=staffPassword(value),salt=crypto.getRandomValues(new Uint8Array(16));
 const result=await NewTreePasswordKdf.pbkdf2Async(NewTreePasswordKdf.sha256,staffEncode.encode(password),salt,{c:600000,dkLen:32,asyncTick:10});
 return JSON.stringify({algorithm:'pbkdf2-sha256',iterations:600000,salt:staffHex(salt),hash:staffHex(result)});
}
export async function verifyStaffPassword(value,serialized){
 if(typeof value!=='string'||[...value].length>128)return false;
 const data=JSON.parse(serialized);if(data.algorithm!=='pbkdf2-sha256'||data.iterations!==600000||!/^[0-9a-f]{32}$/.test(data.salt)||!/^[0-9a-f]{64}$/.test(data.hash))return false;
 const salt=Uint8Array.from(data.salt.match(/../g),v=>parseInt(v,16));
 const actual=await NewTreePasswordKdf.pbkdf2Async(NewTreePasswordKdf.sha256,staffEncode.encode(value),salt,{c:data.iterations,dkLen:32,asyncTick:10});
 const expected=Uint8Array.from(data.hash.match(/../g),v=>parseInt(v,16));let different=0;for(let n=0;n<32;n++)different|=actual[n]^expected[n];return different===0;
}
function staffPublic(row){return {id:row.id,username:row.username,name:row.name,role:row.role,active:row.active===1,created_at:row.created_at};}
async function staffBody(request){
 staffRequire(request.headers.get('content-type')?.split(';')[0]==='application/json','请求格式无效。');
 staffRequire(!request.headers.get('content-length')||Number(request.headers.get('content-length'))<=16384,'账号资料过大。',413);
 const reader=request.body?.getReader();staffRequire(reader,'缺少账号资料。');const chunks=[];let length=0;
 try{for(;;){const part=await reader.read();if(part.done)break;length+=part.value.length;if(length>16384){await reader.cancel();throw new StaffError(413,'账号资料过大。');}chunks.push(part.value);}}finally{reader.releaseLock();}
 const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw new StaffError(400,'账号资料格式无效。');}
}
export async function getStaffCompany(db){return staffSql(db,'SELECT * FROM nt_company WHERE id=1').first();}
async function staffSetupOwner(request,env,data=null){
 if(env.STAFF_SETUP_MODE==='key'){
  const secret=env.STAFF_SETUP_SECRET;
  if(typeof secret!=='string'||secret.length<32||secret.length>200||typeof data?.setup_key!=='string'||data.setup_key.length>200)return null;
  const actual=await staffDigest(data.setup_key),expected=await staffDigest(secret);let difference=0;for(let n=0;n<actual.length;n++)difference|=actual.charCodeAt(n)^expected.charCodeAt(n);
  return difference===0?'newtree-company':null;
 }
 const id=request.headers.get('oai-authenticated-user-id');return id&&id.length<=200&&await staffSql(env.DB,'SELECT owner FROM nt_spaces WHERE owner=?',id).first()?id:null;
}
export async function resolveStaffActor(request,env){
 const company=await getStaffCompany(env.DB);if(!company)return null;
 const token=staffToken(request);if(!token||!/^[0-9a-f]{64}$/.test(token))return null;
 const sessionHash=await staffDigest(token),row=await staffSql(env.DB,'SELECT u.* FROM nt_staff_sessions s JOIN nt_staff_users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires>? AND s.auth_version=u.auth_version AND u.active=1',sessionHash,Date.now()).first();
 return row&&STAFF_ROLES.includes(row.role)?{company,actor:staffPublic(row),authVersion:row.auth_version,sessionHash}:null;
}
async function staffThrottle(db,key,max,windowMs=15*60*1000){
 const bucket=Math.floor(Date.now()/windowMs),digest=await staffDigest(key);
 const results=await db.batch([staffSql(db,'INSERT INTO nt_auth_limits (key,bucket,attempts) VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET bucket=excluded.bucket,attempts=CASE WHEN nt_auth_limits.bucket=excluded.bucket THEN nt_auth_limits.attempts+1 ELSE 1 END',digest,bucket),staffSql(db,'SELECT attempts FROM nt_auth_limits WHERE key=?',digest)]);
 staffRequire(results[1].results[0].attempts<=max,'尝试过于频繁，请稍后再试。',429);
}
async function staffSession(db,user){const token=staffRandom(),result=await db.batch([staffSql(db,'DELETE FROM nt_staff_sessions WHERE token_hash IN (SELECT token_hash FROM nt_staff_sessions WHERE expires<=? LIMIT 50)',Date.now()),staffSql(db,'INSERT INTO nt_staff_sessions (token_hash,user_id,auth_version,expires) SELECT ?,id,auth_version,? FROM nt_staff_users WHERE id=? AND active=1 AND auth_version=?',await staffDigest(token),Date.now()+STAFF_SESSION_AGE,user.id,user.auth_version)]);staffRequire(result[1].meta.changes,'账号状态已变化，请重新登录。',401);return token;}
function staffAdminGuard(context){return {sql:"EXISTS (SELECT 1 FROM nt_staff_users authority JOIN nt_staff_sessions session ON session.user_id=authority.id WHERE authority.id=? AND authority.role='admin' AND authority.active=1 AND authority.auth_version=? AND session.auth_version=authority.auth_version AND session.token_hash=? AND session.expires>?)",args:[context.actor.id,context.authVersion,context.sessionHash,Date.now()]};}
export async function handleStaffRoutes(request,env){
 const url=new URL(request.url),path=url.pathname;if(!path.startsWith('/api/staff/'))return null;
 const db=env.DB;
 if(request.method==='GET'&&path==='/api/staff/session'){
  const company=await getStaffCompany(db),context=company?await resolveStaffActor(request,env):null;
  const setup_key_required=!company&&env.STAFF_SETUP_MODE==='key'&&typeof env.STAFF_SETUP_SECRET==='string'&&env.STAFF_SETUP_SECRET.length>=32&&env.STAFF_SETUP_SECRET.length<=200;
  return staffJson({user:context?.actor||null,setup_required:!company,can_setup:!company&&Boolean(await staffSetupOwner(request,env)),password_min_length:STAFF_PASSWORD_MIN_LENGTH,...(setup_key_required?{setup_key_required:true}:{})});
 }
 if(request.method==='POST'&&path==='/api/staff/setup'){
  const data=await staffBody(request);
  if(env.STAFF_SETUP_MODE==='key')await staffThrottle(db,`setup:${request.headers.get('cf-connecting-ip')||'unknown'}`,10);
  const owner=await staffSetupOwner(request,env,data);staffRequire(owner,env.STAFF_SETUP_MODE==='key'?'初始化密钥不正确，或网站尚未完成初始化配置。':'首次管理员设置仅供当前站点所有者操作。',403);staffRequire(!await getStaffCompany(db),'管理员已建立，请使用账号密码登录。',409);
  const username=staffUsername(data.username),name=textValue(data.name,'姓名',80,true),password=await hashStaffPassword(data.password),id=crypto.randomUUID(),now=new Date().toISOString();
  try{await db.batch([...(env.STAFF_SETUP_MODE==='key'?[staffSql(db,'INSERT OR IGNORE INTO nt_spaces (owner) VALUES (?)',owner)]:[]),staffSql(db,'INSERT INTO nt_company (id,space_owner,setup_identity,created_at) VALUES (1,?,?,?)',owner,env.STAFF_SETUP_MODE==='key'?'deployment-key':owner,now),staffSql(db,"INSERT INTO nt_staff_users (id,username,name,password_hash,role,active,auth_version,created_at) VALUES (?,?,?,?,'admin',1,1,?)",id,username,name,password,now)]);}catch{throw new StaffError(409,'管理员设置已被其他页面完成，请登录。');}
  const user=await staffSql(db,'SELECT * FROM nt_staff_users WHERE id=?',id).first();return staffJson({user:staffPublic(user)},201,{'Set-Cookie':staffCookie(await staffSession(db,user))});
 }
 if(request.method==='POST'&&path==='/api/staff/login'){
  const data=await staffBody(request),username=staffUsername(data.username),ip=request.headers.get('cf-connecting-ip')||'unknown';await staffThrottle(db,`ip:${ip}`,30);await staffThrottle(db,`account:${username}`,10);
  const company=await getStaffCompany(db);staffRequire(company,'管理员尚未完成首次账号设置。',503);
  const user=await staffSql(db,'SELECT * FROM nt_staff_users WHERE username=?',username).first();
  // Equal-cost verification for unknown users avoids revealing registered names.
  const dummy=JSON.stringify({algorithm:'pbkdf2-sha256',iterations:600000,salt:'0'.repeat(32),hash:'0'.repeat(64)});
  const verified=await verifyStaffPassword(data.password,user?.password_hash||dummy);staffRequire(user&&user.active===1&&verified,'账号或密码不正确，或账号已停用。',401);
  return staffJson({user:staffPublic(user)},200,{'Set-Cookie':staffCookie(await staffSession(db,user))});
 }
 if(request.method==='POST'&&path==='/api/staff/logout'){
  const token=staffToken(request);if(token)await staffSql(db,'DELETE FROM nt_staff_sessions WHERE token_hash=?',await staffDigest(token)).run();return staffJson({ok:true},200,{'Set-Cookie':staffCookie('',0)});
 }
 const context=await resolveStaffActor(request,env);staffRequire(context,'请使用公司账号和密码登录。',401);staffRequire(context.actor.role==='admin','只有管理员可以管理员工账号。',403);
 const adminGuard=staffAdminGuard(context);
 if(request.method==='GET'&&path==='/api/staff/users')return staffJson({users:(await staffSql(db,'SELECT id,username,name,role,active,created_at FROM nt_staff_users ORDER BY created_at,id').all()).results.map(staffPublic)});
 if(request.method==='POST'&&path==='/api/staff/users'){
  const data=await staffBody(request),username=staffUsername(data.username),name=textValue(data.name,'姓名',80,true);staffRequire(STAFF_ROLES.includes(data.role),'员工岗位无效。');
  staffRequire(!await staffSql(db,'SELECT id FROM nt_staff_users WHERE username=?',username).first(),'登录账号已存在。',409);
  const password=await hashStaffPassword(data.password),id=crypto.randomUUID();
  let created;try{created=await staffSql(db,'INSERT INTO nt_staff_users (id,username,name,password_hash,role,active,auth_version,created_at) SELECT ?,?,?,?,?,1,1,? WHERE '+adminGuard.sql,id,username,name,password,data.role,new Date().toISOString(),...adminGuard.args).run();}catch{throw new StaffError(409,'登录账号已存在，请刷新后重试。');}staffRequire(created.meta.changes,'管理员权限或登录状态已变化，请重新登录。',403);
  return staffJson({user:staffPublic(await staffSql(db,'SELECT * FROM nt_staff_users WHERE id=?',id).first())},201);
 }
 if(request.method==='POST'&&path==='/api/staff/update'){
  const data=await staffBody(request),id=textValue(data.id,'员工编号',100,true),name=textValue(data.name,'姓名',80,true);staffRequire(STAFF_ROLES.includes(data.role)&&typeof data.active==='boolean','岗位或账号状态无效。');
  const before=await staffSql(db,'SELECT * FROM nt_staff_users WHERE id=?',id).first();staffRequire(before,'员工账号不存在。',404);
  const changed=await staffSql(db,"UPDATE nt_staff_users SET name=?,role=?,active=?,auth_version=auth_version+1 WHERE id=? AND auth_version=? AND (role!='admin' OR active!=1 OR (?='admin' AND ?=1) OR EXISTS (SELECT 1 FROM nt_staff_users WHERE id!=? AND role='admin' AND active=1)) AND ((?='driver' AND ?=1) OR NOT EXISTS (SELECT 1 FROM nt_records WHERE owner=? AND kind='deliveries' AND json_extract(payload,'$.task.assignee_id')=? AND json_extract(payload,'$.task.status')='in_progress')) AND ((?='counter' AND ?=1) OR NOT EXISTS (SELECT 1 FROM nt_records WHERE owner=? AND kind='receipts' AND json_extract(payload,'$.counting_task.assignee_id')=? AND json_extract(payload,'$.counting_task.status')='in_progress')) AND "+adminGuard.sql,name,data.role,data.active?1:0,id,before.auth_version,data.role,data.active?1:0,id,data.role,data.active?1:0,context.company.space_owner,id,data.role,data.active?1:0,context.company.space_owner,id,...adminGuard.args).run();staffRequire(changed.meta.changes,'权限或账号状态已变化、仍有进行中点货或送货任务，或不能停用、降级最后一个管理员。',409);
  return staffJson({user:staffPublic(await staffSql(db,'SELECT * FROM nt_staff_users WHERE id=?',id).first())});
 }
 if(request.method==='POST'&&path==='/api/staff/reset-password'){
  const data=await staffBody(request),id=textValue(data.id,'员工编号',100,true),password=await hashStaffPassword(data.password);
  const result=await db.batch([staffSql(db,'UPDATE nt_staff_users SET password_hash=?,auth_version=auth_version+1 WHERE id=? AND '+adminGuard.sql,password,id,...adminGuard.args),staffSql(db,'DELETE FROM nt_staff_sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM nt_staff_users WHERE id=? AND password_hash=?)',id,id,password)]);staffRequire(result[0].meta.changes,'员工账号不存在，或管理员权限已变化。',403);return staffJson({ok:true});
 }
 throw new StaffError(404,'账号接口不存在。');
}
