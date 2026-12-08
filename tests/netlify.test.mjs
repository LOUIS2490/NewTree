import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { postgresQuery } from '../netlify/postgres.mjs';
import { handleNetlifyRequest } from '../netlify/handler.mjs';
import { NetlifyFileStore } from '../netlify/blob-store.mjs';
import { fileMetadata } from '../model.mjs';
import { backupState, prepareRestore, createBackup, readBackup } from '../backup.mjs';
import { cleanupUploads } from '../cloud-api.mjs';
import { MemoryBlobStore, netlifyEnvironment, netlifyClient, netlifyAdmin, netlifyEmployee, netlifyTestKey, netlifyTestPassword } from './netlify-harness.mjs';
const receipt = name => ({ supplier_name: name, store_number: 4, boxes: 10, pallets: 1, files: [] });

test('four-character passwords work for initial admin, employee creation and reset; three characters are rejected', async () => {
  const fixture = await netlifyEnvironment();
  try {
    const owner = netlifyClient(fixture.env);
    assert.equal((await (await owner.call('session')).json()).password_min_length, 4);
    const setup = { name: '测试管理员', username: 'boss', password: '482', setup_key: netlifyTestKey };
    const shortSetup = await owner.call('setup', setup);
    assert.equal(shortSetup.status, 400);
    assert.match((await shortSetup.json()).error, /4–128/);
    assert.equal((await owner.call('setup', { ...setup, password: '4826' })).status, 201);
    const data = { name: '测试员工', username: 'four_char', role: 'receiving', password: '739' };
    assert.equal((await owner.call('users', data)).status, 400);
    const created = await owner.call('users', { ...data, password: '7391' });
    assert.equal(created.status, 201);
    const user = (await created.json()).user, worker = netlifyClient(fixture.env);
    assert.equal((await worker.call('login', { username: user.username, password: '7391' })).status, 200);
    assert.equal((await owner.call('reset-password', { id: user.id, password: '961' })).status, 400);
    assert.equal((await worker.fetcher('/api/state')).status, 200);
    assert.equal((await owner.call('reset-password', { id: user.id, password: '9615' })).status, 200);
    assert.equal((await worker.fetcher('/api/state')).status, 401);
    assert.equal((await worker.call('login', { username: user.username, password: '7391' })).status, 401);
    assert.equal((await worker.call('login', { username: user.username, password: '9615' })).status, 200);
  } finally { await fixture.close(); }
});

test('Netlify has cloud and company login build configuration, without a catch-all rewrite over APIs', async () => {
  const config = await readFile(new URL('../netlify.toml', import.meta.url), 'utf8');
  assert.match(config, /build:netlify/); assert.match(config, /dist\/netlify-public/); assert.match(config, /connect-src 'self'/);
  assert.doesNotMatch(config, /connect-src 'none'|\[\[redirects\]\]/);
  assert.throws(() => postgresQuery('SELECT ? WHERE x=?', [1]), /parameter/);
});

test('preview attachments are isolated: preview cleanup cannot remove production originals; all 10 MB survive storage', async () => {
  const primary = new MemoryBlobStore(), temporary = new MemoryBlobStore();
  const production = new NetlifyFileStore(primary), preview = new NetlifyFileStore(temporary, primary);
  const original = new Uint8Array(10 * 1024 * 1024); original[0] = 25; original[original.length - 1] = 94;
  const digest = await crypto.subtle.digest('SHA-256', original);
  await production.put('original', original, { sha256: digest });
  assert.equal((await preview.get('original')).size, original.length);
  await preview.delete('original');
  assert.deepEqual(new Uint8Array(await new Response((await production.get('original')).body).arrayBuffer()), original);
  await preview.put('preview-only', new Uint8Array([1, 2, 3]));
  assert.equal(await production.get('preview-only'), null);
  await assert.rejects(production.put('corrupt', new Uint8Array([99]), { sha256: digest }), /checksum/);
  assert.equal(await production.get('corrupt'), null);
});

