// The admin page (/admin): every tenant with its plan, people, payments and AI use.
// It only ever receives account data and counts, never anyone's payments or categories.
import { LANG, LOCALE, setLang, tr, T } from './i18n.js';
import { lastMonths, monthlyIncome, received } from './crm.js';
import { $, CURRENCIES, addPersonSheet, api, attempt, esc, head, iso, langMenu, monthName, nameField, on, onSubmit, openSheet, ownPassword, passwordField, personSheet, saveCsv, sheet, shortDate, sum, themeMenu, toast, today } from './ui.js';

const app = $('#app');
const S = { accounts: null, usage: [], ai: null, stripe: null, crm: null, requests: [], stage: 'all', find: '', show: 'all', sort: 'name', down: false };
const month = () => new Date().toISOString().slice(0, 7);

async function load() {
  const [accounts, usage, ai, stripe, crm, requests] = await Promise.all(['accounts', 'usage', 'ai-daily', 'pay-pages', 'crm', 'requests'].map((r) => api('GET', r)));
  Object.assign(S, { accounts, usage, ai, stripe, crm, requests });
  render();
}

/* ---------- frame ---------- */
const VIEWS = { tenants, crm, ai: aiUse, payments, requests };
const view = () => (Object.hasOwn(VIEWS, location.hash.slice(1)) ? location.hash.slice(1) : 'tenants');
const brand = (rest) => tr`<header class="admin-top"><div class="brand"><img src="/icon-192.png" alt="">my$$$ <span class="soft">Admin</span></div>${rest}</header>`;
function render() {
  if (!S.accounts) return;
  const now = view(), link = (id, label) => `<a href="#${id}" ${now === id ? 'aria-current="page"' : ''}>${label}</a>`;
  app.innerHTML = tr`<main class="admin">${brand(tr`<nav class="admin-nav" aria-label="Admin">${link('tenants', tr`Tenants`)}${link('crm', tr`CRM`)}${link('ai', tr`AI`)}${link('payments', tr`Payments`)}${link('requests', S.requests.some((x) => x.status === 'new') ? tr`Requests (${S.requests.filter((x) => x.status === 'new').length})` : tr`Requests`)}</nav><a class="link small" href="/">Back to the app</a>`)}
    ${VIEWS[now]()}
    <footer class="row small soft">${langMenu('up')}${themeMenu('up')}<span class="grow"></span><button class="link" id="logout">Log out</button></footer></main>`;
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

/* ---------- feature requests ---------- */
function requests() {
  const step = { new: [['approved', tr`Approve`], ['declined', tr`Decline`]], approved: [['done', tr`Mark as done`], ['new', tr`Back to review`]], done: [['new', tr`Back to review`]], declined: [['new', tr`Back to review`]] };
  const block = (status, title) => {
    const list = S.requests.filter((x) => x.status === status);
    return !list.length ? '' : `<section class="card"><h2>${title}</h2><div>${list.map((x) => `<div class="group"><div class="wrap"><b>${esc(x.title)}</b><p class="small soft">${esc(x.username)} · ${esc(shortDate(x.date))}</p></div>${x.detail ? `<p class="small wrap">${esc(x.detail)}</p>` : ''}
      <div class="row">${step[status].map(([to, label], i) => `<button class="btn ${i || status !== 'new' ? 'quiet' : ''}" data-request="${x.id}" data-to="${to}">${label}</button>`).join('')}</div></div>`).join('')}</div></section>`;
  };
  return tr`<div class="row"><h1 class="grow">Feature requests</h1>${S.requests.some((x) => x.status === 'approved') ? tr`<button class="btn quiet" id="copyideas">Copy approved list</button>` : ''}</div>
    <p class="soft">Approve the ideas you want built. That only marks them as planned and shows the title to all users.</p>
    ${S.requests.length ? '' : tr`<section class="card"><p class="soft">No requests yet. People send them under More in the app.</p></section>`}
    ${block('new', tr`Waiting for review`)}${block('approved', tr`Approved, to be built`)}${block('done', tr`Done`)}${block('declined', tr`Declined`)}`;
}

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
  return tr`<div class="row"><h1 class="grow">Tenants</h1><button class="btn quiet" id="assign">Assign user</button><button class="btn" id="addtenant">Add tenant</button></div>
    <p class="soft">Each tenant is an account with its own private data and one plan for all its people. You manage tenants here. To see or edit a tenant’s money, open their account.</p>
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
  if (a.admin) { openSheet(tr`<div class="advice">${top}<p class="soft">This is an admin’s account. Manage its people in the app, under More. It can send 30 AI requests a day, and the limit for all tenants still applies.</p>${history}</div>`); return; }
  openSheet(tr`<div class="advice">${top}<button class="btn quiet" type="button" id="open">Open this account</button><div class="halves"><div>
    <form id="planform"><h3>Plan</h3><label class="field">Plan for everyone in this account<select name="plan"><option value="auto" ${a.mode === 'auto' ? 'selected' : ''}>Automatic: Plus while they pay</option><option value="plus" ${a.mode === 'plus' ? 'selected' : ''}>✨ Plus, set by hand</option><option value="free" ${a.mode === 'free' ? 'selected' : ''}>Free, set by hand</option></select></label>
      <div id="untilbox"><label class="field">Last day of Plus (optional)<input type="date" name="until" min="${today()}" value="${a.given ? a.until ?? '' : ''}"></label>
        <div class="chips"><button type="button" data-more="1">+1 month</button><button type="button" data-more="12">+1 year</button><button type="button" data-more="0">No end date</button></div></div>
      <p class="small soft" id="planhint"></p>${a.subscribed ? tr`<p class="small error" id="stillpays">Their Stripe subscription keeps charging them. To stop it, take back the last payment below or cancel it in Stripe. A new payment switches Plus on again.</p>` : ''}
      <p class="error" role="alert"></p><button class="btn" type="submit">Save plan</button></form>
    <section class="usage"><h3>Last payment</h3>${last ? tr`<p>${sum(last.amount, last.currency)} on ${esc(shortDate(last.date))}<br><span class="small soft">Pays for Plus until ${esc(shortDate(last.until))}</span></p><button class="btn quiet" type="button" id="revert">Take back this payment</button>` : tr`<p class="small soft">No Stripe payments yet.</p>`}</section>
    <section class="usage"><h3>People</h3>${a.people.map((p) => `<button class="tx row" type="button" data-p="${p.id}"><span class="grow clip">${esc(p.username)}</span><span class="soft small">${p.owner ? tr`Owner` : p.admin ? tr`Admin` : ''}</span><span class="soft" aria-hidden="true">›</span></button>`).join('')}<button class="btn quiet" type="button" id="addp">Add person</button></section>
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
  sheet.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => personSheet(a.people.find((p) => p.id === b.dataset.p), 'users', (message) => backTo(a.id, message), a.id, a.people.some((p) => p.id === b.dataset.p && p.admin) ? null : () => assignSheet({ person: b.dataset.p })); });
  $('#open', sheet).onclick = () => openTenant(a);
  $('#addp', sheet).onclick = () => peopleFor(a);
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
    openSheet(tr`<form>${head(tr`Delete ${a.name}?`)}<p>This permanently deletes the account with all its payments, categories and goals, and the logins that have no other account. It can’t be undone.</p>${a.subscribed ? tr`<p class="error">They pay through Stripe. Cancel their subscription first, or they keep being charged.</p>` : ''}
      ${ownPassword}<p class="error" role="alert"></p><button class="btn" type="submit">Delete account</button></form>`);
    onSubmit($('form', sheet), async (f) => { await api('DELETE', 'accounts', { id: a.id, password: f.password }); sheet.close(); await load(); toast(tr`${a.name} deleted`); });
  };
}
/** Logins an admin may give more tenants, with the tenants each one has now. */
function logins() {
  const all = new Map();
  for (const a of S.accounts) if (!a.admin || a.own) for (const p of a.people) if (!p.admin || p.me) all.set(p.id, { id: p.id, me: p.me, username: p.username, accounts: [...(all.get(p.id)?.accounts ?? []), a] });
  return [...all.values()].sort((x, y) => x.username.localeCompare(y.username));
}
const names = (p) => p.accounts.map((a) => a.name).join(', ');
/** Adding someone to a tenant: pick a login that exists already, or make a new one. */
function peopleFor(a) {
  const people = logins().filter((p) => !p.accounts.includes(a)), rows = (words = '') => people.filter((p) => `${p.username} ${names(p)}`.toLowerCase().includes(words))
    .map((p) => `<button class="tx row" type="button" data-pick="${p.id}"><span class="grow"><span class="clip" style="display:block">${esc(p.username)}</span><span class="small soft clip" style="display:block">${tr`Has access to ${esc(names(p))}`}</span></span><span class="soft" aria-hidden="true">›</span></button>`).join('') || tr`<p class="small soft">No users match.</p>`;
  const fresh = () => addPersonSheet(a.name, (f) => api('POST', 'users', { ...f, account: a.id }), (message) => backTo(a.id, message));
  if (!people.length) { fresh(); return; }
  openSheet(tr`<div class="advice">${head(tr`Add person to ${a.name}`)}<button class="btn" type="button" id="fresh">Add new user</button>
    <section class="usage"><h3>Or choose an existing user</h3>${people.length > 7 ? tr`<input type="search" id="pickfind" placeholder="Search by tenant or username" aria-label="Search by tenant or username" autocomplete="off" autocapitalize="none" spellcheck="false">` : ''}<div id="picks">${rows()}</div></section></div>`);
  $('#fresh', sheet).onclick = fresh;
  if ($('#pickfind', sheet)) $('#pickfind', sheet).oninput = (e) => { $('#picks', sheet).innerHTML = rows(e.target.value.trim().toLowerCase()); };
  $('#picks', sheet).onclick = (e) => { const b = e.target.closest('[data-pick]'); if (b) assignSheet({ person: b.dataset.pick, tenant: a.id }); };
}
/** Gives a login access to one more tenant. The admin's own account can be chosen too. */
function assignSheet({ person = '', tenant = '' }) {
  const usable = S.accounts.filter((a) => !a.admin || a.own), people = logins();
  if (!people.length) { toast(tr`There is nobody to assign yet`); return; }
  const option = (value, label, chosen) => `<option value="${value}" ${value === chosen ? 'selected' : ''}>${esc(label)}</option>`;
  openSheet(tr`<form>${head(tr`Assign user to a tenant`)}
    <label class="field">User<select name="id" required><option value="">Choose…</option>${people.map((p) => option(p.id, `${p.username} (${names(p)})`, person)).join('')}</select></label>
    <label class="field">To tenant<select name="account" required><option value="">Choose…</option>${usable.map((a) => option(a.id, a.name, tenant)).join('')}</select></label>
    <p class="small soft" id="assignhint" aria-live="polite"></p><p class="error" role="alert"></p><button class="btn" type="submit">Assign</button></form>`);
  const form = $('form', sheet), chosen = () => [people.find((p) => p.id === $('[name=id]', form).value), usable.find((a) => a.id === $('[name=account]', form).value)];
  const hint = () => {
    const [p, to] = chosen(), already = p && to && p.accounts.includes(to);
    $('[type=submit]', form).disabled = !!already;
    $('#assignhint', form).textContent = !p || !to ? '' : already ? tr`${p.username} already has access to ${to.name}.`
      : p.me ? tr`You will be a member of ${to.name} and can switch to it in the app. The people there see you in their list.`
      : `${to.own ? tr`${p.username} will see and edit your own money.` : tr`${p.username} will see and edit all the money in ${to.name}.`} ${tr`They keep access to ${names(p)} and can switch between them in the app.`}`;
  };
  form.onchange = hint; hint();
  onSubmit(form, async () => { const [p, to] = chosen(); await api('POST', 'assign', { id: p.id, account: to.id }); const message = tr`${p.username} now has access to ${to.name}`; if (to.own) { sheet.close(); await load(); toast(message); } else await backTo(to.id, message); });
}
function openTenant(a) {
  // Members don't need the time-limited way in.
  if (a.people.some((p) => p.me)) { attempt(async () => { await api('POST', 'tenant', { id: a.id }); location.href = '/'; }); return; }
  openSheet(tr`<form>${head(tr`Open ${a.name}?`)}<p>You will see and can change their payments, categories and goals, as they do. AI, passwords and people stay off. It ends after an hour or when you go back to admin.</p>
    <p class="soft">They can see the date you opened their account, under More.</p>${ownPassword}<p class="error" role="alert"></p><button class="btn" type="submit">Open this account</button></form>`);
  onSubmit($('form', sheet), async (f) => { await api('POST', 'open', { id: a.id, password: f.password }); location.href = '/'; });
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

/* ---------- CRM ---------- */
const STAGES = { new: tr`New tenant`, active: tr`Active`, risk: tr`At risk`, lost: tr`Lost` };
const recordOf = (id) => S.crm.people.find((x) => x.id === id) ?? { id, stage: 'new', contact: '', follow: null };
const paidBy = (id) => S.crm.payments.filter((p) => p.account === id);
const due = (r) => !!r.follow && r.follow <= today();
const late = (a) => !!a.paid && a.paid < today();
/** Sums per currency, side by side. */
const amounts = (sums) => Object.entries(sums).map(([cur, n]) => `<span class="num">${sum(Math.round(n), cur)}</span>`).join(' + ') || '–';
const nextPayment = (a) => (a.paid ? `<span class="num">${esc(shortDate(a.paid))}</span>${late(a) ? tr`<span class="small error">Payment is late</span>` : ''}` : '<span class="soft">–</span>');
const payState = (p) => (p.refunded ? tr`Refunded` : p.reverted ? tr`Taken back` : tr`Received`);
const payer = (p) => S.accounts.find((a) => a.id === p.account)?.name ?? tr`Unknown or deleted tenant`;
const CRM_SHOW = { all: [tr`All`, () => true], follow: [tr`To follow up`, (a) => due(recordOf(a.id))], ...Object.fromEntries(Object.entries(STAGES).map(([id, label]) => [id, [label, (a) => recordOf(a.id).stage === id]])) };
function crmRows() {
  const words = S.find.trim().toLowerCase();
  const list = S.accounts.filter((a) => !a.admin && CRM_SHOW[S.stage][1](a) && (!words || [a.name, recordOf(a.id).contact, ...a.people.map((p) => p.username)].some((n) => n.toLowerCase().includes(words))));
  // Whoever is waiting for an answer comes first, then late payments.
  const rank = (a) => (due(recordOf(a.id)) ? 0 : late(a) ? 1 : 2);
  list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  if (!list.length) return tr`<tr><td colspan="7" class="soft">No tenants match.</td></tr>`;
  return list.map((a) => {
    const r = recordOf(a.id);
    return `<tr><th scope="row"><button data-customer="${a.id}">${esc(a.name)}</button>${r.contact ? `<span class="small soft clip">${esc(r.contact)}</span>` : ''}</th>
      <td>${STAGES[r.stage]}${due(r) ? tr`<span class="small error">Follow up</span>` : ''}</td>
      <td>${a.last ? `<span class="num">${sum(a.last.amount, a.last.currency)}</span><span class="small soft">${esc(shortDate(a.last.date))}</span>` : '<span class="soft">–</span>'}</td>
      <td>${nextPayment(a)}</td><td class="num">${dollars(usageOf(a.id).cost)}</td><td class="num">${amounts(received(paidBy(a.id)))}</td><td>${r.follow ? esc(shortDate(r.follow)) : '<span class="soft">–</span>'}</td></tr>`;
  }).join('');
}
function incomeChart() {
  const totals = Object.entries(received(S.crm.payments)).sort((a, b) => b[1] - a[1]), months = lastMonths(month(), 12);
  if (!totals.length) return tr`<p class="soft">No Stripe payments yet.</p>`;
  return totals.map(([cur]) => {
    const per = months.map((m) => received(S.crm.payments, m)[cur] ?? 0), top = Math.max(1, ...per);
    return tr`<div class="usage"><h3>${esc(cur)}</h3><div class="days year" role="img" aria-label="${esc(months.map((m, i) => `${monthName(m)}: ${sum(per[i], cur)}`).join('; '))}">${per.map((n, i) => `<span title="${esc(`${monthName(months[i])}: ${sum(n, cur)}`)}"><i class="k-income" style="height:${n / top * 100}%"></i></span>`).join('')}</div>
      <div class="row small soft"><span class="grow">${esc(monthName(months[0]))}</span><span>${esc(monthName(months.at(-1)))}</span></div><p class="small soft">This month ${sum(per.at(-1), cur)}, last month ${sum(per.at(-2), cur)}.</p></div>`;
  }).join('');
}
const payRow = (p, name) => `<tr><td>${esc(shortDate(p.date))}</td>${name ? `<td>${esc(payer(p))}</td>` : ''}<td class="num">${sum(p.amount, p.currency)}${p.reverted ? `<br><span class="small soft">${payState(p)}</span>` : ''}</td></tr>`;
function crm() {
  const list = S.accounts.filter((a) => !a.admin), pays = S.crm.payments;
  const tile = (label, value) => `<div class="card"><span class="soft small">${label}</span><b class="num">${value}</b></div>`;
  return tr`<h1>CRM</h1><p class="soft">What each tenant pays you and costs you, with your own notes. Tenants’ own spending isn’t shown here.</p>
    <div class="admin-tiles">${tile(tr`Received this month`, amounts(received(pays, month())))}${tile(tr`Expected per month`, amounts(monthlyIncome(list)))}${tile(tr`Received in total`, amounts(received(pays)))}${tile(tr`AI cost in total`, dollars(usageOf().cost))}</div>
    <div class="admin-tools"><input type="search" id="find" placeholder="Search by tenant or contact" aria-label="Search by tenant or contact" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(S.find)}">
      <div class="chips" role="group" aria-label="Show">${Object.entries(CRM_SHOW).map(([id, [label, test]]) => `<button data-stage="${id}" aria-pressed="${S.stage === id}">${label} <span class="num">${list.filter(test).length}</span></button>`).join('')}</div></div>
    <section class="card tenant-list"><table><thead><tr>${[tr`Tenant`, tr`Status`, tr`Last payment`, tr`Next payment`, tr`AI cost`, tr`Received`, tr`Follow up`].map((x, i) => `<th scope="col" class="small soft${i === 4 || i === 5 ? ' num' : ''}">${x}</th>`).join('')}</tr></thead><tbody>${crmRows()}</tbody></table></section>
    <div class="halves"><section class="card"><h2>Income, last 12 months</h2>${incomeChart()}</section>
      <section class="card usage"><h2>Latest payments</h2>${pays.length ? tr`<div class="scroll"><table class="pays named"><thead><tr><th scope="col">Date</th><th scope="col">Tenant</th><th scope="col">Amount</th></tr></thead><tbody>${pays.slice(0, 10).map((p) => payRow(p, true)).join('')}</tbody></table></div><button class="btn quiet" id="paycsv">Download all payments as CSV</button>` : tr`<p class="soft">No Stripe payments yet.</p>`}</section></div>
    <p class="small soft">Money received is before Stripe’s fees and tax. Payments you took back are left out. AI cost is an estimate in US dollars.</p>`;
}
async function backToCustomer(id, message) { await load(); const a = S.accounts.find((x) => x.id === id); if (a) customerSheet(a); else sheet.close(); toast(message); }
function customerSheet(a) {
  const r = recordOf(a.id), pays = paidBy(a.id), notes = S.crm.notes.filter((n) => n.account === a.id);
  openSheet(tr`<div class="advice">${head(a.name)}<p class="soft">${planLine(a)} · joined ${esc(shortDate(a.created))}</p>
    <div class="stats"><div><span class="soft small">Received</span><b class="num">${amounts(received(pays))}</b></div><div><span class="soft small">AI cost</span><b class="num">${dollars(usageOf(a.id).cost)}</b></div><div><span class="soft small">Next payment</span><b>${nextPayment(a)}</b></div></div>
    <div class="halves"><div><form id="crmform"><h3>Customer</h3><label class="field">Status<select name="stage">${Object.entries(STAGES).map(([id, label]) => `<option value="${id}" ${r.stage === id ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label class="field">Contact (optional)<input name="contact" maxlength="200" autocomplete="off" placeholder="Name, email or phone" value="${esc(r.contact)}"></label>
      <label class="field">Follow up on (optional)<input type="date" name="follow" value="${r.follow ?? ''}"></label>
      <p class="error" role="alert"></p><button class="btn" type="submit">Save</button></form>
      <section class="usage"><h3>Payments</h3>${pays.length ? `<div class="scroll"><table class="pays"><tbody>${pays.map((p) => payRow(p, false)).join('')}</tbody></table></div>` : tr`<p class="small soft">No Stripe payments yet.</p>`}</section>
      <button class="btn quiet" type="button" id="plan">Plan, people and AI limits</button></div>
    <div><form id="noteform"><h3>Notes</h3><label class="field">New note<textarea name="text" required maxlength="1000" rows="3"></textarea></label><p class="error" role="alert"></p><button class="btn quiet" type="submit">Add note</button></form>
      ${notes.length ? `<ul class="plain notes">${notes.map((n) => tr`<li><span class="row small soft"><span class="grow">${esc(shortDate(n.date))}</span><button class="link" type="button" data-note="${n.id}">Delete</button></span><p>${esc(n.text)}</p></li>`).join('')}</ul>` : tr`<p class="small soft">No notes yet. Only admins see them.</p>`}</div></div></div>`, true);
  // Either button saves both halves, so nothing typed on the other side is lost.
  const save = async () => {
    const f = Object.fromEntries(new FormData($('#crmform', sheet))), text = $('[name=text]', sheet).value.trim();
    await api('PUT', 'crm', { id: a.id, stage: f.stage, contact: f.contact, follow: f.follow || null });
    if (text) await api('POST', 'crm', { id: a.id, text });
    await backToCustomer(a.id, text ? tr`Note added` : tr`Saved`);
  };
  onSubmit($('#crmform', sheet), save); onSubmit($('#noteform', sheet), save);
  sheet.querySelectorAll('[data-note]').forEach((b) => { b.onclick = () => { if (confirm(tr`Delete this note?`)) attempt(async () => { await api('DELETE', 'crm', { note: b.dataset.note }); await backToCustomer(a.id, tr`Deleted`); }); }; });
  $('#plan', sheet).onclick = () => tenantSheet(a);
}

/* ---------- AI use ---------- */
const FEATURES = { chat: tr`💬 Chat`, advice: tr`✨ Advice`, analysis: tr`📊 Analyses`, sort: tr`🪄 Sorting`, scan: tr`📷 Bill scanner`, bills: tr`🔮 Bill predictions`, symbols: tr`🎨 Symbols` };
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
    $('#assign').onclick = () => assignSheet({});
    // Only the rows are drawn again, so the search field keeps its focus.
    $('#find').oninput = (e) => { S.find = e.target.value; $('.tenant-list tbody').innerHTML = tenantRows(); };
  },
  crm() {
    $('#find').oninput = (e) => { S.find = e.target.value; $('.tenant-list tbody').innerHTML = crmRows(); };
    if ($('#paycsv')) $('#paycsv').onclick = () => saveCsv('mysss-payments', [[tr`Date`, tr`Tenant`, tr`Amount`, tr`Currency`, tr`Paid until`, tr`Status`], ...S.crm.payments.map((p) => [p.date, payer(p), (p.amount / 100).toFixed(2), p.currency, p.until, payState(p)])]);
  },
  requests() {
    if ($('#copyideas')) $('#copyideas').onclick = () => attempt(async () => {
      await navigator.clipboard.writeText(S.requests.filter((x) => x.status === 'approved').map((x) => `- ${x.title}${x.detail ? `: ${x.detail.replace(/\s+/g, ' ')}` : ''}`).join('\n'));
      toast(tr`Copied`);
    });
  },
  payments() {
    onSubmit($('#stripeform'), async (f) => { await api('PUT', 'pay-pages', { month: f.month.trim() || null, year: f.year.trim() || null, portal: f.portal.trim() || null }); await load(); toast(tr`Saved`); });
    $('#copyhook').onclick = () => attempt(async () => { await navigator.clipboard.writeText(HOOK); toast(tr`Copied`); });
  },
};
app.addEventListener('click', (e) => {
  const row = e.target.closest('.tenant-list tbody tr'), b = e.target.closest('button') ?? (row && $('[data-tenant], [data-customer]', row)), d = b?.dataset;
  if (!d) return;
  if (d.lang) { if (d.lang !== LANG) setLang(d.lang); else b.closest('details').open = false; }
  else if (d.tenant) tenantSheet(S.accounts.find((a) => a.id === d.tenant));
  else if (d.customer) customerSheet(S.accounts.find((a) => a.id === d.customer));
  else if (d.stage) { S.stage = d.stage; render(); $(`[data-stage="${d.stage}"]`).focus(); }
  else if (d.show) { S.show = d.show; render(); $(`[data-show="${d.show}"]`).focus(); }
  else if (d.sort) {
    // Names start at A; numbers and dates start with the highest or newest.
    S.down = S.sort === d.sort ? !S.down : !['name', 'plan'].includes(d.sort);
    S.sort = d.sort; render(); $(`[data-sort="${d.sort}"]`).focus();
  } else if (d.request) {
    b.disabled = true;
    attempt(async () => { try { await api('PUT', 'requests', { id: d.request, status: d.to }); } finally { await load(); } });
  } else if ('aicap' in d) allCapSheet();
});
addEventListener('hashchange', () => { if (sheet.open) sheet.close(); S.find = ''; render(); scrollTo(0, 0); });

document.documentElement.lang = LANG;
document.title = tr`my$$$ Admin`;
async function start() {
  try { await load(); }
  catch (e) { if (e.status !== 401) refused(e.status === 403 ? 'This page is for admins only.' : e.message, e.status !== 403); }
}
start();
