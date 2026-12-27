// Local server with an in-memory database: nothing here touches production data.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { localDb } from '../lib/testdb.js';
import { createApp } from '../lib/app.js';
import { serve } from '../lib/http.js';
import { stripeHook } from '../lib/stripe.js';

const pub = new URL('../public', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const q = await localDb();
// First local account to sign up as "admin" gets admin rights.
await q(`create function dev_admin() returns trigger language plpgsql as $$ begin new.is_admin := new.username = 'admin'; return new; end $$`);
await q(`create trigger dev_admin before insert on users for each row execute function dev_admin()`);
const sample = (p) => p.image ? { tokens: 0, text: '{"total":18.4,"currency":"EUR","date":null,"shop":"Sample Bakery","category":"Groceries"}' }
    : p.system.includes('improve a personal budget') ? { tokens: 0, text: JSON.stringify({ summary: 'Sample summary from the local server, not a real analysis.', items: p.user.split('\n').slice(2).map((l) => ({ category: l.split(':')[0], title: `Sample title ${l.split(':')[0]}`, text: 'Sample suggestion with a longer explanation of what could be done here.', amount: 0.8 * Number(/\d+/.exec(l.split(':')[1])?.[0] ?? 0) })) }) }
    : p.system.includes('budget app') ? { tokens: 0, text: JSON.stringify({ reply: `Sample answer from the local server to: ${p.user}`, add: /spent/.test(p.user) ? [{ kind: 'expense', amount: 12.5, category: 'Eating out', note: 'Lunch' }] : [] }) }
    : p.system.includes('household bills') ? { tokens: 0, text: JSON.stringify(Object.fromEntries(p.user.split('\n').slice(1).filter((l) => /^\d+ /.test(l)).map((l) => [l.split(' ')[0], { every: /insurance|tax/i.test(l) ? 12 : /energy/i.test(l) ? 1 : /water/i.test(l) ? 3 : 0, why: 'Sample reason' }]))) }
    : p.system.includes('one emoji') ? { tokens: 0, text: JSON.stringify(Object.fromEntries(p.user.split('\n').map((l, i) => [i + 1, ['🥑', '🍜', '🚲', '🪴', '🧸', '🎻', '🏺', '🧭'][i % 8]]))) }
    : p.user.startsWith('Categories') ? { tokens: 0, text: '{"1":2,"2":1}' } : ({ tokens: 0, text: JSON.stringify({ tips: [{ title: 'Example: trim Groceries', why: 'Sample tip from the local server, not a real analysis.', category: 'Groceries', save: 40 }] }) });
const handle = createApp(q, {
  secure: false,
  stripe: true,
  // Pretends to refund, so the screens can be tried without Stripe.
  refunds: { refund: async () => 're_local', cancel: async () => {} },
  // Canned reply: local development never spends tokens.
  ai: async (p) => ({ input: 900, output: 250, cost: 285, ...sample(p) }),
});
const port = process.env.PORT ?? 4310;
http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path.startsWith('/api/')) {
    let raw = '';
    for await (const c of req) raw += c;
    if (path === '/api/stripe') {
      const out = await stripeHook(q, 'whsec_local', raw, req.headers['stripe-signature']);
      res.statusCode = out.status;
      return res.end(JSON.stringify(out.body));
    }
    try { req.body = raw ? JSON.parse(raw) : null; } catch { req.body = null; }
    return serve(handle, req, res);
  }
  try {
    const file = join(pub, normalize(path === '/' ? '/index.html' : path === '/admin' ? '/admin.html' : path));
    res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
    res.end(await readFile(file));
  } catch { res.statusCode = 404; res.end('Not found'); }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
