import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

export async function openDatabase({ url, path = './data/postgres' } = {}) {
  const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  if (!url) {
    if (path !== 'memory://') await mkdir(dirname(path), { recursive: true });
    const db = await PGlite.create(path);
    await db.exec(schema);
    return db;
  }
  const pool = new pg.Pool({ connectionString: url });
  await pool.query(schema);
  return {
    query: (sql, params) => pool.query(sql, params),
    close: () => pool.end(),
    async transaction(action) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await action(client);
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  };
}

export async function rows(db, sql, params = []) {
  return (await db.query(sql, params)).rows;
}
export async function one(db, sql, params = []) {
  return (await rows(db, sql, params))[0];
}
