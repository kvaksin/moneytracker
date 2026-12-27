import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localDb } from '../lib/testdb.js';
import { createApp } from '../lib/app.js';
import { anonymousTotals } from '../lib/insights.js';
import { parseCsv, readStatement, suggest, toCents, storedAmount } from '../public/revolut.js';

const q = await localDb();
const handle = createApp(q);
function client(ip) {
  let cookie = '';
  return async (method, route, body = {}, query = '') => {
    const r = await handle({ method, route, body: method === 'GET' ? null : body, query: new URLSearchParams(query), cookieHeader: cookie, ip, contentType: 'application/json' });
    if (r.setCookie) cookie = r.setCookie.split(';')[0];
    return r;
  };
}
const pw = 'test-password-1';
const tx = (o = {}) => ({ kind: 'expense', amount: 1250, currency: 'EUR', date: '2026-12-01', note: 'x', ...o });

test('accounts cannot see or touch each other', async () => {
  const a = client('1'), b = client('2');
  assert.equal((await a('POST', 'signup', { username: 'Alice', password: pw })).status, 200);
  assert.equal((await b('POST', 'signup', { username: 'bob', password: pw })).status, 200);
  assert.equal((await b('POST', 'signup', { username: 'ALICE', password: pw })).status, 409);
  const boot = (await a('GET', 'bootstrap')).body, cat = boot.categories[0];
  assert.equal(boot.categories.length, 15);
  assert.equal(boot.user.plan, 'free');
  const id = (await a('POST', 'transactions', tx({ category_id: cat.id }))).body.id;
  assert.equal((await b('POST', 'transactions', tx({ category_id: cat.id }))).status, 400);
  assert.equal((await b('PUT', 'transactions', tx({ id, amount: 1 }))).status, 404);
  assert.equal((await b('PUT', 'categories', { id: cat.id, name: 'hacked' })).status, 404);
  await b('DELETE', 'transactions', { id });
  await b('DELETE', 'categories', { id: cat.id });
  assert.equal((await b('POST', 'import', { batch: randomUUID(), rows: [{ ...tx({ category_id: cat.id }), key: 'k' }] })).status, 400);
  assert.deepEqual((await b('GET', 'transactions', null, 'month=all')).body, []);
  const mine = (await a('GET', 'transactions', null, 'month=2026-12')).body;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].amount, 1250);
  assert.equal(mine[0].category_id, cat.id);
  await assert.rejects(q(`update transactions set category_id=(select c.id from categories c join users u on u.id=c.user_id where u.username='bob' and c.kind='expense' limit 1) where id=$1`, [id]));
});

test('category kind must match, deletion uncategorises', async () => {
  const c = client('3');
  await c('POST', 'signup', { username: 'carol', password: pw });
  const cats = (await c('GET', 'bootstrap')).body.categories;
  assert.equal((await c('POST', 'transactions', tx({ kind: 'income', category_id: cats[0].id }))).status, 400);
  await c('POST', 'transactions', tx({ category_id: cats[0].id }));
  assert.equal((await c('DELETE', 'categories', { id: cats[0].id })).status, 200);
  assert.equal((await c('GET', 'transactions', null, 'month=all')).body[0].category_id, null);
});

test('sessions, passwords, limits and account deletion', async () => {
  const d = client('4'), d2 = client('5'), x = client('6');
  assert.equal((await x('GET', 'bootstrap')).status, 401);
  assert.equal((await d('POST', 'signup', { username: 'dave', password: 'short' })).status, 400);
  await d('POST', 'signup', { username: 'dave', password: pw });
  assert.equal((await d2('POST', 'login', { username: 'Dave ', password: pw })).status, 200);
  assert.equal((await d('PUT', 'password', { current: 'nope', next: 'another-pass-2' })).status, 403);
  assert.equal((await d('PUT', 'password', { current: pw, next: 'another-pass-2' })).status, 200);
  assert.equal((await d2('GET', 'bootstrap')).status, 401);
  assert.equal((await d('GET', 'bootstrap')).status, 200);
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await x('POST', 'login', { username: 'dave', password: 'wrong' })).status);
  assert.equal(codes[0], 401);
  assert.equal(codes[10], 429);
  assert.equal((await d('DELETE', 'account', { password: 'another-pass-2' })).status, 200);
  assert.equal((await q(`select 1 from users where username='dave'`)).length, 0);
});

