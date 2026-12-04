import { DatabaseSync } from 'node:sqlite';
import { readFile,readdir } from 'node:fs/promises';
import { handleCloudApi,sha256 } from '../cloud-api.mjs';
export class SqliteD1 {
  constructor(filename=':memory:'){this.database=new DatabaseSync(filename);this.failBatchAt=null;}
  prepare(sql){const db=this;return {sql,args:[],bind(...args){return {...this,args,bind:this.bind,all:this.all,first:this.first,run:this.run};},async all(){return db.execute(this);},async first(){return db.execute(this).results[0]||null;},async run(){return db.execute(this);}};}
  execute({sql,args}){const query=this.database.prepare(sql);const results=query.columns().length?query.all(...args).map(row=>({...row})):[];let changes=0;if(!query.columns().length)changes=Number(query.run(...args).changes);return {success:true,results,meta:{changes}};}
  async batch(statements){this.database.exec('BEGIN');try{const result=statements.map((s,index)=>{if(this.failBatchAt===index){this.failBatchAt=null;throw new Error('SQLITE forced rollback');}return this.execute(s);});this.database.exec('COMMIT');return result;}catch(error){this.database.exec('ROLLBACK');throw error;}}
  close(){this.database.close();}
}
export class MemoryR2 {
  constructor(){this.objects=new Map();this.failPut=false;this.failDelete=false;}
  async put(key,value,options={}){if(this.failPut)throw new Error('R2 forced upload failure');const content=new Uint8Array(value);if(options.sha256){const digest=[...new Uint8Array(options.sha256)].map(n=>n.toString(16).padStart(2,'0')).join('');if(await sha256(content)!==digest)throw new Error('R2 checksum mismatch');}this.objects.set(key,{content,options});return {size:content.length};}
  async get(key){const item=this.objects.get(key);return item?{size:item.content.length,body:new Response(item.content).body}:null;}
  async delete(key){if(this.failDelete)throw new Error('R2 forced deletion failure');this.objects.delete(key);}
}
export async function environment(filename=':memory:',bucket=new MemoryR2()){
  const DB=new SqliteD1(filename),folder=new URL('../drizzle/',import.meta.url);
  // Test-only schema installation. Production applies migrations before deploy.
  if(!DB.database.prepare("SELECT name FROM sqlite_master WHERE name='nt_spaces'").get())for(const name of (await readdir(folder)).filter(n=>n.endsWith('.sql')).sort())DB.database.exec(await readFile(new URL(name,folder),'utf8'));
  return {DB,BUCKET:bucket};
}
export function apiFetcher(env,owner='test-owner',hook=null){return async(path,options={})=>{
  const headers=new Headers(options.headers);if(owner)headers.set('oai-authenticated-user-id',owner);
  const request=new Request(`https://newtree.test${path}`,{...options,headers,signal:undefined});
  const response=await handleCloudApi(request,env);if(hook)return hook(request,response);return response;
};}
