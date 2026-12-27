/** Adapts a Node request/response pair to the app handler (used by Vercel and the dev server). */
export async function serve(handle, req, res) {
  const url = new URL(req.url, 'http://x');
  const route = url.searchParams.get('route') ?? url.pathname.replace(/^\/api\//, '');
  let body = null;
  try { body = req.body ?? null; } catch { /* malformed JSON is answered with 400 */ }
  const out = await handle({
    method: req.method, route, query: url.searchParams, body,
    cookieHeader: req.headers.cookie, contentType: req.headers['content-type'], account: req.headers['x-account'],
    ip: req.headers['x-real-ip'] ?? 'local',
  });
  res.statusCode = out.status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (out.setCookie) res.setHeader('Set-Cookie', out.setCookie);
  res.end(JSON.stringify(out.body));
}
