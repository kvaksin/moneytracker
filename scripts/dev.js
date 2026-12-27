// Local server with an in-memory database: nothing here touches production data.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { localDb } from '../lib/testdb.js';
import { createApp } from '../lib/app.js';
import { serve } from '../lib/http.js';

const pub = new URL('../public', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const handle = createApp(await localDb(), { secure: false });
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
