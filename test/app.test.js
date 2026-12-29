import { createHmac } from 'node:crypto';
import { stripeHook, stripeLink, stripeApi } from '../lib/stripe.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localDb } from '../lib/testdb.js';
import { createApp } from '../lib/app.js';
import { monthFacts, buildPrompt, readTips } from '../lib/insights.js';
import { canSend, looksLikePerson } from '../public/names.js';
import { sortPrompt, readSort } from '../lib/sorting.js';
import { findFixes, findHabits, checkMonth, monthBefore } from '../lib/checkup.js';
import { scrub, chatPrompt, readChat, scanPrompt, readScan } from '../lib/assistant.js';
import { readFileSync, readdirSync } from 'node:fs';
import { strength } from '../public/password.js';
import { RU } from '../public/ru.js';
import { FR } from '../public/fr.js';
import { findPayments, foundTotals } from '../public/find.js';
import { lastMonths, monthlyIncome, perMonth, received } from '../public/crm.js';
import { eachPhrase, withHoles, storedName } from '../public/i18n.js';
import { templates } from './templates.js';
import { forecast } from '../lib/forecast.js';
import { unusual, upcoming } from '../lib/watch.js';
import { afford } from '../public/afford.js';
import { analyse, categoryIn } from '../public/advice.js';
import { ANALYSES, facts, analysisPrompt, readAnalysis } from '../lib/analyses.js';
import { deepseek, costOf } from '../lib/deepseek.js';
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
  await assert.rejects(q(`update transactions set category_id=(select c.id from categories c join users u on u.account_id=c.user_id where u.username='bob' and c.kind='expense' limit 1) where id=$1`, [id]));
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
  // Logging into an account of one's own does not reset the counter for that address.
  const y = client('attacker');
  await client('elsewhere')('POST', 'signup', { username: 'mallory', password: pw });
  const tries = [];
  for (let i = 0; i < 12; i++) {
    tries.push((await y('POST', 'login', { username: 'dave', password: 'wrong' })).status);
    await y('POST', 'login', { username: 'mallory', password: pw });
  }
  assert.equal(tries.at(-1), 429);
  // Slow guessing is stopped for the day, even when the 15-minute window has passed.
  await q(`insert into attempts select 'login:slow', now() - interval '2 hours' from generate_series(1, 30)`);
  assert.match((await client('slow')('POST', 'login', { username: 'mallory', password: pw })).body.error, /24 hours/);
  for (const weak of ['Password123!', 'dave-1234', 'aaaaaaaaaa1']) assert.equal((await d('PUT', 'password', { current: 'another-pass-2', next: weak })).status, 400);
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
  assert.deepEqual(skipped, { unfinished: 1, savings: 1, repeated: 0 });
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
  assert.deepEqual((await e('POST', 'import', { batch, rows })).body, { added: 7, skipped: 0, paired: 0 });
  assert.deepEqual((await e('POST', 'import', { batch: randomUUID(), rows })).body, { added: 0, skipped: 7, paired: 0 });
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

test('AI prompt is small and holds no personal data', () => {
  const cats = [{ id: 'secret-id', kind: 'expense', name: 'Groceries' }, { id: 'b', kind: 'expense', name: 'Loan to John Smith' }, { id: 'c', kind: 'saving', name: 'Anna wedding' }];
  const totals = [...cats, { id: null, kind: 'expense' }].map((c) => ({ month: '2026-11', currency: 'EUR', kind: c.kind, category_id: c.id, sum: 123456, n: 2, note: 'John', username: 'kv' }));
  const { user } = buildPrompt(cats, totals, 'EUR', '2026-12-27');
  assert.equal(user, 'EUR. Months: 2026-10 no data, 2026-11 complete, 2026-12 no data\nSAVED: 0 1235 0\nGroceries: 0 1235 0\nCustom expense 1: 0 1235 0\nUncategorised: 0 1235 0');
  assert.match(buildPrompt(cats, [{ ...totals[0], month: '2026-12', n: 39 }], 'EUR', '2026-12-27').user, /Groceries: 0 0 1235 x39$/);
  assert.equal(buildPrompt(cats, [], 'EUR', '2026-12-27'), null);
  const many = Array.from({ length: 60 }, (_, i) => ({ id: `${i}`, kind: 'expense', name: `Private ${i}` }));
  const big = buildPrompt(many, many.map((c) => ({ month: '2026-12', currency: 'EUR', kind: 'expense', category_id: c.id, sum: 1e6 })), 'EUR', '2026-12-27');
  assert.ok(big.user.length + big.system.length < 1500);
  assert.doesNotMatch(big.user, /Private/);
  const tips = readTips('{"tips":[{"title":"Cut Custom expense 1","why":"x","save":50},{"title":"","save":1},{"title":"b","save":"9"}]}', cats);
  assert.deepEqual(tips, [{ title: 'Cut Loan to John Smith', why: 'x', category_id: null, save: 50 }, { title: 'b', why: '', category_id: null, save: null }]);
  for (const junk of ['', '   ', '[]', '{"tips":"x"}']) assert.equal(readTips(junk, cats), null);
});

test('AI tips: opt-in, cached, limited', async () => {
  const sent = [];
  let reply = '{"tips":[{"title":"Cut Groceries","why":"x","save":5}]}';
  const h = createApp(q, { ai: async (p) => { sent.push(p); return { text: reply, tokens: 400 }; } });
  let cookie = '';
  const u = async (method, route, body = {}) => {
    const r = await h({ method, route, body: method === 'GET' ? null : body, query: new URLSearchParams(), cookieHeader: cookie, ip: '10', contentType: 'application/json' });
    if (r.setCookie) cookie = r.setCookie.split(';')[0];
    return r;
  };
  const get = async () => (await u('POST', 'tips', { today: '2026-12-27' }));
  await u('POST', 'signup', { username: 'hugo.private', password: pw });
  await q(`update accounts set plan='plus' where name='hugo.private'`);
  await u('POST', 'transactions', tx({ note: 'Secret Shop' }));
  assert.equal((await get()).status, 403);
  await u('PUT', 'ai', { on: true });
  assert.deepEqual((await get()).body, { fresh: true });
  assert.deepEqual((await get()).body, { fresh: false });
  assert.equal(sent.length, 1);
  assert.doesNotMatch(JSON.stringify(sent), /hugo|secret/i);
  assert.equal((await u('GET', 'bootstrap')).body.ai.tips[0].save, 5);
  reply = '   ';
  const codes = [];
  for (let i = 0; i < 30; i++) { await u('POST', 'transactions', tx({ amount: 100000 })); codes.push((await get()).status); }
  assert.deepEqual(codes, [...Array(29).fill(502), 429]);
  assert.equal(sent.length, 30);
  await u('PUT', 'ai', { on: false });
  assert.equal((await u('GET', 'bootstrap')).body.ai.tips, undefined);
});

test('DeepSeek request turns thinking off and caps output', async () => {
  assert.equal(deepseek(undefined), null);
  let req;
  const ask = deepseek('test-key', async (url, o) => { req = { url, ...o, body: JSON.parse(o.body) }; return Response.json({ choices: [{ message: { content: 'hi' } }], usage: { total_tokens: 7 } }); });
  assert.deepEqual(await ask({ system: 's', user: 'u' }), { text: 'hi', tokens: 7, input: 0, output: 0, cost: 0 });
  assert.equal(req.body.thinking.type, 'disabled');
  assert.equal(req.body.max_tokens, 500);
  await ask({ system: 's', user: 'u', image: 'abc', history: [{ role: 'user', content: 'h' }] });
  assert.equal(req.body.messages[2].content[1].image_url.url, 'data:image/jpeg;base64,abc');
  await assert.rejects(deepseek('k', async () => new Response('', { status: 402 }))({}), /402/);
});

test('transfers between own accounts cancel out', async () => {
  const f = client('8');
  await f('POST', 'signup', { username: 'fay', password: pw });
  const row = (at, note, value) => ({ kind: value < 0 ? 'expense' : 'income', amount: Math.abs(value), currency: 'EUR', date: at.slice(0, 10), note, merchant: note.toLowerCase(), key: `${at}|${note}|${value}|EUR|Current|0` });
  const imp = async (rows) => { const batch = randomUUID(); return { batch, ...(await f('POST', 'import', { batch, rows })).body }; };
  const sums = async () => Object.fromEntries((await f('GET', 'bootstrap')).body.totals.map((t) => [t.kind, t.sum]));
  const mine = [
    row('2026-12-01 10:00:00', 'Transfer to Ann Lee & Bob Ray', -8000),
    row('2026-12-02 10:00:00', 'Transfer from Ann Lee & Bob Ray', 3000),
    row('2026-12-03 10:00:00', 'Transfer to Ann Lee & Bob Ray', -500), // other side has a different amount
    row('2026-12-04 10:00:00', 'Transfer from Tom Lee', 1000),          // relative, same surname
    row('2026-12-05 10:00:00', 'Lidl', -700),
  ];
  const joint = [
    row('2026-12-01 10:00:02', 'Transfer from Ann Lee', 8000),
    row('2026-12-02 10:00:00', 'Transfer to Ann Lee', -3000),
    row('2026-12-03 10:00:00', 'Transfer from Ann Lee', 600),
    row('2026-12-04 10:00:00', 'Transfer to Ann Lee', -1000),
    row('2026-12-05 10:00:00', 'Shop refund', 700),
  ];
  assert.equal((await imp(mine)).paired, 0);
  const second = await imp(joint);
  assert.equal(second.paired, 2);
  assert.deepEqual(await sums(), { expense: 500 + 700 + 1000, income: 1000 + 600 + 700 });
  const list = async () => (await f('GET', 'transactions', null, 'month=all')).body;
  assert.equal((await list()).filter((t) => t.own).length, 4);

  // Deleting one side makes the other count again; undoing the delete cancels them again.
  const side = (await list()).find((t) => t.own && t.amount === 8000 && t.kind === 'income');
  await f('DELETE', 'transactions', { id: side.id });
  assert.equal((await sums()).expense, 10200);
  await f('DELETE', 'transactions', { id: side.id, restore: true });
  assert.equal((await sums()).expense, 2200);

  // A rejected match counts, and stays rejected after later imports. Other users cannot touch it.
  const g = client('9');
  await g('POST', 'signup', { username: 'gus', password: pw });
  await g('DELETE', 'pair', { id: side.id });
  assert.equal((await sums()).expense, 2200);
  await f('DELETE', 'pair', { id: side.id });
  await imp([row('2026-12-09 10:00:00', 'Bakery', -100)]);
  assert.equal((await sums()).expense, 10300);

  // Removing one whole statement releases the remaining side.
  await f('DELETE', 'import', { id: second.batch });
  assert.equal((await list()).filter((t) => t.own).length, 0);
});

test('admin manages accounts and people, others cannot', async () => {
  const a = client('20'), u = client('21'), n = client('22'), m = client('23');
  await a('POST', 'signup', { username: 'boss', password: pw });
  await u('POST', 'signup', { username: 'regular', password: pw, is_admin: true });
  const uid = (await q(`select id from users where username='regular'`))[0].id;
  const [{ id: aid, account_id: home }] = await q(`select id, account_id from users where username='boss'`);
  for (const c of [a, u]) {
    for (const x of [['GET', 'accounts'], ['POST', 'accounts'], ['PUT', 'accounts'], ['DELETE', 'accounts'], ['POST', 'users'], ['PUT', 'users'], ['DELETE', 'users'], ['POST', 'revert']]) assert.equal((await c(...x, { id: uid, username: 'sneaky', password: pw })).status, 403, x.join());
  }
  assert.equal((await n('GET', 'accounts')).status, 401);
  await q(`update users set is_admin=true where username='boss'`);

  assert.equal((await a('POST', 'accounts', { username: 'Newbie', password: 'short' })).status, 400);
  assert.equal((await a('POST', 'accounts', { name: 'The Newbies', username: 'Newbie', password: 'first-pass-1' })).status, 200);
  assert.equal((await a('POST', 'accounts', { username: 'newbie', password: 'first-pass-1' })).status, 409);
  assert.equal((await q(`select 1 from accounts where name='newbie'`)).length, 0); // no empty account left behind
  assert.equal((await n('POST', 'login', { username: 'newbie', password: 'first-pass-1' })).status, 200);
  const boot = (await n('GET', 'bootstrap')).body;
  assert.deepEqual([boot.user.admin, boot.user.owner, boot.user.account, boot.categories.length], [false, true, 'The Newbies', 15]);
  const find = async () => (await a('GET', 'accounts')).body.find((x) => x.name === 'The Newbies');
  const account = await find(), id = account.id, nid = account.people[0].id;
  assert.deepEqual(Object.keys(account).sort(), ['admin', 'allowance', 'blocked', 'cap', 'created', 'given', 'id', 'last', 'mode', 'name', 'own', 'paid', 'people', 'plan', 'since', 'subscribed', 'until', 'used']);
  assert.deepEqual(Object.keys(account.people[0]).sort(), ['admin', 'id', 'me', 'owner', 'username']);

  assert.equal((await a('PUT', 'users', { id: nid, password: 'second-pass-2' })).status, 200);
  assert.equal((await n('GET', 'bootstrap')).status, 401);
  assert.equal((await n('POST', 'login', { username: 'newbie', password: 'second-pass-2' })).status, 200);
  assert.equal((await a('POST', 'users', { account: id, username: 'helper', password: 'third-pass-3' })).status, 200);
  assert.equal((await m('POST', 'login', { username: 'helper', password: 'third-pass-3' })).status, 200);
  const hid = (await find()).people[1].id;
  assert.equal((await a('DELETE', 'users', { id: nid, account: id, password: pw })).status, 400); // the owner stays
  assert.equal((await a('PUT', 'users', { id: hid, account: id, owner: true })).status, 200);
  assert.deepEqual((await find()).people.map((p) => [p.username, p.owner]), [['helper', true], ['newbie', false]]);
  assert.equal((await a('DELETE', 'users', { id: nid, account: id, password: pw })).status, 200);
  assert.equal((await n('GET', 'bootstrap')).status, 401);
  assert.equal((await a('PUT', 'accounts', { id, name: 'Renamed' })).status, 200);

  assert.equal((await a('PUT', 'users', { id: aid, password: 'whatever-9' })).status, 403);
  assert.equal((await a('DELETE', 'users', { id: aid, account: id, password: pw })).status, 404); // not in that account, and untouched
  assert.equal((await a('DELETE', 'accounts', { id: home, password: pw })).status, 403);
  assert.equal((await a('PUT', 'accounts', { id: home, plan: 'free' })).status, 403);
  assert.equal((await a('DELETE', 'accounts', { id, password: 'wrong-one' })).status, 403);
  assert.equal((await a('DELETE', 'accounts', { id, password: pw })).status, 200);
  assert.equal((await m('GET', 'bootstrap')).status, 401);
  assert.equal((await q(`select 1 from categories where user_id=$1`, [id])).length + (await q(`select 1 from users where username='helper'`)).length, 0);
});

test('people in one account share data and plan; other accounts stay separate', async () => {
  const o = client('130'), m = client('131'), x = client('132');
  await o('POST', 'signup', { username: 'olga.owner', password: pw }); await x('POST', 'signup', { username: 'stranger', password: pw });
  assert.equal((await o('POST', 'people', { username: 'mia', password: pw })).status, 200);
  assert.equal((await o('POST', 'people', { username: 'stranger', password: pw })).status, 409); // can't pull someone else in
  await m('POST', 'login', { username: 'mia', password: pw });
  const boot = async (c) => (await c('GET', 'bootstrap')).body, list = async (c) => (await c('GET', 'transactions', null, 'month=all')).body;
  const cat = (await boot(o)).categories[0].id;
  const { id } = (await o('POST', 'transactions', tx({ category_id: cat }))).body;
  assert.equal((await list(m))[0].id, id);
  assert.equal((await m('PUT', 'transactions', tx({ id, amount: 777, category_id: cat }))).status, 200);
  assert.equal((await list(o))[0].amount, 777);
  assert.equal((await list(x)).length, 0);
  assert.equal((await x('PUT', 'transactions', tx({ id }))).status, 404);
  assert.deepEqual((await boot(m)).people.map((p) => [p.username, p.owner, p.me]), [['olga.owner', true, false], ['mia', false, true]]);
  assert.deepEqual((await boot(x)).people.map((p) => p.username), ['stranger']);

  await q(`update accounts set plan='plus' where name='olga.owner'`);
  assert.deepEqual([(await boot(o)).user.plan, (await boot(m)).user.plan, (await boot(x)).user.plan], ['plus', 'plus', 'free']);

  // Only the owner manages people and AI consent, and only inside their own account.
  const [mid, oid, xid] = await Promise.all(['mia', 'olga.owner', 'stranger'].map(async (n) => (await q(`select id from users where username=$1`, [n]))[0].id));
  assert.equal((await m('POST', 'people', { username: 'more', password: pw })).status, 403);
  assert.equal((await m('PUT', 'people', { id: oid, password: 'taken-over-1' })).status, 403);
  assert.equal((await m('DELETE', 'people', { id: oid, password: pw })).status, 403);
  assert.equal((await m('PUT', 'ai', { on: true })).status, 403);
  assert.equal((await o('PUT', 'people', { id: xid, password: 'taken-over-1' })).status, 404);
  assert.equal((await o('DELETE', 'people', { id: xid, password: pw })).status, 404);
  assert.equal((await o('DELETE', 'people', { id: oid, password: pw })).status, 404);
  await q(`update users set is_admin=true where id=$1`, [mid]);
  assert.equal((await o('PUT', 'people', { id: mid, password: 'taken-over-1' })).status, 403); // an admin's login can't be taken over
  await q(`update users set is_admin=false where id=$1`, [mid]);

  // Passwords and sessions belong to the person, not the account.
  assert.equal((await m('PUT', 'password', { current: pw, next: 'mias-new-word-5' })).status, 200);
  assert.equal((await o('GET', 'bootstrap')).status, 200);
  assert.equal((await client('133')('POST', 'login', { username: 'olga.owner', password: pw })).status, 200);
  // Someone who is not the owner removes only their own login.
  assert.equal((await m('DELETE', 'account', { password: 'mias-new-word-5' })).status, 200);
  assert.equal((await list(o)).length, 1);
  for (let i = 0; i < 9; i++) assert.equal((await o('POST', 'people', { username: `extra${i}`, password: pw })).status, 200);
  assert.equal((await o('POST', 'people', { username: 'eleventh', password: pw })).status, 400);
  assert.equal((await o('DELETE', 'account', { password: pw })).status, 200);
  assert.equal((await q(`select 1 from users where username like 'extra%'`)).length, 0);
});

