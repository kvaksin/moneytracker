import { parseCsv, parseXlsx, readStatement, suggest, storedAmount, toCents, merchantKey } from './revolut.js';
import { LANG, LOCALE, setLang, tr, T, shownName, storedName } from './i18n.js';
import { MAX_NAMES, canSend, looksLikePerson } from './names.js';
import { analyse, categoryIn } from './advice.js';
import { findPayments, foundTotals } from './find.js';
import { afford } from './afford.js';
import { axis, report } from './report.js';
import { brandBar, homePage } from './home.js';
import { $, CURRENCIES, addPersonSheet, api, attempt, caps, esc, head, iso, langMenu, monthName, on, onSubmit, openSheet, personSheet, saveCsv, sheet, shortDate, sum, themeMenu, toast, today } from './ui.js';

const app = $('#app');
const KIND = { expense: tr`Spent`, income: tr`Income`, saving: tr`Put aside` };
const shift = (month, n) => { const [y, m] = month.split('-').map(Number); return iso(new Date(y, m - 1 + n, 1)).slice(0, 7); };
const dayName = (d) => d === today() ? tr`Today` : caps(new Date(`${d}T12:00`).toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', ...(d.slice(0, 4) === today().slice(0, 4) ? {} : { year: 'numeric' }) }).replace(/\s+г\.$/, ''));

const S = { data: null, tab: 'overview', month: today().slice(0, 7), cur: 'EUR', tx: [], filter: null, find: null, all: null, review: null, auth: null, check: null, chat: [], analyses: {}, ideas: null, span: 6, repto: null, repcat: null };

const money = (cents, cur = S.cur) => sum(cents, cur);
async function refresh() {
  const [data, tx, check, all] = await Promise.all([api('GET', 'bootstrap'), api('GET', 'transactions', null, `?month=${S.month}`), api('GET', 'checkup', null, `?today=${today()}`), (S.find || S.tab === 'reports') && api('GET', 'transactions', null, '?month=all')]);
  if (!S.data) S.cur = data.user.currency;
  for (const c of data.categories) c.name = shownName(c.name);
  on.account = data.user.id;
  S.data = data; S.tx = tx; S.check = check; if (all) S.all = all;
  render();
}
on.loggedOut = () => { S.data = null; if (sheet.open) sheet.close(); render(); };
on.limit = (message) => plansSheet(message);
const peopleChanged = async (message) => { sheet.close(); await refresh(); toast(message); };
let monthRequest = 0;
async function setMonth(m) {
  S.month = m;
  const mine = ++monthRequest;
  const tx = await api('GET', 'transactions', null, `?month=${m}`);
  if (mine === monthRequest) { S.tx = tx; render(); }
}

/* The accounts this login can use, shown from the switch button and under More. */
const tenantButtons = () => S.data.tenants.map((t) => `<button class="tx row" data-tenant="${t.id}"><span class="grow clip">${esc(t.name)}</span>${t.id === S.data.user.id ? tr`<span class="small soft">Open now</span>` : ''}<span class="soft" aria-hidden="true">›</span></button>`).join('') + (S.data.user.admin ? tr`<a class="tx row" href="/admin"><span class="grow">🛠 Admin page</span><span class="soft" aria-hidden="true">›</span></a>` : '');
const logOut = () => attempt(async () => { await api('POST', 'logout', {}); on.account = null; S.data = null; S.auth = null; render(); scrollTo(0, 0); });
const several = () => S.data.tenants.length > 1 && !S.data.user.acting;
const canSwitch = () => several() || S.data.user.admin && !S.data.user.acting;
const cats = (kind) => {
  const used = {};
  for (const t of S.data.totals) used[t.category_id] = (used[t.category_id] ?? 0) + t.n;
  return S.data.categories.filter((c) => c.kind === kind).sort((a, b) => (used[b.id] ?? 0) - (used[a.id] ?? 0));
};
const catOf = (id) => S.data.categories.find((c) => c.id === id);
const total = (test) => S.data.totals.reduce((n, t) => n + (t.currency === S.cur && test(t) ? t.sum : 0), 0);
const monthKind = (m, k) => total((t) => t.month === m && t.kind === k);

/* ---------- screens ---------- */
const ICON = {
  overview: '<path d="M4 20V10m5 10V4m5 16v-7m5 7V8"/>', reports: '<path d="M4 4v16h16M8 14l4-4 3 3 5-6"/>', activity: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  categories: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>', more: '<path stroke-width="3" d="M5 12h.01M12 12h.01M19 12h.01"/>', add: '<path d="M12 5v14M5 12h14"/>',
  chat: '<path d="M4 5h16v11H10l-5 4v-4H4z"/>', importer: '<path d="M12 4v11m-5-5 5 5 5-5M4 20h16"/>',
};
const svg = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;

/** Computers get a side menu and columns; phones and narrow windows keep the bottom bar. */
const desk = matchMedia('(min-width: 1000px)');
desk.addEventListener('change', () => { if (S.data) render(); });
function render() {
  if (!S.data) return renderLanding();
  const tab = (id, label) => `<button data-tab="${id}" ${S.tab === id ? 'aria-current="page"' : ''}>${svg(id)}${label}</button>`;
  app.innerHTML = tr`${S.data.user.acting ? tr`<div class="acting" role="status"><span class="grow">You are in the account of <b>${esc(S.data.user.account)}</b> as administrator.</span><button class="btn" data-leave>Back to admin</button></div>` : ''}${on.demo ? demoBar() : ''}${topBar()}<main class="app" data-screen="${S.tab}">${{ overview, activity, reports, categories, more, importer, chat, ideas }[S.tab]()}</main>
    ${desk.matches ? sideMenu(tab) : tr`<nav class="bar"><div>${tab('overview', tr`Overview`)}${tab('activity', tr`Activity`)}
    <button class="add" data-add aria-label="Add money in or out">${svg('add')}</button>
    ${tab('categories', tr`Categories`)}${tab('more', tr`More`)}</div></nav>`}`;
  wire[S.tab]?.();
}
/** On every page of the app. The demo has no login, so there is nothing to log out of. */
const topBar = () => tr`<header class="topbar brand">${desk.matches ? '' : tr`<span class="logo"><img src="/icon-192.png" alt="">my$$$</span>`}${langMenu()}${themeMenu()}${on.demo ? '' : tr`<button class="btn quiet" data-logout>Log out</button>`}</header>`;
const sideMenu = (tab) => tr`<nav class="side" aria-label="Menu"><div class="brand"><img src="/icon-192.png" alt="">my$$$</div>${switcher()}
  <button class="btn" data-add>${svg('add')}<span>Add payment</span></button>
  <div>${tab('overview', tr`Overview`)}${tab('activity', tr`Activity`)}${tab('reports', tr`Reports`)}${tab('categories', tr`Categories`)}${S.data.ai.available ? tab('chat', tr`AI chat`) : ''}${on.demo ? '' : tab('importer', tr`Import Revolut`)}${tab('more', tr`More`)}</div>
  ${S.data.user.admin && !S.data.user.acting ? tr`<a href="/admin">🛠 Admin page</a>` : ''}</nav>`;
const monthHeader = () => tr`<div class="month"><button data-month="-1" aria-label="Previous month">‹</button>
  <h1>${esc(monthName(S.month))}</h1>
  <button data-month="1" aria-label="Next month" ${S.month >= today().slice(0, 7) ? 'disabled' : ''}>›</button></div>`;
function currencyTabs() {
  const list = [...new Set([S.data.user.currency, S.cur, ...S.data.totals.map((t) => t.currency)])];
  return list.length < 2 ? '' : tr`<div class="seg" role="group" aria-label="Currency">${list.map((c) =>
    `<button data-cur="${esc(c)}" aria-pressed="${c === S.cur}">${esc(c)}</button>`).join('')}</div>`;
}

const switcher = () => (canSwitch() ? tr`<button class="btn quiet switch" data-switch aria-label="Switch account, now ${esc(S.data.user.account)}"><span class="clip">${esc(S.data.user.account)}</span><span aria-hidden="true">▾</span></button>` : '');
function overview() {
  const inn = monthKind(S.month, 'income'), out = monthKind(S.month, 'expense'), saved = monthKind(S.month, 'saving');
  const left = inn - out - saved;
  if (!S.data.totals.length) {
    return tr`${desk.matches ? '' : switcher()}${monthHeader()}<section class="card"><h2>Nothing here yet</h2>
      <p class="soft">Tap + to note something you spent, or bring in your Revolut history to see where the money went.</p>
      <div class="two"><button class="btn" data-add>Add spending</button><button class="btn quiet" data-tab="importer">Import Revolut</button></div></section>`;
  }
  const summary = `<section class="card summary"><div><p class="soft">${left < 0 ? tr`Overspent by` : tr`Left over`}</p>
      <p class="left-over num">${money(Math.abs(left))}</p></div>
      <div class="stats">${[['income', tr`In`, inn], ['expense', tr`Out`, out], ['saving', tr`Put aside`, saved]].map(([k, l, n]) =>
        `<div><span class="soft small"><i class="dot k-${k}"></i>${l}</span><b class="num clip">${money(n)}</b></div>`).join('')}</div></section>`;
  if (!desk.matches) return `${switcher()}${demoFound()}${monthHeader()}${currencyTabs()}${summary}<button class="btn quiet" data-tab="reports">${tr`📊 Reports and charts`}</button>${transfersButton()}${watchCard()}${forecast()}${billsCard()}${checkup()}${tips()}${whereItWent(out)}${goals()}${trend()}`;
  return `${demoFound()}<div class="top">${monthHeader()}${currencyTabs()}</div>${summary}
    <div class="split"><div>${transfersButton()}${whereItWent(out)}${trend()}${checkup()}${tips()}</div><div>${forecast()}${watchCard()}${billsCard()}${goals()}</div></div>`;
}
function whereItWent(out) {
  const home = S.cur === S.data.user.currency;
  const rows = S.data.totals.filter((t) => t.month === S.month && t.currency === S.cur && t.kind === 'expense').sort((a, b) => b.sum - a.sum);
  if (!rows.length) return tr`<section class="card"><h2>Where it went</h2><p class="soft">No spending in ${esc(monthName(S.month, { month: 'long' }))}.</p></section>`;
  const max = Math.max(...rows.map((r) => r.sum), 1);
  return tr`<section class="card"><h2>Where it went</h2><div>${rows.map((r) => {
    const c = catOf(r.category_id), limit = home && c?.goal;
    const note = limit ? (r.sum > limit ? tr`${money(r.sum - limit)} over the ${money(limit)} limit` : tr`${money(limit - r.sum)} left of ${money(limit)}`)
      : tr`${out > 0 ? Math.round(r.sum / out * 100) : 0}% of spending`;
    return `<button class="cat" data-filter="${r.category_id ?? 'none'}"><span class="emoji">${esc(c?.emoji ?? '❔')}</span>
      <span class="top"><span class="clip">${esc(c?.name ?? tr`Uncategorised`)}</span><b class="num">${money(r.sum)}</b></span>
      <span><span class="track" style="display:block"><i class="k-expense" style="width:${Math.max(0, r.sum / max * 100)}%"></i></span>
      <span class="small ${limit && r.sum > limit ? 'error' : 'soft'}">${note}</span></span></button>`;
  }).join('')}</div></section>`;
}
function forecast() {
  const f = S.check.forecast, cur = S.data.user.currency, pick = `${f ? tr`<button class="btn quiet" data-payday>Correct salary date or amount</button>` : ''}${tr`<button class="btn quiet" data-salary>Choose salary incomes</button>`}`;
  if (S.cur !== cur || S.month !== today().slice(0, 7)) return '';
  if (!f) return tr`<section class="card"><h2>Until your next salary</h2><p class="small soft">A forecast appears here once your salary is known. It is recognised after two months, or you can choose it now.</p>${pick}</section>`;
  const whole = (c) => money(Math.round(c / 100) * 100, cur).replace(/[.,]00(?!\d)/, '');
  if (f.late) return tr`<section class="card"><h2>Until your next salary</h2><p>About ${whole(f.amount)} was expected on ${esc(dayName(f.date))}.</p><p class="small soft">It is not recorded yet. Import a new Revolut statement to update the forecast, or correct the date.</p>${pick}</section>`;
  const row = (label, n) => `<div class="row line"><span class="grow">${label}</span><b class="num">${n}</b></div>`;
  return tr`<section class="card"><div><h2>Until your next salary</h2><p class="small soft">Expected ${esc(dayName(f.date))}, about ${whole(f.amount)}</p>${f.edited ? tr`<p class="small soft">Date and amount set by you</p>` : ''}</div>
    <div><p class="soft">${f.free < 0 ? tr`Likely to be short by` : tr`Free to spend`}</p><p class="left-over num ${f.free < 0 ? 'error' : ''}">${whole(Math.abs(f.free))}</p></div>
    <p>${f.free < 0 ? tr`Keep to ${whole(f.canSpend)} a day to avoid it. You usually spend ${whole(f.perDay)}.` : tr`After your bills and usual spending of ${whole(f.perDay)} a day.`}</p>
    <details><summary>How this is worked out</summary><div>${row(tr`Left from the last salary`, whole(f.now))}${f.extra.map((b) => row(esc(`${spell(b.merchant)}, ${dayName(b.date)}`), `+${whole(b.amount)}`)).join('')}${f.bills.map((b) => row(esc(`${spell(b.merchant)}, ${dayName(b.date)}`), `−${whole(b.amount)}`)).join('')}
      ${row(tr`Usual spending, ${f.left} days`, `−${whole(f.daily)}`)}${f.saving ? row(tr`Usual savings`, `−${whole(f.saving)}`) : ''}</div>
      <p class="small soft">A normal month: ${whole(f.month.income)} in, ${whole(f.month.spending)} spent, ${whole(f.month.saving)} saved, ${f.month.left < 0 ? tr`${whole(-f.month.left)} short` : tr`${whole(f.month.left)} left`}.</p>
      <p class="small soft">Based on payments up to ${esc(f.upTo === today() ? tr`today` : dayName(f.upTo))}. Deposits, top-ups and transfers between you and yourself are left out. Your bank balance is not known here.${f.short ? tr` There is less than a month of data, so this is a rough guess.` : ''}</p></details><button class="btn" data-afford>Can I afford it?</button>${pick}</section>`;
}
const onThisMonth = () => S.cur === S.data.user.currency && S.month === today().slice(0, 7);
/** Recent payments that look wrong, with the reason. */
function watchCard() {
  const list = S.check.unusual;
  if (!onThisMonth() || !list.length) return '';
  const why = {
    twice: (x) => x.n === 2 ? tr`Paid twice on the same day` : tr`Paid ${x.n} times on the same day`,
    rise: (x) => tr`Went up from ${money(x.was)}. That is ${money(x.year)} more a year.`,
    large: (x) => tr`You usually pay about ${money(x.usual)} here`,
  };
  return tr`<section class="card"><div><h2>Unusual payments</h2><p class="small soft">Found by the app, without AI. Tap one to open it.</p></div><div>${list.map((x) =>
    tr`<div class="group"><button class="row open" data-odd="${x.id}"><span class="grow"><span class="clip" style="display:block">${esc(spell(x.merchant))}</span><span class="small soft">${esc(dayName(x.date))}</span></span><b class="num">${money(x.amount)}</b><span class="soft" aria-hidden="true">›</span></button>
      <p class="small">${why[x.type](x)}</p><button class="btn quiet" data-fine="${x.id}">That’s fine</button></div>`).join('')}</div></section>`;
}
/** Monthly bills of the next 30 days, with payday in between. */
function billsCard() {
  const list = S.check.upcoming, hidden = S.check.hiddenBills, f = S.check.forecast;
  if (!onThisMonth()) return '';
  const missed = list.filter((b) => b.missed), next = list.filter((b) => !b.missed && !b.later), later = list.filter((b) => b.later), add = (l) => l.reduce((n, b) => n + b.amount, 0);
  const pay = f && !f.late && f.date >= today() ? f : null, before = pay && next.filter((b) => b.date < pay.date);
  const row = (b) => tr`<button class="tx row" data-bill="${list.indexOf(b)}"><span class="grow"><span class="clip" style="display:block">${esc(billName(b))}</span><span class="small soft">${esc(dayName(b.date))}${b.every !== 1 ? ` · ${EVERY[b.every]()}` : ''}${b.added ? tr` · added by you` : b.edited ? tr` · changed by you` : ''}</span></span><b class="num">${money(b.amount)}</b><span class="soft" aria-hidden="true">›</span></button>`;
  const rows = next.map((b) => [b.date, row(b)]);
  if (pay && next.some((b) => b.date >= pay.date)) rows.push([pay.date, tr`<button class="tx row payday" data-payday><span class="grow">💰 <b>Salary</b><span class="small soft" style="display:block">${esc(dayName(pay.date))}${pay.edited ? tr` · changed by you` : ''}</span></span><b class="num">+${money(pay.amount)}</b><span class="soft" aria-hidden="true">›</span></button>`]);
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const first = rows.length > 6 ? 5 : 6; // never hide a single row
  return tr`<section class="card"><div><h2>Upcoming bills</h2><p class="small soft">${list.length ? tr`Payments that repeat, estimated from the last ones. Tap one to change it.` : tr`No regular bills found yet. They show up after two months, or you can add one.`}</p></div>
    ${next.length ? tr`<div><p class="soft">${pay ? tr`Due before your salary` : tr`Due in the next 30 days`}</p><p class="left-over num">${money(add(before ?? next))}</p></div>
    <div>${rows.slice(0, first).map((r) => r[1]).join('')}</div>${rows.length > first ? tr`<details><summary>Show ${rows.length - first} more</summary><div>${rows.slice(first).map((r) => r[1]).join('')}</div></details>` : ''}` : ''}
    ${later.length ? tr`<div><h3>Later</h3><div>${later.map(row).join('')}</div></div>` : ''}
    ${missed.length ? tr`<details><summary>Expected but not recorded: ${missed.length}</summary><div>${missed.map(row).join('')}</div><p class="small soft">They may be paid already. Import a new statement to check.</p></details>` : ''}
    ${hidden.length ? tr`<details><summary>Hidden bills: ${hidden.length}</summary><div>${hidden.map((b, i) => tr`<div class="row line"><span class="grow"><span class="clip" style="display:block">${esc(billName(b))}</span><span class="small soft">${b.ended ? tr`Cancelled` : tr`Not a bill`}</span></span><button class="link small" data-billback="${i}">Show again</button></div>`).join('')}</div></details>` : ''}
    ${guessList()}
    <button class="btn quiet" data-bill="new">Add a bill</button>${S.data.ai.available ? tr`<button class="btn quiet" data-guess>🔮 Predict other bills with AI</button>` : ''}</section>`;
}
const EVERY = { 0: () => tr`once`, 1: () => tr`every month`, 2: () => tr`every 2 months`, 3: () => tr`every 3 months`, 6: () => tr`every 6 months`, 12: () => tr`every year` };
/** Yearly or uneven bills the AI recognised. The app works out the date and amount. */
function guessList() {
  const list = S.check.guesses;
  if (!list.length) return '';
  return tr`<div class="guesses"><h3>🔮 AI predictions</h3><p class="small soft">The AI recognised these as bills. Dates and amounts come from your past payments. They count in your forecast only after you add them.</p>
    ${list.map((g, i) => tr`<div class="group"><div class="row"><span class="grow"><b class="clip" style="display:block">${esc(spell(g.merchant))}</b><span class="small soft">${esc(shortDate(g.date))} · ${EVERY[g.every]()}</span></span><b class="num">≈ ${money(g.amount)}</b></div>
      <p class="small">${g.why ? `${esc(g.why)}. ` : ''}${g.was ? tr`Went up from ${money(g.was)} last time.` : tr`Last paid on ${esc(shortDate(g.last))}`}</p>
      <div class="two"><button class="btn quiet" data-addguess="${i}">Add</button><button class="btn quiet" data-noguess="${i}">Not a bill</button></div></div>`).join('')}</div>`;
}
/** The user confirms which shop names go to the AI. */
async function guessSheet() {
  const shops = await api('GET', 'bill-guess', null, `?today=${today()}`);
  if (!shops.length) { toast(tr`Nothing to check: no other payments look like bills.`); return; }
  openSheet(tr`<form>${head(tr`Predict bills with AI`)}
    <p>Finds bills that don’t come every month, such as insurance or taxes. These shop names, the months you paid them and whether the amount changed go to an external AI service outside the EU. No amounts, exact dates or details about you.</p>
    <p class="soft small">Untick any that are a person’s name. The likely ones are already unticked. Transfers are never sent.</p>
    <div>${shops.map((s, i) => `<label class="check"><input type="checkbox" name="m${i}" ${s.person ? '' : 'checked'}><span class="clip">${esc(s.merchant)}</span></label>`).join('')}</div>
    <p class="error" role="alert"></p><div class="sheetfoot"><button class="btn wide" type="submit"></button></div></form>`);
  const form = $('form', sheet), btn = $('[type=submit]', form), chosen = () => shops.filter((_, i) => form[`m${i}`].checked).map((s) => s.merchant);
  const label = () => { const n = chosen().length; btn.textContent = tr`🔮 Send ${n} names and predict`; btn.disabled = !n; };
  form.onchange = label; label();
  onSubmit(form, async () => {
    const merchants = chosen();
    btn.textContent = tr`Looking for bills…`;
    try {
      const { n } = await api('POST', 'bill-guess', { merchants, today: today(), lang: LANG });
      sheet.close(); await refresh(); toast(n ? tr`Bills found: ${n}` : tr`The AI found no other bills`);
      if (n) $('.guesses')?.scrollIntoView({ block: 'center' });
    } finally { label(); }
  });
}
const billName = (b) => (b.name && b.name !== b.merchant ? b.name : spell(b.merchant));
/** @param b a listed bill, or null for a new one  @param guess an AI prediction to start from */
function billSheet(b, guess = null) {
  const from = b ?? guess;
  const cur = S.data.user.currency, last = iso(new Date(Date.now() + 365 * 864e5)), start = from && from.date >= today() ? from.date : today();
  const shops = from ? [] : [...new Set(S.tx.filter((t) => t.kind === 'expense' && t.note && !t.own).map((t) => t.note))].slice(0, 80);
  openSheet(tr`<form>${head(from ? billName(from) : tr`Add a bill`)}
    ${from ? '' : tr`<label class="field">Name<input name="name" maxlength="60" required autocomplete="off" list="shops"></label><datalist id="shops">${shops.map((s) => `<option value="${esc(s)}"></option>`).join('')}</datalist><p class="small soft">Use the name on your bank statement, so the app recognises the payment when it comes.</p>`}
    <div class="two"><label class="field">Amount in ${esc(cur)}<input name="amount" inputmode="decimal" autocomplete="off" maxlength="12" required value="${from ? (from.amount / 100).toFixed(2) : ''}"></label>
      <label class="field">Next payment on<input name="date" type="date" required min="${today()}" max="${last}" value="${start}"></label></div>
    <label class="field">Frequency<select name="every">${Object.entries(EVERY).filter(([n]) => +n || !b || b.added).map(([n, name]) => `<option value="${n}" ${+n === (from?.every ?? 1) ? 'selected' : ''}>${name()}</option>`).join('')}</select></label>
    <p class="small soft">Your forecast and “Can I afford it?” use these numbers.</p>
    <p class="error" role="alert"></p><button class="btn" type="submit">Save</button>
    ${!b ? '' : b.added ? tr`<button type="button" class="btn danger" data-forget>Delete this bill</button>` : tr`${b.edited ? tr`<button type="button" class="btn quiet" data-forget>Use the app’s estimate</button>` : ''}
      <button type="button" class="btn quiet" data-hide="ended">I cancelled it</button><button type="button" class="btn quiet" data-hide="not">It isn’t a bill</button>
      <p class="small soft">Cancelled bills are no longer expected. If it isn’t a bill, its payments count as everyday spending.</p>`}</form>`);
  const form = $('form', sheet), done = async (text) => { sheet.close(); await refresh(); toast(text); };
  onSubmit(form, async (x) => {
    const merchant = from ? from.merchant : merchantKey(x.name);
    if (!b && S.check.upcoming.some((o) => o.merchant === merchant)) throw new Error(tr`You already have a bill with that name`);
    await api('PUT', 'bills', { merchant, ...(b ? {} : { isNew: true, ...(guess ? {} : { name: x.name }) }), every: +x.every, amount: Math.abs(toCents(x.amount)) || null, date: x.date, today: today() });
    await done(tr`Saved`);
  });
  const forget = $('[data-forget]', form);
  if (forget) forget.onclick = () => attempt(async () => { if (b.added && !confirm(tr`Delete this bill?`)) return; await api('DELETE', 'bills', { merchant: b.merchant }); await done(b.added ? tr`Deleted` : tr`The app’s estimate is back`); });
  form.querySelectorAll('[data-hide]').forEach((el) => { el.onclick = () => attempt(async () => { await api('PUT', 'bills', { merchant: b.merchant, hide: el.dataset.hide, today: today() }); await done(tr`Hidden. You can bring it back under Upcoming bills.`); }); });
}
function affordSheet() {
  const f = S.check.forecast, cur = S.data.user.currency;
  if (!f || f.late) return;
  const whole = (c) => money(Math.round(c / 100) * 100, cur).replace(/[.,]00(?!\d)/, '');
  let every = false;
  openSheet(tr`<form>${head(tr`Can I afford it?`)}
    <div class="seg"><button type="button" data-every="" aria-pressed="true">One time</button><button type="button" data-every="1" aria-pressed="false">Every month</button></div>
    <label class="field">Price in ${esc(cur)}<input name="price" inputmode="decimal" autocomplete="off" maxlength="12"></label>
    <button class="btn" type="submit">Check the price</button>
    <div id="verdict" aria-live="polite"></div>
    <p class="small soft">Worked out on this device from payments up to ${esc(f.upTo === today() ? tr`today` : dayName(f.upTo))}, your usual spending and bills. Money already in your bank account is not known here, so this is a guide.</p></form>`);
  const form = $('form', sheet), out = $('#verdict', form);
  const show = () => {
    const price = Math.abs(toCents(form.elements.price.value));
    if (!price) { out.innerHTML = ''; return; }
    const r = afford(f, price, every), day = r.date && dayName(r.date);
    const [title, text] = {
      yes: () => [tr`Yes`, every ? tr`A normal month would still leave ${whole(r.left)}.` : tr`You would still have ${whole(r.left)} to spare until your salary on ${esc(dayName(f.date))}.`],
      tight: () => [tr`Yes, but it is tight`, tr`Only ${whole(r.left)} would be left to spare until your salary on ${esc(dayName(f.date))}.`],
      saving: () => [tr`Only by saving less`, every ? tr`It would take ${whole(r.use)} of the ${whole(r.save)} you usually put aside each month.` : tr`It would take ${whole(r.use)} of the ${whole(r.save)} you would usually put aside before your next salary.`],
      wait: () => [tr`Not yet`, tr`Wait until about ${esc(day)}. By then you can pay for it and keep saving as usual.`],
      no: () => [tr`Not at this pace`, every ? tr`You would need to spend ${whole(r.cut)} less each month.` : tr`To buy it in ${r.soon} months, spend ${whole(r.cut)} less each month.`],
    }[r.answer]();
    const why = r.answer === 'no' && f.month.left < 0 ? tr`<p class="small soft">A normal month is already ${whole(-f.month.left)} short before this.</p>` : '';
    out.innerHTML = `<div class="card verdict"><p class="left-over">${title}</p><p>${text}</p>${why}</div>`;
  };
  form.elements.price.oninput = show;
  form.onsubmit = (e) => {
    e.preventDefault(); show();
    if (out.innerHTML) { form.elements.price.blur(); out.scrollIntoView({ block: 'nearest' }); return; }
    out.innerHTML = tr`<p class="error">Type a price first, for example 600.</p>`; form.elements.price.focus();
  };
  form.querySelectorAll('[data-every]').forEach((b) => { b.onclick = () => { every = !!b.dataset.every; form.querySelectorAll('[data-every]').forEach((x) => x.setAttribute('aria-pressed', x === b)); show(); }; });
  form.elements.price.focus();
}
/** Opens the payment behind an alert, which may be in another month than the one shown. */
async function oddSheet(id) {
  const x = S.check.unusual.find((u) => u.id === id);
  const t = x && (await api('GET', 'transactions', null, `?month=${x.date.slice(0, 7)}`)).find((p) => p.id === id);
  if (t) txSheet(t); else await refresh();
}
/** The user's own date and amount for the next salary. */
function paydaySheet() {
  const f = S.check.forecast, cur = S.data.user.currency, last = iso(new Date(Date.now() + 61 * 864e5));
  openSheet(tr`<form>${head(tr`Correct salary`)}<p class="soft small">Your date and amount are used until this salary arrives, then repeat every month.</p>${f.salary.length > 1 ? tr`<p class="soft small">This is your main salary. The other ones you picked are still added.</p>` : ''}
    <div class="two"><label class="field">Amount in ${esc(cur)}<input name="amount" inputmode="decimal" autocomplete="off" maxlength="12" required value="${(f.amount / 100).toFixed(2)}"></label>
      <label class="field">Next salary on<input name="date" type="date" required min="${today()}" max="${last}" value="${f.date < today() ? today() : f.date}"></label></div>
    <p class="small soft">Your forecast and “Can I afford it?” use these numbers.</p>
    <p class="error" role="alert"></p><button class="btn" type="submit">Save</button>${f.edited ? tr`<button type="button" class="btn quiet" data-forget>Use the app’s estimate</button>` : ''}</form>`);
  const form = $('form', sheet), done = async (text) => { sheet.close(); await refresh(); toast(text); };
  onSubmit(form, async (x) => { await api('PUT', 'payday', { amount: Math.abs(toCents(x.amount)) || null, date: x.date, today: today() }); await done(tr`Forecast updated`); });
  const forget = $('[data-forget]', form);
  if (forget) forget.onclick = () => attempt(async () => { await api('DELETE', 'payday', {}); await done(tr`The app’s estimate is back`); });
}
async function salarySheet() {
  const list = await api('GET', 'salary', null, `?today=${today()}`), cur = S.data.user.currency;
  if (!list.length) { toast(tr`No imported income yet. Import a Revolut statement first.`); return; }
  openSheet(tr`<form>${head(tr`Salary incomes`)}<p class="soft small">Tick what you are paid every month. The forecast expects only these. Tick nothing to let the app decide.</p>
    <div class="card list">${list.map((x, i) => `<label class="check line"><input type="checkbox" name="s${i}" ${x.on ? 'checked' : ''}><span class="grow"><span class="clip" style="display:block">${esc(spell(x.merchant))}</span>
      <span class="small soft">${x.n === 1 ? tr`1 payment` : tr`${x.n} payments`} · ${esc(dayName(x.last))}</span></span><b class="num">${money(x.amount, cur)}</b></label>`).join('')}</div>
    <div class="sheetfoot"><p class="error" role="alert"></p><button class="btn wide" type="submit">Save</button></div></form>`);
  onSubmit($('form', sheet), async (v) => {
    await api('PUT', 'salary', { merchants: list.filter((_, i) => v[`s${i}`]).map((x) => x.merchant) });
    sheet.close(); await refresh(); toast(tr`Forecast updated`);
  });
}
const spell = (m) => m.replace(/(^|\s)\p{L}/gu, (x) => x.toUpperCase());
const transfersButton = () => { const n = (S.check.transfers ?? []).reduce((x, f) => x + f.n, 0); return n ? tr`<button class="btn quiet" data-transfers>🔁 Transfers still counted: ${n}</button>` : ''; };
/** Moves between own accounts that still count as income or spending. The user confirms which to leave out. */
function transfersSheet() {
  const list = S.check.transfers;
  openSheet(tr`<form>${head(tr`Transfers between your accounts`)}<p>These look like your own money moving between accounts or cards. Ticked ones will no longer count as income or spending, also in future imports.</p>
    <p class="soft small">Untick anything that is real income or spending. The payments stay in your list, and you can count them again there.</p>
    <div>${list.map((f, i) => `<label class="check"><input type="checkbox" name="s${i}" checked><span class="grow"><span class="clip" style="display:block">${esc(spell(f.merchant))}</span><span class="small soft">${f.n === 1 ? tr`1 payment` : tr`${f.n} payments`}, ${f.out ? tr`counted as spending` : tr`counted as income`} · ${esc(shortDate(f.last))}</span></span><span class="sums">${f.sums.map((x) => `<b class="num">${money(x.sum, x.currency)}</b>`).join('')}</span></label>`).join('')}</div>
    <p class="error" role="alert"></p><div class="sheetfoot"><button class="btn wide" type="submit">Stop counting these</button></div></form>`);
  const form = $('form', sheet), chosen = () => list.filter((_, i) => form[`s${i}`].checked);
  form.onchange = () => { $('[type=submit]', form).disabled = !chosen().length; };
  onSubmit(form, async () => {
    const { n } = await api('PUT', 'transfers', { items: chosen().map(({ merchant, out }) => ({ merchant, out })) });
    sheet.close(); await refresh(); toast(tr`Payments no longer counted: ${n}`);
  });
}
function checkup() {
  const { fixes, habits, month } = S.check, cur = S.data.user.currency;
  if (S.cur !== cur) return '';
  const whole = (c) => money(Math.round(c / 100) * 100, cur).replace(/[.,]\d\d(?!\d)/, '');
  const wrong = fixes.length ? tr`<section class="card"><div><h2>Are these totals right?</h2><p class="small soft">These may not be real income or spending. Tap one to see its payments. Your answer also applies to future imports.</p></div><div>${fixes.map((f, i) =>
    `<div class="group"><button class="row open" data-review="${i}"><span class="grow"><span class="clip" style="display:block">${esc(spell(f.merchant))}</span><span class="small soft">${f.n === 1 ? tr`1 payment` : tr`${f.n} payments`}, ${f.out ? tr`counted as spending` : tr`counted as income`}${f.cash ? tr`. You also add cash bills, so this money counts twice` : ''}</span></span><b class="num">${money(f.sum, cur)}</b><span class="soft" aria-hidden="true">›</span></button>
     <div class="two"><button class="btn quiet" data-fix="${i}" data-do="${f.action}">${f.cash ? tr`Don’t count` : f.action === 'own' ? tr`My own money` : tr`Count as savings`}</button><button class="btn quiet" data-fix="${i}" data-do="ok">${f.out ? tr`It’s spending` : tr`It’s income`}</button></div></div>`).join('')}</div></section>` : '';
  const advice = habits.length ? tr`<section class="card"><div><h2>Where you could spend less</h2><p class="small soft">Worked out in the app from ${esc(monthName(month))}. Tap one to see the payments.</p></div><div>${habits.map((h, i) => {
    const c = catOf(h.category_id);
    const change = h.before > 0 && h.sum > h.before * 1.5 ? tr` Up from ${whole(h.before)} the month before.` : '';
    const top = h.top && h.top.sum > h.sum * 0.25 ? tr` Mostly ${esc(spell(h.top.merchant))}: ${whole(h.top.sum)} in ${h.top.n} payments.` : '';
    return tr`<div class="group"><button class="row open" data-advice="habit.${i}"><span class="grow clip">${esc(c.emoji)} ${esc(c.name)}</span><b class="num">${whole(h.sum)}</b><span class="soft" aria-hidden="true">›</span></button>
      <p class="small soft">${h.n} payments, about ${whole(h.sum / h.n)} each.${change}${top}</p>
      <button class="btn quiet" data-limit="${i}">Limit to ${whole(h.limit)} a month, save ${whole(h.sum - h.limit)}</button></div>`;
  }).join('')}</div></section>` : '';
  return wrong + advice;
}
/** Shows the payments behind one question, to classify all of them or only the ticked ones. */
async function reviewSheet(f) {
  const list = await api('POST', 'payments', { merchant: f.merchant, out: f.out });
  if (!list.length) { sheet.close(); return; }
  const savings = S.data.categories.filter((c) => c.kind === 'saving');
  const goal = savings.find((c) => storedName(c.name) === 'Investments') ?? (savings.length === 1 ? savings[0] : null);
  const pick = f.action === 'own' ? 'own:' : `saving:${goal?.id ?? ''}`;
  openSheet(tr`<form>${head(spell(f.merchant))}
    <label class="check"><input type="checkbox" id="every" checked><b id="picked"></b></label>
    <div class="card list">${list.map((t) => `<label class="check line"><input type="checkbox" name="id" value="${t.id}" checked><span class="grow"><span class="clip" style="display:block">${esc(t.note)}</span>
      <span class="small soft">${esc(dayName(t.date))}${t.category_id ? ` · ${esc(catOf(t.category_id)?.name)}` : ''}</span></span><b class="num">${money(t.kind === 'income' ? t.amount : -t.amount, t.currency)}</b></label>`).join('')}</div>
    <div class="sheetfoot"><label class="field">The ticked payments are<select name="pick">${options({ sum: f.out ? -1 : 1, pick }, false)}</select></label>
    <p class="error" role="alert"></p><button class="btn wide" type="submit">Classify</button></div></form>`);
  const form = $('form', sheet), boxes = [...form.querySelectorAll('[name=id]')], every = $('#every', form);
  const chosen = () => boxes.filter((b) => b.checked);
  const count = () => {
    const ids = new Set(chosen().map((b) => b.value)), sum = list.reduce((n, t) => n + (ids.has(t.id) ? Math.abs(t.amount) : 0), 0);
    every.checked = ids.size === boxes.length; every.indeterminate = ids.size > 0 && !every.checked;
    $('#picked', form).textContent = tr`${ids.size} of ${boxes.length} ticked, ${money(sum, S.data.user.currency)}`;
    $('[type=submit]', form).disabled = !ids.size;
  };
  every.onchange = () => { for (const b of boxes) b.checked = every.checked; count(); };
  for (const b of boxes) b.onchange = count;
  count();
  onSubmit(form, async (v) => {
    const [kind, id] = v.pick.split(':'), ids = chosen().map((b) => b.value), all = ids.length === boxes.length;
    const { n } = await api('PUT', 'payments', { ids, all, own: kind === 'own', kind, category_id: id || null });
    await refresh();
    toast(tr`${n} payments classified`);
    if (all) sheet.close(); else await reviewSheet(f);
  });
}
/** Charts and payments behind one recommendation. */
async function adviceSheet(ref, item) {
  const [type, i] = ref.split('.'), cur = S.data.user.currency, habit = type === 'habit' && S.check.habits[+i], tip = item ?? (type === 'tip' && S.data.ai.tips[+i]), asked = item ? today() : S.data.ai.date;
  if (!habit && !tip) return;
  const spend = S.data.categories.filter((c) => c.kind === 'expense');
  let id = habit ? habit.category_id : tip.category_id ?? categoryIn(`${tip.title} ${tip.why}`, spend.map((c) => ({ id: c.id, names: [c.name, storedName(c.name)] })));
  if (id !== 'none' && !catOf(id)) id = null;
  const from = habit ? S.check.month : asked.slice(0, 7);
  const months = habit ? [shift(from, -1), from] : [shift(from, -2), shift(from, -1), from];
  const month = habit || +asked.slice(8) >= 20 ? from : shift(from, -1);
  const doubtful = new Set(habit ? S.check.fixes.filter((f) => f.out).map((f) => f.merchant) : []);
  const rows = (await Promise.all(months.map((m) => api('GET', 'transactions', null, `?month=${m}`)))).flat()
    .filter((t) => t.kind === 'expense' && !t.own && t.currency === cur && (!id || (t.category_id ?? 'none') === id) && !doubtful.has(merchantKey(t.note)));
  const save = habit ? habit.sum - habit.limit : (tip.save ?? 0) * 100, a = analyse(rows, months, month, save);
  const c = catOf(id), whole = (n) => money(Math.round(n / 100) * 100, cur).replace(/[.,]00(?!\d)/, ''), goal = save && a.total > save ? a.total - save : 0;
  const top = Math.max(1, ...a.months.map((m) => m.sum)), widest = Math.max(1, ...a.shops.map((x) => x.sum));
  const why = { large: () => tr`Large for this category`, often: (t) => tr`One of ${t.visits} visits`, biggest: () => tr`One of the largest` };
  const line = (t) => `<button type="button" class="row line open" data-pay="${t.id}"><span class="grow"><span class="clip" style="display:block">${esc(t.note || tr`No name`)}</span>
    <span class="small soft">${esc(dayName(t.date))}${t.reason ? ` · ${why[t.reason](t)}` : ''}</span></span><b class="num">${money(t.amount, cur)}</b></button>`;
  const known = new Set(a.marked.map((t) => t.id)), others = a.all.filter((t) => !known.has(t.id));
  openSheet(tr`<div class="advice">${head(tip ? tip.title : `${c.emoji} ${c.name}`)}
    ${tip ? tr`<p>${esc(tip.why)}</p><p class="small soft">Payments in: ${esc(c ? `${c.emoji} ${c.name}` : id === 'none' ? tr`Uncategorised` : tr`all spending`)}</p>` : ''}
    <section><h3>Spending by month</h3><div class="months" style="--n:${months.length}">${a.months.map((m) => `<div class="${m.month === month ? 'on' : ''}"><b class="num small">${whole(m.sum)}</b><span class="cols"><i class="k-expense" style="height:${Math.max(0, m.sum / top * 100)}%"></i></span><span class="small">${esc(monthName(m.month, { month: 'short' }))}</span></div>`).join('')}</div>
      ${goal ? tr`<p class="small soft">Saving ${whole(save)} would bring ${esc(monthName(month, { month: 'long' }))} down to ${whole(goal)}.</p>` : ''}</section>
    ${a.shops.length ? tr`<section><h3>Where it went in ${esc(monthName(month, { month: 'long' }))}</h3><p class="small soft"><i class="dot k-expense"></i>Worth a look <i class="dot k-rest" style="margin-left:12px"></i>The rest</p>
      ${a.shops.map((x) => `<div class="shop"><span class="row"><span class="grow clip small">${x.shop ? esc(spell(x.shop)) : tr`Other places`} <span class="soft">×${x.n}</span></span><b class="num small">${whole(x.sum)}</b></span>
        <span class="split2" style="width:${Math.max(2, x.sum / widest * 100)}%">${x.marked > 0 ? `<i class="k-expense" style="flex:${x.marked}"></i>` : ''}${x.sum - x.marked > 0 ? `<i class="k-rest" style="flex:${x.sum - x.marked}"></i>` : ''}</span></div>`).join('')}</section>` : ''}
    ${a.marked.length ? tr`<section><h3>Worth a look: ${whole(a.sum)}</h3><p class="small soft">The app marked these because they are large or frequent. Only you know which you could skip. Tap one to change its category.</p><div>${a.marked.map(line).join('')}</div></section>` : ''}
    ${others.length ? tr`<details><summary>Other payments analysed: ${others.length}</summary><div>${others.map(line).join('')}</div></details>` : ''}
    ${a.all.length ? '' : tr`<p class="soft">No payments found for this advice any more.</p>`}
    ${habit ? tr`<div class="sheetfoot"><button type="button" class="btn wide" data-setlimit>Limit to ${whole(habit.limit)} a month, save ${whole(save)}</button></div>` : ''}</div>`);
  sheet.scrollTop = 0;
  sheet.querySelectorAll('[data-pay]').forEach((b) => { b.onclick = () => { txSheet(rows.find((t) => t.id === b.dataset.pay)); sheet.scrollTop = 0; }; });
  const set = $('[data-setlimit]', sheet);
  if (set) set.onclick = () => { set.disabled = true; attempt(async () => { try { await setLimit(habit); sheet.close(); } finally { set.disabled = false; } }); };
}
async function setLimit(h) {
  const c = catOf(h.category_id);
  try { await api('PUT', 'categories', { id: c.id, name: storedName(c.name), emoji: c.emoji, goal: h.limit }); toast(tr`Limit set for ${c.name}`); } finally { await refresh(); }
}
/** Keeps the requests left on screen right until the next refresh. */
const usedAi = () => { const { ai } = S.data; ai.day.left = Math.max(0, ai.day.left - 1); if (ai.left) ai.left--; };
const PLANS = () => tr`<div class="plans">
  <section class="card"><h3>Free</h3><p><b>€0</b></p><ul><li>Spending, income, savings and limits</li><li>Revolut import, as often as you like</li><li>Salary forecast and spending check</li><li>Upcoming bills and unusual payments</li><li>10 AI requests a month</li></ul></section>
  <section class="card plus"><h3>✨ Plus</h3><p><b>€3.99 a month</b> or €29 a year</p><ul><li>Everything in Free</li><li>30 AI requests a day, of any kind</li><li>Use them for chat, advice, analyses, sorting, symbols, bill predictions and bill scans</li></ul></section></div>`;
function buyButtons() {
  if (S.data?.pay.subscribed) return '';
  if (S.data?.pay.onSale && !S.data.user.owner) return tr`<p class="soft">The account owner can buy Plus for everyone in this account.</p>`;
  const { month, year } = S.data?.pay ?? {};
  if (!month && !year) return tr`<p class="soft">Plus can’t be bought yet: payments are coming later.</p>`;
  return tr`${month ? tr`<a class="btn" href="${esc(month)}">Buy Plus monthly</a>` : ''}${year ? tr`<a class="btn ${month ? 'quiet' : ''}" href="${esc(year)}">Buy Plus yearly</a>` : ''}
    <p class="small soft">You pay on Stripe’s page, which shows the final price. It renews by itself until you cancel. Plus switches on here within a minute or so.</p>`;
}
function plansSheet(reason) {
  const plus = S.data?.user.plan === 'plus';
  openSheet(tr`<div class="advice">${head(tr`Plans`)}${reason ? `<p><b>${esc(T(reason))}.</b></p>` : ''}
    ${plus ? tr`<p>You have Plus.</p>` : ''}${PLANS()}
    ${plus ? '' : `${buyButtons()}${tr`<p class="soft">Your free AI requests start again on the 1st of each month.</p>`}`}</div>`);
  sheet.scrollTop = 0;
}
const ANALYSES = {
  plan: ['📅', tr`Plan until payday`, tr`How much for what`],
  change: ['📈', tr`Why is it different?`, tr`This month against the last`],
  regular: ['🔁', tr`Regular payments`, tr`Forgotten subscriptions`],
  small: ['☕', tr`Small purchases`, tr`Where they add up`],
  budget: ['🎯', tr`Build a budget`, tr`Limits you can set in one tap`],
};
/** Runs one AI analysis. The answer is kept until the numbers change, so opening it again costs nothing. */
async function analysisSheet(kind) {
  const [emoji, name] = ANALYSES[kind], key = JSON.stringify([S.data.totals, S.data.categories, S.check.forecast, today()]);
  const title = `${emoji} ${name}`;
  if (S.analyses[kind]?.key === key) { showAnalysis(title, S.analyses[kind].result); return; }
  openSheet(tr`<div class="advice">${head(title)}<p class="soft" role="status">⏳ Looking at your numbers…</p></div>`);
  const waiting = sheet.firstChild;
  try {
    if (!S.data.ai.on) { await api('PUT', 'ai', { on: true }); S.data.ai.on = true; }
    const result = await api('POST', 'analysis', { kind, today: today(), lang: LANG }); usedAi();
    S.analyses[kind] = { key, result };
    if (sheet.open && sheet.firstChild === waiting) showAnalysis(title, result);
  } catch (e) {
    if (sheet.open && sheet.firstChild === waiting) $('[role=status]', sheet).textContent = T(e.message); else throw e;
  }
}
function showAnalysis(title, r) {
  const cur = S.data.user.currency, whole = (c) => money(Math.round(c / 100) * 100, cur).replace(/[.,]00(?!\d)/, '');
  const label = (id) => { const c = catOf(id); return c ? `${c.emoji} ${c.name}` : `❔ ${tr`Uncategorised`}`; };
  const [now, ref] = { plan: [tr`Plan`, tr`Usual spending`], change: r.months ? r.months.map((m) => esc(monthName(m, { month: 'long' }))).reverse() : [], budget: [tr`New limit`, tr`Now`] }[r.kind] ?? [];
  const widest = Math.max(1, ...r.bars.flatMap((b) => [b.now, b.ref ?? 0])), bar = (k, x) => `<i class="${k}" style="width:${Math.max(0, x / widest * 100)}%"></i>`;
  const planned = r.items.reduce((n, x) => n + (x.amount ?? 0) * 100, 0), usual = r.bars.reduce((n, b) => n + (b.ref ?? 0), 0);
  const fact = {
    plan: () => tr`${whole(r.available)} for ${r.left} days, until ${esc(dayName(r.until))}. Planned ${whole(planned)}, ${whole(Math.max(0, r.available - planned))} kept in reserve.`,
    change: () => (r.day ? tr`${whole(r.before)} then, ${whole(r.total)} now. Both months up to day ${r.day}.` : tr`${whole(r.before)} then, ${whole(r.total)} now.`),
    regular: () => tr`${whole(r.total)} a month, ${whole(r.total * 12)} a year.`,
    small: () => tr`${r.n} payments under ${whole(1000)} in 30 days: ${whole(r.total)}.`,
    budget: () => (r.income ? tr`Limits together ${whole(planned)}, now ${whole(usual)}. Income about ${whole(r.income)}.` : tr`Limits together ${whole(planned)}, now ${whole(usual)}.`),
  }[r.kind]();
  const budget = r.kind === 'budget';
  openSheet(tr`<form class="analysis">${head(title)}<p><b>${fact}</b></p><p>${esc(r.summary)}</p>
    <section>${now ? `<p class="small soft"><i class="dot k-expense"></i>${now} <i class="dot k-rest" style="margin-left:12px"></i>${ref}</p>` : ''}
      ${r.bars.map((b) => `<div class="shop"><span class="row"><span class="grow clip small">${esc(label(b.id))}${b.n && !now ? ` <span class="soft">×${b.n}</span>` : ''}</span><span class="num small"><b>${whole(b.now)}</b>${now ? ` <span class="soft">/ ${whole(b.ref)}</span>` : ''}</span></span>
        <span class="pair">${bar('k-expense', b.now)}${now ? bar('k-rest', b.ref) : ''}</span></div>`).join('')}</section>
    ${r.payments ? tr`<section><h3>Payments that repeat every month</h3><div>${r.payments.map((p) => `<div class="row line"><span class="grow"><span class="clip" style="display:block">${esc(spell(p.merchant))}</span><span class="small soft">${esc(label(p.category_id))} · ${esc(dayName(p.last))}</span></span><b class="num">${money(p.amount, cur)}</b></div>`).join('')}</div></section>` : ''}
    <section><h3>What the AI suggests</h3><div>${r.items.map((x, i) => budget
      ? `<label class="check line"><input type="checkbox" name="b${i}" checked><span class="grow"><b>${esc(label(x.category_id))}</b><br><span class="small soft">${esc(x.text)}</span></span><b class="num">${whole(x.amount * 100)}</b></label>`
      : `<button type="button" class="row line open" data-item="${i}"><span class="grow"><b>${esc(x.title || label(x.category_id))}</b><br><span class="small soft">${esc(x.text)}</span></span>${x.amount ? `<b class="num">${r.kind === 'small' ? '−' : ''}${whole(x.amount * 100)}</b>` : ''}<span class="soft" aria-hidden="true">›</span></button>`).join('')}</div></section>
    <p class="small soft">The app worked out the sums; the suggestions come from AI and can be wrong.</p>
    ${budget ? tr`<div class="sheetfoot"><p class="error" role="alert"></p><button class="btn wide" type="submit">🎯 Set the ticked limits</button></div>` : ''}</form>`);
  sheet.scrollTop = 0;
  const form = $('form', sheet);
  sheet.querySelectorAll('[data-item]').forEach((b) => { b.onclick = () => { const x = r.items[+b.dataset.item]; attempt(() => adviceSheet('item', { title: x.title || label(x.category_id), why: x.text, category_id: x.category_id, save: r.kind === 'small' ? x.amount : null })); }; });
  onSubmit(form, async (v) => {
    const chosen = r.items.filter((x, i) => v[`b${i}`] && catOf(x.category_id));
    if (!chosen.length) { sheet.close(); return; }
    try {
      for (const x of chosen) { const c = catOf(x.category_id); await api('PUT', 'categories', { id: c.id, name: storedName(c.name), emoji: c.emoji, goal: x.amount * 100 }); }
      sheet.close(); toast(tr`Limits set: ${chosen.length}`);
    } finally { await refresh(); }
  });
}
const looseCount = () => S.data.totals.reduce((n, t) => n + (t.kind === 'expense' && !t.category_id ? t.n : 0), 0);
function tips() {
  const { available, on, tips: list, date, left, of, day } = S.data.ai;
  if (!available) return '';
  const loose = looseCount();
  return tr`<section class="card"><h2>AI helper</h2>
    <button class="btn" data-tab="chat">💬 Ask: can I afford it?</button>
    ${list ? tr`<div>${list.map((t, i) => `<button class="row line open" data-advice="tip.${i}"><span class="grow"><b>${esc(t.title)}</b><br><span class="small soft">${esc(t.why)}</span></span>${t.save ? tr`<span class="num small">about ${money(t.save * 100, S.data.user.currency).replace(/[.,]00(?!\d)/, '')}/mo</span>` : ''}<span class="soft" aria-hidden="true">›</span></button>`).join('')}</div>
    <p class="small soft">AI estimates from ${esc(date === today() ? tr`today` : dayName(date))}. They can be wrong. Tap one to see the payments.</p>` : ''}
    ${loose ? tr`<button class="btn quiet" data-ai="sort">🪄 Sort ${loose} uncategorised</button>` : ''}
    <button class="btn quiet" data-ai="get">${list ? tr`🔄 Update my advice` : tr`✨ Get AI advice`}</button>
    <div><h3>Look closer</h3></div>
    <div class="tiles">${Object.entries(ANALYSES).map(([id, [emoji, name, hint]]) => `<button class="btn quiet" data-analysis="${id}"><span aria-hidden="true">${emoji}</span><b>${name}</b><span class="small soft">${hint}</span></button>`).join('')}</div>
    <p class="small soft">Sends totals per category, how many payments they hold and your salary forecast to an external AI service outside the EU. It never sends your name, notes, shops, a list of your payments, or the names of categories you created. <a href="/privacy.html${LANG === 'en' ? '' : `#${LANG}`}">Privacy</a></p>
    ${left === null ? tr`<p class="small">${day.left} of ${day.of} AI requests left today.</p>` : tr`<p class="small">${left} of ${of} AI requests left this month. ${S.data.user.plan === 'plus' ? '' : tr`<button class="link" data-plans>See Plus</button>`}</p>`}
    ${on || S.check.guesses.length ? tr`<button class="link small soft" data-ai="off">Turn off advice and delete it</button>` : ''}</section>`;
}
/* ---------- chat ---------- */
function chat() {
  const intro = tr`<section class="card"><p>Ask things like “Can I afford a €600 holiday?” or tell me “I spent 12 on lunch yesterday”.</p>
    <p class="small soft">Sends your question, monthly totals per category and your forecast (salary date and amount, expected spending) to an external AI service outside the EU. Please don’t type names or account numbers. The chat is not saved.</p>
    ${S.data.ai.on ? '' : tr`<button class="btn" id="chaton">✨ Turn on AI chat</button>`}</section>`;
  const open = S.check.fixes.length;
  return tr`<h1>Ask about your money</h1>${intro}
    ${open ? `<button class="btn quiet" data-tab="overview">${open === 1 ? tr`1 total needs checking first, or answers may be off` : tr`${open} totals need checking first, or answers may be off`}</button>` : ''}
    <div class="chat" role="log" aria-live="polite">${S.chat.map((m, i) => `<div class="msg ${m.role}">${esc(m.text)}</div>${(m.add ?? []).map((a, k) => {
      const c = catOf(a.category_id);
      return `<button class="btn quiet" data-chatadd="${i}.${k}" ${a.done ? 'disabled' : ''}>${a.done ? tr`Added` : tr`Add`} ${money(a.amount, S.data.user.currency)} · ${esc(c ? `${c.emoji} ${c.name}` : KIND[a.kind])}${a.note ? ` · ${esc(a.note)}` : ''} · ${esc(a.date === today() ? tr`today` : a.date)}</button>`;
    }).join('')}`).join('')}${S.waiting ? tr`<div class="msg assistant soft">Thinking…</div>` : ''}</div>
    ${S.data.ai.on ? tr`<form class="composer"><input name="message" maxlength="400" required autocomplete="off" aria-label="Message" placeholder="Can I afford…"><button class="btn" type="submit" ${S.waiting ? 'disabled' : ''}>Send</button></form>` : ''}`;
}
function wireChat() {
  const on = $('#chaton');
  if (on) on.onclick = () => attempt(async () => { await api('PUT', 'ai', { on: true }); await refresh(); });
  const form = $('.composer');
  if (!form) return;
  form.onsubmit = (e) => {
    e.preventDefault();
    const message = form.message.value.trim();
    if (!message || S.waiting) return;
    const history = S.chat.slice(-4).map(({ role, text }) => ({ role, text }));
    S.chat.push({ role: 'user', text: message });
    S.waiting = true; showChat();
    attempt(async () => {
      try { const r = await api('POST', 'chat', { message, history, today: today(), lang: LANG }); usedAi(); S.chat.push({ role: 'assistant', text: r.reply, add: r.add }); }
      catch (x) { S.chat.pop(); S.draft = message; throw x; }
      finally { S.waiting = false; if (S.data && S.tab === 'chat') showChat(); }
    });
  };
  if (S.draft) { form.message.value = S.draft; S.draft = ''; }
}
function showChat() { render(); scrollTo(0, document.body.scrollHeight); if (!S.waiting) $('.composer input')?.focus({ preventScroll: true }); }

/* ---------- bill scanner ---------- */
/** Redraws the photo smaller, which saves tokens and drops hidden data such as location. */
async function shrink(file) {
  let img;
  try { img = await createImageBitmap(file); } catch { throw new Error(tr`This photo could not be opened. Try a JPEG or PNG.`); }
  const k = Math.min(1, 1200 / Math.max(img.width, img.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.75);
}
function scanSheet() {
  openSheet(tr`<form>${head(tr`Scan a bill`)}<p>The photo is sent to an external AI service outside the EU, to read the total. It is not saved.</p>
    <p class="soft small">Fold or cover any names, card numbers or addresses first.</p>
    <img id="shot" alt="The photo that will be sent" hidden>
    <div><input type="file" id="photo" accept="image/*"><label class="btn quiet filebtn" for="photo">Take or choose a photo</label></div>
    <p class="error" role="alert"></p><button class="btn" type="submit" hidden>Send and read</button></form>`);
  const form = $('form', sheet), shot = $('#shot', sheet), go = $('[type=submit]', form);
  let data;
  $('#photo', sheet).onchange = async (e) => {
    if (!e.target.files[0]) return;
    $('.error', form).textContent = '';
    try { data = await shrink(e.target.files[0]); shot.src = data; shot.hidden = go.hidden = false; $('.filebtn', form).textContent = tr`Choose another photo`; }
    catch (x) { $('.error', form).textContent = T(x.message); }
  };
  onSubmit(form, async () => {
    go.textContent = tr`Reading…`;
    try { txSheet(null, { ...(await api('POST', 'scan', { image: data.split(',')[1], today: today() })), scanned: true }); }
    finally { go.textContent = tr`Send and read`; }
  });
}

/** Lets the user confirm which shop names go to the AI, then hands the checked result to `save(rows)`. */
function sortSheet(shops, fresh, save) {
  if (!shops.length) { toast(tr`The rest are transfers or your own entries. Those are not sent to AI, so sort them by hand.`); return; }
  openSheet(tr`<form>${head(tr`Sort with AI`)}
    <p>These shop names will be sent to an external AI service outside the EU. No amounts, dates or details about you.</p>
    <p class="soft small">Untick any that are a person’s name. The likely ones are already unticked. Transfers are never sent.</p>
    <div>${shops.map((s, i) => `<label class="check"><input type="checkbox" name="m${i}" ${s.person ? '' : 'checked'}><span class="clip">${esc(s.merchant)}</span></label>`).join('')}</div>
    <p class="error" role="alert"></p><div class="sheetfoot"><button class="btn wide" type="submit"></button></div></form>`);
  const form = $('form', sheet), btn = $('[type=submit]', form), chosen = () => shops.filter((_, i) => form[`m${i}`].checked).map((s) => s.merchant);
  const label = () => { btn.textContent = tr`🪄 Send ${chosen().length} names and sort`; };
  form.onchange = label; label();
  onSubmit(form, async () => {
    const merchants = chosen();
    btn.textContent = tr`Sorting…`;
    try { sortResult(await api('POST', 'sort', { merchants, fresh }), save); } finally { label(); }
  });
}
function sortResult(found, save) {
  found.sort((a, b) => !!b.category_id - !!a.category_id);
  const pick = (r) => tr`<option value="">Leave uncategorised</option>${cats('expense').map((c) => `<option value="${c.id}" ${c.id === r.category_id ? 'selected' : ''}>${esc(c.emoji)} ${esc(c.name)}</option>`).join('')}`;
  openSheet(tr`<form>${head(tr`Check the suggestions`)}<p class="soft small">Change anything that is wrong. Your choices are remembered for the next import.</p>
    <div>${found.map((r, i) => tr`<div class="group"><span class="clip">${esc(r.merchant)}</span><select name="c${i}" aria-label="Category for ${esc(r.merchant)}">${pick(r)}</select></div>`).join('')}</div>
    <p class="error" role="alert"></p><div class="sheetfoot"><button class="btn wide" type="submit">Save</button></div></form>`);
  sheet.scrollTop = 0;
  onSubmit($('form', sheet), async (f) => {
    const rows = found.map((r, i) => ({ merchant: r.merchant, category_id: f[`c${i}`] })).filter((r) => r.category_id);
    if (rows.length) await save(rows);
    sheet.close();
  });
}
const sortSaved = async () => sortSheet(await api('GET', 'sort'), false, async (rows) => {
  const { sorted } = await api('PUT', 'sort', { rows });
  await refresh(); toast(tr`${sorted} payments sorted`);
});
/** On the import screen nothing is saved yet: the result only fills in the category boxes. */
const canSort = (g) => g.pick === 'expense:' && g.items.every((it) => /card payment/.test(it.type)) && canSend(g.items[0].merchant);
function sortImport() {
  const names = [...new Set(S.review.groups.filter(canSort).map((g) => g.items[0].merchant))].slice(0, MAX_NAMES);
  sortSheet(names.map((merchant) => ({ merchant, person: looksLikePerson(merchant) })), true, async (rows) => {
    const found = new Map(rows.map((r) => [r.merchant, r.category_id]));
    for (const g of S.review.groups) if (canSort(g) && found.has(g.items[0].merchant)) g.pick = `expense:${found.get(g.items[0].merchant)}`;
    render(); toast(tr`Categories filled in. Check them, then save.`);
  });
}
function goals() {
  const list = S.data.categories.filter((c) => c.kind === 'saving');
  const home = S.cur === S.data.user.currency;
  return tr`<section class="card"><h2>Savings</h2><div>${list.map((c) => {
    const sum = total((t) => t.category_id === c.id), goal = home && c.goal;
    return `<button class="cat" data-save="${c.id}"><span class="emoji">${esc(c.emoji)}</span>
      <span class="top"><span class="clip">${esc(c.name)}</span><b class="num">${money(sum)}</b></span>
      <span>${goal ? `<span class="track" style="display:block"><i class="k-saving" style="width:${Math.min(100, Math.max(0, sum / goal * 100))}%"></i></span>` : ''}
      <span class="small soft">${goal ? (sum >= goal ? tr`Goal of ${money(goal)} reached` : tr`${money(goal - sum)} to go to ${money(goal)}`) : tr`Tap to put money aside`}</span></span></button>`;
  }).join('') || tr`<p class="soft">Create a goal and put money aside for it.</p>`}</div>
  <button class="btn quiet" data-newcat="saving">New savings goal</button></section>`;
}
function trend() {
  const months = Array.from({ length: 6 }, (_, i) => shift(today().slice(0, 7), i - 5));
  const max = Math.max(1, ...months.flatMap((m) => [monthKind(m, 'income'), monthKind(m, 'expense')]));
  const col = (k, n) => `<i class="k-${k}" style="height:${Math.max(0, n / max * 100)}%"></i>`;
  return tr`<section class="card"><div class="row"><h2 class="grow">Last 6 months</h2>
    <span class="small soft"><i class="dot k-income"></i>In</span><span class="small soft"><i class="dot k-expense"></i>Out</span></div>
    <div class="trend">${months.map((m) => {
      const a = monthKind(m, 'income'), b = monthKind(m, 'expense'), tip = tr`${monthName(m)}: in ${money(a)}, out ${money(b)}`;
      return `<button data-goto="${m}" aria-pressed="${m === S.month}" title="${esc(tip)}" aria-label="${esc(tip)}"><span class="cols">${col('income', a)}${col('expense', b)}</span>${esc(monthName(m, { month: 'short' }))}</button>`;
    }).join('')}</div></section>`;
}

/* ---------- reports: charts from the payments already on the device ---------- */
const theReport = () => report(S.all, { span: S.span, cur: S.cur, today: today(), to: S.repto ?? undefined });
const whole = (c) => money(Math.round(c / 100) * 100).replace(/[.,]00(?!\d)/, '');
const short = (m) => monthName(m, { month: 'short' });
/** One group of columns per month. `cols` gives [colour, amount] pairs; amounts below zero hang under the line. */
function columns(months, cols, tip, line = 0) {
  const all = months.map(cols), high = Math.max(line, 0, ...all.flat().map((c) => c[1])), low = Math.max(0, ...all.flat().map((c) => -c[1]));
  const { step } = axis(Math.max(high, low)), top = Math.max(high ? 1 : 0, Math.ceil(high / step)) * step, under = Math.ceil(low / step) * step, size = top + under || 1, y = (v) => (v + under) / size * 100;
  const marks = Array.from({ length: Math.round(size / step) + 1 }, (_, i) => i * step - under);
  return `<div class="chart"><div class="axis" aria-hidden="true">${marks.map((v) => `<span style="bottom:${y(v)}%">${whole(v)}</span>`).join('')}</div>
    <div class="plot">${marks.map((v) => `<hr class="${v ? '' : 'zero'}" style="bottom:${y(v)}%">`).join('')}
      <div class="slots">${months.map((m, i) => `<div class="slot" tabindex="0" role="img" data-tip="${esc(tip(m))}" aria-label="${esc(tip(m).replaceAll('\n', ', '))}">${all[i].map(([k, v]) => `<i class="${k}${v < 0 ? ' neg' : ''}" style="${v < 0 ? `top:${100 - y(0)}%` : `bottom:${y(0)}%`};height:${Math.abs(v) / size * 100}%"></i>`).join('')}</div>`).join('')}</div>
      ${line ? `<div class="mark" style="bottom:${y(line)}%"></div>` : ''}</div>
    <div class="names" aria-hidden="true">${months.map((m) => `<span>${esc(short(m.month))}</span>`).join('')}</div></div>`;
}
function paceChart(p) {
  const { top, lines } = axis(Math.max(...p.now, ...p.usual)), x = (d) => (d - 1) / (p.days - 1) * 100, y = (v) => 100 - Math.max(0, v) / top * 100;
  const path = (list) => list.map((v, i) => `${i ? 'L' : 'M'}${x(i + 1).toFixed(2)} ${y(v).toFixed(2)}`).join('');
  const last = p.now.at(-1), gap = last - p.usual[p.day - 1], near = Math.abs(gap) < Math.max(500, p.usual[p.day - 1] * 0.03), date = (d) => shortDate(`${p.month}-${String(d).padStart(2, '0')}`);
  const tip = (d) => [date(d), ...(d <= p.day ? [tr`This month ${whole(p.now[d - 1])}`] : []), tr`Usually ${whole(p.usual[d - 1])}`].join('\n');
  const said = near ? tr`By ${date(p.day)} you had spent ${whole(last)}, about the same as usual.` : gap > 0 ? tr`By ${date(p.day)} you had spent ${whole(last)}, ${whole(gap)} more than usual.` : tr`By ${date(p.day)} you had spent ${whole(last)}, ${whole(-gap)} less than usual.`;
  return tr`<section class="card"><div><h2>${esc(monthName(p.month))} day by day</h2><p class="small soft">${said}</p></div>
    <div class="legend small soft"><span><i class="key k-expense"></i>This month</span><span><i class="key k-rest"></i>Average month</span></div>
    <div class="chart"><div class="axis" aria-hidden="true">${lines.map((v) => `<span style="bottom:${v / top * 100}%">${whole(v)}</span>`).join('')}</div>
      <div class="plot">${lines.map((v) => `<hr class="${v ? '' : 'zero'}" style="bottom:${v / top * 100}%">`).join('')}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path class="usual" d="${path(p.usual)}"/><path class="now" d="${path(p.now)}"/></svg>
        <b class="end" style="left:${x(p.day)}%;top:${y(last)}%"></b>
        <div class="hits">${p.usual.map((_, i) => `<i data-tip="${esc(tip(i + 1))}"></i>`).join('')}</div></div>
      <div class="names ends" aria-hidden="true"><span>${esc(date(1))}</span><span>${esc(date(p.days))}</span></div></div></section>`;
}
function reports() {
  const top = tr`<div class="top"><h1>Reports</h1><div class="seg" role="group" aria-label="Period">${[1, 3, 6, 9, 12].map((n) => `<button data-span="${n}" aria-pressed="${n === S.span}" aria-label="${n === 1 ? tr`1 month` : tr`${n} months`}">${tr`${n} mo`}</button>`).join('')}</div>${currencyTabs()}</div>`;
  if (!S.all) return tr`${top}<p class="soft" role="status">Loading…</p>`;
  const r = theReport();
  if (!r) return tr`${top}<section class="card"><h2>Nothing here yet</h2><p class="soft">Charts appear here after you add payments or import a Revolut statement.</p></section>`;
  const one = S.span === 1, { months, avg } = r, to = S.repto ?? today().slice(0, 7), from = months[0]?.month ?? to;
  const period = from === to ? monthName(to) : `${monthName(from, from.slice(0, 4) === to.slice(0, 4) ? { month: 'long' } : undefined)} – ${monthName(to)}`;
  const nav = tr`<div class="month period"><button data-repmove="-1" aria-label="Earlier" ${to <= r.first ? 'disabled' : ''}>‹</button><h2 aria-live="polite">${esc(period)}</h2><button data-repmove="1" aria-label="Later months" ${to >= today().slice(0, 7) ? 'disabled' : ''}>›</button></div>`;
  const spent = months.reduce((n, m) => n + m.expense, 0), picked = one ? undefined : r.categories.find((c) => (c.id ?? 'none') === S.repcat);
  const label = (id) => { const c = catOf(id); return { emoji: esc(c?.emoji ?? '❔'), name: esc(c?.name ?? tr`Uncategorised`) }; };
  const tile = (k, l, n) => `<div><span class="soft small">${k ? `<i class="dot k-${k}"></i>` : ''}${l}</span><b class="num">${n}</b></div>`;
  const bar = (n, of) => `<span class="track" style="display:block"><i class="k-expense" style="width:${Math.max(0, n / of * 100)}%"></i></span>`;
  const tipOf = (m) => [monthName(m.month), tr`In ${money(m.income)}`, tr`Out ${money(m.expense)}`].join('\n');
  const by = months.map((m, i) => ({ month: m.month, n: picked ? picked.by[i] : m.expense })), usual = picked ? picked.avg : avg.expense, showAvg = r.full.length > 1 && usual > 0;
  const { total } = r, widest = Math.max(1, total.income, total.expense, total.saving);
  const sum = (k, l, n) => `<div class="sum"><span class="row"><span class="grow">${l}</span><b class="num big">${money(n)}</b></span><span class="track"><i class="k-${k}" style="width:${Math.max(0, n / widest * 100)}%"></i></span></div>`;
  const range = r.full.length > 1 ? tr`Averages use full months: ${esc(monthName(r.full[0]))} to ${esc(monthName(r.full.at(-1)))}.` : r.full.length ? tr`Averages use one full month: ${esc(monthName(r.full[0]))}.` : tr`No full month is recorded yet, so averages will change.`;
  const cards = {
    totals: tr`<section class="card totals"><div><h2>Total income and spending</h2><p class="small soft">${esc(period)}${to === today().slice(0, 7) ? `. ${tr`This month is not over yet.`}` : ''}</p></div>
      ${sum('income', tr`Income`, total.income)}${sum('expense', tr`Spending`, total.expense)}${total.saving ? sum('saving', tr`Put aside`, total.saving) : ''}
      <div class="row line"><b class="grow">${total.left < 0 ? tr`Spent more than came in` : tr`Left over`}</b><b class="num big">${money(Math.abs(total.left))}</b></div></section>`,
    tiles: one ? '' : tr`<section class="card"><div><h2>An average month</h2><p class="small soft">${range}</p></div>
      <div class="averages">${tile('income', tr`In`, whole(avg.income))}${tile('expense', tr`Out`, whole(avg.expense))}${tile('saving', tr`Put aside`, whole(avg.saving))}${avg.kept === null ? '' : tile('', tr`Income not spent`, `${Math.round(avg.kept * 100)}%`)}</div></section>`,
    inout: tr`<section class="card"><h2>Income and spending</h2><div class="legend small soft"><span><i class="dot k-income"></i>In</span><span><i class="dot k-expense"></i>Out</span></div>
      ${columns(months, (m) => [['k-income', Math.max(0, m.income)], ['k-expense', Math.max(0, m.expense)]], tipOf)}</section>`,
    kept: tr`<section class="card"><div><h2>What you kept</h2><p class="small soft">Income minus spending. Below the line, you spent more than came in.</p></div>
      ${columns(months, (m) => [[m.kept < 0 ? 'k-expense' : 'k-income', m.kept]], (m) => [monthName(m.month), m.kept < 0 ? tr`Overspent by ${money(-m.kept)}` : tr`Kept ${money(m.kept)}`].join('\n'))}</section>`,
    month: tr`<section class="card" id="bymonth"><div class="row"><h2 class="grow">Spending by month: ${picked ? label(picked.id).name : tr`everything`}</h2>${picked ? tr`<button class="link small" data-repcat="all">Show all</button>` : ''}</div>${showAvg ? `<div class="legend small soft"><span><i class="key dashed"></i>${tr`Average ${whole(usual)}`}</span></div>` : ''}
      ${columns(by, (m) => [['k-expense', Math.max(0, m.n)]], (m) => `${monthName(m.month)}\n${money(m.n)}`, showAvg ? usual : 0)}</section>`,
    cats: tr`<section class="card"><div><h2>Categories</h2>${one ? '' : tr`<p class="small soft">Choose one to see it by month.</p>`}</div><div>${r.categories.map((c) => tr`<button class="cat" data-repcat="${c.id ?? 'none'}" aria-pressed="${c === picked}" ${one ? 'disabled' : ''}><span class="emoji">${label(c.id).emoji}</span>
      <span class="top"><span class="clip">${label(c.id).name}</span><b class="num">${money(c.sum)}</b></span><span>${bar(c.sum, r.categories[0].sum)}<span class="small soft">${c.avg >= 100 && !one ? tr`${Math.round(c.sum / spent * 100)}% of spending, ${whole(c.avg)} a month` : tr`${Math.round(c.sum / spent * 100)}% of spending`}</span></span></button>`).join('') || tr`<p class="soft">No spending in this period.</p>`}</div></section>`,
    changes: r.changes?.rows.length ? tr`<section class="card"><div><h2>What changed in ${esc(monthName(r.changes.month))}</h2><p class="small soft">Compared with the average of the full months before it.</p></div>
      <div>${r.changes.rows.map((c) => tr`<div class="row line"><span class="emoji">${label(c.id).emoji}</span><span class="grow"><span class="clip" style="display:block">${label(c.id).name}</span><span class="small soft">${whole(c.now)}, usually ${whole(c.usual)}</span></span><b class="num">${c.diff > 0 ? '▲ +' : '▼ −'}${whole(Math.abs(c.diff))}</b></div>`).join('')}</div></section>` : '',
    shops: r.shops.length ? tr`<section class="card"><div><h2>Where you spend the most</h2><p class="small soft">Choose a shop to see its payments.</p></div><div>${r.shops.map((s, i) => `<button class="cat plain" data-shop="${i}"><span class="top"><span class="clip">${esc(s.name)}</span><b class="num">${money(s.sum)}</b></span><span>${bar(s.sum, r.shops[0].sum)}<span class="small soft">${s.n === 1 ? tr`1 payment` : tr`${s.n} payments`}</span></span></button>`).join('')}</div></section>` : '',
    largest: r.largest.length ? tr`<section class="card"><h2>Largest payments by shop</h2><div>${r.largest.map((t) => `<button class="tx row" data-tx="${t.id}"><span class="emoji">${label(t.category_id).emoji}</span><span class="grow"><span class="clip" style="display:block">${esc(t.note || label(t.category_id).name)}</span><span class="small soft">${esc(shortDate(t.date))}</span></span><b class="num">${money(t.amount)}</b></button>`).join('')}</div></section>` : '',
    table: tr`<section class="card"><h2>All figures</h2><div class="scroll"><table><thead><tr><th>Month</th><th>In</th><th>Out</th><th>Put aside</th><th>Left over</th></tr></thead><tbody>${months.map((m) => `<tr><td>${esc(monthName(m.month))}</td>${[m.income, m.expense, m.saving, m.kept - m.saving].map((n) => `<td class="num">${money(n)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <button class="btn quiet" data-repcsv>Download as CSV</button></section>`,
  };
  if (one) cards.inout = cards.month = cards.kept = ''; // one column says no more than the totals above
  const day = r.pace ? paceChart(r.pace) : '', tip = '<div id="tip" hidden></div>';
  if (!desk.matches) return `${top}${nav}${cards.totals}${transfersButton()}${cards.inout}${cards.tiles}${day}${cards.month}${cards.cats}${cards.changes}${cards.kept}${cards.shops}${cards.largest}${cards.table}${tip}`;
  return `${top}${nav}${cards.totals}${transfersButton()}${cards.tiles}<div class="split even"><div>${cards.inout}${cards.month}${cards.cats}${cards.table}</div><div>${day}${cards.kept}${cards.changes}${cards.shops}${cards.largest}</div></div>${tip}`;
}
function wireReports() {
  if (!S.all) attempt(async () => { const all = await api('GET', 'transactions', null, '?month=all'); if (S.tab === 'reports') { S.all = all; render(); } });
  const tip = $('#tip'), hide = () => { if (tip) tip.hidden = true; };
  const show = (e) => {
    const el = e.target.closest('[data-tip]');
    if (!el || !tip) return hide();
    tip.textContent = el.dataset.tip; tip.hidden = false;
    const r = el.getBoundingClientRect(), box = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(Math.max(8, r.left + r.width / 2 - box.width / 2), document.documentElement.clientWidth - box.width - 8)}px`;
    tip.style.top = `${Math.max(8, r.top - box.height - 6)}px`;
  };
  for (const el of app.querySelectorAll('.chart')) { el.onpointerover = show; el.onpointerleave = hide; el.addEventListener('focusin', show); el.addEventListener('focusout', hide); }
}

const byDay = (list) => {
  const days = new Map();
  for (const t of list) days.set(t.date, [...(days.get(t.date) ?? []), t]);
  return [...days].map(([d, txs]) => `<h2 class="day">${esc(dayName(d))}</h2><section class="card list">${txs.map(txRow).join('')}</section>`).join('');
};
/* Finding payments in every month at once. The list is fetched when it opens and searched on the device. */
const FOUND = 100;
async function openFind() {
  Object.assign(S, { find: { text: '', kind: '', from: '', to: '', show: FOUND }, all: null, filter: null });
  const mine = S.find;
  render(); scrollTo(0, 0); $('#findtext').focus();
  try {
    const all = await api('GET', 'transactions', null, '?month=all');
    if (S.find === mine) { S.all = all; showFound(); }
  } catch (e) { if (S.find === mine) { S.find = null; render(); } throw e; }
}
function findScreen() {
  const f = S.find;
  return tr`<div class="row"><h1 class="grow">Find payments</h1><button class="link" id="findclose">Close</button></div>
    <section class="card"><input type="search" id="findtext" maxlength="100" autocomplete="off" enterkeyhint="search" placeholder="Shop, note, category or amount" aria-label="Shop, note, category or amount" value="${esc(f.text)}">
      <div class="seg kinds" role="group" aria-label="Type">${[['', tr`All`], ...Object.entries(KIND)].map(([k, l]) => `<button data-findkind="${k}" aria-pressed="${k === f.kind}">${l}</button>`).join('')}</div>
      <div class="two"><label class="field">From<input type="date" id="findfrom" value="${f.from}"></label><label class="field">To<input type="date" id="findto" value="${f.to}"></label></div></section>
    <div id="found">${found()}</div>`;
}
function found() {
  if (!S.all) return tr`<p class="soft" role="status">Loading…</p>`;
  const f = S.find, list = findPayments(S.all, f, (t) => catOf(t.category_id)?.name), totals = Object.entries(foundTotals(list));
  const line = ([cur, sums]) => Object.keys(KIND).filter((k) => k in sums).map((k) => `<span><i class="dot k-${k}"></i>${KIND[k]} <b class="num">${money(sums[k], cur)}</b></span>`).join('');
  return tr`<section class="card"><div class="row"><b class="grow" role="status">${list.length === 1 ? tr`1 payment` : tr`${list.length} payments`}</b>${f.text || f.kind || f.from || f.to ? tr`<button class="link" id="findclear">Clear</button>` : ''}</div>
      ${totals.map((t) => `<div class="foundsums">${line(t)}</div>`).join('')}</section>
    ${list.length ? byDay(list.slice(0, f.show)) : tr`<section class="card"><p class="soft">No payments match. Try fewer words or other dates.</p></section>`}
    ${list.length > f.show ? tr`<button class="btn quiet" id="findmore">Show more</button>` : ''}`;
}
function showFound() {
  $('#found').innerHTML = found();
  const more = $('#findmore'), clear = $('#findclear');
  if (more) more.onclick = () => { S.find.show += FOUND; showFound(); };
  if (clear) clear.onclick = () => { S.find = { text: '', kind: '', from: '', to: '', show: FOUND }; render(); $('#findtext').focus(); };
}
function wireFind() {
  const change = (key, value) => { S.find[key] = value; S.find.show = FOUND; showFound(); };
  $('#findtext').oninput = (e) => change('text', e.target.value);
  $('#findtext').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); }; // puts the phone keyboard away
  $('#findfrom').onchange = (e) => change('from', e.target.value);
  $('#findto').onchange = (e) => change('to', e.target.value);
  const kinds = app.querySelectorAll('[data-findkind]');
  kinds.forEach((b) => { b.onclick = () => { kinds.forEach((x) => x.setAttribute('aria-pressed', x === b)); change('kind', b.dataset.findkind); }; });
  $('#findclose').onclick = () => { S.find = null; S.all = null; render(); scrollTo(0, 0); };
  showFound();
}

function activity() {
  if (S.find) return findScreen();
  const f = S.filter;
  const list = S.tx.filter((t) => t.currency === S.cur && (!f || !t.own && (t.category_id ?? 'none') === f && (f !== 'none' || t.kind === 'expense')));
  const loose = S.tx.filter((t) => t.kind === 'expense' && !t.category_id && !t.own && t.currency === S.cur).length;
  const find = tr`<button class="btn quiet" data-find>🔍 Find payments</button>`, bring = on.demo ? '' : tr`<button class="btn quiet" data-tab="importer">Import Revolut statement</button>`;
  const only = f ? tr`<div class="card row" style="display:flex"><span class="grow clip">${esc(f === 'none' ? '❔ Uncategorised' : `${catOf(f)?.emoji} ${catOf(f)?.name}`)} · <b class="num">${money(list.reduce((n, t) => n + t.amount, 0))}</b></span><button class="link" data-clear>Show all</button></div>` : '';
  const sort = `${!f && loose ? tr`<button class="btn quiet" data-filter="none">Show ${loose} uncategorised</button>` : ''}${S.data.ai.available && loose ? tr`<button class="btn quiet" data-ai="sort">🪄 Sort with AI</button>` : ''}`;
  const days = byDay(list) || tr`<section class="card"><p class="soft">Nothing recorded this month.</p></section>`;
  if (!desk.matches) return `${monthHeader()}${find}${currencyTabs()}${only}${sort}${transfersButton()}${days}${bring}`;
  return `<div class="top">${monthHeader()}${currencyTabs()}<span class="grow"></span>${sort}${transfersButton()}${find}</div><div class="split"><div>${only}${days}</div><div>${whereItWent(monthKind(S.month, 'expense'))}</div></div>`;
}
function txRow(t) {
  const c = catOf(t.category_id), name = c?.name ?? (t.kind === 'income' ? tr`Income` : t.kind === 'saving' ? tr`Savings` : tr`Uncategorised`);
  const shown = t.kind === 'income' ? t.amount : -t.amount;
  if (t.own) {
    return tr`<button class="tx row soft" data-tx="${t.id}"><span class="emoji">🔁</span><span class="grow"><span class="clip" style="display:block">${esc(t.note)}</span>
      <span class="small clip" style="display:block">Own money, not counted</span></span><span class="num">${shown > 0 ? '+' : ''}${money(shown, t.currency)}</span></button>`;
  }
  return `<button class="tx row" data-tx="${t.id}"><span class="emoji">${esc(c?.emoji ?? { income: '➕', saving: '💰' }[t.kind] ?? '❔')}</span>
    <span class="grow"><span class="clip" style="display:block">${esc(t.note || name)}</span>${t.note ? `<span class="small soft clip" style="display:block">${esc(name)}</span>` : ''}</span>
    <b class="num"><i class="dot k-${t.kind}"></i>${shown > 0 ? '+' : ''}${money(shown, t.currency)}</b></button>`;
}

function categories() {
  const block = (kind, title, hint) => tr`<section class="card"><div><h2>${title}</h2><p class="small soft">${hint}</p></div><div>${cats(kind).map((c) =>
    `<div class="row line catline"><button class="icon" data-icon="${c.id}" aria-label="${tr`Change the symbol of ${esc(c.name)}`}">${esc(c.emoji)}</button><button class="row grow" data-cat="${c.id}"><span class="grow clip">${esc(c.name)}</span>
     <span class="soft small num">${c.goal ? (kind === 'saving' ? tr`goal ${money(c.goal, S.data.user.currency)}` : tr`limit ${money(c.goal, S.data.user.currency)}`) : tr`Edit`}</span></button></div>`).join('')}</div>
     <button class="btn quiet" data-newcat="${kind}">New</button></section>`;
  return tr`<h1>Categories</h1>${S.data.ai.available ? tr`<button class="btn quiet aisymbols" data-aisymbols>🎨 Choose symbols with AI</button>` : ''}${block('expense', tr`Where money goes`, tr`Tap a symbol to change it, or a name to rename it or set a monthly limit.`)}
    ${block('income', tr`Where money comes from`, tr`Salary, refunds, gifts and so on.`)}${block('saving', tr`Savings goals`, tr`Set a target to see how far you have to go.`)}`;
}

function more() {
  if (on.demo) return demoMore();
  const u = S.data.user;
  return tr`<h1>More</h1>
    ${u.admin && !u.acting ? tr`<section class="card"><h2>🛠 Admin</h2><p class="soft">All tenants, their plans, people, AI use and payments, on a page of its own. Only admins can open it.</p><a class="btn" href="/admin">Open admin page</a></section>` : ''}
    <section class="card"><h2>Revolut</h2><p class="soft">Bring in your statement. Payments you already imported are skipped, so you can do this as often as you like. Have a joint account? Import both statements, and transfers between them cancel out.</p>
      <button class="btn" data-tab="importer">Import statement</button>
      ${S.data.imports.length ? `<div>${S.data.imports.map((b) => tr`<div class="row line"><span class="grow small">${b.n} payments<br><span class="soft">${b.first} to ${b.last}</span></span><button class="link small" data-undo="${b.id}">Remove</button></div>`).join('')}</div>` : ''}</section>
    <section class="card"><h2>On your phone</h2><p class="soft">iPhone: open this page in Safari, tap Share, then Add to Home Screen. Android: open the Chrome menu, then Add to Home screen.</p></section>
    <section class="card"><h2>Your data</h2><label class="field">Main currency<select id="currency">${[...new Set([u.currency, ...CURRENCIES])].map((c) => `<option ${c === u.currency ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <button class="btn quiet" id="export">Download everything as CSV</button></section>
    ${several() ? tr`<section class="card list"><h2>Your accounts</h2>${tenantButtons()}</section>` : ''}
    <section class="card list"><h2>People in this account</h2><p class="soft small">Everyone here sees and edits the same money, and shares one plan.</p>
      ${S.data.people.map((p) => (u.owner && !p.me ? `<button class="tx row" data-person="${p.id}"><span class="grow clip">${esc(p.username)}</span><span class="soft" aria-hidden="true">›</span></button>` : `<div class="row line"><span class="grow clip">${esc(p.username)} ${p.me ? tr`(you)` : ''}</span><span class="soft small">${p.owner ? tr`Owner` : p.admin ? tr`Administrator` : ''}</span></div>`)).join('')}
      ${u.owner ? tr`<button class="btn quiet" id="addperson">Add person</button>` : tr`<p class="soft small">Only the owner can add or remove people.</p>`}
      ${S.data.visits.length ? tr`<p class="soft small">The administrator opened this account on: ${S.data.visits.map((d) => esc(shortDate(d))).join('; ')}.</p>` : ''}</section>
    <section class="card"><h2>Your plan</h2><p>${u.plan === 'plus' ? tr`✨ Plus${u.given ? (u.until ? tr` until ${esc(shortDate(u.until))}` : '') : u.paid ? tr`, paid until ${esc(shortDate(u.paid))}` : ''}` : tr`Free, with ${S.data.ai.left ?? 0} of ${S.data.ai.of ?? 0} AI requests left this month`}</p>${S.data.ai.available && S.data.ai.left === null ? tr`<p>${S.data.ai.day.left} of ${S.data.ai.day.of} AI requests left today.</p>` : ''}<button class="btn quiet" data-plans>Compare plans</button>${S.data.pay.subscribed && u.owner ? (S.data.pay.portal ? tr`<a class="btn quiet" href="${esc(S.data.pay.portal)}">Manage or cancel subscription</a><p class="small soft">Opens Stripe. Use the email address you paid with.</p>` : tr`<p class="small soft">To cancel, use the link in your Stripe receipt or ask the administrator.</p>`) : ''}</section>
    <section class="card"><h2>💡 Feature requests</h2><p class="soft">Missing something? Send your idea and see what is planned.</p><button class="btn quiet" data-ideas>Open feature requests</button></section>
    <section class="card"><h2>Account</h2><p class="soft">Signed in as ${esc(u.username)}</p>
      ${u.acting ? '' : tr`<button class="btn quiet" id="pw">Change password</button>`}
      <a class="link small" href="/privacy.html${LANG === 'en' ? '' : `#${LANG}`}">Privacy</a>
      ${u.acting ? '' : `<button class="btn danger" id="del">${u.owner ? tr`Delete account` : removal()}</button>`}</section>`;
}

/* ---------- feature requests ---------- */
const IDEA = { new: tr`Waiting for review`, approved: tr`Planned`, done: tr`Done`, declined: tr`Not planned` };
async function openIdeas() { S.ideas = await api('GET', 'ideas'); S.tab = 'ideas'; render(); scrollTo(0, 0); }
function ideas() {
  const row = (x) => `<div class="group"><div class="row"><span class="grow wrap"><b>${esc(x.title)}</b><span class="small soft" style="display:block">${IDEA[x.status]} · ${esc(shortDate(x.date))}</span></span>${x.mine && x.status === 'new' && !S.data.user.acting ? tr`<button class="link small" data-dropidea="${x.id}">Remove</button>` : ''}</div>${x.detail ? `<p class="small wrap">${esc(x.detail)}</p>` : ''}</div>`;
  const block = (title, list) => (list.length ? `<section class="card"><h2>${title}</h2><div>${list.map(row).join('')}</div></section>` : '');
  const mine = S.ideas.filter((x) => x.mine), others = S.ideas.filter((x) => !x.mine);
  return tr`<h1>Feature requests</h1>
    ${S.data.user.acting ? '' : tr`<section class="card"><h2>Send an idea</h2><form id="idea"><label class="field">What should the app do?<input name="title" required maxlength="100" autocomplete="off"></label>
      <label class="field">Why would it help? (optional)<textarea name="detail" rows="3" maxlength="1000"></textarea></label>
      <p class="small soft">We read every idea. If it is approved, everyone can see its title, so please leave out personal details.</p>
      <p class="error" role="alert"></p><button class="btn" type="submit">Send idea</button></form></section>`}
    ${block(tr`Your ideas`, mine)}${block(tr`Planned`, others.filter((x) => x.status === 'approved'))}${block(tr`Done`, others.filter((x) => x.status === 'done'))}`;
}

/* ---------- Revolut import ---------- */
function importer() {
  if (!S.review) {
    return tr`<h1>Import from Revolut</h1><section class="card">
      <ol style="margin:0;padding-left:20px"><li>In Revolut, open your account and tap Statement.</li><li>Choose Excel and the dates you want.</li><li>Save the file, then pick it here.</li></ol>
      <div><input type="file" id="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"><label class="btn filebtn" for="file">Choose file</label></div>
      <p class="error" id="fileerr" role="alert"></p>
      <p class="small soft">You check everything before it is saved. The file itself is read on your device and is not uploaded. Its payments are compared with yours, and duplicates are left out.</p></section>`;
  }
  const { groups, skipped, dups, known } = S.review;
  const n = groups.reduce((x, g) => x + (g.pick === 'skip' ? 0 : g.items.length), 0);
  const kept = dups.filter((d) => d.keep).length, merge = dups.some((d) => !d.keep && d.why === 'typed');
  const notes = [known && tr`${known} already saved`, skipped.repeated && tr`${skipped.repeated} listed twice in the file`, skipped.unfinished && tr`${skipped.unfinished} unfinished or reversed`, skipped.savings && tr`${skipped.savings} savings-side copies`].filter(Boolean);
  return tr`<h1>Check before saving</h1><p class="soft">Payments to the same place are grouped. Fix any category now and it is remembered next time.${notes.length ? tr` Left out: ${notes.join(', ')}.` : ''}</p>
    ${S.data.ai.available && groups.some(canSort) ? tr`<button class="btn quiet" data-ai="sortimport">🪄 Sort ${groups.filter(canSort).length} new shops with AI</button>` : ''}
    ${dups.length ? tr`<section class="card list"><h2>Duplicates, left out</h2><p class="soft small">You already have these. Tick one only if it really is a second payment.</p>${dups.map((d, i) => tr`<label class="check line"><input type="checkbox" data-dup="${i}" ${d.keep ? 'checked' : ''}><span class="grow"><span class="clip" style="display:block">${esc(d.it.description)}</span><span class="small soft">${esc(shortDate(d.it.date))} · ${d.why === 'typed' ? (d.note ? tr`same as your entry “${esc(d.note)}”` : tr`same as an entry you typed`) : tr`saved from another statement`}</span></span><b class="num">${d.it.value > 0 ? '+' : ''}${money(d.it.value, d.it.currency)}</b></label>`).join('')}</section>` : ''}
    ${groups.length ? '' : tr`<p class="soft">There is nothing new in this file.</p>`}
    <section class="card list" ${groups.length ? '' : 'hidden'}>${groups.map((g, i) => tr`<div class="group ${g.pick === 'skip' ? 'skip' : ''}"><div class="row"><span class="grow"><span class="clip" style="display:block">${esc(g.name)}</span>
      <span class="small soft">${g.items.length === 1 ? g.items[0].date : tr`${g.items.length} payments`}</span></span><b class="num">${g.sum > 0 ? '+' : ''}${money(g.sum, g.currency)}</b></div>
      <select data-group="${i}" aria-label="Category for ${esc(g.name)}">${options(g)}</select></div>`).join('')}</section>
    <div class="sticky two"><button class="btn quiet" id="cancel">Cancel</button><button class="btn" id="save" ${n + kept || merge ? '' : 'disabled'}>${n + kept ? tr`Save ${n + kept}` : tr`Done`}</button></div>`;
}
function options(g, skip = true) {
  const opt = (value, label) => `<option value="${value}" ${g.pick === value ? 'selected' : ''}>${esc(label)}</option>`;
  const block = (kind, label, none) => `<optgroup label="${label}">${opt(`${kind}:`, none)}${cats(kind).map((c) => opt(`${kind}:${c.id}`, `${c.emoji} ${c.name}`)).join('')}</optgroup>`;
  const spend = block('expense', g.sum > 0 ? tr`Refund of spending` : tr`Spending`, tr`Uncategorised spending`);
  const inc = block('income', tr`Income`, tr`Other income, no category`);
  return `${skip ? opt('skip', tr`Don’t import`) : ''}${opt('own:', tr`My own money, don’t count`)}${g.sum > 0 ? inc + spend : spend}${block('saving', g.sum > 0 ? tr`Taken from savings` : tr`Put into savings`, tr`Savings, no goal`)}`;
}
async function readFile(file) {
  if (/\.pdf$/i.test(file.name)) throw new Error(tr`PDF statements can’t be read. In Revolut, choose Excel instead.`);
  const buffer = await file.arrayBuffer();
  const zip = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  const rows = zip[0] === 0x50 && zip[1] === 0x4b ? await parseXlsx(buffer) : parseCsv(new TextDecoder().decode(buffer));
  const { items, skipped } = readStatement(rows);
  if (!items.length) throw new Error(tr`No completed payments in this file.`);
  const found = new Map();
  for (let i = 0; i < items.length; i += 2000) {
    const part = items.slice(i, i + 2000), sent = new Set(part.map((it) => it.key));
    const out = await api('POST', 'import-check', { items: part.map(({ key, value, currency, date }) => ({ key, value, currency, date })), others: items.filter((it) => !sent.has(it.key)).map((it) => it.key) });
    for (const d of out) found.set(d.key, d);
  }
  const known = [...found.values()].filter((d) => d.why === 'saved').length, dups = [];
  if (known === items.length) throw new Error(tr`Everything in this file was already saved`);
  const rules = new Map(S.data.rules.map((r) => [r.merchant, r]));
  const groups = new Map(), english = S.data.categories.map((c) => ({ ...c, name: storedName(c.name) }));
  for (const it of items) {
    const twin = found.get(it.key), s = twin?.why === 'saved' ? null : suggest(it, rules, english);
    if (!s) continue;
    const pick = s.skip ? 'skip' : `${s.kind}:${s.category_id ?? ''}`;
    if (twin) { if (!s.skip) dups.push({ it, pick, why: twin.why, note: twin.note, keep: false }); continue; }
    const key = [it.merchant, it.value > 0, it.currency, pick].join('|');
    if (!groups.has(key)) groups.set(key, { name: it.description, currency: it.currency, pick, items: [], sum: 0 });
    const g = groups.get(key); g.items.push(it); g.sum += it.value;
  }
  const loose = (g) => /^(expense|income):$/.test(g.pick);
  S.review = { skipped, known, dups, keys: items.map((it) => it.key), batch: crypto.randomUUID(), groups: [...groups.values()].sort((a, b) => loose(b) - loose(a) || Math.abs(b.sum) - Math.abs(a.sum)) };
}
async function saveImport() {
  const { groups, batch, dups, keys, known } = S.review;
  // Duplicates go along unless ticked: the server leaves them out and links the ones typed by hand to the bank's record.
  const rows = [...groups.filter((g) => g.pick !== 'skip'), ...dups.map((d) => ({ pick: d.pick, items: [d.it], again: d.keep }))].flatMap((g) => {
    const [kind, id] = g.pick.split(':');
    const own = kind === 'own', as = (it) => (own ? (it.value < 0 ? 'expense' : 'income') : kind);
    return g.items.map((it) => ({ own, kind: as(it), category_id: id || null, amount: storedAmount(as(it), it.value), currency: it.currency, date: it.date, note: it.description, merchant: it.merchant, key: it.key, again: !!g.again }));
  });
  let added = 0, skipped = known, paired = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const part = rows.slice(i, i + 1000), sent = new Set(part.map((r) => r.key));
    const r = await api('POST', 'import', { batch, rows: part, others: keys.filter((k) => !sent.has(k)) });
    added += r.added; skipped += r.skipped; paired += r.paired;
  }
  S.review = null; S.tab = 'overview'; S.filter = null; S.find = null;
  S.month = rows.reduce((m, r) => (r.date > m ? r.date : m), '').slice(0, 7) || S.month;
  await refresh();
  scrollTo(0, 0);
  toast(added ? tr`${added} saved${skipped ? tr`, duplicates left out: ${skipped}` : ''}${paired ? tr`, ${paired} between your accounts cancelled out` : ''}` : tr`Everything in this file was already saved`,
    added && tr`Undo`, async () => { await api('DELETE', 'import', { id: batch }); await refresh(); });
}

/* ---------- sheets ---------- */
/** Saves a payment typed by hand, unless the same one is there already and the user doesn't insist. */
async function addNew(body) {
  const r = await api('POST', 'transactions', body);
  if (!r.twin) return r;
  const name = r.twin.note || catOf(r.twin.category_id)?.name || tr`no note`;
  if (!confirm(tr`You already have this payment: ${name}, ${money(body.amount, body.currency)}, ${shortDate(r.twin.date)}. Save it a second time?`)) throw new Error(tr`Not saved, because you already have it.`);
  return api('POST', 'transactions', { ...body, again: true });
}
const EMOJI = [['🐶', /pet|dog|cat|vet/], ['👶', /kid|child|baby|school/], ['🎁', /gift|present|birthday/], ['☕', /coffee|cafe/], ['🍺', /beer|bar|drink|alcohol/], ['🚗', /car|auto/], ['⛽', /fuel|petrol|gas/], ['🏠', /home|house|rent|mortgage/], ['💡', /electric|bill|util/], ['📱', /phone|mobile/], ['🌐', /internet|web|hosting/], ['✈️', /travel|trip|holiday|vacation|flight/], ['💇', /hair|beauty|barber/], ['👕', /cloth|shoes|fashion/], ['🏋️', /gym|sport|fitness/], ['📚', /book|course|study|education/], ['💊', /health|doctor|pharm|medic/], ['🛠️', /repair|tool|renov/], ['🎮', /game/], ['🎵', /music/], ['🛡️', /insur/], ['🏦', /bank|loan|tax|debt/], ['🍔', /food|lunch|dinner|restaurant/], ['🛒', /grocer|market/], ['💍', /wedding/], ['💼', /salary|work|job|business/], ['🚬', /smok|cigar|vape/], ['❤️', /charity|donat/],
  ['🐶', /соба|кош|питом|ветерин/], ['👶', /дет|ребен|ребён|школ|садик/], ['🎁', /подар/], ['☕', /кофе/], ['🚗', /машин|авто/], ['⛽', /бензин|топлив/], ['🏠', /дом|квартир|аренд|ипотек/], ['💡', /свет|электр|коммун/], ['📱', /телефон|связь/], ['🌐', /интернет/], ['✈️', /отпуск|путеш|поездк/], ['💇', /красот|парикмах/], ['👕', /одежд|обув/], ['🏋️', /спорт|фитнес/], ['📚', /книг|курс|учеб|учёб|образов/], ['💊', /здоров|врач|лекар|аптек/], ['🛠️', /ремонт/], ['🎮', /игр/], ['🏦', /кредит|налог|долг/], ['🍔', /еда|обед|ужин|ресторан/], ['🛒', /продукт/], ['💼', /зарплат|работ/]];
const guessEmoji = (name, kind) => EMOJI.find(([, re]) => re.test(name.toLowerCase()))?.[0] ?? { expense: '🏷️', income: '➕', saving: '💰' }[kind];
// What the picker offers, roughly by theme. Any other one can be typed.
const SYMBOLS = [...new Intl.Segmenter().segment('🛒🍎🥖🥩🍽️🍕🍔🍣☕🍷🍺🍰🚌🚆🚕🚗⛽🅿️🚲🔧✈️🏨🏖️🧳🏠🔑🛋️💡💧🔥🌐📱📺🎬🎵🎮📚🎓👶🧸🐶🐱🌱🪴💊🩺🦷💪⚽🏊💇💄👕👟🛍️🎁🎉❤️⛪🧾📄⚖️🛡️🏦💳💶💼💻🧑‍💻📈🏆💰🐷☔⭐🏷️➕')].map((x) => x.segment);
const symbolGrid = (now) => `<div class="symbols" role="group" aria-label="${tr`Symbols`}">${SYMBOLS.map((x) => `<button type="button" data-symbol="${x}" aria-pressed="${x === now}">${x}</button>`).join('')}</div>`;
/** A button that opens the symbols and puts the chosen one into `input`. */
const symbolButton = () => tr`<details class="choose"><summary class="btn quiet">Choose a symbol</summary>${symbolGrid('')}</details>`;
function wireSymbols(box, input) {
  const menu = $('.choose', box), all = menu.querySelectorAll('[data-symbol]'), mark = () => all.forEach((b) => b.setAttribute('aria-pressed', b.dataset.symbol === input.value));
  menu.ontoggle = mark;
  all.forEach((b) => { b.onclick = () => { input.value = b.dataset.symbol; input.dispatchEvent(new Event('input')); menu.open = false; $('summary', menu).focus(); }; });
}
/** Opened from the symbol in the list: one tap changes it. */
function symbolSheet(c) {
  openSheet(tr`<form>${head(tr`Symbol for ${esc(c.name)}`)}${symbolGrid(c.emoji)}
    <label class="field">Or type your own<input name="emoji" maxlength="16" required autocomplete="off" value="${esc(c.emoji)}"></label>
    <p class="error" role="alert"></p><button class="btn" type="submit">Save</button></form>`);
  const form = $('form', sheet), input = $('[name=emoji]', form);
  onSubmit(form, async (f) => {
    await api('PUT', 'categories', { id: c.id, name: storedName(c.name), emoji: f.emoji.trim(), goal: c.goal });
    sheet.close(); await refresh(); $(`[data-icon="${c.id}"]`)?.focus();
  });
  form.querySelectorAll('[data-symbol]').forEach((b) => { b.onclick = () => { input.value = b.dataset.symbol; form.requestSubmit(); }; });
}

/** The user confirms which category names go to the AI, then which of its symbols to use. */
function aiSymbols() {
  const list = [...cats('expense'), ...cats('income'), ...cats('saving')].slice(0, 60);
  openSheet(tr`<form>${head(tr`Choose symbols with AI`)}
    <p>These category names will be sent to an external AI service outside the EU. No amounts, payments or details about you.</p>
    <p class="soft small">Untick any name that is private, such as a person’s name.</p>
    <div>${list.map((c, i) => `<label class="check"><input type="checkbox" name="s${i}" ${looksLikePerson(c.name.toLowerCase()) ? '' : 'checked'}><span class="clip">${esc(c.emoji)} ${esc(c.name)}</span></label>`).join('')}</div>
    <p class="error" role="alert"></p><div class="sheetfoot"><button class="btn wide" type="submit"></button></div></form>`);
  const form = $('form', sheet), btn = $('[type=submit]', form), chosen = () => list.filter((_, i) => form[`s${i}`].checked);
  const label = () => { const n = chosen().length; btn.textContent = tr`🎨 Send ${n} names`; btn.disabled = !n; };
  form.onchange = label; label();
  onSubmit(form, async () => {
    const ids = chosen().map((c) => c.id);
    btn.textContent = tr`Choosing symbols…`;
    try {
      const found = await api('POST', 'symbols', { ids });
      if (sheet.contains(form)) symbolResult(found.filter((x) => catOf(x.id) && catOf(x.id).emoji !== x.emoji));
    } finally { label(); }
  });
}
function symbolResult(found) {
  if (!found.length) { sheet.close(); toast(tr`Your symbols already fit`); return; }
  openSheet(tr`<form>${head(tr`Use these symbols?`)}<p class="soft small">Untick the ones you want to keep as they are.</p>
    <div>${found.map((x, i) => { const c = catOf(x.id); return `<label class="check"><input type="checkbox" name="s${i}" checked><span class="grow clip">${esc(c.name)}</span><span class="swap">${esc(c.emoji)} <span class="soft" aria-hidden="true">→</span> <b>${esc(x.emoji)}</b></span></label>`; }).join('')}</div>
    <p class="error" role="alert"></p><div class="sheetfoot"><button class="btn wide" type="submit">Save</button></div></form>`);
  sheet.scrollTop = 0;
  const form = $('form', sheet);
  onSubmit(form, async () => {
    const rows = found.filter((_, i) => form[`s${i}`].checked);
    if (rows.length) await api('PUT', 'symbols', { rows });
    sheet.close(); await refresh(); if (rows.length) toast(tr`Symbols changed: ${rows.length}`);
  });
}

function ownSheet(t) {
  if (!t.paired) {
    openSheet(tr`<form>${head(tr`Your own money`)}<p>${esc(t.note)}</p><p class="soft">You marked this as your own money, so it is not in your income or spending.</p>
      ${t.imported ? tr`<label class="check"><input type="checkbox" name="all" checked>Every payment with this name</label>` : ''}
      <p class="error" role="alert"></p><button class="btn quiet" type="submit">Count it again</button></form>`);
    onSubmit($('form', sheet), async (f) => { await api('PUT', 'own', { id: t.id, own: false, all: !!f.all }); sheet.close(); await refresh(); toast(tr`Counted again`); });
    return;
  }
  openSheet(tr`<form>${head(tr`Between your accounts`)}<p>${esc(t.note)}</p>
    <p class="soft">This is in both of your statements, once going out and once coming in. The two cancel out, so neither counts as spending or income.</p>
    <p class="error" role="alert"></p><button class="btn quiet" type="submit">Not my own transfer, count both</button></form>`);
  onSubmit($('form', sheet), async () => { await api('DELETE', 'pair', { id: t.id }); sheet.close(); await refresh(); toast(tr`Both payments now count`); });
}
function txSheet(t, preset = {}) {
  const d = { kind: 'expense', category_id: null, date: today(), note: '', currency: S.cur, amount: 0, ...preset, ...t };
  let back = d.amount < 0, creating = false;
  openSheet(tr`<form>${head(t ? tr`Edit` : d.scanned ? tr`Check the bill` : tr`Add`)}
    ${!t && !d.scanned && S.data.ai.available ? tr`<button class="btn quiet" type="button" id="scan">📷 Scan a bill</button>` : ''}
    <div class="seg" id="kinds" role="group" aria-label="Type">${Object.entries(KIND).map(([k, l]) => `<button type="button" data-k="${k}">${l}</button>`).join('')}</div>
    <div class="amount"><input name="amount" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount" value="${d.amount ? (Math.abs(d.amount) / 100).toFixed(2) : ''}"><span class="soft">${esc(d.currency)}</span></div>
    <div id="pick"></div>
    <div class="two"><label class="field">Date<input type="date" name="date" value="${d.date}" required></label><label class="field">Note (optional)<input name="note" maxlength="300" value="${esc(d.note)}" autocomplete="off"></label></div>
    ${d.scanned ? tr`<label class="check"><input type="checkbox" name="cash" checked>Paid in cash</label><p class="small soft">If you paid by card, don’t save this: it will come with your Revolut import.</p>` : ''}
    ${t?.imported ? tr`<label class="check"><input type="checkbox" name="all">Change every payment with this name</label>` : ''}
    <p class="error" role="alert"></p><button class="btn wide" type="submit">Save</button>
    ${t ? tr`<button class="btn quiet" type="button" id="own">My own money, don’t count it</button>` : ''}
    ${t ? tr`<button class="btn danger" type="button" id="rm">Delete</button>` : ''}</form>`);
  const form = $('form', sheet), pick = $('#pick', sheet);
  const draw = () => {
    form.querySelectorAll('[data-k]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.k === d.kind));
    pick.innerHTML = `<div style="display:grid;gap:10px"><div class="chips">${cats(d.kind).map((c) => `<button type="button" data-c="${c.id}" aria-pressed="${c.id === d.category_id}">${esc(c.emoji)} ${esc(c.name)}</button>`).join('')}
      ${creating ? '' : tr`<button type="button" class="new">+ New</button>`}</div>
      ${creating ? tr`<div class="newcat"><div class="line1"><input id="ce" aria-label="Symbol" maxlength="16" value="${guessEmoji('', d.kind)}"><input id="cn" aria-label="Name" maxlength="40" placeholder="${d.kind === 'expense' ? tr`Where does it go?` : tr`Name`}" autocomplete="off"><button type="button" class="btn" id="cadd">Add</button></div>${symbolButton()}</div>` : ''}
      ${d.kind === 'income' ? '' : `<label class="check"><input type="checkbox" id="back" ${back ? 'checked' : ''}>${d.kind === 'saving' ? tr`Taking money out of savings` : tr`This is a refund`}</label>`}</div>`;
    pick.querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => { d.category_id = d.category_id === b.dataset.c ? null : b.dataset.c; draw(); }; });
    const box = $('#back', pick); if (box) box.onchange = () => { back = box.checked; };
    if (!creating) $('.new', pick).onclick = () => { creating = true; draw(); $('#cn', pick).focus(); };
    else {
      const name = $('#cn', pick), emoji = $('#ce', pick);
      let touched = false;
      wireSymbols(pick, emoji);
      emoji.oninput = () => { touched = true; };
      name.oninput = () => { if (!touched) emoji.value = guessEmoji(name.value, d.kind); };
      const add = async () => {
        $('.error', form).textContent = '';
        try {
          const made = { kind: d.kind, name: storedName(name.value), emoji: emoji.value };
          const { id } = await api('POST', 'categories', made);
          S.data.categories.push({ ...made, name: shownName(made.name), id, goal: null });
          d.category_id = id; creating = false; draw(); render();
        } catch (e) { $('.error', form).textContent = T(e.message); }
      };
      $('#cadd', pick).onclick = add;
      name.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    }
  };
  form.querySelectorAll('[data-k]').forEach((b) => { b.onclick = () => { if (d.kind !== b.dataset.k) { d.kind = b.dataset.k; d.category_id = null; back = false; creating = false; draw(); } }; });
  draw();
  if (!t && !d.scanned) { form.amount.focus(); const scan = $('#scan', form); if (scan) scan.onclick = scanSheet; }
  onSubmit(form, async (f) => {
    const cents = Math.abs(toCents(f.amount));
    if (!cents) { form.amount.focus(); throw new Error(tr`Enter an amount`); }
    const body = { id: t?.id, kind: d.kind, category_id: d.category_id, currency: d.currency, date: f.date, note: f.note, amount: back && d.kind !== 'income' ? -cents : cents, all: !!f.all, cash: !!f.cash };
    const r = t ? await api('PUT', 'transactions', body) : await addNew(body);
    sheet.close();
    if (!t) S.month = f.date.slice(0, 7);
    await refresh();
    toast(r.also ? (f.all ? tr`${r.also} payments changed` : tr`Saved, and sorted ${r.also} more like it`) : tr`Saved`);
  });
  if (t) $('#own', form).onclick = () => attempt(async () => {
    const { n } = await api('PUT', 'own', { id: t.id, own: true, all: !!form.all?.checked });
    sheet.close(); await refresh(); toast(n > 1 ? tr`${n} payments no longer counted` : tr`No longer counted`);
  });
  if (t) $('#rm', form).onclick = () => attempt(async () => {
    await api('DELETE', 'transactions', { id: t.id });
    sheet.close(); await refresh();
    toast(tr`Deleted`, tr`Undo`, async () => { await api('DELETE', 'transactions', { id: t.id, restore: true }); await refresh(); });
  });
}

function catSheet(c, kind = c.kind) {
  const what = { expense: tr`Monthly limit`, saving: tr`Target amount` }[kind];
  openSheet(tr`<form>${head(c ? tr`Edit category` : { expense: tr`New place money goes`, income: tr`New income source`, saving: tr`New savings goal` }[kind])}
    <div style="display:grid;grid-template-columns:72px minmax(0,1fr);gap:12px"><label class="field">Symbol<input name="emoji" maxlength="16" style="text-align:center" value="${esc(c?.emoji ?? guessEmoji('', kind))}"></label>
    <label class="field">Name<input name="name" maxlength="40" required autocomplete="off" value="${esc(c?.name)}"></label></div>
    ${symbolButton()}
    ${what ? tr`<label class="field">${what} in ${esc(S.data.user.currency)} (optional)<input name="goal" inputmode="decimal" autocomplete="off" value="${c?.goal ? (c.goal / 100).toFixed(2) : ''}"></label>` : ''}
    <p class="error" role="alert"></p><button class="btn" type="submit">Save</button>${c ? tr`<button type="button" class="btn danger" id="rm">Delete category</button>` : ''}</form>`);
  const form = $('form', sheet);
  // form.name is the form's own attribute, so fields are looked up by selector.
  const name = $('[name=name]', form), emoji = $('[name=emoji]', form);
  let touched = !!c;
  wireSymbols(form, emoji);
  emoji.oninput = () => { touched = true; };
  name.oninput = () => { if (!touched) emoji.value = guessEmoji(name.value, kind); };
  if (!c) name.focus();
  onSubmit(form, async (f) => {
    await api(c ? 'PUT' : 'POST', 'categories', { id: c?.id, kind, name: storedName(f.name), emoji: f.emoji, goal: Math.abs(toCents(f.goal)) || null });
    sheet.close(); await refresh();
  });
  if (c) $('#rm', form).onclick = () => attempt(async () => {
    if (!confirm(tr`Delete “${c.name}”? Its payments stay, but become uncategorised.`)) return;
    await api('DELETE', 'categories', { id: c.id });
    if (S.filter === c.id) S.filter = null;
    sheet.close(); await refresh();
  });
}

const removal = () => (several() ? tr`Leave this account` : tr`Remove my login`);
function passwordSheet(del) {
  openSheet(tr`<form>${head(del ? (S.data.user.owner ? tr`Delete account` : removal()) : tr`Change password`)}
    ${del && !S.data.user.owner ? (several() ? tr`<p>You will no longer see this account. Your login and your other accounts stay.</p>` : tr`<p>This removes only your login. The account and its data stay with the owner.</p>`) : del ? tr`<p>This permanently deletes your account, everything in it and the logins that have no other account. It can’t be undone. Download your data first if you want a copy.</p>${S.data.pay.subscribed ? tr`<p class="error">Cancel your Plus subscription first. Deleting the account does not stop Stripe’s charges.</p>` : ''}` : ''}
    <input type="hidden" name="username" value="${esc(S.data.user.username)}" autocomplete="username">
    <label class="field">Current password<input type="password" name="current" required autocomplete="current-password"></label>
    ${del ? '' : tr`<label class="field">New password (at least 8 characters)<input type="password" name="next" required minlength="8" autocomplete="new-password" data-strength="${esc(S.data.user.username)}"><span class="strength" aria-live="polite"></span></label>`}
    <p class="error" role="alert"></p><button class="btn" type="submit">${del ? (S.data.user.owner ? tr`Delete everything` : removal()) : tr`Change password`}</button></form>`);
  onSubmit($('form', sheet), async (f) => {
    if (del) { const { more } = await api('DELETE', 'account', { password: f.current }); if (more) { location.reload(); return; } on.account = null; S.data = null; S.auth = null; sheet.close(); render(); toast(tr`Account deleted`); }
    else { await api('PUT', 'password', f); sheet.close(); toast(tr`Password changed. Other devices were logged out.`); }
  });
}

/* ---------- demo: made-up payments from lib/demo.js, shown by the real screens ---------- */
async function startDemo() {
  const d = await api('GET', 'demo', null, `?today=${today()}`);
  on.demo = async (method, route, body, query) => {
    if (route === 'transactions' && method === 'GET') { const m = new URLSearchParams(query).get('month'); return structuredClone(d.transactions.filter((t) => m === 'all' || t.date.startsWith(m))); }
    if (method === 'GET' && d[route]) return structuredClone(d[route]);
    if (route === 'unusual') { d.checkup.unusual = d.checkup.unusual.filter((x) => x.id !== body.id); return {}; }
    throw new Error(tr`This is a demo, so nothing is saved. Create a free account to use your own payments.`);
  };
  await refresh();
}
const demoBar = () => tr`<div class="acting" role="status"><span class="grow"><b>Demo</b> with made-up payments. Nothing is saved.</span><a class="btn quiet" href="#home">Leave</a><a class="btn" href="#signup">Create free account</a></div>`;
/** What the import turned into, at the top of the demo. */
function demoFound() {
  if (!on.demo) return '';
  const { upcoming: bills, unusual: odd, forecast: f } = S.check, all = S.data.totals.reduce((n, t) => n + t.n, 0), box = (n, text) => `<li><b class="num">${n}</b><span class="small soft">${text}</span></li>`;
  return tr`<section class="card found"><div><h2>What the app got from one Revolut statement</h2><p class="small soft">All of this comes from the imported file. Try the buttons and open any payment.</p></div>
    <ul>${box(all, tr`payments imported and sorted`)}${box(new Set(bills.map((b) => b.merchant)).size, tr`monthly bills recognised`)}${box(odd.length, tr`unusual payments to check`)}${f && !f.late ? box(esc(shortDate(f.date)), tr`next payday expected`) : ''}</ul></section>`;
}
const demoMore = () => tr`<h1>More</h1><section class="card"><h2>In your own account</h2><p class="soft">Import your own statement, share the account with your family, ask the AI and download or delete everything at any time.</p><a class="btn" href="#signup">Create free account</a></section>`;

/* ---------- landing ---------- */
const HASH = { '#login': 'login', '#signup': 'signup', '#home': null };
/** Logged out, the address of the app is the home page; the forms have addresses of their own. */
function renderLanding() {
  if (!S.auth) { app.innerHTML = homePage(); return; }
  const up = S.auth === 'signup';
  app.innerHTML = tr`<main class="landing enter">${brandBar('')}
    <section class="card"><h1>${up ? tr`Create account` : tr`Log in`}</h1>
      <form><label class="field">${up ? tr`Choose a username` : tr`Username`}<input name="username" required autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="username"></label>
      <label class="field">Password${up ? tr` (at least 8 characters)` : ''}<input name="password" type="password" required ${up ? 'minlength="8" data-strength=""' : ''} autocomplete="${up ? 'new-password' : 'current-password'}"><span class="strength" aria-live="polite"></span></label>
      ${up ? tr`<label class="field">Main currency<select name="currency">${CURRENCIES.map((c) => `<option>${c}</option>`).join('')}</select></label>` : ''}
      <p class="error" role="alert"></p><button class="btn" type="submit">${up ? tr`Create account` : tr`Log in`}</button>
      ${up ? tr`<p class="small soft">Keep your password safe. There is no email reset yet.</p><p class="small soft">You start with Free. Plus is optional.</p>` : ''}</form></section>
    <p>${up ? tr`Already have an account? <a href="#login">Log in</a>` : tr`New here? <a href="#signup">Create account</a>`}</p>
    <p class="small"><a href="#home">What my$$$ does</a> · <a href="/privacy.html${LANG === 'en' ? '' : `#${LANG}`}">Privacy</a></p></main>`;
  onSubmit($('form', app), async (f) => {
    on.account = null;
    await api('POST', S.auth, f);
    if (location.hash in HASH) history.replaceState(null, '', '/');
    Object.assign(S, { tab: 'overview', month: today().slice(0, 7), filter: null, find: null, all: null, review: null, chat: [], analyses: {}, ideas: null });
    await refresh();
  });
}

/* ---------- events ---------- */
app.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b?.dataset.lang) { if (b.dataset.lang !== LANG) setLang(b.dataset.lang); else b.closest('details').open = false; return; }
  if (!b || !S.data) return;
  const d = b.dataset;
  if ('add' in d) txSheet(null, S.tab === 'activity' && S.filter && catOf(S.filter) ? { kind: catOf(S.filter).kind, category_id: S.filter } : {});
  else if (d.tab) { Object.assign(S, { tab: d.tab, filter: null, find: null, all: null }); render(); scrollTo(0, 0); }
  else if ('logout' in d) logOut();
  else if ('find' in d) attempt(openFind);
  else if (d.month) attempt(() => setMonth(shift(S.month, +d.month)));
  else if (d.goto) attempt(() => setMonth(d.goto));
  else if (d.cur) { S.cur = d.cur; S.repcat = null; render(); }
  else if (d.repmove) { S.repto = shift(S.repto ?? today().slice(0, 7), +d.repmove); if (S.repto >= today().slice(0, 7)) S.repto = null; render(); const b = $(`[data-repmove="${d.repmove}"]`); (b.disabled ? $(`[data-repmove="${-d.repmove}"]`) : b).focus({ preventScroll: true }); }
  else if (d.span) { S.span = +d.span; render(); $(`[data-span="${d.span}"]`).focus({ preventScroll: true }); }
  else if (d.repcat) { S.repcat = d.repcat === 'all' ? null : d.repcat; render(); $('#bymonth').scrollIntoView({ block: 'nearest' }); }
  else if (d.shop) { const r = theReport(), s = r.shops[+d.shop]; Object.assign(S, { tab: 'activity', filter: null, find: { text: s.name, kind: 'expense', from: `${r.months[0].month}-01`, to: today(), show: FOUND } }); render(); scrollTo(0, 0); }
  else if ('repcsv' in d) saveCsv('mysss-report', [[tr`Month`, tr`Income`, tr`Spent`, tr`Put aside`, tr`Left over`, tr`Currency`], ...theReport().months.map((m) => [m.month, ...[m.income, m.expense, m.saving, m.kept - m.saving].map((n) => (n / 100).toFixed(2)), S.cur])]);
  else if (d.filter) { S.filter = d.filter; S.find = null; S.tab = 'activity'; render(); scrollTo(0, 0); }
  else if ('clear' in d) { S.filter = null; render(); }
  else if (d.tx) { const t = (S.find || S.tab === 'reports' ? S.all : S.tx).find((x) => x.id === d.tx); (t.own ? ownSheet : txSheet)(t); }
  else if (d.chatadd) {
    const [i, k] = d.chatadd.split('.').map(Number), a = S.chat[i].add[k];
    b.disabled = true;
    attempt(async () => {
      try { await addNew({ ...a, currency: S.data.user.currency }); a.done = true; await refresh(); toast(tr`Saved`); }
      finally { b.disabled = !!a.done; }
    });
  } else if (d.tenant) attempt(async () => { await api('POST', 'tenant', { id: d.tenant }); location.reload(); });
  else if ('switch' in d) { openSheet(`<div class="advice">${head(tr`Switch account`)}<div>${tenantButtons()}</div></div>`); sheet.querySelectorAll('[data-tenant]').forEach((x) => { x.onclick = () => attempt(async () => { await api('POST', 'tenant', { id: x.dataset.tenant }); location.reload(); }); }); }
  else if ('leave' in d) attempt(async () => { await api('POST', 'leave', {}); location.href = '/admin'; });
  else if ('plans' in d) plansSheet();
  else if (d.analysis) attempt(() => analysisSheet(d.analysis));
  else if (d.advice) attempt(() => adviceSheet(d.advice));
  else if ('salary' in d) attempt(salarySheet);
  else if ('payday' in d) paydaySheet();
  else if ('afford' in d) affordSheet();
  else if ('ideas' in d) attempt(openIdeas);
  else if (d.dropidea) { b.disabled = true; attempt(async () => { try { await api('DELETE', 'ideas', { id: d.dropidea }); } finally { await openIdeas(); } }); }
  else if ('transfers' in d) transfersSheet();
  else if ('guess' in d) attempt(guessSheet);
  else if (d.addguess) billSheet(null, S.check.guesses[+d.addguess]);
  else if (d.noguess) attempt(async () => { await api('PUT', 'bills', { merchant: S.check.guesses[+d.noguess].merchant, hide: 'not', today: today() }); await refresh(); toast(tr`Hidden. You can bring it back under Upcoming bills.`); });
  else if (d.bill) billSheet(d.bill === 'new' ? null : S.check.upcoming[+d.bill]);
  else if (d.billback) { b.disabled = true; attempt(async () => { try { await api('DELETE', 'bills', { merchant: S.check.hiddenBills[+d.billback].merchant }); } finally { await refresh(); } }); }
  else if (d.odd) attempt(() => oddSheet(d.odd));
  else if (d.fine) {
    b.disabled = true;
    attempt(async () => { try { await api('PUT', 'unusual', { id: d.fine }); } finally { await refresh(); } });
  }
  else if (d.review) attempt(() => reviewSheet(S.check.fixes[+d.review]));
  else if (d.fix) {
    const f = S.check.fixes[+d.fix];
    b.disabled = true;
    attempt(async () => {
      try {
        const { n } = await api('PUT', 'checkup', { merchant: f.merchant, out: f.out, action: d.do });
        toast(d.do === 'own' ? tr`${n} no longer counted` : d.do === 'saving' ? tr`${n} moved to savings` : tr`Left as it is`);
      } finally { await refresh(); }
    });
  } else if (d.limit) {
    b.disabled = true;
    attempt(() => setLimit(S.check.habits[+d.limit]));
  }
  else if (d.person) personSheet(S.data.people.find((p) => p.id === d.person), 'people', peopleChanged);
  else if (d.save) txSheet(null, { kind: 'saving', category_id: d.save });
  else if ('aisymbols' in d) aiSymbols();
  else if (d.icon) symbolSheet(catOf(d.icon));
  else if (d.cat) catSheet(catOf(d.cat));
  else if (d.newcat) catSheet(null, d.newcat);
  else if (d.ai === 'sort') attempt(sortSaved);
  else if (d.ai === 'sortimport') sortImport();
  else if (d.ai === 'get') {
    b.disabled = true; b.textContent = tr`Looking…`;
    attempt(async () => {
      try { if (!S.data.ai.on) await api('PUT', 'ai', { on: true }); const r = await api('POST', 'tips', { today: today(), lang: LANG }); if (!r.fresh) toast(tr`Nothing has changed since the last advice`); }
      finally { await refresh(); }
    });
  } else if (d.ai === 'off') attempt(async () => { await api('PUT', 'ai', { on: false }); await refresh(); });
  else if (d.undo) attempt(async () => {
    if (!confirm(tr`Remove every payment from this import?`)) return;
    await api('DELETE', 'import', { id: d.undo }); await refresh(); toast(tr`Import removed`);
  });
});
const wire = {
  reports: wireReports,
  activity() { if (S.find) wireFind(); },
  ideas() { if ($('#idea')) onSubmit($('#idea'), async (f) => { await api('POST', 'ideas', { title: f.title, detail: f.detail }); await openIdeas(); toast(tr`Thank you! Your idea was sent.`); }); },
  chat: wireChat,
  importer() {
    const file = $('#file');
    if (file) {
      file.onchange = async () => {
        if (!file.files[0]) return;
        try { await readFile(file.files[0]); render(); scrollTo(0, 0); }
        catch (e) { $('#fileerr').textContent = T(e.message); file.value = ''; }
      };
      return;
    }
    app.querySelectorAll('[data-group]').forEach((s) => { s.onchange = () => { S.review.groups[+s.dataset.group].pick = s.value; const y = scrollY; render(); scrollTo(0, y); }; });
    app.querySelectorAll('[data-dup]').forEach((b) => { b.onchange = () => { S.review.dups[+b.dataset.dup].keep = b.checked; const y = scrollY; render(); scrollTo(0, y); }; });
    $('#cancel').onclick = () => { S.review = null; render(); };
    $('#save').onclick = async (e) => { e.target.disabled = true; await attempt(saveImport); e.target.disabled = false; };
  },
  more() {
    if (on.demo) return;
    $('#currency').onchange = (e) => attempt(async () => { await api('PUT', 'settings', { currency: e.target.value }); S.cur = e.target.value; await refresh(); toast(tr`Saved`); });
    if ($('#pw')) $('#pw').onclick = () => passwordSheet(false);
    if ($('#addperson')) $('#addperson').onclick = () => addPersonSheet(tr`this account`, async (f) => { await api('POST', 'people', f); }, peopleChanged);
    if ($('#del')) $('#del').onclick = () => passwordSheet(true);
    $('#export').onclick = () => attempt(async () => {
      const all = await api('GET', 'transactions', null, '?month=all');
      saveCsv('mysss', [[tr`Date`, tr`Type`, tr`Category`, tr`Amount`, tr`Currency`, tr`Note`], ...all.map((t) => [t.date, t.own ? tr`Between own accounts` : KIND[t.kind], catOf(t.category_id)?.name, (t.amount / 100).toFixed(2), t.currency, t.note])]);
    });
  },
};

document.documentElement.lang = LANG;
// Only strictly necessary storage is used, so this informs and does not ask for consent.
if (!localStorage.getItem('notice')) {
  const box = $('#notice');
  box.innerHTML = tr`<div><p class="small"><b>🍪 Cookies.</b> This app uses one necessary cookie, <b>session</b>: it keeps you logged in, lasts up to 180 days and is set only by this app. Your browser also remembers your language and appearance. No tracking, no ads. <a href="/privacy.html${LANG === 'en' ? '#cookies' : `#cookies-${LANG}`}">Details</a></p><button class="btn quiet">Got it</button></div>`;
  box.hidden = false;
  $('button', box).onclick = () => { localStorage.setItem('notice', '1'); box.remove(); };
}
localStorage.removeItem('known'); // set by earlier versions
S.auth = HASH[location.hash] ?? null;
addEventListener('hashchange', () => {
  // A fresh start is the simplest way in and out of the demo without mixing it with a real login.
  if (on.demo || location.hash === '#demo') { location.reload(); return; }
  if (S.data || !(location.hash in HASH) && location.hash) return;
  S.auth = HASH[location.hash] ?? null; renderLanding(); scrollTo(0, 0);
});
(location.hash === '#demo' ? startDemo() : refresh()).then(() => { if (new URLSearchParams(location.search).has('paid')) { history.replaceState(null, '', '/'); toast(S.data.user.paid ? tr`Thank you! Plus is on.` : tr`Thank you! Plus switches on in a minute or so.`); if (!S.data.user.paid) setTimeout(() => attempt(refresh), 20000); }
  if (location.hash === '#add') { history.replaceState(null, '', '/'); txSheet(null); } })
  .catch((e) => { if (e.status !== 401) app.innerHTML = tr`<p class="loading">${esc(T(e.message))}<br><button class="link">Try again</button></p>`, $('button', app).onclick = () => location.reload(); });
