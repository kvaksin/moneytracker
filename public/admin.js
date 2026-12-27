// The admin page (/admin): every tenant with its plan, people, payments and AI use.
// It only ever receives account data and counts, never anyone's payments or categories.
import { LANG, LOCALE, setLang, tr, T } from './i18n.js';
import { $, CURRENCIES, addPersonSheet, api, attempt, esc, head, iso, langButtons, monthName, nameField, on, onSubmit, openSheet, ownPassword, passwordField, personSheet, sheet, shortDate, sum, toast, today } from './ui.js';

const app = $('#app');
const S = { accounts: null, usage: [], ai: null, stripe: null, find: '', show: 'all', sort: 'name', down: false };
const month = () => new Date().toISOString().slice(0, 7);

async function load() {
  const [accounts, usage, ai, stripe] = await Promise.all(['accounts', 'usage', 'ai-daily', 'pay-pages'].map((r) => api('GET', r)));
  Object.assign(S, { accounts, usage, ai, stripe });
  render();
}

/* ---------- frame ---------- */
const VIEWS = { tenants, ai: aiUse, payments };
const view = () => (Object.hasOwn(VIEWS, location.hash.slice(1)) ? location.hash.slice(1) : 'tenants');
const brand = (rest) => tr`<header class="admin-top"><div class="brand"><img src="/icon-192.png" alt="">Moneytrail <span class="soft">Admin</span></div>${rest}</header>`;
function render() {
  if (!S.accounts) return;
  const now = view(), link = (id, label) => `<a href="#${id}" ${now === id ? 'aria-current="page"' : ''}>${label}</a>`;
  app.innerHTML = tr`<main class="admin">${brand(tr`<nav class="admin-nav" aria-label="Admin">${link('tenants', tr`Tenants`)}${link('ai', tr`AI`)}${link('payments', tr`Payments`)}</nav><a class="link small" href="/">Back to the app</a>`)}
    ${VIEWS[now]()}
    <footer class="row small soft"><div class="seg langs" role="group" aria-label="Language">${langButtons()}</div><span class="grow"></span><button class="link" id="logout">Log out</button></footer></main>`;
  wire[now]?.();
  $('#logout').onclick = logOut;
}
const logOut = () => attempt(async () => { await api('POST', 'logout', {}); logIn(); });
function logIn() {
  S.accounts = null;
  if (sheet.open) sheet.close();
  app.innerHTML = tr`<main class="admin narrow">${brand('')}<section class="card"><h1>Admin</h1><p class="soft">Log in with an admin’s username and password.</p>
    <form><label class="field">Username<input name="username" required autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="username"></label>
      <label class="field">Password<input name="password" type="password" required autocomplete="current-password"></label>
      <p class="error" role="alert"></p><button class="btn" type="submit">Log in</button></form></section><a class="link small" href="/">Back to the app</a></main>`;
  onSubmit($('form', app), async (f) => { await api('POST', 'login', f); await start(); });
}
function refused(message, again) {
  app.innerHTML = tr`<main class="admin narrow">${brand('')}<section class="card"><p>${esc(T(message))}</p>${again ? tr`<button class="btn" id="again">Try again</button>` : tr`<button class="btn" id="other">Log in as someone else</button>`}<a class="btn quiet" href="/">Back to the app</a></section></main>`;
  if (again) $('#again').onclick = start; else $('#other').onclick = logOut;
}
on.loggedOut = logIn;

/* ---------- tenants ---------- */
const planLine = (a) => (a.admin ? tr`Admin, always Plus` : a.mode === 'free' ? tr`Free, set by hand` : a.given ? (a.until ? tr`Plus by hand until ${esc(shortDate(a.until))}` : tr`Plus by hand, no end date`)
  : a.paid ? tr`Plus, paid until ${esc(shortDate(a.paid))}` : a.until ? tr`Free, Plus ended ${esc(shortDate(a.until))}` : tr`Free`);
