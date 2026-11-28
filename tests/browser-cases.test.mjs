import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryIDB } from './memory-idb.mjs';
import { CHECK_DATABASE_PREFIX, acceptanceDatabaseName, writeAcceptanceFixture, readAcceptanceFixture, deleteAcceptanceFixture } from './browser-cases.mjs';

const runId = 'a0a0a0a0-1234-4123-8123-123456789012';
function checkFactory() {
  const databases = new Map(), opened = [], deleted = [];
  return { databases, opened, deleted, open(name) {
    opened.push(name);
    if (!databases.has(name)) databases.set(name, new MemoryIDB());
    const request = { result: databases.get(name) }; queueMicrotask(() => request.onsuccess()); return request;
  }, deleteDatabase(name) {
    deleted.push(name); databases.delete(name); const request = {}; queueMicrotask(() => request.onsuccess()); return request;
  } };
}
test('browser acceptance scenario keeps its entire lifecycle isolated from production data', async () => {
  const factory = checkFactory(), progress = [];
  const production = new MemoryIDB(); production.tables.receipts.set('keep', { id: 'keep', notes: '正式资料' });
  factory.databases.set('newtree-original-offline-v1', production);
  assert.deepEqual(await writeAcceptanceFixture(runId, { factory, report: value => progress.push(value) }), { receipts: 1, files: 4, deliveries: 1, plates: 1 });
  assert.equal(progress.filter(value => value.status === 'passed').length, 8);
  assert.equal(progress.some(value => value.status === 'failed'), false);
  assert.deepEqual(await readAcceptanceFixture(runId, { factory }), { receipts: 1, files: 4, deliveries: 1, plates: 1 });
  const database = factory.databases.get(acceptanceDatabaseName(runId));
  const file = [...database.tables.files.values()][0]; database.tables.files.set(file.id, { ...file, blob: new Blob(['broken'], { type: file.mime_type }) });
  await assert.rejects(readAcceptanceFixture(runId, { factory }), /关联不一致|文件内容不一致/);
  await deleteAcceptanceFixture(runId, factory);
  assert.equal(factory.databases.has(acceptanceDatabaseName(runId)), false);
  assert.equal(production.tables.receipts.get('keep').notes, '正式资料');
  assert.ok(factory.opened.every(name => name.startsWith(CHECK_DATABASE_PREFIX)));
  assert.deepEqual(factory.deleted, [acceptanceDatabaseName(runId)]);
});
test('acceptance runner rejects unsafe database identifiers before opening or deleting anything', async () => {
  const factory = checkFactory();
  for (const invalid of ['newtree-original-offline-v1', '', 'a/../b', null]) {
    await assert.rejects(writeAcceptanceFixture(invalid, { factory }), /验收编号无效/);
    assert.throws(() => deleteAcceptanceFixture(invalid, factory), /验收编号无效/);
  }
  assert.equal(factory.opened.length, 0); assert.equal(factory.deleted.length, 0);
});
