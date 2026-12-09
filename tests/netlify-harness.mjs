import { PGlite } from '@electric-sql/pglite';
import { readFile,readdir } from 'node:fs/promises';
import { PostgresStore } from '../netlify/postgres.mjs';
import { NetlifyFileStore } from '../netlify/blob-store.mjs';
import { handleNetlifyRequest } from '../netlify/handler.mjs';
import { RemoteRepository } from '../remote-repository.mjs';

export const netlifyTestKey = 'TEST-ONLY-SETUP-KEY-DO-NOT-USE-IN-PRODUCTION-2026';
export const netlifyTestPassword = 'Only-a-Netlify-test-password-2026';
export class MemoryBlobStore {
  constructor() { this.objects = new Map(); this.failPut = false; this.failDelete = false; }
  async set(key, data, { metadata } = {}) { if (this.failPut) throw Error('Blob upload failed'); this.objects.set(key, { data: new Uint8Array(data).slice(), metadata }); }
  async getWithMetadata(key) { const item = this.objects.get(key); return item ? { data: item.data.slice().buffer, metadata: item.metadata } : null; }
  async delete(key) { if (this.failDelete) throw Error('Blob delete failed'); this.objects.delete(key); }
}
export async function netlifyEnvironment() {
  const pg = new PGlite();
  const migrations=new URL('../netlify/database/migrations/',import.meta.url);
  for(const name of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort())await pg.exec(await readFile(new URL(name,migrations),'utf8'));
  let queue = Promise.resolve();
  const pool = {
    async connect() {
      const previous = queue; let release;
      queue = new Promise(resolve => { release = resolve; });
      await previous;
      return { async query(input) {
        const text = typeof input === 'string' ? input : input.text;
        const value = await pg.query(text, typeof input === 'string' ? [] : input.values);
        return { rows: value.rows, rowCount: value.affectedRows, command: /^SELECT/i.test(text) ? 'SELECT' : text.split(' ')[0] };
      }, release };
    },
    async query(input) { const client = await this.connect(); try { return await client.query(input); } finally { client.release(); } },
  };
  const blob = new MemoryBlobStore(), env = { DB: new PostgresStore(pool), BUCKET: new NetlifyFileStore(blob), STAFF_SETUP_SECRET: netlifyTestKey };
  return { env, blob, pg, pool, async close() { await queue; await pg.close(); } };
}
export function netlifyClient(env, ip = '203.0.113.1') {
  let cookie = '';
  const fetcher = async (path, options = {}) => {
    const headers = new Headers(options.headers);
    if (cookie) headers.set('cookie', cookie);
    const request = new Request(`https://newtree.test${path}`, { ...options, headers, signal: undefined });
    const response = await handleNetlifyRequest(request, { ip }, env);
    const set = response.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return response;
  };
  const call = (path, data) => fetcher('/api/staff/' + path, { ...(data === undefined ? {} : { method: 'POST', body: JSON.stringify(data) }), headers: { 'X-NewTree-Request': '1', 'Content-Type': 'application/json' } });
  const repo = new RemoteRepository(fetcher); repo.staffMode = true;
  return { fetcher, call, repo };
}
export async function netlifyAdmin(env) {
  const owner = netlifyClient(env);
  const result = await owner.call('setup', { name: '测试管理员', username: 'boss', password: netlifyTestPassword, setup_key: netlifyTestKey });
  if (result.status !== 201) throw Error('Setup failed: ' + result.status + ' ' + await result.text());
  owner.user = (await result.json()).user;
  return owner;
}
export async function netlifyEmployee(env, owner, username, role) {
  const response = await owner.call('users', { name: username, username, role, password: netlifyTestPassword });
  if (response.status !== 201) throw Error('Staff creation failed: ' + response.status + ' ' + await response.text());
  const client = netlifyClient(env, '203.0.113.2'); client.user = (await response.json()).user;
  const login = await client.call('login', { username, password: netlifyTestPassword });
  if (login.status !== 200) throw Error('Login failed: ' + login.status + ' ' + await login.text());
  return client;
}