test('independent first-admin setup rejects forged GPT identity, wrong keys, missing configuration and later reinitialization', async () => {
  const fixture = await netlifyEnvironment(); const { env } = fixture;
  try {
    const visitor = netlifyClient(env), session = await (await visitor.call('session')).json();
    assert.equal(session.user, null); assert.equal(session.can_setup, false); assert.equal(session.setup_key_required, true);
    assert.equal((await visitor.fetcher('/api/state')).status, 401);
    const data = { name: '不能冒领', username: 'intruder', password: netlifyTestPassword, setup_key: 'wrong' };
    const forged = new Request('https://newtree.test/api/staff/setup', { method: 'POST', headers: { 'X-NewTree-Request': '1', 'Content-Type': 'application/json', 'oai-authenticated-user-id': 'newtree-company' }, body: JSON.stringify(data) });
    assert.equal((await handleNetlifyRequest(forged, { ip: '203.0.113.9' }, env)).status, 403);
    assert.equal((await visitor.call('setup', data)).status, 403);
    const missing = await handleNetlifyRequest(new Request('https://newtree.test/api/staff/session'), {}, { ...env, STAFF_SETUP_SECRET: undefined });
    assert.equal((await missing.json()).setup_key_required, undefined);
    const owner = await netlifyAdmin(env);
    assert.equal((await owner.repo.read('receipts')).length, 0);
    assert.equal((await visitor.call('setup', { ...data, setup_key: netlifyTestKey })).status, 409);
    assert.equal((await (await visitor.call('session')).json()).setup_required, false);
    assert.equal((await (await env.DB.prepare('SELECT COUNT(*) AS n FROM nt_staff_users').all()).results[0]).n, 1);
    assert.equal((await owner.call('logout', {})).status, 200);
    assert.equal((await owner.fetcher('/api/state')).status, 401);
    assert.equal((await owner.call('login', { username: 'boss', password: netlifyTestPassword })).status, 200);
  } finally { await fixture.close(); }
});

