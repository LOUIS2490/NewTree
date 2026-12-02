import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

// Captures only generated fixtures in a fresh context. Optional image logging
// lets a reviewer inspect screenshots even when artifact downloads are unavailable.
const root = fileURLToPath(new URL('../', import.meta.url));
const destination = path.join(root, 'browser-results', 'layout');
await mkdir(destination, { recursive: true });
const server = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, PORT: '4173' }, stdio: 'ignore', windowsHide: true });
let browser, context;
const manifest = [];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQzA78DwADKwHN5t/W6gAAAABJRU5ErkJggg==', 'base64');
async function waitForServer() {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) throw new Error('Layout server failed to start');
    try { if ((await fetch('http://127.0.0.1:4173/')).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Layout server timeout');
}
async function idle(page) { await page.waitForFunction(() => document.getElementById('app')?.getAttribute('aria-busy') !== 'true'); }
async function navigate(page, name) { await idle(page); await page.locator(`[data-action="navigate"][data-page="${name}"]`).click(); await page.locator(`[data-page="${name}"][aria-current="page"]`).waitFor(); }
async function capture(page, name, { fullPage = true } = {}) {
  await page.locator('#toast.show').waitFor({ state: 'hidden', timeout: 6500 });
  const scroll = await page.locator('dialog[open],.order-table-wrap').evaluateAll(nodes => nodes.map(node => ({ left: node.scrollLeft, top: node.scrollTop })));
  for (const image of await page.locator('img[data-file-image]:visible').all()) {
    await image.scrollIntoViewIfNeeded();
    await page.waitForFunction(image => image.complete && image.naturalWidth > 0, await image.elementHandle());
  }
  await page.locator('dialog[open],.order-table-wrap').evaluateAll((nodes, positions) => nodes.forEach((node, index) => { node.scrollLeft = positions[index].left; node.scrollTop = positions[index].top; }), scroll);
  await page.evaluate(() => scrollTo(0, 0));
  const bytes = await page.screenshot({ type: 'jpeg', quality: 65, fullPage });
  await writeFile(path.join(destination, `${name}.jpg`), bytes);
  const metrics = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth, statsDisplay: getComputedStyle(document.querySelector('.stats') || document.body).display, labelSize: document.querySelector('.field label') && getComputedStyle(document.querySelector('.field label')).fontSize, clippedDocuments: [...document.querySelectorAll('.document-name')].filter(node => node.scrollWidth > node.clientWidth + 1).length, clippedStats: [...document.querySelectorAll('.stats .stat')].filter(node => { const rect = node.getBoundingClientRect(); return rect.left < -1 || rect.right > innerWidth + 1; }).length, dialogs: [...document.querySelectorAll('dialog[open]')].map(dialog => { const rect = dialog.getBoundingClientRect(), close = dialog.querySelector('.close').getBoundingClientRect(); const actionsVisible = [...dialog.querySelectorAll('.modal-actions button')].every(button => { const b = button.getBoundingClientRect(); return b.left >= rect.left && b.right <= rect.right && b.top >= rect.top && b.bottom <= rect.bottom; }); return { width: rect.width, height: rect.height, left: rect.left, top: rect.top, scrollHeight: dialog.scrollHeight, scrollWidth: dialog.scrollWidth, clientWidth: dialog.clientWidth, actionsVisible, closeVisible: close.top >= -1 && close.left >= -1 && close.right <= innerWidth + 1 && close.bottom <= innerHeight + 1 }; }) }));
  manifest.push({ name, ...metrics }); console.log(`NEWTREE_LAYOUT ${JSON.stringify({ name, ...metrics })}`);
  if (process.argv.includes('--emit-images')) {
    const encoded = bytes.toString('base64'), size = 12000, total = Math.ceil(encoded.length / size);
    for (let index = 0; index < total; index++) console.log(`NEWTREE_VISUAL ${JSON.stringify({ name, index, total, data: encoded.slice(index * size, (index + 1) * size) })}`);
  }
  if (process.argv.includes('--verify-layout') && name !== 'reference-shared-style') {
    assert.ok(metrics.document <= metrics.viewport + 1, `${name}: horizontal page overflow`);
    if (metrics.labelSize) assert.ok(parseFloat(metrics.labelSize) >= 14, `${name}: unreadable form labels`);
    assert.equal(metrics.clippedDocuments, 0, `${name}: clipped document names`);
    assert.equal(metrics.clippedStats, 0, `${name}: offscreen statistic cards`);
    for (const dialog of metrics.dialogs) { assert.ok(dialog.scrollWidth <= dialog.clientWidth + 1, `${name}: clipped attachment gallery`); assert.ok(dialog.closeVisible, `${name}: close button out of view`); assert.ok(dialog.actionsVisible, `${name}: clipped dialog action buttons`); }
  }
}
try {
  await waitForServer(); browser = await chromium.launch(); context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: 'zh-CN', timezoneId: 'America/Santiago' });
  await context.route('**/*', route => { const url = new URL(route.request().url()); return ['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1' ? route.abort() : route.continue(); });
  const page = await context.newPage(); page.setDefaultTimeout(15000); await page.goto('http://127.0.0.1:4173/'); await page.locator('#receiptForm').waitFor();
  await capture(page, 'desktop-receiving-empty');
  await page.locator('link[href="./offline.css"]').evaluate(link => { link.disabled = true; });
  await capture(page, 'reference-shared-style', { fullPage: false });
  await page.locator('link[href="./offline.css"]').evaluate(link => { link.disabled = false; });
  await page.locator('#supplier').fill('布局测试供应商 · 测试资料'); await page.locator('#store').selectOption('3'); await page.locator('#boxes').fill('40'); await page.locator('#pallets').fill('2');
  await page.locator('#guia').fill('120000'); await page.locator('#factura').fill('150000'); await page.locator('#notes').fill('这是一批用于界面核对的测试资料，原图、文档和门店资料均为测试输入。');
  await page.locator('#photosInput').setInputFiles(Array.from({ length: 6 }, (_, index) => ({ name: `测试照片-${index + 1}.png`, mimeType: 'image/png', buffer: png })));
  await page.locator('#documentsInput').setInputFiles(Array.from({ length: 3 }, (_, index) => ({ name: `${'较长的送货资料文件名'.repeat(5)}-${index + 1}.csv`, mimeType: 'text/csv', buffer: Buffer.from('barcode,store,boxes\nLAYOUT-A,3,40\n') })));
  await capture(page, 'desktop-receiving-filled');
  await page.locator('#receiptForm button[type="submit"]').click(); await page.locator('.record').waitFor(); await idle(page);
  await navigate(page, 'orders'); await capture(page, 'desktop-orders');
  await page.setViewportSize({ width: 390, height: 844 }); await capture(page, 'mobile-orders');
  await page.setViewportSize({ width: 320, height: 700 }); await capture(page, 'narrow-orders');
  await page.locator('#orderCards [data-action="detail"]').click(); await capture(page, 'narrow-detail'); await page.locator('#modal [data-action="close-dialog"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#orderCards [data-action="detail"]').click(); await capture(page, 'mobile-detail');
  await page.locator('#modal').evaluate(dialog => { dialog.scrollTop = dialog.scrollHeight; }); await capture(page, 'mobile-detail-bottom');
  await page.locator('#modal [data-action="close-dialog"]').click();
  await navigate(page, 'receiving'); await capture(page, 'mobile-receiving');
  await page.setViewportSize({ width: 320, height: 700 }); await capture(page, 'narrow-receiving');
  await page.setViewportSize({ width: 768, height: 900 }); await capture(page, 'tablet-receiving');
  await page.setViewportSize({ width: 390, height: 844 }); await navigate(page, 'delivery'); await capture(page, 'mobile-delivery');
  await page.locator('[data-action="plates"]').click(); await capture(page, 'mobile-plates', { fullPage: false }); await page.locator('#modal [data-action="close-dialog"]').click();
  await page.setViewportSize({ width: 1440, height: 1000 }); await capture(page, 'desktop-delivery');
  await writeFile(path.join(destination, 'metrics.json'), JSON.stringify(manifest, null, 2));
} finally { await context?.close(); await browser?.close(); server.kill(); }
