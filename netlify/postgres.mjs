// A narrow compatibility boundary for the existing, parameterized D1 queries.
// Business rules remain in cloud-api.mjs and staff-auth.mjs on both platforms.
export function postgresQuery(sql, args = []) {
  let query = sql.replace(/json_extract\((\w+),'\$\.([\w.]+)'\)/g,
    (_, column, path) => `(${column}::jsonb #>> '{${path.split('.').join(',')}}')`)
    .replace(/json_each\(\?\)/g, 'jsonb_array_elements_text(?::jsonb) AS json_items(value)');
  if (/^INSERT OR IGNORE INTO /.test(query)) query = query.replace('INSERT OR IGNORE INTO ', 'INSERT INTO ') + ' ON CONFLICT DO NOTHING';
  let position = 0, quoted = false, text = '';
  for (let n = 0; n < query.length; n++) {
    const char = query[n];
    if (char === "'") {
      text += char;
      if (quoted && query[n + 1] === "'") { text += query[++n]; continue; }
      quoted = !quoted;
    } else text += char === '?' && !quoted ? `$${++position}` : char;
  }
  if (quoted || position !== args.length) throw new Error('NewTree SQL parameter mismatch');
  return { text, values: args };
}

const result = value => ({ success: true, results: value.rows || [], meta: { changes: value.command === 'SELECT' ? 0 : (value.rowCount || 0) } });
export class PostgresStore {
  constructor(pool) { this.pool = pool; }
  prepare(sql) {
    const db = this;
    return { sql, args: [], bind(...args) { return { ...this, args }; },
      async all() { return result(await db.pool.query(postgresQuery(this.sql, this.args))); },
      async first() { return (await this.all()).results[0] || null; },
      async run() { return (await db.batch([this]))[0]; } };
  }
  async batch(statements) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // All writes share this transaction-scoped lock, including single-statement
      // account changes. Concurrent instances cannot remove the last two admins,
      // interleave snapshot replacement, or bypass a revoked session at commit.
      await client.query('SELECT pg_advisory_xact_lock(782415033)');
      const values = [];
      for (const statement of statements) values.push(result(await client.query(postgresQuery(statement.sql, statement.args))));
      await client.query('COMMIT');
      return values;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }
}
