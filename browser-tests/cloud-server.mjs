// Isolated localhost test bridge. Synthetic identity exists only in this test
// process; production Worker always requires the platform's trusted identity.
import http from 'node:http';
import { Readable } from 'node:stream';
import { environment } from '../tests/cloud-harness.mjs';
import worker from '../dist/server/index.js';
const env=await environment();
const server=http.createServer(async(req,res)=>{
 try{
  const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value!==undefined)headers.set(key,Array.isArray(value)?value.join(','):value);
  headers.set('oai-authenticated-user-id',headers.get('x-test-owner')||'test-owner');headers.delete('x-test-owner');
  const options={method:req.method,headers};if(!['GET','HEAD'].includes(req.method)){options.body=Readable.toWeb(req);options.duplex='half';}
  const response=await worker.fetch(new Request(`http://127.0.0.1:${process.env.PORT||4175}${req.url}`,options),env,{});
  res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch{res.writeHead(500);res.end('Cloud test bridge failed');}
});
server.listen(Number(process.env.PORT||4175),'127.0.0.1',()=>console.log('NewTree isolated cloud test server ready'));
const close=()=>server.close(()=>{env.DB.close();process.exit(0);});process.on('SIGTERM',close);process.on('SIGINT',close);