test('Postgres and Netlify Blobs preserve receipts, owner permissions, attachment bytes, conflicts, request deduplication and backups', async () => {
  const fixture = await netlifyEnvironment(); const { env } = fixture;
  try {
    const owner = await netlifyAdmin(env), a = await netlifyEmployee(env, owner, 'receiver_a', 'receiving'), b = await netlifyEmployee(env, owner, 'receiver_b', 'receiving');
    const blob = new Blob(['Netlify original document bytes'], { type: 'application/pdf' });
    const meta = { ...fileMetadata({ name: 'document.pdf', size: blob.size, type: blob.type }, 'general'), id: crypto.randomUUID() };
    const saved = await a.repo.saveReceipt({ ...receipt('云端供应商'), files: [meta] }, null, [{ id: meta.id, blob }]);
    assert.equal(saved.created_by, a.user.id);
    assert.equal(await (await b.repo.read('files', meta.id)).blob.text(), await blob.text());
    await assert.rejects(b.repo.saveReceipt({ ...saved, boxes: 40 }, saved.revision), /自己/);
    await assert.rejects(a.repo.deleteReceipt(saved.id, saved.revision), /岗位/);
    const updated = await a.repo.saveReceipt({ ...saved, boxes: 12 }, saved.revision);
    await assert.rejects(a.repo.saveReceipt({ ...saved, boxes: 60 }, saved.revision), /修改/);
    assert.equal((await owner.repo.read('receipts'))[0].boxes, 12);
    const payload = { operation_id: crypto.randomUUID(), action: 'save-plate', input: { id: crypto.randomUUID(), value: 'ABCD12' }, new_files: [] };
    const options = { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NewTree-Request': '1' }, body: JSON.stringify(payload) };
    const first = await owner.fetcher('/api/mutate', options), second = await owner.fetcher('/api/mutate', options);
    assert.equal(first.status, 200); assert.deepEqual(await second.json(), await first.json());
    assert.equal((await owner.repo.read('plates')).length, 1);
    const before = await owner.repo.snapshot(), backup = await readBackup(await createBackup(before));
    assert.equal(backupState(backup), backupState(before));
    await owner.repo.restoreBackup(await prepareRestore(await owner.repo.snapshot(), backup));
    assert.equal(backupState(await owner.repo.snapshot()), backupState(before));
    await owner.repo.deleteReceipt(updated.id, updated.revision);
    assert.equal((await owner.fetcher('/api/files/' + meta.id)).status, 404);
    await cleanupUploads(env, 'newtree-company', Date.now() + 86400001);
    assert.equal(fixture.blob.objects.size, 0);
  } finally { await fixture.close(); }
});

test('Postgres tasks enforce driver assignment, batch counts, wrong-store blocking, saved order, durable timing and session revocation', async () => {
  const fixture = await netlifyEnvironment(); const { env } = fixture;
  try {
    const owner = await netlifyAdmin(env), driver = await netlifyEmployee(env, owner, 'driver_one', 'driver'), other = await netlifyEmployee(env, owner, 'driver_two', 'driver');
    const plate = await owner.repo.savePlate('ABCD12');
    const delivery = await owner.repo.saveDelivery({ delivery_number: 'NETLIFY-TRIP', driver_account_id: driver.user.id, driver_name: driver.user.name, vehicle_plate_id: plate.id, vehicle_plate: plate.plate_number, stores: [4, 8], items: [{ barcode: 'GO-LP-01', store_number: 4, quantity: 10 }, { barcode: 'MSV-LP-02', store_number: 8, quantity: 7 }] });
    assert.equal((await other.repo.read('deliveries')).length, 0);
    assert.equal((await driver.fetcher('/api/staff/users')).status, 403);
    let current = await driver.repo.taskAction(delivery.id, 'accept', 1);
    const started = current.delivery.task.started_at;
    current = await driver.repo.taskAction(delivery.id, 'scan', current.delivery.task.revision, { store_number: 4, barcode: 'GO-LP-01' });
    const repeat = await driver.repo.taskAction(delivery.id, 'scan', current.delivery.task.revision, { store_number: 4, barcode: 'GO-LP-01' });
    assert.equal(repeat.repeated, true); assert.equal(repeat.delivery.task.checks.length, 1);
    await assert.rejects(driver.repo.taskAction(delivery.id, 'scan', current.delivery.task.revision, { store_number: 4, barcode: 'MSV-LP-02' }), /未加入/);
    await assert.rejects(driver.repo.taskAction(delivery.id, 'complete-stop', current.delivery.task.revision, { store_number: 8 }), /顺序/);
    assert.equal((await owner.call('update', { id: driver.user.id, name: driver.user.name, role: 'receiving', active: true })).status, 409);
    current = await driver.repo.taskAction(delivery.id, 'complete-stop', current.delivery.task.revision, { store_number: 4 });
    current = await driver.repo.taskAction(delivery.id, 'complete-stop', current.delivery.task.revision, { store_number: 8 });
    assert.equal(current.delivery.task.status, 'completed'); assert.equal(current.delivery.task.started_at, started);
    assert.equal((await owner.call('update', { id: driver.user.id, name: driver.user.name, role: 'receiving', active: true })).status, 200);
    assert.equal((await driver.fetcher('/api/state')).status, 401);
    assert.equal((await owner.call('reset-password', { id: other.user.id, password: 'Another-test-password-2026' })).status, 200);
    assert.equal((await other.fetcher('/api/state')).status, 401);
    assert.equal((await owner.call('update', { id: owner.user.id, name: owner.user.name, role: 'driver', active: true })).status, 409);
  } finally { await fixture.close(); }
});

test('Postgres transactions roll back partial snapshots and concurrent writes preserve a single revision winner', async () => {
  const fixture = await netlifyEnvironment(); const { env } = fixture;
  try {
    const owner = await netlifyAdmin(env), saved = await owner.repo.saveReceipt(receipt('并发记录'));
    await assert.rejects(env.DB.batch([
      env.DB.prepare('DELETE FROM nt_records WHERE owner=?').bind('newtree-company'),
      env.DB.prepare('INSERT INTO missing_table (id) VALUES (?)').bind('rollback'),
    ]));
    assert.equal((await owner.repo.read('receipts')).length, 1);
    const a = netlifyClient(env, '203.0.113.3'), b = netlifyClient(env, '203.0.113.4');
    for (const client of [a, b]) assert.equal((await client.call('login', { username: 'boss', password: netlifyTestPassword })).status, 200);
    const values = await Promise.allSettled([a.repo.saveReceipt({ ...saved, boxes: 11 }, saved.revision), b.repo.saveReceipt({ ...saved, boxes: 12 }, saved.revision)]);
    assert.equal(values.filter(value => value.status === 'fulfilled').length, 1);
    assert.equal(values.filter(value => value.status === 'rejected').length, 1);
    assert.ok([11, 12].includes((await owner.repo.read('receipts'))[0].boxes));
  } finally { await fixture.close(); }
});
