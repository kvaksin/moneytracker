// Local server with an in-memory database: nothing here touches production data.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { localDb } from '../lib/testdb.js';
import { createApp } from '../lib/app.js';
import { serve } from '../lib/http.js';

const pub = new URL('../public', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const q = await localDb();
// First local account to sign up as "admin" gets admin rights.
await q(`create function dev_admin() returns trigger language plpgsql as $$ begin new.is_admin := new.username = 'admin'; return new; end $$`);
await q(`create trigger dev_admin before insert on users for each row execute function dev_admin()`);
const handle = createApp(q, {
  secure: false,
  // Canned reply: local development never spends tokens.
  ai: async (p) => p.image ? { tokens: 0, text: '{"total":18.4,"currency":"EUR","date":null,"shop":"Sample Bakery","category":"Groceries"}' }
    : p.system.includes('budget app') ? { tokens: 0, text: JSON.stringify({ reply: `Sample answer from the local server to: ${p.user}`, add: /spent/.test(p.user) ? [{ kind: 'expense', amount: 12.5, category: 'Eating out', note: 'Lunch' }] : [] }) }
    : p.user.startsWith('Categories') ? { tokens: 0, text: '{"1":2,"2":1}' } : ({ tokens: 0, text: JSON.stringify({ tips: [{ title: 'Example: trim Groceries', why: 'Sample tip from the local server, not a real analysis.', category: 'Groceries', save: 40 }] }) }),
});
const port = process.env.PORT ?? 4310;
http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path.startsWith('/api/')) {
    let raw = '';
    for await (const c of req) raw += c;
    try { req.body = raw ? JSON.parse(raw) : null; } catch { req.body = null; }
    return serve(handle, req, res);
  }
  try {
    const file = join(pub, normalize(path === '/' ? '/index.html' : path));
    res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
    res.end(await readFile(file));
  } catch { res.statusCode = 404; res.end('Not found'); }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
