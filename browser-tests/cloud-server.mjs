// Isolated localhost test bridge. Synthetic identity exists only in this test
// process; production Worker always requires the platform's trusted identity.
import http from 'node:http';
import { Readable } from 'node:stream';
import { environment } from '../tests/cloud-harness.mjs';
import worker from '../dist/server/index.js';
import {receiptRecord} from '../model.mjs';
const env=await environment();
const employeeTest=process.env.EMPLOYEE_AUTH_ENABLED==='1';
if(employeeTest){env.EMPLOYEE_AUTH_ENABLED='1';await env.DB.prepare('INSERT INTO nt_spaces (owner) VALUES (?)').bind('test-owner').run();const record=receiptRecord({supplier_name:'原有云端记录',store_number:3,boxes:5,pallets:0});await env.DB.prepare('INSERT INTO nt_records (owner,kind,id,payload) VALUES (?,?,?,?)').bind('test-owner','receipts',record.id,JSON.stringify(record)).run();}
const server=http.createServer(async(req,res)=>{
 try{
  const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value!==undefined)headers.set(key,Array.isArray(value)?value.join(','):value);
  const identity=headers.get('x-test-owner')||(employeeTest?'':'test-owner');if(identity)headers.set('oai-authenticated-user-id',identity);else headers.delete('oai-authenticated-user-id');headers.delete('x-test-owner');
  const options={method:req.method,headers};if(!['GET','HEAD'].includes(req.method)){options.body=Readable.toWeb(req);options.duplex='half';}
  const response=await worker.fetch(new Request(`http://127.0.0.1:${process.env.PORT||4175}${req.url}`,options),env,{});
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch{res.writeHead(500);res.end('Cloud test bridge failed');}
});
server.listen(Number(process.env.PORT||4175),'127.0.0.1',()=>console.log('NewTree isolated cloud test server ready'));
const close=()=>server.close(()=>{env.DB.close();process.exit(0);});process.on('SIGTERM',close);process.on('SIGINT',close);