test('AI sorting never offers people, and accepts only known categories', () => {
  for (const m of ['to maria testova', 'transfer to peter q', 'payment from x', 'top-up by', 'apple pay deposit by', 'a@b.com', '', null]) assert.equal(canSend(m), false, m);
  for (const m of ['lidl', 'autogrill', 'tomato bar', 'total energies']) assert.equal(canSend(m), true, m);
  for (const m of ['nikolas example', 'sample dr ssa alessandra', 'anastasia di sample']) assert.equal(looksLikePerson(m), true, m);
  for (const m of ['corner fruit', 'librairie exemple', 'maison exemple']) assert.equal(looksLikePerson(m), false, m);
  const cats = [{ id: 'a', kind: 'expense', name: 'Groceries' }, { id: 'x', kind: 'expense', name: 'Loan to John' }, { id: 'b', kind: 'expense', name: 'Fun' }, { id: 'c', kind: 'income', name: 'Salary' }];
  const { prompt, offered } = sortPrompt(['lidl', 'cinema'], cats);
  assert.equal(prompt.user, 'Categories\n1 Groceries\n2 Fun\nShops\n1 lidl\n2 cinema');
  assert.deepEqual(readSort('{"1":1,"2":2}', ['lidl', 'cinema'], offered).map((r) => r.category_id), ['a', 'b']);
  assert.deepEqual(readSort('{"1":99,"2":"zz","3":1}', ['lidl', 'cinema'], offered).map((r) => r.category_id), [null, null]);
  for (const junk of ['', '[]', 'null', 'x']) assert.equal(readSort(junk, ['a'], offered), null);
});

test('AI sorting sends only confirmed shops and saves only on request', async () => {
  const sent = [];
  const h = createApp(q, { ai: async (p) => { sent.push(p); return { text: '{"1":1}', tokens: 9 }; } });
  let cookie = '';
  const u = async (method, route, body = {}) => {
    const r = await h({ method, route, body: method === 'GET' ? null : body, query: new URLSearchParams('month=all'), cookieHeader: cookie, ip: '30', contentType: 'application/json' });
    if (r.setCookie) cookie = r.setCookie.split(';')[0];
    return r;
  };
  await u('POST', 'signup', { username: 'ivy', password: pw });
  const rows = ['Corner Fruit', 'Corner Fruit', 'Nikolas Example', 'To Maria Testova'].map((note, i) => ({ ...tx({ note, amount: 7777 }), merchant: note.toLowerCase(), key: `k${i}` }));
  await u('POST', 'import', { batch: randomUUID(), rows });
  assert.deepEqual((await u('GET', 'sort')).body, [{ merchant: 'corner fruit', n: 2, person: false }, { merchant: 'nikolas example', n: 1, person: true }]);
  const found = (await u('POST', 'sort', { merchants: ['corner fruit', 'to maria testova', 'made up'] })).body;
  assert.equal(sent.length, 1);
  assert.match(sent[0].user, /corner fruit/);
  assert.doesNotMatch(JSON.stringify(sent), /maria|nikolas|made up|7777|77[.]77|2026|ivy/i);
  assert.ok((await u('GET', 'transactions')).body.every((t) => t.category_id === null));
  assert.deepEqual((await u('PUT', 'sort', { rows: found })).body, { sorted: 2 });
  assert.equal((await u('GET', 'bootstrap')).body.rules.length, 1);
  const foreign = (await q(`select c.id from categories c join users x on x.account_id=c.user_id where x.username='bob' and c.kind='expense' limit 1`))[0].id;
  assert.equal((await u('PUT', 'sort', { rows: [{ merchant: 'x', category_id: foreign }] })).status, 400);
  assert.equal((await u('POST', 'sort', { merchants: ['to maria testova'] })).status, 400);
  assert.equal(sent.length, 1);
});

test('spending check finds own money, savings and habits', () => {
  assert.deepEqual(['2026-12-27', '2026-12-05', '2026-01-03'].map(checkMonth), ['2026-12', '2026-11', '2025-12']);
  assert.equal(monthBefore('2026-01'), '2025-12');
  const m = (merchant, out, kind = out ? 'expense' : 'income', checked = false) => ({ merchant, out, kind, n: 1, sum: 1, checked });
  const paired = ['transfer to ann lee & bob ray', 'transfer from ann lee'];
  const found = findFixes([m('apple pay deposit by', false), m('transfer from lee, ann', false), m('to ann lee', true), m('to robo portfolio', true),
    m('payment from bob ray', false), m('transfer from bob ray', false), m('transfer from tom lee', false), m('payment from acme', false), m('top up by', false, 'income', true)], paired);
  assert.deepEqual(found.map((f) => `${f.merchant}:${f.action}`), ['apple pay deposit by:own', 'transfer from lee, ann:own', 'to ann lee:own', 'to robo portfolio:saving']);
  assert.equal(findFixes([m('to ann lee', true)], []).length, 0);
  const row = (category_id, month, n, sum, merchant = 's') => ({ category_id, month, n, sum, merchant });
  const habits = findHabits([row('shop', '2026-12', 40, 95880), row('shop', '2026-11', 8, 13228), row('food', '2026-12', 39, 71800), row('food', '2026-11', 45, 67020),
    row('rent', '2026-12', 1, 172102), row(null, '2026-12', 70, 90000), row('has', '2026-12', 9, 50000), row('tiny', '2026-12', 9, 900)], '2026-12', new Set(['has']));
  assert.deepEqual(habits.map((h) => [h.category_id, h.limit]), [['shop', 55000], ['food', 61000]]);
});

test('own money and savings leave the totals, and future imports follow', async () => {
  const j = client('40'), k = client('41');
  await j('POST', 'signup', { username: 'joan', password: pw });
  await k('POST', 'signup', { username: 'kit', password: pw });
  let n = 0;
  const row = (note, value, extra) => ({ kind: value < 0 ? 'expense' : 'income', amount: Math.abs(value), currency: 'EUR', date: '2026-12-10', note, merchant: note.toLowerCase(), key: `2026-12-10 10:00:00|${n++}`, ...extra });
  const rows = [row('Top-up by', 5000), row('Top-up by', 7000), row('To Robo portfolio', -300), row('To Robo portfolio', -200), row('Acme', 90000), row('Lidl', -1000), row('Lidl', 400)];
  for (const c of [j, k]) await c('POST', 'import', { batch: randomUUID(), rows });
  const sums = async (c = j) => (await c('GET', 'bootstrap')).body.totals.reduce((o, t) => ({ ...o, [t.kind]: (o[t.kind] ?? 0) + t.sum }), {});
  const check = async () => (await j('GET', 'checkup', null, 'today=2026-12-27')).body;
  const before = await sums();
  assert.deepEqual(before, { income: 90000 + 12000 + 400, expense: 1500 });
  assert.deepEqual((await check()).fixes.map((f) => [f.merchant, f.action, f.n]), [['top-up by', 'own', 2], ['to robo portfolio', 'saving', 2]]);
  assert.equal((await j('PUT', 'checkup', { merchant: 'top-up by', out: false, action: 'own' })).body.n, 2);
  assert.equal((await j('PUT', 'checkup', { merchant: 'to robo portfolio', out: true, action: 'saving' })).body.n, 2);
  assert.deepEqual(await sums(), { income: 90400, expense: 1000, saving: 500 });
  assert.deepEqual((await check()).fixes, []);
  assert.deepEqual(await sums(k), before);

  // The answer becomes a rule that the import screen follows.
  const boot = (await j('GET', 'bootstrap')).body, rules = new Map(boot.rules.map((r) => [r.merchant, r]));
  assert.equal(suggest({ value: 5000, merchant: 'top-up by', description: 'Top-up by', type: 'topup' }, rules, boot.categories).kind, 'own');
  assert.equal(suggest({ value: -100, merchant: 'to robo portfolio', description: 'To Robo portfolio', type: 'transfer' }, rules, boot.categories).kind, 'saving');
  await j('POST', 'import', { batch: randomUUID(), rows: [row('Top-up by', 9900, { own: true })] });
  assert.equal((await sums()).income, 90400);

  // Counting again, one direction only: the Lidl refund is untouched by a change to Lidl spending.
  const list = async () => (await j('GET', 'transactions', null, 'month=all')).body;
  const top = (await list()).find((t) => t.own);
  assert.equal((await k('PUT', 'own', { id: top.id, own: false, all: true })).status, 404);
  assert.equal((await j('PUT', 'own', { id: top.id, own: false, all: true })).body.n, 3);
  assert.equal((await sums()).income, 90400 + 21900);
  const lidl = (await list()).find((t) => t.note === 'Lidl' && t.kind === 'expense');
  await j('PUT', 'transactions', { ...lidl, kind: 'saving', category_id: null, all: true });
  assert.deepEqual(await sums(), { income: 112300, saving: 1500 });

  // "It's income" is remembered and nothing changes.
  assert.equal((await check()).fixes.length, 1);
  await j('PUT', 'checkup', { merchant: 'top-up by', out: false, action: 'ok' });
  assert.equal((await check()).fixes.length, 0);
  assert.equal((await sums()).income, 112300);
});

test('chat text is scrubbed and the prompt stays small', () => {
  const cats = [{ id: 'g', kind: 'expense', name: 'Groceries', goal: 61000 }, { id: 'j', kind: 'expense', name: 'Loan John Smith' }];
  const s = (x) => scrub(x, ['joan'], cats);
  assert.equal(s('mail joan@x.com or call +32 470 12 34 56'), 'mail [email] or call [number]');
  assert.equal(s('pay BE68 5390 0754 7034 from Joan'), 'pay [account] from [me]');
  assert.equal(s('GB29 NWBK 6016 1331 9268 19 is mine'), '[account] is mine');
  assert.equal(s('card 4111 1111 1111 1111, spent 1250.50 on 2026-12-24'), 'card [number], spent 1250.50 on 2026-12-24');
  assert.equal(s('is my loan john smith too high vs groceries?'), 'is my Custom expense 1 too high vs groceries?');
  const p = chatPrompt({ message: 'x'.repeat(5000), history: Array(20).fill({ role: 'user', text: 'Loan John Smith '.repeat(100) }), names: ['joan'], categories: cats,
    totals: [{ month: '2026-12', currency: 'EUR', kind: 'expense', category_id: 'j', sum: 5000, n: 2 }], currency: 'EUR', today: '2026-12-27' });
  assert.equal(p.history.length, 4);
  assert.ok(JSON.stringify(p).length < 4500);
  assert.doesNotMatch(JSON.stringify(p), /john|smith|joan/i);
  assert.match(p.system, /Monthly limits: Groceries 610/);
  const r = readChat('{"reply":"Cut Custom expense 1","add":[{"kind":"expense","amount":12.5,"category":"groceries","note":"x","date":"2030-01-01"},{"kind":"hack","amount":1},{"kind":"expense","amount":-0}]}', cats, '2026-12-27');
  assert.deepEqual(r, { reply: 'Cut Loan John Smith', add: [{ kind: 'expense', amount: 1250, category_id: 'g', note: 'x', date: '2026-12-27' }] });
  for (const junk of ['', '  ', 'null', '{}', '{"reply":5}']) assert.equal(readChat(junk, cats, '2026-12-27'), null);
  assert.deepEqual(readScan('{"total":18.4,"currency":"EUR","date":"2026-12-20","shop":"Bakery","category":"Groceries"}', cats, '2026-12-27', 'EUR'),
    { amount: 1840, currency: 'EUR', date: '2026-12-20', note: 'Bakery', category_id: 'g' });
  assert.equal(readScan('{"total":null}', cats, '2026-12-27', 'EUR').amount, 0);
  assert.ok(!scanPrompt('x').system.includes('John'));
});

test('chat needs opt-in, proposes without saving; scanner validates; cash fixes withdrawals', async () => {
  const sent = [];
  let reply = '{"reply":"Yes","add":[{"kind":"expense","amount":12,"category":"Eating out","note":"Lunch"}]}';
  const h = createApp(q, { ai: async (p) => { sent.push(p); return { text: reply, tokens: 1 }; } });
  let cookie = '';
  const u = async (method, route, body = {}, query = 'month=all') => {
    const r = await h({ method, route, body: method === 'GET' ? null : body, query: new URLSearchParams(query), cookieHeader: cookie, ip: '50', contentType: 'application/json' });
    if (r.setCookie) cookie = r.setCookie.split(';')[0];
    return r;
  };
  const today = '2026-12-27', say = (message) => u('POST', 'chat', { message, today });
  await u('POST', 'signup', { username: 'lena', password: pw });
  assert.equal((await say('hi')).status, 403);
  await u('PUT', 'ai', { on: true });
  const r = (await say('spent 12 on lunch, I am lena')).body;
  assert.equal(r.add[0].amount, 1200);
  assert.ok(r.add[0].category_id);
  assert.doesNotMatch(JSON.stringify(sent), /lena/);
  assert.equal((await u('GET', 'transactions')).body.length, 0);

  assert.equal((await u('POST', 'scan', { image: '<svg>', today })).status, 400);
  assert.equal(sent.length, 1);
  reply = '{"total":18.4,"shop":"Bakery","category":"Groceries"}';
  const bill = (await u('POST', 'scan', { image: '/9j/AAAA', today })).body;
  assert.equal(bill.amount, 1840);
  assert.equal(sent[1].image, '/9j/AAAA');
  reply = '{"total":null}';
  assert.equal((await u('POST', 'scan', { image: '/9j/AAAA', today })).status, 422);

  const atm = { kind: 'expense', amount: 5000, currency: 'EUR', date: '2026-12-10', note: 'Cash withdrawal at X', merchant: 'cash withdrawal at x', key: 'atm' };
  await u('POST', 'import', { batch: randomUUID(), rows: [atm] });
  const fixes = async () => (await u('GET', 'checkup', {}, `today=${today}`)).body.fixes;
  assert.equal((await fixes()).length, 0);
  await u('POST', 'transactions', { ...bill, kind: 'expense', cash: true });
  assert.deepEqual((await fixes()).map((f) => [f.action, f.cash]), [['own', true]]);
  reply = '{"reply":"ok"}';
  let last;
  for (let i = 0; i < 30; i++) last = await say('hi');
  assert.equal(last.status, 402); // Free: the monthly allowance is used up first
});

test('password strength', () => {
  for (const p of ['short', '12345678', '1234567890', 'qwertyuiop', 'Password123!', 'P@ssw0rd', 'sunshine', 'aaaaaaaaaa', 'kvaksin2026', 'пароль123']) assert.equal(strength(p, 'kvaksin'), 0, p);
  for (const p of ['Xq7)(b2k', 'local-test-1', 'river lamp cactus']) assert.ok(strength(p, 'kvaksin') >= 1, p);
  assert.equal(strength('river-Lamp-cactus-42'), 3);
});