const CSV = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
CARD_PAYMENT,Current,2026-11-02 10:00:00,2026-11-03 08:00:00,Lidl 123,-20.50,0.00,EUR,COMPLETED,100.00
CARD_PAYMENT,Current,2026-11-02 10:00:00,2026-11-03 08:00:00,Lidl 123,-20.50,0.00,EUR,COMPLETED,79.50
CARD_REFUND,Current,2026-11-04 10:00:00,2026-11-05 08:00:00,Zara,15.00,0.00,EUR,COMPLETED,94.50
TOPUP,Current,2026-11-05 09:00:00,2026-11-05 09:00:00,Payroll from ACME,2000.00,0.00,EUR,COMPLETED,2094.50
ATM,Current,2026-11-06 09:00:00,2026-11-06 09:00:00,"Cash withdrawal at ""X"", Riga",-100.00,1.50,EUR,COMPLETED,1993.00
TRANSFER,Current,2026-11-07 09:00:00,2026-11-07 09:00:00,To EUR Savings,-200.00,0.00,EUR,COMPLETED,1793.00
TRANSFER,Savings,2026-11-07 09:00:00,2026-11-07 09:00:00,To EUR Savings,200.00,0.00,EUR,COMPLETED,200.00
EXCHANGE,Current,2026-11-08 09:00:00,2026-11-08 09:00:00,Exchanged to USD,-50.00,0.00,EUR,COMPLETED,1743.00
CARD_PAYMENT,Current,2026-11-09 09:00:00,,Hotel,-90.00,0.00,EUR,PENDING,
CARD_PAYMENT,Current,2026-11-10 09:00:00,2026-11-10 09:00:00,Mystery Shop 9,-7.00,0.00,EUR,COMPLETED,1736.00
`;

test('Revolut statement: parse, suggest, import twice, learn', async () => {
  const { items, skipped } = readStatement(parseCsv(CSV));
  assert.equal(items.length, 8);
  assert.deepEqual(skipped, { unfinished: 1, savings: 1 });
  assert.notEqual(items[0].key, items[1].key);
  assert.equal(items[4].value, -10150);
  const e = client('7');
  await e('POST', 'signup', { username: 'erin', password: pw });
  const boot = (await e('GET', 'bootstrap')).body;
  const name = (id) => boot.categories.find((c) => c.id === id)?.name;
  const s = items.map((i) => suggest(i, new Map(), boot.categories));
  assert.deepEqual(s.map((x) => (x.skip ? 'skip' : `${x.kind}/${name(x.category_id) ?? ''}`)),
    ['expense/Groceries', 'expense/Groceries', 'expense/Shopping', 'income/Salary', 'expense/Cash', 'saving/Rainy day', 'skip', 'expense/']);
  const rows = items.flatMap((i, n) => s[n].skip ? [] : [{ kind: s[n].kind, category_id: s[n].category_id, amount: storedAmount(s[n].kind, i.value), currency: i.currency, date: i.date, note: i.description, merchant: i.merchant, key: i.key }]);
  const batch = randomUUID();
  assert.deepEqual((await e('POST', 'import', { batch, rows })).body, { added: 7, skipped: 0 });
  assert.deepEqual((await e('POST', 'import', { batch: randomUUID(), rows })).body, { added: 0, skipped: 7 });
  const sum = (k) => all.filter((t) => t.kind === k).reduce((n, t) => n + t.amount, 0);
  const all = (await e('GET', 'transactions', null, 'month=2026-11')).body;
  assert.equal(sum('expense'), 2050 * 2 - 1500 + 10150 + 700);
  assert.equal(sum('income'), 200000);
  assert.equal(sum('saving'), 20000);
  const m = all.find((t) => t.note.startsWith('Mystery'));
  await e('POST', 'import', { batch: randomUUID(), rows: [{ ...rows.at(-1), key: 'other', note: 'Mystery Shop 10' }] });
  const fun = boot.categories.find((c) => c.name === 'Fun').id;
  assert.equal((await e('PUT', 'transactions', { ...m, category_id: fun })).body.also, 1);
  const rules = new Map((await e('GET', 'bootstrap')).body.rules.map((r) => [r.merchant, r]));
  assert.equal(suggest(items[7], rules, boot.categories).category_id, fun);
  await e('DELETE', 'transactions', { id: m.id });
  assert.equal((await e('POST', 'import', { batch: randomUUID(), rows })).body.added, 0);
  await e('DELETE', 'import', { id: batch });
  assert.equal((await e('GET', 'transactions', null, 'month=all')).body.length, 1);
});

test('translated headings and number formats', () => {
  const t = CSV.replace(/^.*\n/, 'Tips,Produkts,Sākts,Pabeigts,Apraksts,Summa,Maksa,Valūta,Statuss,Atlikums\n');
  assert.equal(readStatement(parseCsv(t)).items.length, 8);
  assert.throws(() => readStatement(parseCsv('a,b\n1,2\n')), /Revolut/);
  assert.deepEqual(['-12.50', '1,234.50', '1.234,50', '12,5', '1,234', '7', ''].map(toCents), [-1250, 123450, 123450, 1250, 123400, 700, 0]);
});

test('AI payload holds no personal data', () => {
  const cats = [{ id: 'secret-id', kind: 'expense', name: 'Groceries' }, { id: 'b', kind: 'expense', name: 'Loan to John Smith' }, { id: 'c', kind: 'saving', name: 'Anna wedding' }];
  const totals = [...cats, { id: null, kind: 'expense' }].map((c) => ({ month: '2026-11', currency: 'EUR', kind: c.kind, category_id: c.id, sum: 1000, n: 2, note: 'John', username: 'kv' }));
  const out = anonymousTotals(cats, totals);
  assert.deepEqual(out.map((o) => o.category), ['Groceries', 'Custom expense 1', 'Custom saving 1', 'Uncategorised']);
  assert.doesNotMatch(JSON.stringify(out), /john|smith|anna|kv|secret/i);
  assert.deepEqual(Object.keys(out[0]), ['month', 'type', 'category', 'currency', 'amount', 'payments']);
});
