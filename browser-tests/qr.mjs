import { chromium, webkit, devices } from 'playwright';
import QRCode from 'qrcode';
import assert from 'node:assert/strict';
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { tmpdir } from 'node:os';

const root=fileURLToPath(new URL('../',import.meta.url)), output=path.join(root,'browser-results');
await mkdir(output,{recursive:true});
const webkitMode=process.argv.includes('--webkit'),browserEngine=webkitMode?webkit:chromium;
const report={platform:process.platform,browser:webkitMode?'WebKit':'Chromium',checks:[],errors:[],cameraCoverage:webkitMode?'Image recognition only; real iOS camera permission requires device verification.':'Real getUserMedia using Chromium virtual video source.'};
const server=spawn(process.execPath,['server.mjs'],{cwd:root,env:{...process.env,PORT:'4187'},stdio:'pipe',windowsHide:true});
const origin='http://127.0.0.1:4187/';
const payload='BATCH-QR-001', png=await QRCode.toBuffer(payload,{width:480,margin:4,errorCorrectionLevel:'M'});
const invalid=await QRCode.toBuffer('X'.repeat(101),{width:600,margin:4});
let capture;
if(!webkitMode){
capture=path.join(await mkdtemp(path.join(tmpdir(),'newtree-qr-')),'camera.y4m');
const qr=QRCode.create(payload,{errorCorrectionLevel:'M'}), w=640,h=480, scale=8,size=qr.modules.size;
const frame=Buffer.alloc(w*h*3/2,128);frame.fill(235,0,w*h);
for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(qr.modules.get(y,x))for(let dy=0;dy<scale;dy++)frame.fill(16,Math.floor((h-size*scale)/2+y*scale+dy)*w+Math.floor((w-size*scale)/2+x*scale),Math.floor((h-size*scale)/2+y*scale+dy)*w+Math.floor((w-size*scale)/2+x*scale)+scale);
await writeFile(capture,Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${h} F10:1 Ip A1:1 C420mpeg2\n`),...Array.from({length:20},()=>Buffer.concat([Buffer.from('FRAME\n'),frame]))]));
}
let browser;
const check=name=>{report.checks.push(name);console.log('QR PASS: '+name);};
async function ready(page,url=origin){await page.goto(url);await page.locator('[data-page="delivery"]').click();await page.locator('#deliveryBarcode').waitFor();}
async function status(page,text){await page.waitForFunction(text=>document.getElementById('qrStatus')?.textContent.includes(text),text);}
async function upload(page,buffer){await page.locator('#qrPhotoInput').setInputFiles({name:'qr.png',mimeType:'image/png',buffer});}
async function denied(context){await context.addInitScript(()=>{Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:()=>Promise.reject(new DOMException('denied','NotAllowedError'))}});});}
try {
  for(let count=0;;count++){try{if((await fetch(origin)).ok)break;}catch{}if(count>100)throw new Error('QR server unavailable');await new Promise(resolve=>setTimeout(resolve,100));}
  browser=await browserEngine.launch({headless:true,...(!webkitMode?{args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream',`--use-file-for-fake-video-capture=${capture}`]}:{})});
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
    const context=await browser.newContext({viewport}),page=await context.newPage();await ready(page);
    assert.equal(await page.locator('[data-action="scan-qr"]').count(),0);check('desktop entry absent at '+viewport.width+'px');await context.close();
  }
  for(const [name,device,file] of [['iPhone',devices['iPhone 13'],false],['Android',devices['Pixel 7'],false],['offline HTML',devices['iPhone 13'],true]].filter(([name])=>!webkitMode||name==='iPhone')){
    const context=await browser.newContext({...device,defaultBrowserType:undefined});await denied(context);
    if(file)await context.setOffline(true);
    const page=await context.newPage(),requests=[];page.on('pageerror',e=>report.errors.push(e.message));
    page.on('request',request=>{if(/^https?:/.test(request.url())&&!request.url().startsWith(origin))requests.push(request.url());});
    await ready(page,file?pathToFileURL(path.join(root,'NewTree.html')).href:origin);
    await page.locator('#deliveryDriver').fill('扫码测试员');await page.locator('[data-delivery-store][value="3"]').check();await page.locator('#deliveryQuantity').fill('8');
    await page.locator('[data-action="scan-qr"]').click();await status(page,'权限');
    assert.equal(await page.locator('#qrDialog').evaluate(el=>el.open),true);
    assert.ok((await page.locator('#qrClose').boundingBox()).width>=24);
    await page.screenshot({path:path.join(output,`qr-${name.replaceAll(' ','-')}.png`)});
    await upload(page,png);await page.waitForFunction(()=>!document.getElementById('qrDialog').open);
    assert.equal(await page.locator('#deliveryBarcode').inputValue(),payload);
    assert.equal(await page.locator('#deliveryDriver').inputValue(),'扫码测试员');assert.equal(await page.locator('#deliveryQuantity').inputValue(),'8');
    assert.equal(await page.locator('.delivery-item').count(),0);assert.equal(await page.locator('.task-card').count(),0);
    await page.locator('#deliveryBarcodeStore').selectOption('3');await page.locator('[data-action="add-barcode"]').click();
    assert.match(await page.locator('#deliveryDraftItems').innerText(),/BATCH-QR-001/);assert.match(await page.locator('#deliveryDraftItems').innerText(),/8 箱/);
    assert.equal(await page.locator('#deliveryBarcode').inputValue(),'');check(name+': real QR photo decode fills draft only; original add workflow preserved');
    await page.locator('[data-action="scan-qr"]').click();await upload(page,invalid);await status(page,'100');
    assert.equal(await page.locator('#deliveryBarcode').inputValue(),'');assert.equal(await page.locator('#qrDialog').evaluate(el=>el.open),true);
    // A genuinely blank canvas, and corrupt image bytes, must leave the scanner recoverable.
    const white=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=100;const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,100,100);return canvas.toDataURL().split(',')[1];});
    await upload(page,Buffer.from(white,'base64'));await status(page,'未找到二维码');
    await upload(page,Buffer.from('broken image'));await status(page,'无法读取');
    await upload(page,Buffer.alloc(10*1024*1024+1));await status(page,'10 MB');
    await page.locator('#qrClose').click();assert.equal(await page.locator('#qrDialog').evaluate(el=>el.open),false);
    await page.locator('[data-action="scan-qr"]').click();await page.keyboard.press('Escape');assert.equal(await page.locator('#qrDialog').evaluate(el=>el.open),false);
    await page.setViewportSize({width:844,height:390});assert.equal(await page.locator('[data-action="scan-qr"]').count(),1);
    assert.deepEqual(requests,[]);check(name+': invalid images/length/size, close/reopen/Escape, landscape and no remote requests');await context.close();
  }
  if(!webkitMode){
  const cameraContext=await browser.newContext({...devices['Pixel 7']}),cameraPage=await cameraContext.newPage();
  await cameraContext.addInitScript(()=>{window.qrStreams=[];const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=async constraints=>{const stream=await original(constraints);window.qrStreams.push(stream);return stream;};});
  await ready(cameraPage);await cameraPage.locator('[data-action="scan-qr"]').click();
  await cameraPage.waitForFunction(()=>document.getElementById('deliveryBarcode').value==='BATCH-QR-001',null,{timeout:20000});
  assert.equal(await cameraPage.locator('#qrDialog').evaluate(el=>el.open),false);
  assert.equal(await cameraPage.evaluate(()=>window.qrStreams.length>0&&window.qrStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))),true);
  check('live getUserMedia video + actual jsQR frame decoding; success stops camera tracks');
  await cameraContext.close();
  }
  assert.deepEqual(report.errors,[]);
} catch(error){report.failure=error.stack;throw error;}
finally{await browser?.close();server.kill();await writeFile(path.join(output,'qr-report.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify(report,null,2));
