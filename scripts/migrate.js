import { neon } from '@neondatabase/serverless';
import { readFileSync } from 'node:fs';
const sql = neon(process.env.DATABASE_URL);
const text = readFileSync(new URL('../lib/schema.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '');
// All or nothing: a failure half-way leaves the database as it was.
await sql.transaction(text.split(/;[ \t]*(?:--.*)?$/m).filter((s) => s.trim()).map((s) => sql.query(s)));
console.log('Schema is up to date');