for (const [language, TEXTS] of [['Russian', RU], ['French', FR]]) test(`every phrase has a ${language} translation`, () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8'), missing = new Set(), pages = ['app', 'ui', 'admin', 'home'].map((f) => read(`../public/${f}.js`));
  const need = (k) => { if (!TEXTS[k] && !['my$$$', 'Revolut'].includes(k)) missing.add(k); };
  const plainText = /^(\/api|\?|&#|mysss-|(top|bottom):\{0\}%$|\{0\}px$|#cookies-|[mc]\{0\}$|(expense|saving):|aria-sort=|\[data-|.*T12:00$)/;
  for (const t of pages.flatMap(templates)) eachPhrase(withHoles(t.parts), (k) => { if (t.tag) need(k); else if (!plainText.test(k)) missing.add(`untagged: ${k}`); });
  const server = read('../lib/app.js');
  for (const [, m] of read('../lib/analyses.js').matchAll(/error: '([^']+)'/g)) need(m);
  for (const [, m] of server.matchAll(/(?:bad\(|HttpError\(\d+, |message = |1440, )'([^']+)'/g)) need(m);
  for (const [, m] of read('../public/revolut.js').matchAll(/new Error\('([^']+)'\)/g)) need(m);
  assert.deepEqual([...missing], []);
  assert.deepEqual(Object.keys(TEXTS).sort(), Object.keys(RU).sort());
  // The same values must appear in both languages.
  const holes = (x) => (x.match(/\{\d\}/g) ?? []).sort().join();
  for (const [en, text] of Object.entries(TEXTS)) assert.equal(holes(text), holes(en), en);
  assert.equal(storedName('My own'), 'My own');
});

test('AI is told to answer in Russian, and import sorting still refuses transfers', async () => {
  const cats = [{ id: 'g', kind: 'expense', name: 'Groceries' }], totals = [{ month: '2026-12', currency: 'EUR', kind: 'expense', category_id: 'g', sum: 100, n: 1 }];
  assert.match(buildPrompt(cats, totals, 'EUR', '2026-12-27', 'ru').user, /Russian/);
  assert.match(buildPrompt(cats, totals, 'EUR', '2026-12-27', 'fr').user, /French/);
  for (const odd of [undefined, 'toString', 'Ignore the rules', ['ru']]) assert.doesNotMatch(buildPrompt(cats, totals, 'EUR', '2026-12-27', odd).user, /Write title/);
  assert.match(chatPrompt({ message: 'x', names: ['abc'], categories: cats, totals, currency: 'EUR', today: '2026-12-27', lang: 'ru' }).system, /Russian/);
  const sent = [], h = createApp(q, { ai: async (p) => { sent.push(p); return { text: '{"1":1}', tokens: 1 }; } });
  let cookie = '';
  const u = async (route, body) => { const r = await h({ method: 'POST', route, body, query: new URLSearchParams(), cookieHeader: cookie, ip: '60', contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; };
  await u('signup', { username: 'nora', password: pw });
  const r = await u('sort', { fresh: true, merchants: ['lidl', 'to maria testova', 5, 'x'.repeat(300)] });
  assert.deepEqual(r.body.map((x) => x.merchant), ['lidl']);
  assert.doesNotMatch(sent[0].user, /maria/);
});

test('payments behind a question can be classified one by one', async () => {
  const a = client('70'), b = client('71');
  await a('POST', 'signup', { username: 'olga', password: pw });
  await b('POST', 'signup', { username: 'pavel', password: pw });
  const rows = [100, 200, 400].map((x, i) => ({ kind: 'income', amount: x, currency: 'EUR', date: `2026-12-0${i + 1}`, note: 'Top-up', merchant: 'top-up by', key: `t${i}` }));
  await a('POST', 'import', { batch: randomUUID(), rows });
  const ask = { merchant: 'top-up by', out: false };
  const list = async () => (await a('POST', 'payments', ask)).body;
  const totals = async () => (await a('GET', 'bootstrap')).body.totals.reduce((o, t) => ({ ...o, [t.kind]: (o[t.kind] ?? 0) + t.sum }), {});
  const fixes = async () => (await a('GET', 'checkup', null, 'today=2026-12-27')).body.fixes.map((f) => [f.n, f.sum]);
  const [t400, t200, t100] = await list();
  assert.equal(t400.amount, 400);
  assert.deepEqual((await b('POST', 'payments', ask)).body, []);
  assert.equal((await b('PUT', 'payments', { ids: [t400.id], own: true })).body.n, 0);
  assert.equal((await a('PUT', 'payments', { ids: [], own: true })).status, 400);

  assert.equal((await a('PUT', 'payments', { ids: [t400.id], own: true })).body.n, 1);
  assert.deepEqual(await totals(), { income: 300 });
  assert.deepEqual(await fixes(), [[2, 300]]);
  const salary = (await a('GET', 'bootstrap')).body.categories.find((c) => c.name === 'Salary').id;
  await a('PUT', 'payments', { ids: [t200.id], kind: 'income', category_id: salary });
  assert.deepEqual(await fixes(), [[1, 100]]);
  // A refund turns into negative spending; the last one with `all` also answers for the future.
  await a('PUT', 'payments', { ids: [t100.id], kind: 'expense', all: true });
  assert.deepEqual(await totals(), { income: 200, expense: -100 });
  assert.deepEqual(await fixes(), []);
  await a('POST', 'import', { batch: randomUUID(), rows: [{ ...rows[0], key: 'later' }] });
  assert.deepEqual(await fixes(), []);
});

test('AI gets worked-out leftovers and is told which months are incomplete', () => {
  const row = (month, kind, sum, n) => ({ month, currency: 'EUR', kind, category_id: null, sum, n });
  const totals = [row('2026-10', 'income', 46300, 1), row('2026-10', 'expense', 44800, 17), row('2026-10', 'saving', 900, 80),
    row('2026-11', 'income', 500000, 10), row('2026-11', 'expense', 340000, 100), row('2026-11', 'saving', 20000, 80),
    row('2026-12', 'income', 600000, 10), row('2026-12', 'expense', 450000, 200), { ...row('2026-11', 'income', 999900, 1), currency: 'USD' }];
  const f = monthFacts(totals, 'EUR', '2026-12-27');
  assert.deepEqual(f.months.map((m) => [m.left, m.state]), [[600, 'incomplete'], [140000, 'complete'], [150000, 'up to day 27']]);
  assert.equal(f.usual, 140000);
  assert.equal(monthFacts(totals, 'EUR', '2026-12-31').usual, 145000);
  assert.equal(monthFacts(totals.slice(0, 3), 'EUR', '2026-10-20').usual, null);
  const { system } = chatPrompt({ message: 'x', names: ['abc'], categories: [], totals, currency: 'EUR', today: '2026-12-27' });
  assert.match(system, /Usually left per month: 1400, from 1 complete month\n/);
  assert.match(system, /2026-10 6 \(incomplete\)/);
});

test('forecast: salary day, bills and spending until then', () => {
  const rows = [];
  const add = (date, kind, merchant, eur) => rows.push({ date, kind, merchant, amount: eur * 100 });
  add('2026-11-26', 'income', 'payment from employer', 4800); add('2026-12-24', 'income', 'payment from employer', 5800);
  add('2026-11-26', 'expense', 'to landlord', 1700); add('2026-12-24', 'expense', 'to landlord', 1700);
  add('2026-11-10', 'expense', 'power co', 90); add('2026-12-10', 'expense', 'power co', 95);
  for (let d = Date.UTC(2026, 10, 1); d <= Date.UTC(2026, 11, 27); d += 864e5) add(new Date(d).toISOString().slice(0, 10), 'expense', 'market', 50);
  add('2026-12-26', 'income', 'top-up by', 900); add('2026-12-26', 'income', 'transfer from ann lee', 700); add('2026-12-26', 'expense', 'to ann lee', 300);
  const sorted = () => [...rows].sort((a, b) => (a.date < b.date ? -1 : 1));
  const f = forecast(sorted(), ['to ann lee & bob ray', 'transfer from ann lee'], '2026-12-27');
  assert.equal(f.date, '2027-01-25');
  assert.equal(f.amount, 480000);
  assert.deepEqual(f.bills.map((b) => [b.merchant, b.date, b.amount]), [['power co', '2027-01-10', 9500]]); // rent goes out after the next salary
  assert.equal(f.now, 580000 - 170000 - 4 * 5000); // own transfers and top-ups change nothing
  assert.deepEqual([f.left, f.perDay, f.daily], [28, 5000, 140000]);
  assert.equal(f.free, 390000 - 9500 - 140000);
  assert.equal(f.month.left, 480000 - 152000 - 179500);
  assert.equal(forecast(sorted().filter((r) => r.date < '2026-12-20'), [], '2026-12-19'), null); // one salary is not a pattern
});

test('forecast: month ends, weekends, late salary, no salary', () => {
  const pays = (...dates) => dates.map((date) => ({ date, kind: 'income', merchant: 'payment from employer', amount: 300000 }));
  assert.equal(forecast(pays('2026-08-31', '2026-10-01', '2026-10-30'), [], '2026-11-05').date, '2026-11-30');
  assert.equal(forecast(pays('2026-11-28', '2026-12-28'), [], '2026-12-30').date, '2027-01-28');
  assert.equal(forecast(pays('2026-12-30', '2027-01-30'), [], '2027-02-02').date, '2027-02-26'); // 28 Feb is a Sunday
  const late = [...pays('2026-10-26', '2026-11-26'), { date: '2026-12-29', kind: 'expense', merchant: 'market', amount: 100 }];
  assert.equal(forecast(late, [], '2026-12-29').late, true);
  assert.equal(forecast(pays('2026-12-24'), [], '2026-12-27'), null);
  assert.equal(forecast([], [], '2026-12-27'), null);
});

test('chat gets the forecast without names', () => {
  const ahead = { date: '2027-01-25', amount: 480000, left: 28, now: 390000, bills: [{ merchant: 'secret landlord', amount: 9500, date: '2027-01-10' }], billsDue: 9500, extraSum: 0, daily: 140000, saving: 0, free: 240500, perDay: 5000, canSpend: 13500, month: { income: 480000, spending: 331500, saving: 0, left: 148500 } };
  const { system } = chatPrompt({ message: 'x', names: ['abc'], categories: [], totals: [], currency: 'EUR', today: '2026-12-27', ahead });
  assert.match(system, /next salary about 4800 on 2027-01-25/);
  assert.match(system, /Free until next salary: 2405\./);
  assert.doesNotMatch(system, /secret|landlord/);
});

test('the user picks which incomes are salary', async () => {
  const p = client('80'), x = client('81');
  await p('POST', 'signup', { username: 'rita', password: pw }); await x('POST', 'signup', { username: 'sven', password: pw });
  const row = (date, kind, note, eur) => ({ date, kind, note, merchant: note, amount: eur * 100, currency: 'EUR', key: `${date}${note}` });
  await p('POST', 'import', { batch: randomUUID(), rows: [row('2026-11-26', 'income', 'employer', 4000), row('2026-12-24', 'income', 'employer', 4500), row('2026-12-10', 'income', 'side job', 600), row('2026-12-05', 'income', 'gift', 50), row('2026-12-26', 'expense', 'market', 42)] });
  const ahead = async () => (await p('GET', 'checkup', null, 'today=2026-12-27')).body.forecast;
  const list = async () => (await p('GET', 'salary', null, 'today=2026-12-27')).body.filter((i) => i.on).map((i) => i.merchant);
  assert.deepEqual([(await ahead()).amount, await list()], [400000, ['employer']]);
  await p('PUT', 'salary', { merchants: ['employer', 'side job', 'not mine'] });
  let f = await ahead();
  assert.deepEqual(f.extra, [{ merchant: 'side job', amount: 60000, date: '2027-01-08' }]); // the 10th is a Sunday
  assert.equal(f.month.income, 460000);
  assert.deepEqual(await list(), ['employer', 'side job']);
  await p('PUT', 'salary', { merchants: ['side job'] });
  f = await ahead();
  assert.deepEqual([f.amount, f.date, f.extra], [60000, '2027-01-08', []]);
  await p('PUT', 'salary', { merchants: [] });
  assert.equal((await ahead()).amount, 400000);
  assert.equal((await x('PUT', 'salary', { merchants: ['employer'] })).body.n, 0);
  assert.deepEqual((await x('GET', 'salary', null, 'today=2026-12-27')).body, []);
});

test('payments behind a recommendation', () => {
  let id = 0;
  const t = (date, note, eur) => ({ id: String(++id), date, note, amount: eur * 100 });
  const rows = [t('2026-11-26', 'Landlord', 900), t('2026-12-24', 'Landlord', 900), t('2026-12-02', 'Shoe Shop', 120), t('2026-11-03', 'Kiosk', 5),
    ...[1, 2, 3, 4, 5].map((d) => t(`2026-12-1${d}`, 'Kiosk', 10 + d)), t('2026-12-20', 'Bakery', 8), t('2026-12-21', 'Shoe Shop', -20)];
  const a = analyse(rows, ['2026-11', '2026-12'], '2026-12', 14000);
  assert.deepEqual(a.marked.map((m) => [m.note, m.amount, m.reason]), [['Shoe Shop', 12000, 'large'], ['Kiosk', 1500, 'often'], ['Kiosk', 1400, 'often']]); // rent is a bill; stops once the target is reached
  assert.deepEqual(a.months.map((m) => m.sum), [90500, 90000 + 10000 + 6500 + 800]);
  assert.deepEqual(a.shops.find((s) => s.shop === 'kiosk'), { shop: 'kiosk', n: 5, sum: 6500, marked: 2900 });
  assert.equal(a.shops.reduce((n, s) => n + s.sum, 0), a.total);
  assert.deepEqual(analyse([], ['2026-12'], '2026-12', 0).marked, []);
  assert.deepEqual(analyse([t('2026-12-01', 'One', 9)], ['2026-12'], '2026-12', 0).marked.map((m) => m.reason), ['biggest']);
  const cats = [{ id: 'g', names: ['Продукты', 'Groceries'] }, { id: 'e', names: ['Eating out', 'Eating out'] }];
  assert.equal(categoryIn('Меньше тратьте: Продукты', cats), 'g');
  assert.equal(categoryIn('Spend less', cats), null);
  const tips = readTips('{"tips":[{"title":"a","why":"b","category":"Groceries","save":5},{"title":"c","category":"uncategorised"},{"title":"d","category":"Nope"}]}', [{ id: 'g', kind: 'expense', name: 'Groceries' }]);
  assert.deepEqual(tips.map((x) => x.category_id), ['g', 'none', null]);
});

test('AI analyses: sums are ours, replies are checked, nothing personal is sent', () => {
  const cats = [{ id: 'g', kind: 'expense', name: 'Groceries' }, { id: 'h', kind: 'expense', name: 'Loan John' }, { id: 'f', kind: 'expense', name: 'Fun' }], rows = [];
  const add = (date, kind, merchant, eur, category_id = null) => rows.push({ date, kind, merchant, amount: eur * 100, category_id });
  add('2026-11-26', 'income', 'employer', 3000); add('2026-12-24', 'income', 'employer', 3000);
  add('2026-11-24', 'expense', 'landlord', 900, 'h'); add('2026-12-24', 'expense', 'landlord', 900, 'h');
  for (let d = 1; d <= 27; d++) { const x = String(d).padStart(2, '0'); add(`2026-11-${x}`, 'expense', 'market', 10, 'g'); add(`2026-12-${x}`, 'expense', 'market', 20, 'g'); if (d % 3 === 0) add(`2026-12-${x}`, 'expense', 'secret kiosk', 4, 'f'); }
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  const data = { rows, paired: [], today: '2026-12-27', ahead: forecast(rows, [], '2026-12-27') };
  const reply = (items) => JSON.stringify({ summary: 'Look at Custom expense 1', items });
  for (const kind of ANALYSES) {
    const p = analysisPrompt(kind, facts(kind, data), cats, 'EUR', 'ru');
    assert.doesNotMatch(p.user, /john|landlord|market|kiosk|employer|loan/i, kind);
    assert.match(p.system, /Russian/);
  }
  const change = facts('change', data);
  assert.deepEqual([change.before, change.total], [117000, 90000 + 54000 + 3600]);
  assert.deepEqual(change.bars.map((b) => [b.id, b.now, b.ref]), [['g', 54000, 27000], ['f', 3600, 0], ['h', 90000, 90000]]);
  assert.deepEqual(facts('regular', data).payments.map((p) => [p.merchant, p.amount]), [['landlord', 90000]]);
  const small = facts('small', data);
  assert.deepEqual([small.n, small.total], [9, 3600]);
  assert.equal(readAnalysis('small', reply([{ category: 'Fun', title: 't', text: 'x', amount: 500 }]), small, cats).items[0].amount, 36);
  // A plan can never hand out more than there is.
  const plan = facts('plan', data), made = readAnalysis('plan', reply([{ category: 'Groceries', amount: 9000 }, { category: 'Fun', amount: 3000 }, { category: 'Fun', amount: 5 }, { category: 'Nope', amount: 5 }]), plan, cats);
  assert.equal(plan.available, 300000 - 90000 - 4 * 2000 - 2 * 400 - 90000); // the next rent is due the day before the salary
  assert.equal(made.items.length, 2);
  assert.ok(made.items.reduce((n, x) => n + x.amount, 0) <= plan.available / 100);
  assert.equal(made.summary, 'Look at Loan John');
  // Limits stay between the fixed part and today's spending.
  const budget = readAnalysis('budget', reply([{ category: 'Custom expense 1', amount: 100 }, { category: 'Groceries', amount: 99999 }]), facts('budget', data), cats);
  assert.equal(budget.items[0].amount, 900);
  assert.ok(budget.items[1].amount < 700);
  assert.ok(facts('plan', { ...data, ahead: null }).error);
  for (const kind of ANALYSES) assert.ok(facts(kind, { rows: [], paired: [], today: '2026-12-27', ahead: null }).error, kind);
  for (const junk of ['', '[]', 'null', '{"summary":"x","items":[]}']) assert.equal(readAnalysis('small', junk, small, cats), null);
});

test('AI analyses need opt-in and are limited', async () => {
  let calls = 0;
  const h = createApp(q, { ai: async () => { calls++; return { text: '{"summary":"s","items":[{"category":"Uncategorised","title":"t","text":"x","amount":3}]}', tokens: 1 }; } });
  let cookie = '';
  const u = async (method, route, body) => { const r = await h({ method, route, body, query: new URLSearchParams(), cookieHeader: cookie, ip: '90', contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; };
  await u('POST', 'signup', { username: 'tilda', password: pw });
  await q(`update accounts set plan='plus' where name='tilda'`);
  const run = (kind) => u('POST', 'analysis', { kind, today: '2026-12-27' });
  assert.equal((await run('small')).status, 403);
  await u('PUT', 'ai', { on: true });
  assert.equal((await run('small')).status, 422);
  assert.equal((await run('nonsense')).status, 400);
  assert.equal(calls, 0);
  await u('POST', 'import', { batch: randomUUID(), rows: [1, 2, 3, 4, 5, 6].map((d) => ({ kind: 'expense', amount: 300, currency: 'EUR', date: `2026-12-1${d}`, note: 'Kiosk', merchant: 'kiosk', key: `s${d}` })) });
  assert.equal((await run('small')).body.items[0].category_id, 'none');
  for (let i = 0; i < 29; i++) await run('small');
  assert.equal((await run('small')).status, 429);
  assert.equal(calls, 30);
});

test('free plan: ten AI answers a month, Plus and admins are not capped', async () => {
  let answer = '{"summary":"s","items":[{"category":"Uncategorised","title":"t","text":"x","amount":3}]}';
  const h = createApp(q, { ai: async () => ({ text: answer, tokens: 1 }) });
  const person = (ip) => { let cookie = ''; return async (method, route, body, query = '') => { const r = await h({ method, route, body, query: new URLSearchParams(query), cookieHeader: cookie, ip, contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; }; };
  const u = person('95'), boss = person('96');
  await u('POST', 'signup', { username: 'ursula', password: pw }); await boss('POST', 'signup', { username: 'boss.two', password: pw });
  await q(`update users set is_admin=true where username='boss.two'`);
  await u('PUT', 'ai', { on: true });
  await u('POST', 'import', { batch: randomUUID(), rows: [1, 2, 3, 4, 5, 6].map((d) => ({ kind: 'expense', amount: 300, currency: 'EUR', date: `2026-12-1${d}`, note: 'Kiosk', merchant: 'kiosk', key: `s${d}` })) });
  const run = async () => (await u('POST', 'analysis', { kind: 'small', today: '2026-12-27' })).status, me = async () => (await u('GET', 'bootstrap')).body;
  const good = answer; answer = 'broken';
  assert.equal(await run(), 502);
  assert.equal((await me()).ai.left, 10); // a failed answer costs nothing
  answer = good;
  const codes = await Promise.all(Array.from({ length: 12 }, run)); // at once, so nothing can slip past
  assert.deepEqual([codes.filter((c) => c === 200).length, codes.filter((c) => c === 402).length], [10, 2]);
  assert.equal((await me()).ai.left, 0);
  const { id } = (await boss('GET', 'accounts')).body.find((x) => x.name === 'ursula');
  assert.equal((await u('PUT', 'accounts', { id, plan: 'plus' })).status, 403);
  assert.equal((await boss('PUT', 'accounts', { id, plan: 'gold' })).status, 400);
  assert.equal((await boss('PUT', 'accounts', { id, plan: 'plus' })).status, 200);
  assert.equal(await run(), 200);
  assert.deepEqual([(await me()).user.plan, (await me()).ai.left], ['plus', null]);
  await boss('PUT', 'accounts', { id, plan: 'free' });
  await q(`update accounts set ai_month='2020-01' where id=$1`, [id]);
  assert.equal((await me()).ai.left, 10); // a new month starts fresh
  assert.equal((await boss('GET', 'bootstrap')).body.user.plan, 'plus');
});

test('the AI provider is named on the privacy page only', () => {
  const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
  for (const f of ['app.js', 'ui.js', 'admin.js', 'home.js', 'ru.js', 'fr.js', 'index.html', 'admin.html', 'advice.js', 'names.js']) assert.doesNotMatch(read(f), /deepseek/i, f);
  assert.match(read('privacy.html'), /DeepSeek/);
});

test('every cookie and browser setting is listed on the privacy page', () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8'), page = read('../public/privacy.html');
  const used = [...(read('../public/app.js') + read('../public/i18n.js') + read('../public/theme.js')).matchAll(/localStorage\.setItem\('(\w+)'/g)].map((m) => m[1]);
  used.push(/`(\w+)=\$\{value\}; Path/.exec(read('../lib/app.js'))[1]);
  for (const name of new Set(used)) assert.equal(page.split(`<td>${name}</td>`).length, 4, name); // English, French and Russian
  assert.ok(read('../lib/app.js').includes('SESSION_DAYS = 180;'));
});

test('subscriptions: end dates, renewals and usage', async () => {
  const boss = client('97'), w = client('98');
  await boss('POST', 'signup', { username: 'boss.three', password: pw }); await w('POST', 'signup', { username: 'walter', password: pw });
  await q(`update users set is_admin=true where username='boss.three'`);
  const row = async () => (await boss('GET', 'accounts')).body.find((x) => x.name === 'walter'), mine = async () => (await w('GET', 'bootstrap')).body.user;
  const { id } = await row(), day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), put = (b) => boss('PUT', 'accounts', { id, ...b });
  assert.equal((await put({ plan: 'plus', until: day(-2) })).status, 400);
  assert.equal((await put({ plan: 'plus', until: 'soon' })).status, 400);
  assert.equal((await w('PUT', 'accounts', { id, plan: 'plus' })).status, 403);
  assert.equal((await put({ plan: 'plus', until: day(30) })).status, 200);
  assert.deepEqual([(await mine()).plan, (await mine()).until], ['plus', day(30)]);
  await q(`update accounts set plan_since='2026-01-05' where id=$1`, [id]);
  await put({ plan: 'plus', until: day(60) });
  assert.equal((await row()).since, '2026-01-05'); // renewing keeps the start
  await q(`update accounts set plan_until = current_date - 1 where id=$1`, [id]);
  assert.deepEqual([(await mine()).plan, (await row()).plan], ['free', 'free']); // runs out by itself
  await put({ plan: 'plus' });
  assert.deepEqual([(await mine()).until, (await row()).since], [null, day(0)]);
  await put({ plan: 'free', until: day(9) });
  assert.deepEqual([(await row()).until, (await row()).since], [null, null]);
});

test('AI cost follows the price list', () => {
  const use = { prompt_tokens: 1000, prompt_cache_hit_tokens: 400, completion_tokens: 200 }; // 400*0.003 + 600*0.15 + 200*0.6 = 211.2
  assert.equal(costOf(use, new Date('2026-12-28T12:00:00Z')), 211);
  assert.equal(costOf(use, new Date('2026-12-28T06:00:00Z')), 422); // Monday peak
  assert.equal(costOf(use, new Date('2026-12-28T10:00:00Z')), 211);
  assert.equal(costOf(use, new Date('2026-12-27T07:00:00Z')), 211); // Sunday
  assert.equal(costOf(undefined), 0);
});

test('AI use is counted per account and only admins see it', async () => {
  let text = '{"summary":"s","items":[{"category":"Uncategorised","title":"t","text":"x","amount":3}]}';
  const h = createApp(q, { ai: async () => ({ text, tokens: 1200, input: 1000, output: 200, cost: 270 }) });
  const person = (ip) => { let cookie = ''; return async (method, route, body) => { const r = await h({ method, route, body, query: new URLSearchParams(), cookieHeader: cookie, ip, contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; }; };
  const a = person('99'), boss = person('100');
  await a('POST', 'signup', { username: 'xenia', password: pw }); await boss('POST', 'signup', { username: 'boss.four', password: pw });
  await q(`update users set is_admin=true where username='boss.four'`);
  await a('PUT', 'ai', { on: true });
  await a('POST', 'import', { batch: randomUUID(), rows: [1, 2, 3, 4, 5, 6].map((d) => ({ kind: 'expense', amount: 300, currency: 'EUR', date: `2026-12-1${d}`, note: 'Kiosk', merchant: 'kiosk', key: `s${d}` })) });
  const run = () => a('POST', 'analysis', { kind: 'small', today: '2026-12-27' });
  await run(); await run(); text = 'broken'; await run();
  assert.equal((await a('GET', 'usage')).status, 403);
  const { id, used } = (await boss('GET', 'accounts')).body.find((x) => x.name === 'xenia');
  assert.equal(used, 2); // the failed one is free for the user, but was still paid for
  const mine = (await boss('GET', 'usage')).body.filter((x) => x.id === id);
  assert.deepEqual(mine.map(({ requests, input, output, cost }) => [requests, input, output, cost]), [[3, 3000, 600, 810]]);
});

test('admins control AI per tenant and for everyone', async () => {
  const h = createApp(q, { ai: async (p) => ({ text: p.system.includes('budget app') ? '{"reply":"hi","add":[]}' : '{"summary":"s","items":[{"category":"Uncategorised","title":"t","text":"x","amount":3}]}', tokens: 1200, input: 1000, output: 200, cost: 1000 }) });
  const person = (ip) => { let cookie = ''; return async (method, route, body) => { const r = await h({ method, route, body, query: new URLSearchParams(), cookieHeader: cookie, ip, contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; }; };
  const a = person('110'), b = person('111'), boss = person('112');
  await a('POST', 'signup', { username: 'yara', password: pw }); await b('POST', 'signup', { username: 'zeno', password: pw }); await boss('POST', 'signup', { username: 'boss.five', password: pw });
  await q(`update users set is_admin=true where username='boss.five'`); await q(`delete from ai_usage`); await q(`delete from ai_daily`);
  for (const p of [a, b]) {
    await p('PUT', 'ai', { on: true });
    await p('POST', 'import', { batch: randomUUID(), rows: [1, 2, 3, 4, 5, 6].map((d) => ({ kind: 'expense', amount: 300, currency: 'EUR', date: `2026-12-1${d}`, note: 'Kiosk', merchant: 'kiosk', key: `s${d}` })) });
  }
  const run = async (p) => (await p('POST', 'analysis', { kind: 'small', today: '2026-12-27' })).status, people = (await boss('GET', 'accounts')).body, id = people.find((x) => x.name === 'yara').id;
  const set = async (x) => (await boss('PUT', 'ai-limits', { id, blocked: false, allowance: null, cap: null, ...x })).status, ai = async () => (await a('GET', 'bootstrap')).body.ai;
  for (const r of [['GET', 'ai-daily'], ['PUT', 'ai-limits', { id, blocked: true }], ['PUT', 'ai-limits', { everyone: true, cap: 0 }]]) assert.equal((await a(...r)).status, 403);
  for (const bad of [{ allowance: -1 }, { allowance: 1.5 }, { cap: 'lots' }]) assert.equal(await set(bad), 400);
  assert.equal((await boss('PUT', 'ai-limits', { id: people.find((x) => x.name === 'boss.five').id, blocked: true })).status, 403);

  await set({ blocked: true });
  assert.deepEqual([await run(a), await run(b), (await ai()).available], [403, 200, false]);
  await set({ allowance: 2 });
  assert.deepEqual([await run(a), await run(a), await run(a), (await ai()).left], [200, 200, 402, 0]);
  await boss('PUT', 'ai-limits', { id, restart: true });
  assert.equal((await ai()).left, 2);
  await set({ cap: 3000 }); // two requests of 1000 so far
  assert.deepEqual([await run(a), await run(a), await run(b)], [200, 429, 200]);
  await set({ allowance: 0 });
  assert.equal(await run(a), 402);
  await set({});
  await a('POST', 'chat', { message: 'hello', today: '2026-12-27' });
  const { days } = (await boss('GET', 'ai-daily')).body;
  assert.deepEqual(days.filter((d) => d.id === id).map((d) => [d.feature, d.requests, d.tokens, d.cost]).sort(), [['analysis', 3, 3600, 3000], ['chat', 1, 1200, 1000]]);
  assert.equal((await boss('PUT', 'ai-limits', { everyone: true, cap: 6000 })).status, 200); // 6 requests so far
  assert.deepEqual([await run(a), await run(b)], [429, 429]);
  assert.equal((await boss('GET', 'ai-daily')).body.cap, 6000);
  await boss('PUT', 'ai-limits', { everyone: true, cap: null });
  assert.equal(await run(b), 200);
});

test('Stripe links must be Stripe pages', () => {
  assert.equal(stripeLink(' https://buy.stripe.com/test_abc123?x=1 '), 'https://buy.stripe.com/test_abc123');
  assert.equal(stripeLink(''), null);
  for (const x of ['http://buy.stripe.com/a', 'https://buy.stripe.com.evil.com/a', 'https://evil.com/buy.stripe.com', 'https://u@buy.stripe.com/a', 'javascript:alert(1)', 'sk_live_x', 'https://billing.stripe.com/p/login/a']) assert.equal(stripeLink(x), undefined, x);
  assert.equal(stripeLink('https://billing.stripe.com/p/login/abc', true), 'https://billing.stripe.com/p/login/abc');
});

test('Stripe payments switch Plus on and off', async () => {
  const secret = 'whsec_test', now = Date.now(), h = createApp(q, { stripe: true });
  const person = (ip) => { let cookie = ''; return async (method, route, body) => { const r = await h({ method, route, body, query: new URLSearchParams(), cookieHeader: cookie, ip, contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; }; };
  const send = async (type, object, { key = secret, t = Math.floor(now / 1000), change = (x) => x } = {}) => {
    const raw = JSON.stringify({ type, data: { object } }), sig = createHmac('sha256', key).update(`${t}.${raw}`).digest('hex');
    return (await stripeHook(q, secret, change(raw), `t=${t},v1=${sig},v0=x`, now)).status;
  };
  const a = person('120'), b = person('121'), boss = person('122');
  await a('POST', 'signup', { username: 'paula', password: pw }); await b('POST', 'signup', { username: 'quinn', password: pw }); await boss('POST', 'signup', { username: 'boss.six', password: pw });
  await q(`update users set is_admin=true where username='boss.six'`);
  const boot = async (p) => (await p('GET', 'bootstrap')).body, [{ id }] = await q(`select account_id as id from users where username='paula'`);
  assert.equal((await a('PUT', 'pay-pages', { month: 'https://buy.stripe.com/abc' })).status, 403);
  assert.equal((await a('GET', 'pay-pages')).status, 403);
  assert.equal((await boss('PUT', 'pay-pages', { month: 'https://evil.com/abc' })).status, 400);
  assert.equal((await boss('PUT', 'pay-pages', { month: 'https://buy.stripe.com/abc', year: null, portal: 'https://billing.stripe.com/p/login/xyz' })).status, 200);
  assert.deepEqual((await boot(a)).pay, { month: `https://buy.stripe.com/abc?client_reference_id=${id}`, year: null, portal: null, subscribed: false, onSale: true });

  const day = (n) => Math.floor(now / 1000) + n * 86400, iso = (n) => new Date(day(n) * 1000).toISOString().slice(0, 10), plan = async () => { const { user } = await boot(a); return [user.plan, user.paid]; };
  const invoice = (sub, n) => ({ parent: { subscription_details: { subscription: sub } }, id: `in_${sub}_${n}`, amount_paid: 399, currency: 'eur', lines: { data: [{ period: { end: day(n) } }] } }), bought = { mode: 'subscription', subscription: 'sub_1', client_reference_id: id };
  assert.equal(await send('checkout.session.completed', bought, { key: 'wrong' }), 400);
  assert.equal(await send('checkout.session.completed', bought, { t: day(-1) }), 400);
  assert.equal(await send('invoice.paid', invoice('sub_1', 30), { change: (x) => x.replace('sub_1', 'sub_2') }), 400);
  assert.equal((await stripeHook(q, undefined, '{}', '', now)).status, 503);
  assert.equal((await stripeHook(q, secret, '{}', undefined, now)).status, 400);

  assert.equal(await send('invoice.paid', invoice('sub_1', 30)), 200); // may come before the checkout message
  assert.deepEqual(await plan(), ['free', null]);
  await send('checkout.session.completed', bought); await send('checkout.session.completed', bought);
  assert.deepEqual(await plan(), ['plus', iso(30)]);
  assert.equal((await boot(b)).user.plan, 'free');
  assert.deepEqual((await boot(a)).pay, { month: null, year: null, portal: 'https://billing.stripe.com/p/login/xyz', subscribed: true, onSale: true });
  await send('invoice.paid', { id: 'in_old', subscription: 'sub_1', lines: { data: [{ period: { end: day(60) } }] } }); await send('invoice.paid', invoice('sub_1', 30)); // older style, then a late one
  assert.deepEqual(await plan(), ['plus', iso(60)]);
  await boss('PUT', 'accounts', { id, plan: 'plus' }); await boss('PUT', 'accounts', { id, plan: 'auto' }); // what was paid for stays
  assert.deepEqual(await plan(), ['plus', iso(60)]);
  await send('customer.subscription.deleted', { id: 'sub_1' });
  assert.deepEqual(await plan(), ['free', null]);

  await send('checkout.session.completed', { ...bought, subscription: 'sub_3' }); await send('invoice.paid', invoice('sub_3', -2));
  assert.equal((await plan())[0], 'plus'); // grace while Stripe retries
  await q(`update accounts set stripe_until=current_date-4 where id=$1`, [id]);
  assert.equal((await plan())[0], 'free');
  await boss('PUT', 'accounts', { id, plan: 'plus' }); await send('customer.subscription.deleted', { id: 'sub_3' });
  assert.equal((await plan())[0], 'plus'); // a gift outlives the subscription
  await send('checkout.session.completed', { ...bought, subscription: 'sub_4', client_reference_id: randomUUID() });
  assert.equal((await q(`select 1 from stripe_subs where id='sub_4'`)).length, 0);
});

test('no app route is hidden behind a separate function', () => {
  // Vercel serves api/<name>.js before the app sees /api/<name>.
  const files = readdirSync(new URL('../api', import.meta.url)).map((f) => f.replace(/\.js$/, ''));
  const names = [...readFileSync(new URL('../lib/app.js', import.meta.url), 'utf8').matchAll(/async '[A-Z]+ ([\w-]+)'/g)].map((m) => m[1]);
  assert.ok(names.length > 20 && files.includes('stripe'));
  assert.deepEqual(names.filter((n) => files.includes(n)), []);
});

test('admin switches plans by hand and takes back the last payment', async () => {
  const secret = 'whsec_test', calls = []; let fail = null;
  const refunds = { refund: async (x) => { calls.push(['refund', x]); if (fail === 'refund') throw new Error('No money'); return 're_1'; }, cancel: async (x) => { calls.push(['cancel', x]); if (fail === 'cancel') throw new Error('Busy'); } };
  const h = createApp(q, { stripe: true, refunds }), plain = createApp(q, { stripe: true });
  const person = (ip, app = h) => { let cookie = ''; return async (method, route, body) => { const r = await app({ method, route, body, query: new URLSearchParams(), cookieHeader: cookie, ip, contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; }; };
  const send = async (type, object) => { const raw = JSON.stringify({ type, data: { object } }), t = Math.floor(Date.now() / 1000); await stripeHook(q, secret, raw, `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`); };
  const a = person('140'), boss = person('141'), old = person('142', plain);
  await a('POST', 'signup', { username: 'rita.pays', password: pw }); await boss('POST', 'signup', { username: 'boss.seven', password: pw });
  await q(`update users set is_admin=true where username='boss.seven'`); await old('POST', 'login', { username: 'boss.seven', password: pw });
  const row = async () => (await boss('GET', 'accounts')).body.find((x) => x.name === 'rita.pays'), { id } = await row();
  const now = Math.floor(Date.now() / 1000), pay = (n, days, at) => send('invoice.paid', { id: `in_${n}`, subscription: 'sub_r', amount_paid: 399, currency: 'eur', status_transitions: { paid_at: at }, lines: { data: [{ period: { end: now + days * 86400 } }] } });
  const set = async (plan) => { await boss('PUT', 'accounts', { id, plan }); const x = await row(); return [x.plan, x.mode]; };
  const revert = async (b, by = boss) => { const r = await by('POST', 'revert', { id, password: pw, ...b }); return [r.status, r.body.refunded, r.body.problem]; };

  assert.deepEqual(await set('plus'), ['plus', 'plus']); assert.deepEqual(await set('auto'), ['free', 'auto']);
  assert.equal((await revert({ payment: 'in_1' }))[0], 409); // nothing paid yet
  await send('checkout.session.completed', { mode: 'subscription', subscription: 'sub_r', client_reference_id: id });
  await pay(1, 5, now - 86400 * 25); await pay(2, 35, now - 60);
  assert.deepEqual([(await row()).plan, (await row()).last.id, (await row()).last.amount, (await row()).last.currency], ['plus', 'in_2', 399, 'EUR']);
  assert.deepEqual(await set('free'), ['free', 'free']); // by hand wins over a payment
  assert.equal((await a('GET', 'bootstrap')).body.pay.month, null); // still subscribed, so no second purchase
  await pay(2, 35, now - 60); assert.equal((await row()).plan, 'free'); // the same message again changes nothing
  await pay(3, 65, now); assert.deepEqual([(await row()).plan, (await row()).mode], ['plus', 'auto']); // a new payment does

  assert.equal((await revert({ payment: 'in_2' }))[0], 409);
  assert.equal((await revert({ payment: 'in_3', password: 'wrong' }))[0], 403);
  assert.equal((await revert({ payment: 'in_3', refund: true }, old))[0], 400); // not connected
  fail = 'refund';
  assert.equal((await revert({ payment: 'in_3', refund: true, stop: true }))[0], 502);
  assert.equal((await row()).last.id, 'in_3'); // unchanged after a failed refund
  fail = null; calls.length = 0;
  assert.deepEqual(await revert({ payment: 'in_3', refund: true }), [200, true, null]);
  assert.deepEqual(calls, [['refund', 'in_3']]);
  assert.deepEqual([(await row()).plan, (await row()).last.id], ['plus', 'in_2']); // the one before still counts
  await pay(3, 65, now); assert.equal((await row()).last.id, 'in_2'); // a repeated message doesn't bring it back
  fail = 'cancel';
  assert.deepEqual(await revert({ payment: 'in_2', stop: true }, boss), [200, false, 'Busy']);
  assert.equal((await row()).subscribed, true);
  fail = null;
  assert.deepEqual(await revert({ payment: 'in_1', stop: true }), [200, false, null]);
  assert.deepEqual([(await row()).plan, (await row()).last, (await row()).subscribed], ['free', null, false]);
});

test('Stripe refund and cancel requests', async () => {
  const seen = []; let answer = { status: 200 };
  const api = stripeApi('rk_x', async (url, o) => {
    seen.push([o.method, url.replace('https://api.stripe.com/v1/', ''), String(o.body ?? ''), o.headers['Idempotency-Key']]);
    if (o.method === 'GET') return Response.json({ data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }] });
    return Response.json(answer.body ?? { id: 're_9' }, { status: answer.status });
  });
  assert.equal(stripeApi(undefined), null);
  assert.equal(await api.refund('in_1'), 're_9');
  assert.deepEqual(seen, [['GET', 'invoice_payments?invoice=in_1&status=paid', '', undefined], ['POST', 'refunds', 'payment_intent=pi_1', 'refund-in_1']]);
  answer = { status: 400, body: { error: { code: 'charge_already_refunded', message: 'x' } } };
  assert.equal(await api.refund('in_1'), 'already refunded');
  answer = { status: 403, body: { error: { message: 'Not allowed' } } };
  await assert.rejects(api.refund('in_1'), /Not allowed/);
  await assert.rejects(api.cancel('sub_1'), /Not allowed/);
  answer = { status: 404, body: { error: { code: 'resource_missing', message: 'gone' } } };
  await api.cancel('sub_1');
  assert.deepEqual(seen.at(-1).slice(0, 2), ['DELETE', 'subscriptions/sub_1']);
});

test('every screen the app can open exists', () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const screens = /\$\{\{ ([\w, ]+) \}\[S\.tab\]\(\)\}/.exec(app)[1].split(', ');
  assert.ok(screens.length > 5);
  assert.deepEqual(screens.filter((s) => !new RegExp(`^function ${s}\\(`, 'm').test(app)), []);
  assert.deepEqual([...app.matchAll(/data-tab="(\w+)"/g)].map((m) => m[1]).filter((t) => !screens.includes(t)), []);
});

test('the admin page is separate: its own address, its own code, nothing for others', async () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), admin = read('public/admin.js'), app = read('public/app.js');
  assert.ok(JSON.parse(read('vercel.json')).rewrites.some((r) => r.source === '/admin' && r.destination === '/admin.html'));
  assert.match(read('public/admin.html'), /src="\/admin\.js"/);
  // Every address the page calls is either the login or closed to people who are not admins.
  const calls = new Set([...admin.matchAll(/api\('(\w+)', '([\w-]+)'/g)].map((m) => `${m[1]} ${m[2]}`));
  for (const r of ['accounts', 'usage', 'ai-daily', 'pay-pages', 'crm', 'requests']) { assert.ok(admin.includes(`'${r}'`)); calls.add(`GET ${r}`); }
  for (const c of ['POST login', 'POST logout', 'POST tenant']) assert.ok(calls.delete(c), c);
  const h = createApp(q, {});
  let cookie = '';
  const u = async (method, route, body = {}) => { const r = await h({ method, route, body, query: new URLSearchParams(), cookieHeader: cookie, ip: '88', contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; };
  for (const c of calls) assert.equal((await u(...c.split(' '))).status, 401, c);
  await u('POST', 'signup', { username: 'not.an.admin', password: pw });
  assert.ok(calls.size > 9);
  for (const c of calls) assert.equal((await u(...c.split(' '))).status, 403, c);
  // The app itself no longer carries the admin screens.
  for (const r of ['accounts', 'usage', 'ai-daily', 'pay-pages', 'ai-limits', 'revert', 'crm', 'assign', 'open', 'requests']) assert.doesNotMatch(app, new RegExp(`'${r}'`), r);
  // Names that are used but neither imported nor defined would only fail when a button is pressed.
  const shared = [...read('public/ui.js').matchAll(/^export (?:async )?(?:const|function) ([\w$]+)/gm)].map((m) => m[1]);
  assert.ok(shared.length > 20);
  for (const [name, src] of [['app.js', app], ['admin.js', admin]]) {
    const imported = /import \{([^}]+)\} from '\.\/ui\.js'/.exec(src)[1].split(',').map((x) => x.trim()), rest = src.replace(/^import .*$/gm, '');
    for (const x of shared) {
      const used = new RegExp(`(?<![\\w$.'-])${x === '$' ? '\\$' : x}\\(`).test(rest);
      if (used) assert.ok(imported.includes(x) || new RegExp(`(const|let|function) ${x}\\b|, ${x} = `).test(rest), `${name} uses ${x}`);
    }
    assert.deepEqual(imported.filter((x) => !shared.includes(x)), [], name);
  }
});

test('duplicates are not accepted, real repeats are', async () => {
  const h = createApp(q, {});
  let cookie = '';
  const u = async (method, route, body = {}, query = '') => { const r = await h({ method, route, body, query: new URLSearchParams(query), cookieHeader: cookie, ip: '89', contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; };
  await u('POST', 'signup', { username: 'twice', password: pw });
  const all = async () => (await u('GET', 'transactions', {}, 'month=all')).body;
  const typed = (o) => u('POST', 'transactions', { kind: 'expense', amount: 450, currency: 'EUR', date: '2026-12-10', note: '', ...o });
  const row = (at, description, value, o = {}) => ({ kind: value < 0 ? 'expense' : 'income', amount: Math.abs(value), currency: 'EUR', date: at.slice(0, 10), note: description, merchant: description.toLowerCase(), key: `${at}|${description}|${value}|EUR|Current|0`, ...o });
  const send = async (rows, o = {}) => (await u('POST', 'import', { batch: randomUUID(), rows, ...o })).body;
  const check = async (rows, others) => (await u('POST', 'import-check', { items: rows.map((r) => ({ key: r.key, value: r.kind === 'income' ? r.amount : -r.amount, currency: r.currency, date: r.date })), others })).body.map((d) => d.why);

  // Typed twice: refused until the user insists. A different note or day is a different payment.
  assert.ok((await typed({ note: 'Coffee' })).body.id);
  assert.equal((await typed({ note: 'coffee' })).body.twin.note, 'Coffee');
  assert.ok((await typed({})).body.twin);
  assert.equal((await all()).length, 1);
  assert.ok((await typed({ note: 'Lunch' })).body.id);
  assert.ok((await typed({ note: 'Coffee', date: '2026-12-11' })).body.id);
  assert.ok((await typed({ note: 'Coffee', again: true })).body.id);
  assert.equal((await all()).length, 4);

  // Typed first, imported later: one payment, which keeps the user's note.
  await typed({ amount: 2300, note: 'Birthday dinner' });
  const bank = [row('2026-12-10 19:30:00', 'Bistro', -2300), row('2026-12-10 21:00:00', 'Bistro', -2300)];
  assert.deepEqual(await check(bank), ['typed']); // one entry answers for one payment
  assert.equal((await send(bank)).added, 1);
  assert.deepEqual((await all()).filter((t) => t.amount === 2300).map((t) => t.note).sort(), ['Birthday dinner', 'Bistro']);
  assert.deepEqual(await check(bank), ['saved', 'saved']);
  assert.equal((await send(bank)).added, 0);
  // Imported first, typed later.
  assert.equal((await typed({ amount: 2300, note: 'dinner' })).body.twin.note, 'Birthday dinner');
  // Cash never shows up at the bank, so it is not the same payment. The user can also insist.
  await typed({ amount: 700, note: 'Market', cash: true });
  assert.equal((await send([row('2026-12-10 10:00:00', 'Kiosk', -700)])).added, 1);
  await typed({ amount: 810, note: 'Taxi' });
  assert.equal((await send([row('2026-12-10 10:05:00', 'Cab', -810, { again: true })])).added, 1);

  // The same payment from a statement in another language or format, a second off.
  const first = row('2026-12-12 08:00:01', 'To Ann Lee', -5000);
  await send([first]);
  const other = row('2026-12-12 08:00:02', 'Кому: Ann Lee', -5000);
  assert.deepEqual(await check([other]), ['bank']);
  assert.equal((await send([other])).added, 0);
  // Deleted stays deleted, whichever statement it comes back in.
  await u('DELETE', 'transactions', { id: (await all()).find((t) => t.amount === 5000).id });
  assert.equal((await send([other])).added, 0);
  // A purchase and its round-up share the second and the amount: both count, even when one was already saved.
  const buy = row('2026-12-13 16:45:06', 'Bakery', -100), spare = row('2026-12-13 16:45:06', 'Spare change', -100, { kind: 'saving' });
  assert.equal((await send([buy])).added, 1);
  assert.deepEqual(await check([buy, spare]), ['saved']);
  assert.equal((await send([spare], { others: [buy.key] })).added, 1);
  // Undoing an import never removes what the user typed.
  await typed({ amount: 990, note: 'Mine', date: '2026-12-15' });
  const batch = randomUUID();
  await u('POST', 'import', { batch, rows: [row('2026-12-15 09:00:00', 'Shop', -990)] });
  await u('DELETE', 'import', { id: batch });
  assert.ok((await all()).some((t) => t.note === 'Mine'));
  // Nobody else's payments are compared.
  cookie = '';
  await u('POST', 'signup', { username: 'twice.other', password: pw });
  assert.deepEqual(await check([...bank, first]), []);

  // The same row listed twice in one file. A second real payment has another balance.
  const file = (rows) => readStatement([['Type', 'Product', 'Started Date', 'Completed Date', 'Description', 'Amount', 'Fee', 'Currency', 'State', 'Balance'], ...rows.map((b) => ['CARD_PAYMENT', 'Current', '2026-12-10 10:00:00', '2026-12-11 10:00:00', 'Bus', '-1.50', '0.00', 'EUR', 'COMPLETED', b])]);
  assert.deepEqual([file(['10.00', '10.00', '8.50']).items.length, file(['10.00', '10.00', '8.50']).skipped.repeated], [2, 1]);
  assert.equal(file(['', '']).items.length, 2); // no balance to tell them apart, so nothing is dropped
});

test('finding payments by words, amount, type and dates', () => {
  const t = (note, amount, date, more = {}) => ({ note, amount, date, kind: 'expense', currency: 'EUR', own: false, ...more });
  const list = [t('Café Lumière', 1250, '2026-03-31'), t('Ёлка', 4000, '2026-12-20'), t('Pay', 250000, '2026-03-01', { kind: 'income' }),
    t('Refund', -500, '2026-04-01', { cat: 'Shopping' }), t('To joint', 1250, '2026-03-15', { own: true, cat: 'Shopping' }), t('Kiosk', 300, '2025-03-10', { currency: 'USD' })];
  const find = (f) => findPayments(list, f, (x) => x.cat).map((x) => x.note);
  assert.equal(find({}).length, 6);
  assert.deepEqual(find({ text: '  LUMIERE cafe ' }), ['Café Lumière']);
  assert.deepEqual(find({ text: 'елка' }), ['Ёлка']);
  assert.deepEqual(find({ text: 'cafe kiosk' }), []);
  assert.deepEqual(find({ text: 'shopping' }), ['Refund']); // own money shows no category, so it isn't found by one
  assert.deepEqual(find({ text: '12,50' }), ['Café Lumière', 'To joint']);
  assert.deepEqual(find({ text: '2,500.00' }), ['Pay']);
  assert.deepEqual(find({ text: 'refund 5' }), ['Refund']);
  assert.deepEqual(find({ text: '.*' }), []);
  assert.deepEqual(find({ kind: 'expense', from: '2026-03-01', to: '2026-03-31' }), ['Café Lumière']); // both days count, own money does not
  assert.deepEqual(find({ from: '2026-04-01', to: '2026-03-31' }), ['Café Lumière', 'Refund']); // swapped dates
  assert.deepEqual(find({ to: '2025-12-31' }), ['Kiosk']);
  assert.deepEqual(foundTotals(list), { EUR: { expense: 4750, income: 250000 }, USD: { expense: 300 } });
});

test('CRM sums', () => {
  const p = (amount, date, until, more) => ({ amount, currency: 'EUR', date, until, reverted: false, ...more });
  const list = [p(399, '2026-12-05', '2027-01-05'), p(2900, '2026-11-30', '2027-11-30'), p(399, '2026-12-01', '2027-01-01', { reverted: true }), p(500, '2026-12-02', '2027-01-02', { currency: 'USD' })];
  assert.deepEqual(received(list), { EUR: 3299, USD: 500 });
  assert.deepEqual(received(list, '2026-12'), { EUR: 399, USD: 500 });
  assert.deepEqual([perMonth(list[0]), Math.round(perMonth(list[1])), perMonth(p(399, '2026-02-01', '2026-03-01'))], [399, 242, 399]);
  assert.deepEqual(monthlyIncome([{ paid: 'x', last: list[0] }, { paid: null, last: list[1] }, { paid: 'x', last: list[3] }, { paid: 'x', admin: true, last: list[0] }]), { EUR: 399, USD: 500 });
  assert.deepEqual([lastMonths('2026-02', 12)[0], lastMonths('2026-02', 12).at(-1), lastMonths('2026-02', 12).length], ['2025-03', '2026-02', 12]);
});

test('CRM keeps payments and notes per tenant, for admins only', async () => {
  const boss = client('150'), a = client('151'), b = client('152');
  await boss('POST', 'signup', { username: 'boss.crm', password: pw }); await a('POST', 'signup', { username: 'crm.ann', password: pw }); await b('POST', 'signup', { username: 'crm.bob', password: pw });
  await q(`update users set is_admin=true where username='boss.crm'`);
  const id = async (n) => (await q(`select account_id as id from users where username=$1`, [n]))[0].id, ann = await id('crm.ann'), bob = await id('crm.bob'), home = await id('boss.crm');
  await q(`insert into stripe_subs (id, user_id) values ('sub_crm', $1), ('sub_crm_b', $2)`, [ann, bob]);
  await q(`insert into payments (id, sub_id, amount, currency, paid_at, paid_until, reverted_at, refund_id) values
    ('crm1','sub_crm',399,'EUR','2026-11-05','2026-12-05',null,null), ('crm2','sub_crm',399,'EUR','2026-12-05','2027-01-05',now(),'re_x'), ('crm3','sub_crm_b',2900,'EUR','2026-12-06','2027-12-06',null,null)`);
  const get = async () => { const { body } = await boss('GET', 'crm'); return { ...body, payments: body.payments.filter((p) => p.id.startsWith('crm')) }; };
  assert.deepEqual((await get()).payments.map((p) => [p.id, p.account, p.amount, p.reverted, p.refunded]), [['crm3', bob, 2900, false, false], ['crm2', ann, 399, true, true], ['crm1', ann, 399, false, false]]);
  assert.equal((await boss('PUT', 'crm', { id: ann, stage: 'risk', contact: '  Ann, phone  ', follow: '2026-12-30' })).status, 200);
  assert.equal((await boss('PUT', 'crm', { id: ann, stage: 'active', contact: 'Ann', follow: null })).status, 200);
  assert.deepEqual((await get()).people.filter((x) => x.id === ann), [{ id: ann, stage: 'active', contact: 'Ann', follow: null }]);
  for (const bad of [{ stage: 'vip' }, { stage: 'new', follow: 'soon' }]) assert.equal((await boss('PUT', 'crm', { id: ann, ...bad })).status, 400);
  assert.equal((await boss('PUT', 'crm', { id: home, stage: 'new' })).status, 403);
  assert.equal((await boss('POST', 'crm', { id: ann, text: ' ' })).status, 400);
  await boss('POST', 'crm', { id: ann, text: 'Called' }); await boss('POST', 'crm', { id: bob, text: 'Wrote' });
  const notes = async (x) => (await get()).notes.filter((n) => n.account === x);
  assert.equal((await boss('DELETE', 'crm', { note: (await notes(ann))[0].id })).status, 200);
  assert.deepEqual([(await notes(ann)).length, (await notes(bob)).length], [0, 1]);
  for (const x of [['GET'], ['PUT'], ['POST'], ['DELETE']]) assert.equal((await a(x[0], 'crm', { id: bob, stage: 'new', text: 'x' })).status, 403);
  // Deleting a tenant removes the notes; what they paid stays in the sums without a name.
  assert.equal((await boss('DELETE', 'accounts', { id: bob, password: pw })).status, 200);
  assert.equal((await notes(bob)).length, 0);
  assert.equal((await get()).payments.find((p) => p.id === 'crm3').account, null);
});

test('one login can use several tenants and switches between them', async () => {
  const boss = client('160'), [ann, bob, cat] = ['161', '162', '163'].map(client), other = client('164');
  await boss('POST', 'signup', { username: 'boss.move', password: pw }); await other('POST', 'signup', { username: 'boss.other', password: pw });
  for (const [c, n] of [[ann, 'mv.ann'], [bob, 'mv.bob'], [cat, 'mv.cat']]) await c('POST', 'signup', { username: n, password: pw });
  await q(`update users set is_admin=true where username in ('boss.move','boss.other')`);
  const who = async (n) => (await q(`select u.id, m.account_id as account, m.owner from users u join members m on m.user_id=u.id where username=$1 order by m.owner desc`, [n]))[0];
  const a = await who('mv.ann'), b = await who('mv.bob'), c = await who('mv.cat'), me = await who('boss.move'), them = await who('boss.other');
  const assign = async (id, account, by = boss) => (await by('POST', 'assign', { id, account })).status, boot = async (x) => (await x('GET', 'bootstrap')).body;
  const notes = async (x) => (await x('GET', 'transactions', null, 'month=all')).body.map((t) => t.note), row = async (id) => (await boss('GET', 'accounts')).body.find((x) => x.id === id);
  await ann('POST', 'transactions', tx({ note: 'of ann' })); await bob('POST', 'transactions', tx({ note: 'of bob' }));
  assert.deepEqual((await boot(bob)).tenants.length, 1);
  assert.equal(await assign(b.id, a.account, ann), 403);
  assert.equal((await bob('POST', 'tenant', { id: a.account })).status, 404);
  for (const [id, to, status] of [[b.id, b.account, 400], [b.id, them.account, 403], [them.id, a.account, 403], [randomUUID(), a.account, 404], [b.id, randomUUID(), 404]]) assert.equal(await assign(id, to), status);
  assert.equal(await assign(b.id, a.account), 200);
  // Still logged in and in the account used last.
  assert.deepEqual([(await boot(bob)).tenants.map((t) => t.name), await notes(bob)], [['mv.ann', 'mv.bob'], ['of bob']]);
  assert.equal((await bob('POST', 'tenant', { id: a.account })).status, 200);
  assert.deepEqual([(await boot(bob)).user.owner, await notes(bob)], [false, ['of ann']]);
  assert.equal((await bob('POST', 'people', { username: 'mv.x', password: pw })).status, 403);
  await bob('POST', 'login', { username: 'mv.bob', password: pw }); // a new login opens the account used last
  assert.deepEqual([(await boot(bob)).user.id, await notes(bob)], [a.account, ['of ann']]);
  await bob('POST', 'tenant', { id: b.account });
  assert.deepEqual([(await boot(bob)).user.owner, await notes(bob), await notes(ann)], [true, ['of bob'], ['of ann']]);
  assert.deepEqual((await row(a.account)).people.map((p) => [p.username, p.owner]), [['mv.ann', true], ['mv.bob', false]]);

  // The owner of one account must not get into this person's other account.
  assert.equal((await ann('PUT', 'people', { id: b.id, password: 'taken-over-1' })).status, 403);
  // Removing takes away one account; the login and the other account stay.
  assert.equal((await ann('DELETE', 'people', { id: b.id, password: pw })).status, 200);
  assert.deepEqual([(await boot(bob)).tenants.length, await notes(bob)], [1, ['of bob']]);
  assert.equal((await bob('POST', 'tenant', { id: a.account })).status, 404);
  // Removed while it is open: the login falls back to the other account.
  await assign(b.id, a.account); await bob('POST', 'tenant', { id: a.account });
  assert.equal((await boss('DELETE', 'users', { id: b.id, account: b.account, password: pw })).status, 400); // owns it
  assert.equal((await boss('DELETE', 'users', { id: b.id, account: a.account, password: pw })).status, 200);
  assert.deepEqual(await notes(bob), ['of bob']);
  assert.equal((await boss('DELETE', 'users', { id: b.id, account: a.account, password: pw })).status, 404);
  assert.equal((await boss('PUT', 'users', { id: b.id, account: a.account, owner: true })).status, 404); // not a member
  // Leaving one's own access, then deleting an account that is not the only one.
  await assign(b.id, a.account); await bob('POST', 'tenant', { id: a.account });
  assert.deepEqual((await bob('DELETE', 'account', { password: pw })).body, { ok: true, more: true });
  assert.deepEqual([await notes(bob), await notes(ann)], [['of bob'], ['of ann']]);
  await assign(b.id, a.account); await assign(c.id, b.account);
  await bob('POST', 'tenant', { id: b.account });
  assert.deepEqual((await bob('DELETE', 'account', { password: pw })).body, { ok: true, more: true });
  assert.deepEqual([await notes(bob), (await boot(cat)).tenants.map((t) => t.name)], [['of ann'], ['mv.cat']]);
  assert.equal((await q(`select 1 from transactions where user_id=$1`, [b.account])).length, 0);
  // The admin's own account works too, and another admin can't touch someone who shares it.
  assert.equal(await assign(c.id, me.account), 200);
  assert.equal((await row(me.account)).own, true);
  assert.equal((await other('PUT', 'users', { id: c.id, password: 'taken-over-2' })).status, 403);
  assert.equal(await assign(c.id, a.account, other), 403);
  await q(`with u as (insert into users (username, password_hash) select 'mv.fill' || n, 'x' from generate_series(1,8) n returning id) insert into members (user_id, account_id) select id, $1 from u`, [a.account]);
  assert.equal(await assign(c.id, a.account), 400); // full
});

test('running the schema again keeps who has access', async () => {
  const list = () => q(`select user_id, account_id, owner from members order by 1, 2`), before = await list();
  for (const x of readFileSync(new URL('../lib/schema.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').split(/;[ \t]*(?:--.*)?$/m).filter((x) => x.trim())) await q(x);
  assert.deepEqual(await list(), before);
  assert.equal((await q(`select 1 from users u where account_id is not null and not exists(select 1 from members m where m.user_id=u.id and m.account_id=u.account_id)`)).length, 0);
});

test('an admin opens a tenant’s account, visibly and for an hour', async () => {
  const boss = client('170'), t = client('171'), other = client('172');
  await boss('POST', 'signup', { username: 'boss.open', password: pw }); await t('POST', 'signup', { username: 'op.tenant', password: pw }); await other('POST', 'signup', { username: 'boss.open2', password: pw });
  await q(`update users set is_admin=true where username in ('boss.open','boss.open2')`);
  const id = async (n) => (await q(`select account_id as id from users where username=$1`, [n]))[0].id, tenant = await id('op.tenant'), home = await id('boss.open');
  await t('POST', 'transactions', tx({ note: 'theirs' })); await boss('POST', 'transactions', tx({ note: 'mine' }));
  const notes = async (c) => (await c('GET', 'transactions', null, 'month=all')).body.map((x) => x.note).sort(), user = async (c) => (await c('GET', 'bootstrap')).body.user;
  assert.deepEqual((await t('GET', 'bootstrap')).body.visits, []);
  assert.equal((await t('POST', 'open', { id: home, password: pw })).status, 403);
  assert.equal((await boss('POST', 'open', { id: tenant, password: 'wrong-one' })).status, 403);
  assert.equal((await boss('POST', 'open', { id: await id('boss.open2'), password: pw })).status, 403);
  assert.deepEqual(await notes(boss), ['mine']);
  assert.equal((await boss('POST', 'open', { id: tenant, password: pw })).status, 200);
  assert.deepEqual(await notes(boss), ['theirs']);
  const now = await user(boss);
  assert.deepEqual([now.id, now.acting, now.owner, now.plan, now.username], [tenant, true, false, 'free', 'boss.open']);
  await boss('POST', 'transactions', tx({ note: 'helped', amount: 777 }));
  assert.deepEqual(await notes(t), ['helped', 'theirs']);
  for (const x of ['PUT password', 'DELETE account', 'POST people', 'PUT people', 'DELETE people', 'PUT ai', 'POST tips', 'POST analysis', 'POST chat', 'POST scan', 'POST sort'])
    assert.equal((await boss(...x.split(' '), { password: pw, current: pw, next: 'whatever-99', username: 'x.y.z', on: true })).status, 403, x);
  assert.equal((await q(`select 1 from users where username='boss.open'`)).length, 1);
  // The admin page still works from the admin's own account, and the tenant sees the visit.
  const rows = (await boss('GET', 'accounts')).body;
  assert.deepEqual([rows.find((x) => x.own).id, (await boss('PUT', 'accounts', { id: tenant, name: 'Opened' })).status, (await boss('PUT', 'accounts', { id: home, name: 'No' })).status], [home, 200, 403]);
  assert.equal((await t('GET', 'bootstrap')).body.visits.length, 1);
  assert.deepEqual([(await user(t)).acting, (await user(other)).acting], [false, false]);
  assert.equal((await boss('POST', 'leave')).status, 200);
  assert.deepEqual(await notes(boss), ['mine']);
  // It ends by itself, and at once for someone who is no longer an admin.
  await boss('POST', 'open', { id: tenant, password: pw });
  await q(`update users set is_admin=false where username='boss.open'`); assert.deepEqual(await notes(boss), ['mine']);
  await q(`update users set is_admin=true where username='boss.open'`); assert.deepEqual(await notes(boss), ['helped', 'theirs']);
  await q(`update sessions set as_until=now() - interval '1 second' where as_account=$1`, [tenant]);
  assert.deepEqual(await notes(boss), ['mine']);
  // A page that still shows the other account can neither read nor save.
  let cookie = '';
  const page = async (method, route, account, body = {}) => { const r = await handle({ method, route, account, body: method === 'GET' ? null : body, query: new URLSearchParams('month=all'), cookieHeader: cookie, ip: '173', contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r.status; };
  await page('POST', 'login', undefined, { username: 'boss.open', password: pw });
  assert.deepEqual([await page('POST', 'transactions', tenant, tx()), await page('GET', 'transactions', tenant), await page('GET', 'transactions', home), await page('GET', 'bootstrap', tenant)], [412, 412, 200, 200]);
  assert.deepEqual(await notes(boss), ['mine']);
});

test('an admin switches between the admin page, their own account and tenants they belong to', async () => {
  const boss = client('180'), t = client('181'), two = client('182');
  await boss('POST', 'signup', { username: 'boss.pick', password: pw }); await two('POST', 'signup', { username: 'boss.pick2', password: pw }); await t('POST', 'signup', { username: 'pick.tenant', password: pw });
  await q(`update users set is_admin=true where username in ('boss.pick','boss.pick2')`);
  const who = async (n) => (await q(`select id, account_id as account from users where username=$1`, [n]))[0], me = await who('boss.pick'), tenant = (await who('pick.tenant')).account;
  const boot = async (c) => (await c('GET', 'bootstrap')).body;
  await t('POST', 'transactions', tx({ note: 'theirs' }));
  assert.deepEqual([(await boot(boss)).user.id, (await boot(boss)).user.plan], [me.account, 'plus']); // straight to their own data
  assert.equal((await boss('POST', 'assign', { id: me.id, account: tenant })).status, 200);
  assert.equal((await boss('POST', 'tenant', { id: tenant })).status, 200);
  const b = await boot(boss);
  assert.deepEqual([b.user.id, b.user.acting, b.user.owner, b.user.plan, b.tenants.length, b.visits], [tenant, false, false, 'free', 2, []]);
  assert.deepEqual((await boss('GET', 'transactions', null, 'month=all')).body.map((x) => x.note), ['theirs']);
  // The tenant stays a normal one, which the admin can manage while it is open. Their own account stays closed.
  const row = (await boss('GET', 'accounts')).body.find((x) => x.id === tenant);
  assert.deepEqual([row.admin, row.own, row.people.map((p) => [p.username, p.admin, p.me])], [false, false, [['pick.tenant', false, false], ['boss.pick', true, true]]]);
  assert.equal((await boss('PUT', 'accounts', { id: tenant, name: 'Picked' })).status, 200);
  assert.equal((await boss('PUT', 'accounts', { id: me.account, name: 'No' })).status, 403);
  assert.equal((await two('PUT', 'accounts', { id: tenant, name: 'Picked again' })).status, 200);
  // The owner sees the admin and can remove them, but not take over their login.
  assert.deepEqual((await boot(t)).people.map((p) => [p.username, p.admin]), [['pick.tenant', false], ['boss.pick', true]]);
  assert.equal((await t('PUT', 'people', { id: me.id, password: 'taken-over-3' })).status, 403);
  assert.equal((await boss('PUT', 'users', { id: me.id, account: tenant, owner: true })).status, 403);
  assert.equal((await two('POST', 'assign', { id: me.id, account: tenant })).status, 403);
  assert.equal((await t('DELETE', 'people', { id: me.id, password: pw })).status, 200);
  assert.deepEqual([(await boot(boss)).user.id, (await q(`select 1 from users where username='boss.pick'`)).length], [me.account, 1]);
  await boss('POST', 'assign', { id: me.id, account: tenant });
  assert.equal((await boss('DELETE', 'users', { id: me.id, account: tenant, password: pw })).status, 200);
  assert.equal((await boot(boss)).tenants.length, 1);
});

test('upcoming bills: next 30 days, missed ones, month ends', () => {
  const rows = [];
  const add = (merchant, eur, dates, kind = 'expense') => dates.forEach((date) => rows.push({ id: merchant + date, date, kind, merchant, category_id: null, amount: eur * 100 }));
  add('landlord', 900, ['2026-10-31', '2026-11-30', '2026-12-31']); add('phone', 20, ['2026-10-12', '2026-11-12', '2026-12-12']); add('gym', 30, ['2026-11-02', '2026-12-02']);
  add('once', 50, ['2026-12-20']); add('to ann lee', 100, ['2026-11-15', '2026-12-15']); add('fund', 100, ['2026-11-16', '2026-12-16'], 'saving'); add('tiny', 2, ['2026-11-17', '2026-12-17']);
  rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  const list = (today, paired = ['transfer from ann lee', 'to ann lee']) => upcoming(rows, paired, today).map((b) => [b.merchant, b.date, b.amount / 100, b.missed]);
  assert.deepEqual(list('2027-01-05'), [['gym', '2027-01-02', 30, true], ['phone', '2027-01-12', 20, false], ['landlord', '2027-01-31', 900, false], ['gym', '2027-02-02', 30, false]]);
  assert.deepEqual(upcoming([], [], '2027-01-05'), []);
});

test('unusual payments: twice, price rise, far above usual', () => {
  let n = 0;
  const pay = (merchant, eur, ...dates) => dates.map((date) => ({ id: ++n, date, kind: 'expense', merchant, amount: Math.round(eur * 100), noted: false }));
  const see = (rows, today = '2026-12-27') => unusual(rows.sort((a, b) => (a.date < b.date ? -1 : 1)), [], today).map(({ type, merchant, amount, was, usual, n: times, year }) => [type, merchant, amount / 100, was ?? usual ?? times, year]);
  assert.deepEqual(see(pay('hotel', 80, '2026-12-20', '2026-12-20')), [['twice', 'hotel', 80, 2, undefined]]);
  assert.deepEqual(see(pay('tram', 12, '2026-12-20', '2026-12-20', '2026-12-22', '2026-12-22')), []); // a habit
  assert.deepEqual(see(pay('coffee', 4, '2026-12-20', '2026-12-20')), []);
  const net = pay('internet', 30, '2026-10-05', '2026-11-05');
  assert.deepEqual(see([...net, ...pay('internet', 36, '2026-12-05')]), [['rise', 'internet', 36, 3000, 7200]]);
  assert.deepEqual(see([...net, ...pay('internet', 30.5, '2026-12-05')]), []);
  assert.deepEqual(see([...pay('power', 60, '2026-10-05'), ...pay('power', 80, '2026-11-05'), ...pay('power', 95, '2026-12-05')]), []); // it always varies
  const shop = pay('market', 40, '2026-11-01', '2026-11-08', '2026-11-15', '2026-12-01');
  assert.deepEqual(see([...shop, ...pay('market', 150, '2026-12-10')]), [['large', 'market', 150, 4000, undefined]]);
  assert.deepEqual(see([...shop, ...pay('market', 150, '2026-12-10')], '2027-02-10'), []); // too long ago
  assert.deepEqual(see([...pay('to bob ray', 40, '2026-11-01', '2026-11-08', '2026-11-15', '2026-12-01'), ...pay('to bob ray', 150, '2026-12-10')]), []);
  const double = pay('hotel', 80, '2026-12-20', '2026-12-20'); double[0].noted = true;
  assert.deepEqual(see(double), []);
});

test('can I afford it: now, from savings, later, not at this pace', () => {
  const f = { date: '2027-01-29', free: 50000, saving: 20000, perDay: 3000, month: { left: 30000, saving: 25000 } };
  assert.deepEqual(afford(f, 20000), { answer: 'yes', left: 30000 });
  assert.deepEqual(afford(f, 45000), { answer: 'tight', left: 5000 });
  assert.deepEqual(afford(f, 60000), { answer: 'saving', use: 10000, save: 20000 });
  assert.deepEqual(afford(f, 80000), { answer: 'wait', months: 1, date: '2027-01-29', left: 0 });
  assert.deepEqual(afford(f, 100000), { answer: 'wait', months: 2, date: '2027-02-28', left: 10000 });
  assert.equal(afford({ ...f, free: -5000 }, 12000).use, 17000); // the shortfall comes out of savings too
  const spent = { ...f, month: { left: -10000, saving: 0 } };
  assert.deepEqual(afford(spent, 80000), { answer: 'no', cut: 20000, soon: 3 }); // 3 × (200 − 100) covers the missing 300
  assert.deepEqual([10000, 40000, 60000].map((p) => afford(f, p, true)), [{ answer: 'yes', left: 20000 }, { answer: 'saving', use: 10000, save: 25000 }, { answer: 'no', cut: 30000 }]);
});

test('an unusual payment called fine stays away, for its own account only', async () => {
  const a = client('171'), b = client('172');
  await a('POST', 'signup', { username: 'odd.a', password: pw }); await b('POST', 'signup', { username: 'odd.b', password: pw });
  const me = (await a('GET', 'bootstrap')).body.user.id;
  await q(`insert into transactions (user_id, kind, amount_cents, currency, date, note, merchant) select $1,'expense',8000,'EUR','2026-12-20','Hotel','hotel' from generate_series(1,2)`, [me]);
  const see = async () => (await a('GET', 'checkup', null, 'today=2026-12-27')).body.unusual;
  const [x] = await see();
  assert.equal(x.type, 'twice');
  assert.equal((await b('PUT', 'unusual', { id: x.id })).status, 404);
  assert.equal((await see()).length, 1);
  assert.equal((await a('PUT', 'unusual', { id: x.id })).status, 200);
  assert.deepEqual(await see(), []);
});

test('feature requests: private until approved, decided by admins only', async () => {
  const a = client('181'), b = client('182'), boss = client('183');
  for (const [c, n] of [[a, 'idea.a'], [b, 'idea.b'], [boss, 'idea.boss']]) await c('POST', 'signup', { username: n, password: pw });
  await q(`update users set is_admin=true where username='idea.boss'`);
  assert.equal((await a('POST', 'ideas', { title: ' ' })).status, 400);
  assert.equal((await a('POST', 'ideas', { title: 'Dark charts', detail: 'My reason' })).status, 200);
  await a('POST', 'ideas', { title: 'Second' });
  const see = async (c) => (await c('GET', 'ideas')).body.map((x) => [x.title, x.detail, x.status, x.mine]);
  assert.equal((await see(a)).length, 2);
  assert.deepEqual(await see(b), []);
  const list = (await boss('GET', 'requests')).body, id = list.find((x) => x.title === 'Dark charts').id, second = list.find((x) => x.title === 'Second').id;
  assert.equal((await a('PUT', 'requests', { id, status: 'approved' })).status, 403);
  assert.equal((await b('DELETE', 'ideas', { id })).status, 404);
  assert.equal((await boss('PUT', 'requests', { id, status: 'built' })).status, 400);
  assert.equal((await boss('PUT', 'requests', { id, status: 'approved' })).status, 200);
  assert.deepEqual(await see(b), [['Dark charts', '', 'approved', false]]); // the title only, and not whose it is
  assert.equal((await a('DELETE', 'ideas', { id })).status, 404); // decided ones stay
  assert.equal((await boss('PUT', 'requests', { id: second, status: 'declined' })).status, 200);
  assert.equal((await see(b)).length, 1);
  assert.deepEqual((await see(a)).map((x) => x[2]).sort(), ['approved', 'declined']);
  await a('DELETE', 'account', { password: pw });
  assert.deepEqual(await see(b), []);
});

test('the demo works without a login or the database, on any day', async () => {
  const h = createApp(() => { throw new Error('the demo must not use the database'); }, {});
  const get = async (today) => h({ method: 'GET', route: 'demo', query: new URLSearchParams({ today }), body: null, cookieHeader: '', ip: '190', contentType: '' });
  assert.equal((await get('soon')).status, 400);
  for (let d = Date.UTC(2026, 11, 20); d < Date.UTC(2028, 0, 5); d += 864e5) {
    const today = new Date(d).toISOString().slice(0, 10), { status, body: { bootstrap, transactions, checkup } } = await get(today);
    assert.equal(status, 200);
    assert.equal(checkup.forecast?.late, undefined, today); assert.ok(checkup.forecast.free > 0 && checkup.forecast.date >= today, today);
    assert.deepEqual(checkup.unusual.map((x) => x.type).sort(), ['large', 'rise', 'twice'], today);
    assert.ok(checkup.upcoming.length >= 5, today);
    assert.ok(transactions.every((t) => t.date < today && Number.isSafeInteger(t.amount)), today);
    assert.equal(bootstrap.totals.reduce((n, t) => n + t.n, 0), transactions.length);
  }
  // The same fields as a real account, or a screen would break only in the demo.
  const a = client('191');
  await a('POST', 'signup', { username: 'demo.compare', password: pw });
  await a('POST', 'transactions', tx({ note: 'x' }));
  const real = (await a('GET', 'bootstrap')).body, shown = (await get('2026-12-27')).body, keys = (x) => Object.keys(x).sort();
  assert.deepEqual(keys(shown.bootstrap), keys(real)); assert.deepEqual(keys(shown.bootstrap.user), keys(real.user));
  assert.deepEqual(keys(shown.checkup), keys((await a('GET', 'checkup', null, 'today=2026-12-27')).body));
  assert.deepEqual(keys(shown.transactions[0]), keys((await a('GET', 'transactions', null, 'month=all')).body[0]));
});

test('reports: averages use full months, own money is left out, and the parts add up', async () => {
  const { axis, report } = await import('../public/report.js');
  assert.deepEqual(axis(0), { top: 100, step: 100, lines: [0, 100] });
  assert.equal(axis(330000).top, 400000); assert.ok(axis(987654321).lines.length <= 5);
  let id = 0;
  const p = (date, kind, amount, note = '', more = {}) => ({ id: `${++id}`, date, kind, amount, note, currency: 'EUR', category_id: null, own: false, ...more });
  assert.equal(report([], { span: 6, cur: 'EUR', today: '2026-12-27' }), null);
  const list = [
    ...['09', '10', '11'].flatMap((m, i) => [p(`2026-${m}-01`, 'income', 200000, 'Pay'), p(`2026-${m}-02`, 'expense', 100000, 'Rent', { category_id: 'home' }), p(`2026-${m}-26`, 'expense', 10000 * (i + 1), 'Shop')]),
    p('2026-12-02', 'expense', 100000, 'Rent', { category_id: 'home' }), p('2026-12-10', 'expense', 50000, 'Shop'), p('2026-12-11', 'expense', -5000, 'Shop'),
    p('2026-11-05', 'expense', 999999, 'Between own accounts', { own: true }), p('2026-11-05', 'expense', 7700, 'Dollars', { currency: 'USD' }),
  ];
  const r = report(list, { span: 6, cur: 'EUR', today: '2026-12-27' });
  assert.deepEqual(r.months.map((m) => m.month), ['2026-09', '2026-10', '2026-11', '2026-12']);
  assert.deepEqual(r.full, ['2026-09', '2026-10', '2026-11']);
  assert.deepEqual(r.avg, { income: 200000, expense: 120000, saving: 0, kept: 0.4 });
  assert.deepEqual(r.total, { income: 600000, expense: 505000, saving: 0, left: 95000 }); // the unfinished month counts in totals
  for (const span of [1, 3, 6, 9, 12]) { const x = report(list, { span, cur: 'EUR', today: '2026-12-27' }); assert.deepEqual(x.total, { income: 200000 * Math.min(span - 1, 3), expense: span === 1 ? 145000 : span === 3 ? 395000 : 505000, saving: 0, left: x.total.income - x.total.expense }); }
  const spent = r.months.reduce((n, m) => n + m.expense, 0);
  assert.equal(r.categories.reduce((n, c) => n + c.sum, 0), spent); assert.equal(r.shops.reduce((n, s) => n + s.sum, 0), spent);
  assert.deepEqual(r.shops.map((s) => [s.name, s.n, s.sum]), [['Rent', 4, 400000], ['Shop', 4, 105000]]);
  assert.deepEqual(r.changes, { month: '2026-11', rows: [{ id: null, now: 30000, usual: 15000, diff: 15000 }] });
  assert.deepEqual(r.largest.map((t) => [t.note, t.amount]), [['Rent', 100000], ['Shop', 50000]]);
  assert.deepEqual([r.pace.day, r.pace.days, r.pace.now.at(-1), r.pace.usual[10], r.pace.usual.at(-1)], [11, 31, 145000, 100000, 120000]);
  // Calendar months ending at a chosen one. A single month is compared with the three before it.
  const nov = report(list, { span: 1, cur: 'EUR', today: '2026-12-27', to: '2026-11' });
  assert.deepEqual([nov.months.map((m) => m.month), nov.full, nov.avg.expense, nov.end, nov.first], [['2026-11'], ['2026-11'], 130000, '2026-11-26', '2026-09']);
  assert.deepEqual([nov.pace.month, nov.pace.now.at(-1), nov.pace.usual.at(-1)], ['2026-11', 130000, 115000]);
  assert.deepEqual(report(list, { span: 5, cur: 'EUR', today: '2026-12-27', to: '2026-10' }).months.map((m) => m.month), ['2026-09', '2026-10']);
  assert.deepEqual([report(list, { span: 1, cur: 'EUR', today: '2027-01-02' })].map((x) => [x.months[0].month, x.months[0].expense, x.pace, x.end]), [['2027-01', 0, null, '2026-12-11']]);
  // A statement that stops early in a month, or starts late in one, does not lower the averages.
  const cut = report([p('2026-10-20', 'expense', 500, 'a'), p('2026-11-10', 'expense', 500, 'a')], { span: 3, cur: 'EUR', today: '2026-12-27' });
  assert.deepEqual([cut.full, cut.pace, cut.changes, cut.avg.kept], [[], null, null, null]);
});

test('upcoming bills can be changed, hidden and added, and the forecast follows', async () => {
  const a = client('200'), other = client('201'), today = '2026-12-27';
  await a('POST', 'signup', { username: 'bill.editor', password: pw }); await other('POST', 'signup', { username: 'bill.other', password: pw });
  const row = (kind, date, amount, note) => ({ kind, date, amount, currency: 'EUR', note, merchant: note.toLowerCase(), key: `${note}${date}` });
  const rows = ['10', '11', '12'].flatMap((m) => [row('income', `2026-${m}-24`, 300000, 'Payment from Work'), row('expense', `2026-${m}-02`, 90000, 'Landlord'), row('expense', `2026-${m}-05`, 2000, 'Films'), row('expense', `2026-${m}-26`, 5000, 'Shop' + m)]);
  await a('POST', 'import', { batch: randomUUID(), rows });
  const look = async (day = today) => (await a('GET', 'checkup', null, `today=${day}`)).body, put = (x) => a('PUT', 'bills', { today, ...x });
  const names = (c) => c.upcoming.filter((b) => !b.later).map((b) => [b.name, b.date, b.amount, b.edited, b.added]);
  const start = await look();
  assert.deepEqual(names(start), [['landlord', '2027-01-02', 90000, false, false], ['films', '2027-01-05', 2000, false, false]]);

  assert.equal((await put({ merchant: 'landlord', amount: 95000, date: '2027-01-17' })).status, 200);
  let c = await look();
  assert.deepEqual(names(c)[1], ['landlord', '2027-01-17', 95000, true, false]);
  assert.equal(c.forecast.billsDue, start.forecast.billsDue + 5000); assert.equal(c.forecast.free, start.forecast.free - 5000);

  // Added by hand: expected on its date, then every month. A name in the statement links the payment to it.
  assert.equal((await put({ merchant: 'gym', name: 'Gym', isNew: true, amount: 3000, date: '2026-12-31' })).status, 200);
  assert.equal((await put({ merchant: 'gym', name: 'Gym', isNew: true, amount: 1, date: '2026-12-31' })).status, 409);
  c = await look();
  assert.deepEqual(names(c)[0], ['Gym', '2026-12-31', 3000, true, true]);
  assert.equal(c.forecast.billsDue, start.forecast.billsDue + 8000);
  await a('POST', 'import', { batch: randomUUID(), rows: [row('expense', '2026-12-30', 3000, 'Gym')] });
  assert.equal(names(await look('2026-12-30')).find((b) => b[0] === 'Gym'), undefined); // paid a day early
  assert.equal(names(await look('2027-01-05')).find((b) => b[0] === 'Gym')[1], '2027-01-31');

  // Cancelled: neither a bill nor part of everyday spending. Not a bill: everyday spending.
  await put({ merchant: 'films', hide: 'ended' });
  c = await look();
  assert.deepEqual(c.hiddenBills, [{ merchant: 'films', name: 'films', ended: true }]); assert.equal(names(c).some((b) => b[0] === 'films'), false);
  const calm = c.forecast.perDay;
  await put({ merchant: 'films', hide: 'not' });
  assert.ok((await look()).forecast.perDay > calm);
  await put({ merchant: 'films', hide: 'ended' });
  await a('POST', 'import', { batch: randomUUID(), rows: [row('expense', '2027-01-05', 2000, 'Films')] });
  c = await look('2027-01-06');
  assert.deepEqual([c.hiddenBills, names(c).find((b) => b[0] === 'films')?.[1]], [[], '2027-02-05']); // charged again, so it is back

  assert.equal((await other('GET', 'checkup', null, `today=${today}`)).body.upcoming.length, 0);
  await other('DELETE', 'bills', { merchant: 'landlord' });
  assert.equal(names(await look()).find((b) => b[0] === 'landlord')[2], 95000);
  await a('DELETE', 'bills', { merchant: 'landlord' });
  assert.deepEqual(names(await look()).find((b) => b[0] === 'landlord'), ['landlord', '2027-01-02', 90000, false, false]);
  for (const x of [{ amount: 0, date: '2027-01-01' }, { amount: -5, date: '2027-01-01' }, { amount: 5, date: '2026-12-01' }, { amount: 5, date: '2029-01-01' }, { amount: 5 }, { hide: 'x' }]) assert.equal((await put({ merchant: 'x', ...x })).status, 400);
});

test('light and dark: both sets of dark colors match, and every page applies the choice before drawing', () => {
  const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'), css = read('style.css');
  const colors = (start) => { const at = css.indexOf(start); assert.ok(at >= 0, start); return css.slice(at, css.indexOf('}', at)).match(/--[\w-]+: #\w+/g); };
  assert.deepEqual(colors(':root[data-theme=dark] {'), colors(':root:not([data-theme=light]) {'));
  assert.deepEqual(colors(':root {').map((c) => c.split(':')[0]), colors(':root[data-theme=dark] {').map((c) => c.split(':')[0]));
  for (const page of ['index.html', 'admin.html', 'privacy.html']) {
    const html = read(page), script = html.indexOf('<script src="/theme.js"></script>');
    assert.ok(script > html.indexOf('name="theme-color"') && script < html.indexOf('</head>'), page);
  }
});

test('AI bill predictions: only confirmed names and months are sent, dates and amounts are ours', async () => {
  const sent = [], today = '2026-12-27';
  let answer = '{}';
  const h = createApp(q, { ai: async (p) => { sent.push(p); return { text: answer, tokens: 9 }; } });
  const person = (ip) => { let cookie = ''; return async (method, route, body = {}, query = `today=${today}`) => {
    const r = await h({ method, route, body: method === 'GET' ? null : body, query: new URLSearchParams(query), cookieHeader: cookie, ip, contentType: 'application/json' });
    if (r.setCookie) cookie = r.setCookie.split(';')[0];
    return r;
  }; };
  const a = person('210'), other = person('211');
  await a('POST', 'signup', { username: 'guess.one', password: pw }); await other('POST', 'signup', { username: 'guess.two', password: pw });
  const row = (date, amount, note) => ({ kind: 'expense', date, amount, currency: 'EUR', note, merchant: note.toLowerCase(), key: `${note}${date}` });
  await a('POST', 'import', { batch: randomUUID(), rows: [
    row('2025-03-10', 40000, 'Safe Insurance'), row('2026-03-10', 43000, 'Safe Insurance'),
    ...['2026-04-15', '2026-07-15', '2026-10-15'].map((d) => row(d, 6111, 'City Water')),
    ...['2026-10-20', '2026-11-20', '2026-12-20'].map((d, i) => row(d, 5000 + i * 3000, 'City Energy')),
    ...['2026-10-02', '2026-11-02', '2026-12-02'].map((d) => row(d, 90000, 'Landlord')),
    ...['01', '05', '09', '13'].map((d) => row(`2026-12-${d}`, 2500, 'Corner Market')),
    row('2026-05-05', 7000, 'Nikolas Example'), row('2026-05-06', 8000, 'To Maria Testova'), row('2026-06-06', 9000, 'Shoe Garden')] });

  const shops = (await a('GET', 'bill-guess')).body;
  assert.deepEqual(shops.map((s) => [s.merchant, s.person]), [['safe insurance', false], ['city energy', false], ['city water', false], ['shoe garden', false], ['nikolas example', true]]);
  assert.equal(sent.length, 0);

  const ask = (merchants, u = a) => u('POST', 'bill-guess', { merchants, today, lang: 'fr' });
  // Numbers: 1 insurance, 2 energy, 3 water, 4 shoes. The rhythm for water does not match its payments; 9 does not exist.
  answer = '{"1":{"every":12,"why":"Car insurance"},"2":{"every":1,"why":"Energy"},"3":{"every":12,"why":"x"},"4":{"every":5},"9":{"every":1}}';
  assert.deepEqual((await ask(['safe insurance', 'city energy', 'city water', 'shoe garden', 'to maria testova', 'made up'])).body, { n: 2 });
  assert.match(sent[0].user, /1 safe insurance: 2025-03 2026-03 varies/); assert.match(sent[0].user, /3 city water: 2026-04 2026-07 2026-10 same/); assert.match(sent[0].user, /French/);
  assert.doesNotMatch(JSON.stringify(sent), /maria|nikolas|made up|guess[.]one|landlord|corner|400|430|6111|61[.]11|80|2026-\d\d-\d\d/i);
  assert.ok(JSON.stringify(sent[0]).length < 1500);

  const look = async (u = a, day = today) => (await u('GET', 'checkup', null, `today=${day}`)).body;
  const show = (c) => c.guesses.map((g) => [g.merchant, g.date, g.amount, g.every, g.was]);
  let c = await look();
  assert.deepEqual(show(c), [['city energy', '2027-01-20', 11000, 1, 8000], ['safe insurance', '2027-03-10', 43000, 12, 40000]]);
  assert.equal(c.upcoming.length, 1); // predictions are not counted as bills
  assert.deepEqual((await look(other)).guesses, []);

  // Asking about others keeps the earlier answers.
  answer = '{"1":{"every":3,"why":"Water"}}';
  await ask(['city water']);
  assert.deepEqual((await look()).guesses.map((g) => g.merchant), ['city water', 'city energy', 'safe insurance']);

  // Added: listed under later, once a year, and spread over the months in the forecast.
  assert.equal((await a('PUT', 'bills', { merchant: 'safe insurance', isNew: true, amount: 43000, date: '2027-03-10', every: 12, today })).status, 200);
  c = await look();
  assert.deepEqual(c.upcoming.filter((b) => b.merchant === 'safe insurance').map((b) => [b.date, b.every, b.later]), [['2027-03-10', 12, true]]);
  assert.equal(c.guesses.some((g) => g.merchant === 'safe insurance'), false);
  assert.deepEqual((await look(a, '2027-02-20')).upcoming.filter((b) => b.merchant === 'safe insurance').map((b) => [b.date, b.later]), [['2027-03-10', false]]);
  await a('POST', 'import', { batch: randomUUID(), rows: [row('2027-03-09', 43000, 'Safe Insurance')] });
  assert.deepEqual((await look(a, '2027-03-12')).upcoming.filter((b) => b.merchant === 'safe insurance').map((b) => b.date), ['2028-03-10']);
  assert.equal((await a('PUT', 'bills', { merchant: 'x', isNew: true, amount: 1, date: '2027-03-10', every: 5, today })).status, 400);

  await a('PUT', 'bills', { merchant: 'city water', hide: 'not', today });
  assert.deepEqual((await look()).guesses.map((g) => g.merchant), ['city energy']);
  assert.equal((await ask(['city water'])).status, 400); // answered already, so not offered again
  assert.deepEqual((await look(a, '2027-03-01')).guesses, []); // long overdue: it has probably ended
  answer = 'not json';
  assert.equal((await ask(['shoe garden'])).status, 502);
  assert.equal((await ask(['city energy'], other)).status, 400);
  await a('PUT', 'ai', { on: false });
  assert.deepEqual((await look()).guesses, []);
});

test('a bill that comes once: counted until it is paid, never repeated, no part of usual spending', async () => {
  const a = client('210'), today = '2026-12-27';
  await a('POST', 'signup', { username: 'bill.once', password: pw });
  const row = (kind, date, amount, note) => ({ kind, date, amount, currency: 'EUR', note, merchant: note.toLowerCase(), key: `${note}${date}` });
  const add = (...rows) => a('POST', 'import', { batch: randomUUID(), rows }), put = (x) => a('PUT', 'bills', { today, ...x });
  await add(...['10', '11', '12'].flatMap((m) => [row('income', `2026-${m}-24`, 300000, 'Payment from Work'), row('expense', `2026-${m}-02`, 90000, 'Landlord')]), row('expense', '2026-12-26', 5000, 'Garage'));
  const look = async (day = today) => { const c = (await a('GET', 'checkup', null, `today=${day}`)).body; return { f: c.forecast, bills: c.upcoming.filter((b) => b.merchant === 'garage').map((b) => [b.date, b.every, b.missed, b.later]) }; };
  const start = await look(), bill = { merchant: 'garage', name: 'Garage', isNew: true, amount: 60000, every: 0 };

  assert.equal((await put({ ...bill, date: '2027-01-05' })).status, 200);
  let c = await look();
  assert.deepEqual(c.bills, [['2027-01-05', 0, false, false]]); // yesterday's visit did not pay it
  assert.equal(c.f.billsDue, start.f.billsDue + 60000);
  assert.deepEqual([c.f.perDay, c.f.month], [start.f.perDay, start.f.month]);
  assert.deepEqual((await look('2027-01-08')).bills, [['2027-01-05', 0, true, false]]); // date passed, not recorded
  await put({ merchant: 'garage', amount: 60000, date: '2027-03-05', every: 0 });
  assert.deepEqual((await look()).bills, [['2027-03-05', 0, false, true]]);
  await put({ merchant: 'garage', amount: 60000, date: '2027-01-05', every: 0 });

  await add(row('expense', '2027-01-03', 400, 'Garage'));
  assert.equal((await look('2027-01-04')).bills.length, 1); // too small to be the bill
  const before = (await look('2027-01-04')).f.perDay;
  await add(row('expense', '2027-01-04', 61000, 'Garage'));
  c = await look('2027-01-04');
  assert.deepEqual(c.bills, []); assert.ok(c.f.perDay <= before); // paid, and not everyday spending
  assert.deepEqual((await look('2027-02-10')).bills, []);

  assert.equal((await put({ ...bill, date: '2027-02-01' })).status, 200); // the name is free again
  await add(row('expense', '2027-03-10', 100, 'Kiosk'));
  assert.deepEqual((await look('2027-03-10')).bills, []); // never recorded: no longer expected
  assert.equal((await put({ merchant: 'landlord', amount: 1, date: '2027-01-05', every: 0 })).status, 400);
});

test('the salary forecast can be corrected and put back', async () => {
  const a = client('211'), other = client('212'), today = '2026-12-27';
  await a('POST', 'signup', { username: 'pay.fixer', password: pw }); await other('POST', 'signup', { username: 'pay.other', password: pw });
  const row = (kind, date, amount, note) => ({ kind, date, amount, currency: 'EUR', note, merchant: note.toLowerCase(), key: `${note}${date}` });
  await a('POST', 'import', { batch: randomUUID(), rows: ['10', '11', '12'].flatMap((m) => [row('income', `2026-${m}-24`, 300000, 'Payment from Work'), row('expense', `2026-${m}-10`, 90000, 'Landlord')]) });
  const look = async (day = today) => (await a('GET', 'checkup', null, `today=${day}`)).body.forecast, put = (x) => a('PUT', 'payday', { today, ...x });
  const start = await look();
  assert.deepEqual([start.date, start.amount, start.edited, start.billsDue], ['2027-01-22', 300000, false, 90000]);

  assert.equal((await put({ amount: 350000, date: '2027-02-15' })).status, 200);
  let f = await look();
  assert.deepEqual([f.date, f.amount, f.edited, f.billsDue], ['2027-02-15', 350000, true, 180000]); // rent comes twice before it
  assert.equal(f.month.income, 350000); assert.equal(f.now, start.now); // money already received stays as it was

  await put({ amount: 350000, date: '2027-01-02' }); // soon after the last one
  assert.equal((await look()).date, '2027-01-02');
  await a('POST', 'import', { batch: randomUUID(), rows: [row('expense', '2027-01-04', 500, 'Kiosk')] });
  assert.deepEqual([(await look('2027-01-05')).late, (await look('2027-01-05')).edited], [true, true]);
  await a('POST', 'import', { batch: randomUUID(), rows: [row('income', '2027-01-02', 349000, 'Payment from Work')] });
  f = await look('2027-01-05');
  assert.deepEqual([f.date, f.amount], ['2027-02-02', 350000]); // arrived, so the next one is a month later

  assert.equal((await other('PUT', 'payday', { today, amount: 100, date: '2027-01-20' })).status, 400); // nothing to correct yet
  for (const x of [{ amount: 0, date: '2027-01-20' }, { amount: 5, date: '2026-12-26' }, { amount: 5, date: '2027-04-01' }, { amount: 5 }]) assert.equal((await put(x)).status, 400);
  await other('DELETE', 'payday', {});
  assert.equal((await look()).edited, true);
  await a('DELETE', 'payday', {});
  assert.deepEqual([(await look()).date, (await look()).amount, (await look()).edited], [start.date, start.amount, false]);
});

test('a yearly bill counts as a twelfth in a normal month', () => {
  const rows = [];
  for (const m of ['10', '11', '12']) rows.push({ date: `2026-${m}-01`, kind: 'expense', merchant: 'rent', amount: 90000 }, { date: `2026-${m}-24`, kind: 'income', merchant: 'work', amount: 300000 });
  const edit = (every) => [{ merchant: 'tax', status: 'set', name: 'Tax', amount: 12000, next_on: '2027-01-05', every, since: '2026-12-01', added: true }];
  const spend = (every) => forecast(rows, [], '2026-12-27', null, every ? edit(every) : []);
  assert.equal(spend(12).month.spending - spend(0).month.spending, 1000);
  assert.equal(spend(1).month.spending - spend(0).month.spending, 12000);
  assert.equal(spend(12).billsDue - spend(0).billsDue, 12000); // due before the next salary in full
});

test('AI symbols: only confirmed names are sent, only emoji come back, nothing changes until saved', async () => {
  const sent = [];
  let answer = '{"1":"🥑","2":"<b>x</b>","3":"🚲🚲","9":"🎻"}';
  const h = createApp(q, { ai: async (p) => { sent.push(p); return { text: answer, tokens: 9 }; } });
  const person = (ip) => { let cookie = ''; return async (method, route, body = {}) => {
    const r = await h({ method, route, body: method === 'GET' ? null : body, query: new URLSearchParams(), cookieHeader: cookie, ip, contentType: 'application/json' });
    if (r.setCookie) cookie = r.setCookie.split(';')[0];
    return r;
  }; };
  const a = person('220'), other = person('221');
  assert.equal((await a('POST', 'symbols', { ids: [] })).status, 401);
  await a('POST', 'signup', { username: 'icon.one', password: pw }); await other('POST', 'signup', { username: 'icon.two', password: pw });
  await a('POST', 'categories', { kind: 'expense', name: 'Lessons Olga', goal: 5000 });
  const list = async (u = a) => (await u('GET', 'bootstrap')).body.categories, start = await list(), three = start.slice(0, 3).map((c) => c.id), foreign = (await list(other))[0].id;
  const found = await a('POST', 'symbols', { ids: [...three, foreign] });
  assert.deepEqual(found.body, [{ id: three[0], emoji: '🥑' }]);
  assert.equal(sent[0].user, '1 Groceries\n2 Eating out\n3 Transport');
  assert.doesNotMatch(JSON.stringify(sent), /Olga|icon[.]|5000/);
  assert.deepEqual(await list(), start);
  assert.deepEqual((await a('PUT', 'symbols', { rows: [...found.body, { id: foreign, emoji: '🎻' }] })).body, { n: 1 });
  assert.deepEqual(await list(), start.map((c, i) => (i ? c : { ...c, emoji: '🥑' }))); // names and limits stay
  assert.notEqual((await list(other))[0].emoji, '🎻');
  assert.equal((await a('POST', 'symbols', { ids: [foreign] })).status, 400);
  assert.equal((await a('PUT', 'symbols', { rows: [{ id: three[0], emoji: 'x'.repeat(17) }] })).status, 400);
  answer = '{"1":"no"}';
  assert.equal((await a('POST', 'symbols', { ids: three })).status, 502);
});

test('Plus: 30 AI requests a day of any kind, shared by all features', async () => {
  let up = true, calls = 0;
  const h = createApp(q, { ai: async (p) => { calls++; if (!up) throw new Error('down'); return { text: p.system.includes('one emoji') ? '{"1":"🥑"}' : '{"reply":"ok"}', tokens: 1 }; } });
  const person = (ip) => { let cookie = ''; return async (method, route, body) => { const r = await h({ method, route, body, query: new URLSearchParams(), cookieHeader: cookie, ip, contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; }; };
  const u = person('230'), other = person('231'), boss = person('232'), today = '2026-12-27';
  for (const [p, username] of [[u, 'daily.one'], [other, 'daily.two'], [boss, 'daily.boss']]) { await p('POST', 'signup', { username, password: pw }); await p('PUT', 'ai', { on: true }); }
  await q(`update accounts set plan='plus' where name in ('daily.one','daily.two')`); await q(`update users set is_admin=true where username='daily.boss'`);
  const { categories } = (await u('GET', 'bootstrap')).body, day = async () => (await u('GET', 'bootstrap')).body.ai.day;
  const chat = async (p = u) => (await p('POST', 'chat', { message: 'hi', today })).status, symbols = async () => (await u('POST', 'symbols', { ids: [categories[0].id] })).status;
  up = false;
  assert.notEqual(await chat(), 200); assert.deepEqual(await day(), { left: 30, of: 30 }); // no reply, nothing used
  up = true; calls = 0;
  for (let i = 0; i < 12; i++) assert.equal(await symbols(), 200); // more than the old limit for one feature
  assert.deepEqual(await day(), { left: 18, of: 30 });
  const codes = await Promise.all(Array.from({ length: 25 }, () => chat()));
  assert.ok(codes.filter((c) => c === 200).length <= 18); assert.ok(codes.includes(429));
  while ((await day()).left) assert.equal(await chat(), 200);
  assert.deepEqual([await chat(), await symbols(), calls, await chat(other)], [429, 429, 30, 200]);
  const { id } = (await boss('GET', 'accounts')).body.find((x) => x.name === 'daily.one');
  await q(`update attempts set at = at - interval '25 hours' where key=$1 and ctid in (select ctid from attempts where key=$1 limit 4)`, [`ai-day:${id}`]);
  assert.equal((await day()).left, 4); // refused tries did not use anything up
  await boss('PUT', 'ai-limits', { id, restart: true });
  assert.equal((await day()).left, 30);
});

test('transfers to and from own accounts are found whatever their category, and leave the totals', async () => {
  const h = createApp(q), person = (ip) => { let cookie = ''; return async (method, route, body, query = 'today=2026-12-27&month=all') => { const r = await h({ method, route, body, query: new URLSearchParams(query), cookieHeader: cookie, ip, contentType: 'application/json' }); if (r.setCookie) cookie = r.setCookie.split(';')[0]; return r; }; };
  const u = person('240'), other = person('241');
  await u('POST', 'signup', { username: 'mover.one', password: pw }); await other('POST', 'signup', { username: 'mover.two', password: pw });
  const { categories } = (await u('GET', 'bootstrap')).body, cat = categories.find((c) => c.kind === 'expense').id;
  const row = (kind, day, amount, name, more = {}) => ({ kind, amount, currency: 'EUR', date: `2026-12-${day}`, note: name, merchant: name.toLowerCase(), key: `2026-12-${day} 10:00:00|${name}|${kind}|${amount}|${more.currency ?? ''}`, ...more });
  await u('POST', 'import', { batch: randomUUID(), rows: [row('expense', '01', 5000, 'Transfer to Ann Lee'), row('expense', '03', 70000, 'To Ann Lee', { category_id: cat }), row('expense', '04', 20000, 'To Ann Lee', { currency: 'USD' }), row('expense', '05', 9000, 'To Tom Lee'), row('expense', '06', 1000, 'Bakery')] });
  await u('POST', 'import', { batch: randomUUID(), rows: [row('income', '01', 5000, 'Transfer from Ann Lee & Bob Ray'), row('income', '07', 30000, 'Payment from Lee, Ann'), row('income', '08', 10000, 'Apple Pay deposit by'), row('income', '09', 250000, 'Payment from Work')] });
  const found = async (p = u) => (await p('GET', 'checkup')).body.transfers, sums = async () => { const o = {}; for (const t of (await u('GET', 'bootstrap')).body.totals) o[t.kind + t.currency] = (o[t.kind + t.currency] ?? 0) + t.sum; return o; };
  const list = await found();
  assert.deepEqual(list.map((f) => [f.merchant, f.out, f.n, f.sums]), [['to ann lee', true, 2, [{ currency: 'EUR', sum: 70000 }, { currency: 'USD', sum: 20000 }]], ['apple pay deposit by', false, 1, [{ currency: 'EUR', sum: 10000 }]], ['payment from lee, ann', false, 1, [{ currency: 'EUR', sum: 30000 }]]]);
  assert.deepEqual(await sums(), { expenseEUR: 80000, expenseUSD: 20000, incomeEUR: 290000 });
  assert.equal((await u('PUT', 'transfers', { items: [{ merchant: 'bakery', out: true }, { merchant: 'to tom lee', out: true }] })).status, 400);
  assert.equal((await other('PUT', 'transfers', { items: list })).status, 400);
  assert.deepEqual((await u('PUT', 'transfers', { items: list })).body, { n: 4 });
  assert.deepEqual(await sums(), { expenseEUR: 10000, incomeEUR: 250000 });
  assert.deepEqual(await found(), []);
  // The category is kept, so counting it again restores it.
  const t = (await u('GET', 'transactions')).body.find((x) => x.amount === 70000);
  assert.deepEqual([t.own, t.category_id], [true, cat]);
  assert.equal((await u('PUT', 'own', { id: t.id, own: false, all: true })).status, 200);
  assert.equal((await found())[0].n, 2);
  // Income picked as salary is never offered.
  await q(`update transactions set ignored=false where merchant='payment from lee, ann'`);
  await q(`update accounts set salary=array['payment from lee, ann'] where name='mover.one'`);
  assert.deepEqual((await found()).map((f) => f.merchant), ['to ann lee']);
});
