export class NetlifyFileStore {
  constructor(store, readonlyFallback = null) { this.store = store; this.readonlyFallback = readonlyFallback; }
  async put(key, value, options = {}) {
    const content = new Uint8Array(value);
    if (options.sha256) {
      const actual = new Uint8Array(await crypto.subtle.digest('SHA-256', content));
      const expected = new Uint8Array(options.sha256);
      if (actual.length !== expected.length || actual.some((byte, n) => byte !== expected[n])) throw new Error('Attachment checksum mismatch');
    }
    await this.store.set(key, content, { metadata: { size: content.byteLength } });
    return { size: content.byteLength };
  }
  async get(key) {
    let value = await this.store.getWithMetadata(key, { type: 'arrayBuffer', consistency: 'strong' });
    if (!value && this.readonlyFallback) value = await this.readonlyFallback.getWithMetadata(key, { type: 'arrayBuffer', consistency: 'strong' });
    return value ? { size: value.data.byteLength, body: new Response(value.data).body } : null;
  }
  async delete(key) { await this.store.delete(key); }
}
