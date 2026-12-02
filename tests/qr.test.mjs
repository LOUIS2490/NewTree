import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPhoneDevice, qrBarcodeValue, qrCameraMessage, MobileQrScanner } from '../qr-scanner.mjs';

test('QR entry detects phones and excludes desktops, narrow desktop windows and tablets', () => {
  for (const userAgent of ['Mozilla iPhone Mobile Safari', 'Mozilla iPod Mobile', 'Mozilla Android 14; Pixel 8 Mobile Safari', 'Windows Phone']) assert.equal(isPhoneDevice({userAgent}), true);
  for (const userAgent of ['Mozilla Windows NT 10.0 Chrome', 'Mozilla Macintosh Safari', 'Mozilla iPad Mobile Safari', 'Mozilla Android 14; Tablet Safari', 'Mozilla Android 13; SM-X700 Safari']) assert.equal(isPhoneDevice({userAgent}), false);
  assert.equal(isPhoneDevice({userAgent:'Unknown',userAgentData:{mobile:true}}), true);
  assert.equal(isPhoneDevice({userAgent:'iPad',userAgentData:{mobile:true}}), false);
  assert.equal(isPhoneDevice(null), false);
});
test('decoded QR content follows the existing barcode rules and stays plain text', () => {
  assert.equal(qrBarcodeValue('  BATCH-001\n'), 'BATCH-001');
  assert.equal(qrBarcodeValue('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>');
  assert.equal(qrBarcodeValue('https://example.com/?batch=1'), 'https://example.com/?batch=1');
  assert.equal(qrBarcodeValue('A'.repeat(100)).length, 100);
  assert.throws(()=>qrBarcodeValue('A'.repeat(101)), /100/);
  assert.throws(()=>qrBarcodeValue('  '));
  assert.match(qrCameraMessage({name:'NotAllowedError'}), /权限/);
  assert.match(qrCameraMessage({name:'NotFoundError'}), /没有找到/);
  assert.match(qrCameraMessage({name:'NotReadableError'}), /其他应用/);
});
test('closing or pausing QR releases streams including delayed permission grants', async () => {
  const names=['navigator','document','isSecureContext','jsQR','cancelAnimationFrame'];
  const original=new Map(names.map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]));
  const nodes=new Map(),events=new Map(); let resolvePermission, stops=0, results=[];
  const node=id=>{if(!nodes.has(id))nodes.set(id,{dataset:{},addEventListener(){},pause(){},play:async()=>{},srcObject:null});return nodes.get(id);};
  const dialog={open:false,querySelector:selector=>node(selector),showModal(){this.open=true;},close(){this.open=false;},addEventListener:(name,fn)=>events.set(name,fn)};
  const stream=()=>({getTracks:()=>[{stop(){stops++;}}]});
  try {
    Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'iPhone',mediaDevices:{getUserMedia:()=>new Promise(resolve=>{resolvePermission=resolve;})}}});
    Object.assign(globalThis,{document:{hidden:false},isSecureContext:true,jsQR(){},cancelAnimationFrame(){}});
    const scanner=new MobileQrScanner(dialog,value=>results.push(value));
    scanner.open();scanner.close();resolvePermission(stream());await Promise.resolve();await Promise.resolve();
    assert.equal(stops,1);assert.equal(dialog.open,false);assert.equal(node('#qrVideo').srcObject,null);
    scanner.open();scanner.pause();resolvePermission(stream());await Promise.resolve();await Promise.resolve();assert.equal(stops,2);
    scanner.stream=stream();scanner.complete(' BATCH-002 ');assert.equal(stops,3);assert.deepEqual(results,['BATCH-002']);assert.equal(dialog.open,false);
    scanner.complete('IGNORED');assert.deepEqual(results,['BATCH-002']);
    scanner.open();events.get('cancel')({preventDefault(){}});resolvePermission(stream());await Promise.resolve();assert.equal(stops,4);
    Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Windows NT'}});assert.equal(scanner.open(),false);assert.equal(dialog.open,false);
  } finally { for(const [name,descriptor] of original){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];} }
});