/** Adds up AI use, for one account or all, for one month or all time. */
const usageOf = (id, month) => S.usage.reduce((o, x) => ((id && x.id !== id) || (month && x.month !== month) ? o
  : { requests: o.requests + x.requests, tokens: o.tokens + x.input + x.output, input: o.input + x.input, output: o.output + x.output, cost: o.cost + x.cost }), { requests: 0, tokens: 0, input: 0, output: 0, cost: 0 });
const count = (n) => new Intl.NumberFormat(LOCALE).format(n);
/** Millionths of a US dollar. Single requests cost a fraction of a cent, so small sums get more digits. */
const dollars = (micros) => new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', maximumFractionDigits: micros && micros < 1e6 ? 4 : 2 }).format(micros / 1e6);
const allowed = (u) => u.allowance ?? (u.admin || u.plan === 'plus' ? null : S.ai.free);
/** What needs the admin's attention, in words. */
const trouble = (a, x = usageOf(a.id, month())) => (a.blocked ? tr`AI off` : a.cap !== null && x.cost >= a.cap ? tr`Cost limit reached` : allowed(a) !== null && a.used >= allowed(a) ? tr`Requests used up` : '');
const SHOW = {
  all: [tr`All`, () => true], plus: [tr`Plus`, (a) => !a.admin && a.plan === 'plus'], paying: [tr`Paying`, (a) => !a.admin && !!a.paid],
  free: [tr`Free`, (a) => !a.admin && a.plan !== 'plus'], limits: [tr`AI stopped`, (a) => !!trouble(a)],
};
const COLUMNS = {
  name: [tr`Tenant`, (a) => a.name.toLowerCase()], plan: [tr`Plan`, (a) => (a.admin ? 0 : a.plan === 'plus' ? 1 : 2)], people: [tr`People`, (a) => a.people.length],
  paid: [tr`Last payment`, (a) => a.last?.date ?? ''], requests: [tr`AI requests`, (a) => usageOf(a.id, month()).requests], cost: [tr`AI cost`, (a) => usageOf(a.id, month()).cost], joined: [tr`Joined`, (a) => a.created],
};
const NUMBERS = ['people', 'requests', 'cost'];
function tenantRows() {
  const words = S.find.trim().toLowerCase(), key = COLUMNS[S.sort][1];
  const list = S.accounts.filter((a) => SHOW[S.show][1](a) && (!words || [a.name, ...a.people.map((p) => p.username)].some((n) => n.toLowerCase().includes(words))));
  list.sort((a, b) => { const x = key(a), y = key(b), order = typeof x === 'string' ? x.localeCompare(y) : x - y; return (S.down ? -order : order) || a.name.localeCompare(b.name); });
  if (!list.length) return tr`<tr><td colspan="7" class="soft">No tenants match.</td></tr>`;
  return list.map((a) => {
    const x = usageOf(a.id, month()), stop = trouble(a, x), logins = a.people.map((p) => p.username).join(', ');
    return `<tr><th scope="row"><button data-tenant="${a.id}">${esc(a.name)}</button>${logins === a.name ? '' : `<span class="small soft clip">${esc(logins)}</span>`}</th>
      <td>${planLine(a)}${stop ? `<span class="small error">${stop}</span>` : ''}</td><td class="num">${a.people.length}</td>
      <td>${a.last ? `<span class="num">${sum(a.last.amount, a.last.currency)}</span><span class="small soft">${esc(shortDate(a.last.date))}</span>` : '<span class="soft">–</span>'}</td>
      <td class="num">${count(x.requests)}</td><td class="num">${dollars(x.cost)}</td><td>${esc(shortDate(a.created))}</td></tr>`;
  }).join('');
}
function tenants() {
  const others = S.accounts.filter((a) => !a.admin), n = (test) => count(others.filter(test).length), all = usageOf(null, month());
  const tile = (label, value) => `<div class="card"><span class="soft small">${label}</span><b class="num">${value}</b></div>`;
  return tr`<div class="row"><h1 class="grow">Tenants</h1><button class="btn" id="addtenant">Add tenant</button></div>
    <p class="soft">Each tenant is an account with its own private data and one plan for all its people. You manage tenants here, but you can’t see their money.</p>
    <div class="admin-tiles">${tile(tr`Tenants`, count(S.accounts.length))}${tile(tr`Plus`, n((a) => a.plan === 'plus'))}${tile(tr`Paying`, n((a) => a.paid))}${tile(tr`AI cost this month`, dollars(all.cost))}</div>
    <div class="admin-tools"><input type="search" id="find" placeholder="Search by tenant or username" aria-label="Search by tenant or username" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(S.find)}">
      <div class="chips" role="group" aria-label="Show">${Object.entries(SHOW).map(([id, [label, test]]) => `<button data-show="${id}" aria-pressed="${S.show === id}">${label} <span class="num">${S.accounts.filter(test).length}</span></button>`).join('')}</div></div>
    <section class="card tenant-list"><table><thead><tr>${Object.entries(COLUMNS).map(([id, [label]]) => `<th scope="col" ${NUMBERS.includes(id) ? 'class="num"' : ''} ${S.sort === id ? `aria-sort="${S.down ? 'descending' : 'ascending'}"` : ''}><button data-sort="${id}">${label}<span aria-hidden="true">${S.sort === id ? (S.down ? ' ↓' : ' ↑') : ''}</span></button></th>`).join('')}</tr></thead><tbody>${tenantRows()}</tbody></table></section>
    <p class="small soft">AI requests and cost are for this month.</p>`;
}
/** Reloads everything and returns to the tenant, which may have changed. */
async function backTo(id, message) { await load(); const a = S.accounts.find((x) => x.id === id); if (a) tenantSheet(a); else sheet.close(); toast(message); }
function tenantSheet(a) {
  const x = usageOf(a.id, month()), last = a.last, plus = a.admin || a.plan === 'plus';
  const numbers = tr`<div class="stats"><div><span class="soft small">AI cost</span><b class="num">${dollars(x.cost)}</b></div><div><span class="soft small">Requests</span><b class="num">${count(x.requests)}</b></div><div><span class="soft small">Per request</span><b class="num">${dollars(x.requests ? x.cost / x.requests : 0)}</b></div></div>`;
  const history = tr`${numbers}${aiCharts(S.ai.days.filter((d) => d.id === a.id))}${usageTable(a)}`;
  const top = tr`${head(a.name)}<p class="soft">${planLine(a)} · joined ${esc(shortDate(a.created))}</p>`;
  if (a.admin) { openSheet(tr`<div class="advice">${top}<p class="soft">This is an admin’s account. Manage its people in the app, under More. It has no AI limits of its own, but the limit for all tenants still applies.</p>${history}</div>`); return; }
  openSheet(tr`<div class="advice">${top}<div class="halves"><div>
    <form id="planform"><h3>Plan</h3><label class="field">Plan for everyone in this account<select name="plan"><option value="auto" ${a.mode === 'auto' ? 'selected' : ''}>Automatic: Plus while they pay</option><option value="plus" ${a.mode === 'plus' ? 'selected' : ''}>✨ Plus, set by hand</option><option value="free" ${a.mode === 'free' ? 'selected' : ''}>Free, set by hand</option></select></label>
      <div id="untilbox"><label class="field">Last day of Plus (optional)<input type="date" name="until" min="${today()}" value="${a.given ? a.until ?? '' : ''}"></label>
        <div class="chips"><button type="button" data-more="1">+1 month</button><button type="button" data-more="12">+1 year</button><button type="button" data-more="0">No end date</button></div></div>
      <p class="small soft" id="planhint"></p>${a.subscribed ? tr`<p class="small error" id="stillpays">Their Stripe subscription keeps charging them. To stop it, take back the last payment below or cancel it in Stripe. A new payment switches Plus on again.</p>` : ''}
      <p class="error" role="alert"></p><button class="btn" type="submit">Save plan</button></form>
    <section class="usage"><h3>Last payment</h3>${last ? tr`<p>${sum(last.amount, last.currency)} on ${esc(shortDate(last.date))}<br><span class="small soft">Pays for Plus until ${esc(shortDate(last.until))}</span></p><button class="btn quiet" type="button" id="revert">Take back this payment</button>` : tr`<p class="small soft">No Stripe payments yet.</p>`}</section>
    <section class="usage"><h3>People</h3>${a.people.map((p) => `<button class="tx row" type="button" data-p="${p.id}"><span class="grow clip">${esc(p.username)}</span><span class="soft small">${p.owner ? tr`Owner` : ''}</span><span class="soft" aria-hidden="true">›</span></button>`).join('')}<button class="btn quiet" type="button" id="addp">Add person</button></section>
    <section class="usage"><h3>Account</h3><button class="btn quiet" type="button" id="rename">Rename</button><button class="btn danger" type="button" id="rm">Delete account</button></section></div>
    <div><form id="aiform"><h3>AI limits</h3><label class="check"><input type="checkbox" name="on" ${a.blocked ? '' : 'checked'}>AI is allowed for this tenant</label>
      <label class="field">Requests per month (empty: ${plus ? tr`no limit` : tr`${S.ai.free}, as in Free`})<input name="allowance" inputmode="numeric" pattern="[0-9]*" autocomplete="off" value="${a.allowance ?? ''}"></label>
      ${capField(a.cap)}<p class="error" role="alert"></p><button class="btn" type="submit">Save limits</button>
      ${allowed(a) === null ? '' : tr`<button class="btn quiet" type="button" id="restart">Reset requests (${a.used} used)</button>`}</form>
    ${history}</div></div></div>`, true);
  const form = $('#planform', sheet), plan = $('[name=plan]', form), until = $('[name=until]', form);
  const show = () => {
    $('#untilbox', form).hidden = plan.value !== 'plus';
    if ($('#stillpays', form)) $('#stillpays', form).hidden = plan.value !== 'free';
    $('#planhint', form).textContent = { auto: tr`Plus starts with a payment and ends when they stop paying.`, plus: tr`Plus without payment. After the last day it follows payments again. Nothing is deleted.`, free: tr`Free now, even if they paid. Nothing is deleted.` }[plan.value];
  };
  plan.onchange = show; show();
  form.querySelectorAll('[data-more]').forEach((b) => { b.onclick = () => { const n = +b.dataset.more; until.value = n ? addMonths(until.value > today() ? until.value : today(), n) : ''; }; });
  onSubmit(form, async () => { await api('PUT', 'accounts', { id: a.id, plan: plan.value, until: plan.value === 'plus' ? until.value || null : null }); await backTo(a.id, tr`Plan changed for ${a.name}`); });
  if (last) $('#revert', sheet).onclick = () => revertSheet(a);
  sheet.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => personSheet(a.people.find((p) => p.id === b.dataset.p), 'users', (message) => backTo(a.id, message)); });
  $('#addp', sheet).onclick = () => addPersonSheet(a.name, (f) => api('POST', 'users', { ...f, account: a.id }), (message) => backTo(a.id, message));
  onSubmit($('#aiform', sheet), async (f) => {
    const n = String(f.allowance).trim();
    await api('PUT', 'ai-limits', { id: a.id, blocked: !f.on, allowance: n === '' ? null : Number(n), cap: capOf(f.cap) });
    await backTo(a.id, tr`Limits saved for ${a.name}`);
  });
  if ($('#restart', sheet)) $('#restart', sheet).onclick = () => attempt(async () => { await api('PUT', 'ai-limits', { id: a.id, restart: true }); await backTo(a.id, tr`Requests start again for ${a.name}`); });
  $('#rename', sheet).onclick = () => {
    openSheet(tr`<form>${head(tr`Rename`)}<label class="field">Account name<input name="name" required maxlength="60" value="${esc(a.name)}"></label><p class="error" role="alert"></p><button class="btn" type="submit">Save</button></form>`);
    onSubmit($('form', sheet), async (f) => { await api('PUT', 'accounts', { id: a.id, name: f.name }); await backTo(a.id, tr`Saved`); });
  };
  $('#rm', sheet).onclick = () => {
    openSheet(tr`<form>${head(tr`Delete ${a.name}?`)}<p>This permanently deletes the account, the logins of everyone in it and all their payments, categories and goals. It can’t be undone.</p>${a.subscribed ? tr`<p class="error">They pay through Stripe. Cancel their subscription first, or they keep being charged.</p>` : ''}
      ${ownPassword}<p class="error" role="alert"></p><button class="btn" type="submit">Delete account</button></form>`);
    onSubmit($('form', sheet), async (f) => { await api('DELETE', 'accounts', { id: a.id, password: f.password }); sheet.close(); await load(); toast(tr`${a.name} deleted`); });
  };
}
function revertSheet(a) {
  const p = a.last, can = S.stripe?.refunds, total = sum(p.amount, p.currency);
  openSheet(tr`<form>${head(tr`Take back this payment`)}<p>${esc(a.name)} paid ${total} on ${esc(shortDate(p.date))}. It will no longer count, so Plus ends unless an earlier payment or your own setting still covers today.</p>
    ${can ? tr`<label class="check"><input type="checkbox" name="refund" checked>Refund ${total} through Stripe</label><label class="check"><input type="checkbox" name="stop" ${p.ended ? '' : 'checked'}>Cancel the subscription, so they aren’t charged again</label><p class="small soft">A refund can’t be undone.</p>`
      : tr`<p class="error">This does not return the money or stop future charges: refunds aren’t connected yet. Do both in your Stripe dashboard. The Stripe payments page explains how to connect them.</p>`}
    ${ownPassword}<p class="error" role="alert"></p><button class="btn" type="submit">Take back payment</button></form>`);
  onSubmit($('form', sheet), async (f) => {
    const out = await api('POST', 'revert', { id: a.id, payment: p.id, refund: !!f.refund, stop: !!f.stop, password: f.password });
    await backTo(a.id, out.refunded ? tr`${total} refunded` : tr`Payment taken back`);
    if (out.problem) alert(tr`The payment was taken back, but the subscription could not be cancelled. Cancel it in Stripe. Stripe says: ${out.problem}`);
  });
}
function addAccountSheet() {
  openSheet(tr`<form>${head(tr`Add tenant`)}
    <label class="field">Account name, for example a family or company<input name="name" maxlength="60" autocomplete="off"></label>${nameField}
    ${passwordField(tr`Password (at least 8 characters)`)}
    <label class="field">Main currency<select name="currency">${CURRENCIES.map((c) => `<option ${c === 'EUR' ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <p class="small soft">This person becomes the owner and can add others. Give them the username and password.</p>
    <p class="error" role="alert"></p><button class="btn" type="submit">Add tenant</button></form>`);
  onSubmit($('form', sheet), async (f) => { await api('POST', 'accounts', f); sheet.close(); await load(); toast(tr`${f.name.trim() || f.username.trim().toLowerCase()} added`); });
}
/** Same day n months on, or the last day of a shorter month; plus some days. */
function addMonths(date, n, days = 0) {
  const [y, m, d] = date.split('-').map(Number);
  return iso(new Date(y, m - 1 + n, Math.min(d, new Date(y, m + n, 0).getDate()) + days));
}

/* ---------- AI use ---------- */
const FEATURES = { chat: tr`💬 Chat`, advice: tr`✨ Advice`, analysis: tr`📊 Analyses`, sort: tr`🪄 Sorting`, scan: tr`📷 Bill scanner` };
const byFeature = (rows) => Object.entries(rows.reduce((o, x) => { const f = (o[x.feature] ??= { requests: 0, tokens: 0, cost: 0 }); f.requests += x.requests; f.tokens += x.tokens; f.cost += x.cost; return o; }, {})).sort((a, b) => b[1].cost - a[1].cost);
function aiCharts(rows) {
  if (!rows.length) return tr`<p class="small soft">Nothing in the last 30 days.</p>`;
  const end = new Date().toISOString().slice(0, 10), days = Array.from({ length: 30 }, (_, i) => new Date(Date.parse(end) - (29 - i) * 864e5).toISOString().slice(0, 10));
  const per = days.map((day) => rows.reduce((o, x) => (x.day === day ? { cost: o.cost + x.cost, n: o.n + x.requests } : o), { cost: 0, n: 0 })), top = Math.max(1, ...per.map((x) => x.cost));
  const features = byFeature(rows), widest = Math.max(1, ...features.map(([, x]) => x.cost));
  const peak = per.findIndex((x) => x.cost === top);
  return tr`<section class="usage"><h3>Cost by day</h3>
    <div class="days" role="img" aria-label="Cost by day, last 30 days">${per.map((x, i) => `<span title="${esc(tr`${shortDate(days[i])}: ${dollars(x.cost)}, ${x.n} requests`)}"><i class="k-expense" style="height:${x.cost / top * 100}%"></i></span>`).join('')}</div>
    <div class="row small soft"><span class="grow">${esc(shortDate(days[0]))}</span><span>${esc(shortDate(end))}</span></div>
    ${peak >= 0 ? tr`<p class="small soft">Highest: ${dollars(top)} on ${esc(shortDate(days[peak]))}.</p>` : ''}</section>
    <section class="usage"><h3>Cost by feature</h3>${features.map(([f, x]) => `<div class="shop"><span class="row"><span class="grow small">${FEATURES[f] ?? esc(f)} <span class="soft">×${count(x.requests)}</span></span><b class="num small">${dollars(x.cost)}</b></span><span class="pair"><i class="k-expense" style="width:${x.cost / widest * 100}%"></i></span></div>`).join('')}</section>`;
}
function usageTable(u) {
  const months = S.usage.filter((x) => x.id === u.id), total = usageOf(u.id);
  return tr`<section class="usage"><h3>AI use</h3>${months.length ? tr`<div class="scroll"><table><thead><tr><th scope="col">Month</th><th scope="col">Requests</th><th scope="col">Tokens in</th><th scope="col">Tokens out</th><th scope="col">Cost</th></tr></thead><tbody>
    ${[...months.map((x) => [esc(monthName(x.month, { month: 'short', year: 'numeric' })), x]), ...(months.length > 1 ? [[tr`Total`, total]] : [])].map(([name, x]) => `<tr><td>${name}</td><td class="num">${count(x.requests)}</td><td class="num">${count(x.input)}</td><td class="num">${count(x.output)}</td><td class="num">${dollars(x.cost)}</td></tr>`).join('')}</tbody></table></div>` : tr`<p class="small soft">No AI use counted yet.</p>`}</section>`;
}
/** Dollars typed by the admin to millionths; empty means no limit. */
function capOf(text) {
  const t = String(text ?? '').trim().replace(',', '.');
  if (!t) return null;
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new Error(tr`Enter a valid limit`);
  return Math.round(+t * 1e6);
}
const capField = (value) => tr`<label class="field">Cost limit per month, US dollars (empty: no limit)<input name="cap" inputmode="decimal" autocomplete="off" value="${value === null ? '' : value / 1e6}"></label>`;
function allCapSheet() {
  openSheet(tr`<form>${head(tr`Limit for all tenants`)}<p class="soft">When all tenants together reach this cost, AI stops for everyone until next month, you included. The last request may go slightly over.</p>
    ${capField(S.ai.cap)}<p class="error" role="alert"></p><button class="btn" type="submit">Save</button></form>`);
  onSubmit($('form', sheet), async (f) => { await api('PUT', 'ai-limits', { everyone: true, cap: capOf(f.cap) }); sheet.close(); await load(); toast(tr`Saved`); });
}
function aiUse() {
  const all = usageOf(null, month());
  const list = S.accounts.map((u) => ({ u, x: usageOf(u.id, month()) })).sort((a, b) => b.x.cost - a.x.cost || b.x.requests - a.x.requests || a.u.name.localeCompare(b.u.name));
  const widest = Math.max(1, ...list.map(({ x }) => x.cost)), active = list.filter(({ x }) => x.requests).length;
  return tr`<h1>AI use by tenant</h1><p class="soft">You see how much AI they use, never what they ask.</p>
    <div class="halves"><section class="card"><h2>This month</h2><div class="stats"><div><span class="soft small">Cost</span><b class="num">${dollars(all.cost)}</b></div><div><span class="soft small">Tokens</span><b class="num">${count(all.tokens)}</b></div><div><span class="soft small">Active tenants</span><b class="num">${tr`${active} of ${list.length}`}</b></div></div>
      ${S.ai.cap === null ? tr`<p class="small soft">No cost limit for all tenants together.</p>` : tr`<div><span class="track" style="display:block"><i class="k-expense" style="width:${Math.min(100, all.cost / Math.max(1, S.ai.cap) * 100)}%"></i></span><p class="small ${all.cost >= S.ai.cap ? 'error' : 'soft'}">${dollars(all.cost)} of the ${dollars(S.ai.cap)} limit for all tenants.</p></div>`}
      <button class="btn quiet" data-aicap>Set limit for all tenants</button></section>
    <section class="card"><h2>Last 30 days</h2>${aiCharts(S.ai.days)}</section></div>
    <section class="card list"><h2>Tenants</h2>${list.map(({ u, x }) => `<button class="tx row" data-tenant="${u.id}"><span class="grow"><span class="row"><span class="grow clip">${esc(u.name)}</span><b class="num">${dollars(x.cost)}</b></span>
      <span class="track" style="display:block;margin:6px 0"><i class="k-expense" style="width:${x.cost / widest * 100}%;${x.cost ? '' : 'min-width:0'}"></i></span>
      <span class="small soft">${tr`${count(x.requests)} requests, ${count(x.tokens)} tokens`}</span>${trouble(u, x) ? ` <span class="small error">· ${trouble(u, x)}</span>` : ''}</span><span class="soft" aria-hidden="true">›</span></button>`).join('')}</section>
    <p class="small soft">Costs are estimates in US dollars from the provider’s price list. The provider’s bill is what counts.</p>`;
}

/* ---------- Stripe ---------- */
const HOOK = location.origin + '/api/stripe', PAID_PAGE = location.origin + '/?paid', EVENTS = ['checkout.session.completed', 'invoice.paid', 'customer.subscription.deleted'].join('<br>'), SECRET_NAME = 'STRIPE_WEBHOOK_SECRET', KEY_NAME = 'STRIPE_SECRET_KEY';
function payments() {
  const p = S.stripe;
  const pages = p.month || p.year, line = (ok, text) => `<li>${ok ? '✅' : '⬜️'} ${text}</li>`;
  const field = (name, label, hint) => `<label class="field">${label}<input type="url" name="${name}" autocomplete="off" placeholder="${hint}" value="${esc(p[name] ?? '')}"></label>`;
  return tr`<h1>Stripe payments</h1>
    <section class="card"><h2>${pages && p.hook ? tr`Plus is on sale` : tr`Not on sale yet`}</h2>
      <ul class="plain">${line(pages, tr`Payment page added`)}${line(p.hook, tr`Stripe can report payments`)}${line(p.portal, tr`Page where customers cancel`)}${line(p.refunds, tr`Refunds from this app (optional)`)}</ul>
      <p class="small soft">The buy buttons appear when the first two are done, so nobody pays without getting Plus.</p>
      ${/\/test_/.test(`${p.month} ${p.year}`) ? tr`<p class="error">These are test links. No real money is taken.</p>` : ''}</section>
    <section class="card"><h2>1. Payment pages</h2><p class="soft">In Stripe, make a Plus product with a monthly and a yearly recurring price, then a payment link for each. The app shows €3.99 a month and €29 a year, so use the same prices.</p>
      <p class="soft">In each payment link, set the page after payment to:</p><code class="copy">${esc(PAID_PAGE)}</code>
      <form id="stripeform">${field('month', tr`Monthly payment link`, 'https://buy.stripe.com/…')}${field('year', tr`Yearly payment link`, 'https://buy.stripe.com/…')}${field('portal', tr`Customer portal link`, 'https://billing.stripe.com/p/login/…')}
        <p class="error" role="alert"></p><button class="btn" type="submit">Save</button></form></section>
    <section class="card"><h2>2. Let Stripe report payments</h2><p class="soft">In Stripe, add a webhook with this address:</p>
      <code class="copy">${esc(HOOK)}</code><button class="btn quiet" id="copyhook">Copy address</button>
      <p class="soft">Choose these three events:</p><code class="copy">${EVENTS}</code>
      <p class="soft">Stripe then shows a signing secret. Save it in Vercel under this name and publish the app again. Never paste it here.</p><code class="copy">${SECRET_NAME}</code></section>
    <section class="card"><h2>3. Refunds from this app (optional)</h2><p class="soft">To refund a payment and cancel a subscription from here, make a restricted key in Stripe that may only write refunds and subscriptions and read invoices. Save it in Vercel under this name and publish the app again. Never paste it here.</p><code class="copy">${KEY_NAME}</code></section>`;
}

/* ---------- events ---------- */
const wire = {
  tenants() {
    $('#addtenant').onclick = addAccountSheet;
    // Only the rows are drawn again, so the search field keeps its focus.
    $('#find').oninput = (e) => { S.find = e.target.value; $('.tenant-list tbody').innerHTML = tenantRows(); };
  },
  payments() {
    onSubmit($('#stripeform'), async (f) => { await api('PUT', 'pay-pages', { month: f.month.trim() || null, year: f.year.trim() || null, portal: f.portal.trim() || null }); await load(); toast(tr`Saved`); });
    $('#copyhook').onclick = () => attempt(async () => { await navigator.clipboard.writeText(HOOK); toast(tr`Copied`); });
  },
};
app.addEventListener('click', (e) => {
  const row = e.target.closest('.tenant-list tbody tr'), b = e.target.closest('button') ?? (row && $('[data-tenant]', row)), d = b?.dataset;
  if (!d) return;
  if (d.lang) { if (d.lang !== LANG) setLang(d.lang); }
  else if (d.tenant) tenantSheet(S.accounts.find((a) => a.id === d.tenant));
  else if (d.show) { S.show = d.show; render(); $(`[data-show="${d.show}"]`).focus(); }
  else if (d.sort) {
    // Names start at A; numbers and dates start with the highest or newest.
    S.down = S.sort === d.sort ? !S.down : !['name', 'plan'].includes(d.sort);
    S.sort = d.sort; render(); $(`[data-sort="${d.sort}"]`).focus();
  } else if ('aicap' in d) allCapSheet();
});
addEventListener('hashchange', () => { if (sheet.open) sheet.close(); render(); scrollTo(0, 0); });

document.documentElement.lang = LANG;
document.title = tr`Moneytrail Admin`;
async function start() {
  try { await load(); }
  catch (e) { if (e.status !== 401) refused(e.status === 403 ? 'This page is for admins only.' : e.message, e.status !== 403); }
}
start();
