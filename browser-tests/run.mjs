import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('../', import.meta.url));
const resultsDir = path.join(root, 'browser-results');
await mkdir(resultsDir, { recursive: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMQzA78DwADKwHN5t/W6gAAAABJRU5ErkJggg==', 'base64');
const csv = Buffer.from('barcode,store,boxes\nCHECK-A,3,8\n', 'utf8');
const replacementCsv = Buffer.from('barcode,store,boxes\nCHECK-A,3,14\n', 'utf8');
const supplier = '浏览器验收供应商 <测试> ' + '长名称布局核对'.repeat(12);
const report = { browser: 'Chromium', platform: process.platform, scenarios: [] };
const server = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, PORT: '4173' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let serverLog = '';
server.stdout.on('data', data => { serverLog += data; }); server.stderr.on('data', data => { serverLog += data; });
async function waitForServer() {
  for (let count = 0; count < 100; count++) {
    if (server.exitCode !== null) throw new Error(`Local server exited: ${serverLog}`);
    try { if ((await fetch('http://127.0.0.1:4173/')).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Local server did not start: ${serverLog}`);
}
async function idle(page) { await page.waitForFunction(() => document.getElementById('app')?.getAttribute('aria-busy') !== 'true'); }
async function navigate(page, name) { await idle(page); await page.locator(`[data-action="navigate"][data-page="${name}"]`).click(); }
async function textIncludes(page, selector, value) { await page.waitForFunction(({ selector, value }) => document.querySelector(selector)?.textContent.includes(value), { selector, value }); }
async function imageReady(page, selector) {
  await page.locator(selector).scrollIntoViewIfNeeded();
  await page.waitForFunction(selector => { const image = document.querySelector(selector); return image?.complete && image.naturalWidth > 0; }, selector);
}
async function assertDownload(page, button, name, bytes) {
  const pending = page.waitForEvent('download'); await button.click(); const download = await pending;
  assert.equal(download.suggestedFilename(), name);
  assert.deepEqual(await readFile(await download.path()), bytes);
}
async function confirmClick(page, button, accept = true) {
  const pending = page.waitForEvent('dialog'); const clicked = button.click();
  const dialog = await pending; await (accept ? dialog.accept() : dialog.dismiss()); await clicked;
}
async function assertLayout(page, label) {
  const metrics = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }));
  assert.ok(metrics.width <= metrics.viewport + 1, `${label}: page overflows ${metrics.width}px > ${metrics.viewport}px`);
  const hiddenButtons = await page.locator('.page-nav button').evaluateAll(buttons => buttons.filter(button => {
    const box = button.getBoundingClientRect(); return box.width < 1 || box.left < -1 || box.right > innerWidth + 1;
  }).map(button => button.textContent));
  assert.deepEqual(hiddenButtons, [], `${label}: clipped navigation`);
}
function validPdf() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>', '<< /Length 0 >>\nstream\n\nendstream'];
  let value = '%PDF-1.4\n'; const offsets = [];
  objects.forEach((object, index) => { offsets.push(value.length); value += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = value.length;
  value += `xref\n0 5\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(value, 'ascii');
}
const pdf = validPdf();
async function scenario(mode) {
  const item = { name: mode.name, opening: mode.file ? 'file' : 'http', viewport: mode.viewport, stages: [], errors: [], externalRequests: [] };
  report.scenarios.push(item);
  const profile = await mkdtemp(path.join(tmpdir(), 'newtree-browser-check-'));
  const launch = () => chromium.launchPersistentContext(profile, { headless: true, viewport: mode.viewport, acceptDownloads: true, locale: 'zh-CN', timezoneId: 'America/Santiago', deviceScaleFactor: 1 });
  let context, page;
  const appUrl = mode.file ? pathToFileURL(path.join(root, 'NewTree.html')).href : 'http://127.0.0.1:4173/';
  const surface = mode.viewport.width <= 700 ? '#orderCards' : '.desktop-orders';
  const attach = async () => {
    context = await launch();
    if (mode.file) await context.setOffline(true);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (['http:', 'https:'].includes(url.protocol) && url.hostname !== '127.0.0.1') { item.externalRequests.push(url.origin); return route.abort(); }
      return route.continue();
    });
    page = context.pages()[0] || await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => item.errors.push(error.message));
    await page.goto(appUrl); await page.locator('#receiptForm').waitFor();
  };
  const stage = async (name, action) => {
    console.log(`[${mode.name}] ${name}`); const entry = { name, status: 'running' }; item.stages.push(entry);
    try { await action(); entry.status = 'passed'; } catch (error) { entry.status = 'failed'; throw error; }
  };
  const screenshot = name => page.screenshot({ path: path.join(resultsDir, `${mode.name}-${name}.png`), fullPage: true });
  try {
    await attach(); report.browserVersion ||= context.browser()?.version();
    await stage('direct receipt with actual image and document', async () => {
      await page.locator('#supplier').fill(supplier); await page.locator('#store').selectOption('3');
      await page.locator('#boxes').fill('12'); await page.locator('#pallets').fill('1');
      await page.locator('#guia').fill('120000'); await page.locator('#factura').fill('150000'); await page.locator('#notes').fill('验收用收货记录');
      await page.locator('#photosInput').setInputFiles({ name: '验收照片.png', mimeType: 'image/png', buffer: png });
      await page.locator('#documentsInput').setInputFiles({ name: '验收资料.csv', mimeType: 'text/csv', buffer: csv });
      await imageReady(page, '#photoPreview img');
      await page.locator('#receiptForm button[type="submit"]').click(); await page.locator('.record').waitFor(); await idle(page);
      await assertLayout(page, 'receiving'); await screenshot('receiving');
    });
    await stage('orders filtering, original image and byte-exact document download', async () => {
      await navigate(page, 'orders'); await textIncludes(page, '#orderCount', '1 笔');
      await page.locator('#filterSupplier').fill('没有此供应商'); await textIncludes(page, '#orderCount', '0 笔');
      await page.locator('#filterSupplier').fill('浏览器验收供应商'); await textIncludes(page, '#orderCount', '1 笔');
      await page.locator('#filterStore').selectOption('5'); await textIncludes(page, '#orderCount', '0 笔');
      await page.locator('#filterStore').selectOption('3'); await textIncludes(page, '#orderCount', '1 笔');
      await page.locator('[data-action="clear-filters"]').click();
      await page.locator(`${surface} [data-action="detail"]`).click();
      await page.locator('#modal [data-action="image"]').click(); await imageReady(page, '#imageDialog .full-photo');
      await assertDownload(page, page.locator('#imageDialog [data-action="download"]'), '验收照片.png', png);
      await page.locator('[data-action="close-image"]').click(); assert.equal(await page.locator('#modal').isVisible(), true);
      await assertDownload(page, page.locator('#modal [data-action="download"][title="验收资料.csv"]'), '验收资料.csv', csv);
      await screenshot('detail');
    });
    await stage('edit receipt and replace document without losing the photo', async () => {
      await page.locator('#modal [data-action="edit-receipt"]').click(); await page.locator('#boxes').fill('14'); await page.locator('#notes').fill('已修改并替换文档');
      await page.locator('#documentPreview [data-action="remove-file"]').click();
      await page.locator('#documentsInput').setInputFiles({ name: '更正资料.csv', mimeType: 'text/csv', buffer: replacementCsv });
      await page.locator('#receiptForm button[type="submit"]').click(); await textIncludes(page, '.record', '14 箱'); await idle(page);
      await navigate(page, 'orders');
      for (const kind of ['guia', 'factura']) {
        await page.locator(`${surface} [data-financial-upload="${kind}"]`).setInputFiles({ name: `${kind}.pdf`, mimeType: 'application/pdf', buffer: pdf });
        await page.locator(`${surface} [title="${kind}.pdf"]`).waitFor(); await idle(page);
      }
      await page.locator(`${surface} [data-action="detail"]`).click();
      assert.equal(await page.locator('#modal [title="验收资料.csv"]').count(), 0);
      await assertDownload(page, page.locator('#modal [title="更正资料.csv"]'), '更正资料.csv', replacementCsv);
      await assertDownload(page, page.locator('#modal [title="guia.pdf"]'), 'guia.pdf', pdf);
      await page.locator('#modal [data-action="close-dialog"]').click(); await assertLayout(page, 'orders'); await screenshot('orders');
    });
    await stage('draft navigation and discard confirmation', async () => {
      await navigate(page, 'receiving'); await page.locator('#supplier').fill('未保存内容');
      await navigate(page, 'receiving'); assert.equal(await page.locator('#supplier').inputValue(), '未保存内容');
      await confirmClick(page, page.locator('[data-action="navigate"][data-page="delivery"]'), false);
      assert.equal(await page.locator('#supplier').inputValue(), '未保存内容');
      await confirmClick(page, page.locator('[data-action="reset-receipt"]'));
    });
    await stage('one truck, two destinations, scanner Enter and pending barcode guard', async () => {
      await navigate(page, 'delivery'); await page.locator('[data-action="plates"]').click();
      await page.locator('#vehiclePlateInput').fill('TEST12'); await page.locator('#plateForm button[type="submit"]').click();
      await textIncludes(page, '.supplier-list', 'TEST12'); await idle(page); await page.locator('#modal [data-action="close-dialog"]').click();
      await page.locator('#deliveryDriver').fill('浏览器验收送货员'); await page.locator('#deliveryPlate').selectOption({ label: 'TEST12' });
      await page.locator('[data-delivery-store][value="3"]').check(); await page.locator('[data-delivery-store][value="5"]').check();
      await page.locator('#deliveryOrderId').fill(`BROWSER-${mode.name}`);
      await page.locator('#deliveryBarcode').fill('CHECK-A'); await page.locator('#deliveryBarcodeStore').selectOption('3'); await page.locator('#deliveryQuantity').fill('8');
      await page.locator('#deliveryBarcode').press('Enter'); await textIncludes(page, '#deliveryDraftItems', 'CHECK-A');
      await page.locator('#deliveryBarcode').fill('CHECK-B'); await page.locator('#deliveryBarcodeStore').selectOption('5'); await page.locator('#deliveryQuantity').fill('6');
      await page.locator('#deliveryForm button[type="submit"]').click(); await textIncludes(page, '#deliveryError', '请先将当前输入的条码');
      await page.locator('[data-action="add-barcode"]').click(); await page.locator('#deliveryNotes').fill('这一趟送往两家门店');
      await page.locator('#deliveryForm button[type="submit"]').click(); await page.locator('.offline-delivery-card').waitFor(); await idle(page);
      await textIncludes(page, '.offline-delivery-card', '14 箱'); await textIncludes(page, '.offline-delivery-card', '3-LC'); await textIncludes(page, '.offline-delivery-card', '5-PO');
      await assertLayout(page, 'delivery'); await screenshot('delivery');
    });
    await stage('reload and full browser restart preserve original files and delivery', async () => {
      await page.reload(); await page.locator('.record').waitFor(); await navigate(page, 'orders');
      await textIncludes(page, '#orderStats', '14 箱');
      await context.close(); context = null; await attach();
      await page.locator('.record').waitFor(); await navigate(page, 'orders'); await textIncludes(page, '#orderStats', '14 箱');
      await page.locator(`${surface} [data-action="detail"]`).click();
      await assertDownload(page, page.locator('#modal [title="更正资料.csv"]'), '更正资料.csv', replacementCsv);
      await assertDownload(page, page.locator('#modal [title="factura.pdf"]'), 'factura.pdf', pdf);
      await page.locator('#modal [data-action="image"]').click(); await imageReady(page, '#imageDialog .full-photo');
      await page.locator('[data-action="close-image"]').click(); await page.locator('#modal [data-action="close-dialog"]').click();
      await navigate(page, 'delivery'); await textIncludes(page, '.offline-delivery-card', '14 箱'); await textIncludes(page, '.offline-delivery-card', 'CHECK-B');
    });
    await stage('real IndexedDB acceptance page refresh and isolated cleanup', async () => {
      const check = await context.newPage(); check.setDefaultTimeout(20000); check.on('pageerror', error => item.errors.push(error.message));
      await check.goto(mode.file ? pathToFileURL(path.join(root, 'Browser-check.html')).href : 'http://127.0.0.1:4173/Browser-check.html');
      await check.locator('#begin').click(); await textIncludes(check, '#status', '保存和重新连接检查通过');
      await check.locator('#reload').click(); await textIncludes(check, '#status', '重新载入后核对通过');
      await check.locator('#cleanup').click(); await textIncludes(check, '#status', '测试资料已清理'); await check.close();
      await page.reload(); await page.locator('.record').waitFor(); await navigate(page, 'orders'); await textIncludes(page, '#orderCount', '1 笔');
    });
    await stage('delete receipt and owned files without deleting delivery', async () => {
      await page.locator(`${surface} [data-action="detail"]`).click();
      await confirmClick(page, page.locator('#modal [data-action="delete-receipt"]')); await textIncludes(page, '#orderCount', '0 笔');
      await navigate(page, 'delivery'); await textIncludes(page, '.offline-delivery-card', 'CHECK-A');
      await confirmClick(page, page.locator('[data-action="delete-delivery"]')); await page.locator('.offline-delivery-card').waitFor({ state: 'detached' });
      await page.reload(); await page.locator('#receiptForm').waitFor(); assert.equal(await page.locator('.record').count(), 0);
      await navigate(page, 'delivery'); assert.equal(await page.locator('.offline-delivery-card').count(), 0);
      assert.deepEqual(item.errors, [], 'Unexpected browser JavaScript errors'); assert.deepEqual(item.externalRequests, [], 'Application attempted external network requests');
    });
    item.status = 'passed';
  } catch (error) {
    item.status = 'failed'; item.failure = error.stack;
    console.error(`[${mode.name}] ${error.stack}`);
    if (page && !page.isClosed()) { await screenshot('failure').catch(() => {}); await writeFile(path.join(resultsDir, `${mode.name}-failure.html`), await page.content()).catch(() => {}); }
  } finally { await context?.close(); await writeFile(path.join(resultsDir, 'report.json'), JSON.stringify(report, null, 2)); }
}
try {
  await waitForServer();
  for (const mode of [
    { name: 'desktop-http', viewport: { width: 1440, height: 1000 } },
    { name: 'mobile-http', viewport: { width: 390, height: 844 } },
    { name: 'desktop-file-offline', file: true, viewport: { width: 1280, height: 900 } }
  ]) await scenario(mode);
  if (report.scenarios.some(item => item.status !== 'passed')) process.exitCode = 1;
} catch (error) { report.failure = error.stack; console.error(error); process.exitCode = 1; }
finally { server.kill(); await writeFile(path.join(resultsDir, 'report.json'), JSON.stringify(report, null, 2)); }
