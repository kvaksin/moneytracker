import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
/** In-process Postgres for development and tests. */
export async function localDb(dir) {
  const db = new PGlite(dir);
  await db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  return async (text, params) => (await db.query(text, params)).rows;
}
