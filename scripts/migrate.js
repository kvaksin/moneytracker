import { neon } from '@neondatabase/serverless';
import { readFileSync } from 'node:fs';
const sql = neon(process.env.DATABASE_URL);
const text = readFileSync(new URL('../lib/schema.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '');
for (const s of text.split(/;\s*$/m)) if (s.trim()) await sql.query(s);
console.log('Schema is up to date');
