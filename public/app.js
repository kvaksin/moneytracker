import { parseCsv, parseXlsx, readStatement, suggest, storedAmount, toCents, merchantKey } from './revolut.js';
import { LANG, LOCALE, setLang, tr, T, shownName, storedName } from './i18n.js';
import { MAX_NAMES, canSend, looksLikePerson } from './names.js';
import { analyse, categoryIn } from './advice.js';
import { strength } from './password.js';

const $ = (s, el = document) => el.querySelector(s);
const app = $('#app'), sheet = $('#sheet'), toastEl = $('#toast');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const KIND = { expense: tr`Spent`, income: tr`Income`, saving: tr`Put aside` };
const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'PLN', 'SEK', 'NOK', 'DKK', 'CZK', 'HUF', 'RON', 'BGN', 'UAH', 'AUD', 'CAD', 'MUR'];
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => iso(new Date());
const shift = (month, n) => { const [y, m] = month.split('-').map(Number); return iso(new Date(y, m - 1 + n, 1)).slice(0, 7); };
const caps = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const monthName = (m, o = { month: 'long', year: 'numeric' }) => caps(new Date(`${m}-01T12:00`).toLocaleDateString(LOCALE, o).replace(/\s+г\.$/, ''));
const dayName = (d) => d === today() ? tr`Today` : caps(new Date(`${d}T12:00`).toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' }));

const S = { data: null, tab: 'overview', month: today().slice(0, 7), cur: 'EUR', tx: [], filter: null, review: null, auth: 'signup', accounts: null, usage: [], ai: null, stripe: null, check: null, chat: [], analyses: {} };

function money(cents, cur = S.cur) {
  try { return new Intl.NumberFormat(LOCALE, { style: 'currency', currency: cur }).format(cents / 100); }
  catch { return `${(cents / 100).toFixed(2)} ${cur}`; }
}
async function api(method, route, body, query = '') {
  let res;
  try {
    res = await fetch(`/api/${route}${query}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch { throw new Error(tr`No connection. Check your internet and try again.`); }
  const out = await res.json().catch(() => ({ error: tr`Something went wrong. Please try again.` }));
  if (res.status === 401 && route !== 'login') { S.data = null; if (sheet.open) sheet.close(); render(); }
  if (res.status === 402) setTimeout(() => plansSheet(out.error));
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}
let toastTimer;
function toast(text, action, run) {
  toastEl.innerHTML = `<span>${esc(T(text))}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
  if (action) $('button', toastEl).onclick = () => { toastEl.classList.remove('on'); attempt(run); };
  toastEl.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('on'), action ? 7000 : 3500);
}
const attempt = async (fn) => { try { await fn(); } catch (e) { if (e.status !== 402) toast(e.message); } };

/** Wires a form: disables its submit button while running and shows errors in place. */
function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('[type=submit]', form), err = $('.error', form);
    btn.disabled = true; err.textContent = '';
    try { await fn(Object.fromEntries(new FormData(form))); }
    catch (x) { err.textContent = T(x.message); }
    btn.disabled = false;
  });
}

async function refresh() {
  const [data, tx, check] = await Promise.all([api('GET', 'bootstrap'), api('GET', 'transactions', null, `?month=${S.month}`), api('GET', 'checkup', null, `?today=${today()}`)]);
  if (!S.data) S.cur = data.user.currency;
  for (const c of data.categories) c.name = shownName(c.name);
  S.data = data; S.tx = tx; S.check = check;
  render();
}
let monthRequest = 0;
async function setMonth(m) {
  S.month = m;
  const mine = ++monthRequest;
  const tx = await api('GET', 'transactions', null, `?month=${m}`);
  if (mine === monthRequest) { S.tx = tx; render(); }
}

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
  overview: '<path d="M4 20V10m5 10V4m5 16v-7m5 7V8"/>', activity: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  categories: '<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>', more: '<path stroke-width="3" d="M5 12h.01M12 12h.01M19 12h.01"/>', add: '<path d="M12 5v14M5 12h14"/>',
};
const svg = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;

function render() {
  if (!S.data) return renderLanding();
  const tab = (id, label) => `<button data-tab="${id}" ${S.tab === id ? 'aria-current="page"' : ''}>${svg(id)}${label}</button>`;
  app.innerHTML = tr`<main>${{ overview, activity, categories, more, importer, accounts, tenants, payments, chat }[S.tab]()}</main>
    <nav class="bar"><div>${tab('overview', tr`Overview`)}${tab('activity', tr`Activity`)}
    <button class="add" data-add aria-label="Add money in or out">${svg('add')}</button>
    ${tab('categories', tr`Categories`)}${tab('more', tr`More`)}</div></nav>`;
  wire[S.tab]?.();
}
const monthHeader = () => tr`<div class="month"><button data-month="-1" aria-label="Previous month">‹</button>
  <h1>${esc(monthName(S.month))}</h1>
  <button data-month="1" aria-label="Next month" ${S.month >= today().slice(0, 7) ? 'disabled' : ''}>›</button></div>`;
function currencyTabs() {
  const list = [...new Set([S.data.user.currency, S.cur, ...S.data.totals.map((t) => t.currency)])];
  return list.length < 2 ? '' : tr`<div class="seg" role="group" aria-label="Currency">${list.map((c) =>
    `<button data-cur="${esc(c)}" aria-pressed="${c === S.cur}">${esc(c)}</button>`).join('')}</div>`;
}

function overview() {
  const inn = monthKind(S.month, 'income'), out = monthKind(S.month, 'expense'), saved = monthKind(S.month, 'saving');
  const left = inn - out - saved;
  if (!S.data.totals.length) {
    return tr`${monthHeader()}<section class="card"><h2>Nothing here yet</h2>
      <p class="soft">Tap + to note something you spent, or bring in your Revolut history to see where the money went.</p>
      <div class="two"><button class="btn" data-add>Add spending</button><button class="btn quiet" data-tab="importer">Import Revolut</button></div></section>`;
  }
  return `${monthHeader()}${currencyTabs()}
    <section class="card"><div><p class="soft">${left < 0 ? tr`Overspent by` : tr`Left over`}</p>
      <p class="left-over num">${money(Math.abs(left))}</p></div>
      <div class="stats">${[['income', tr`In`, inn], ['expense', tr`Out`, out], ['saving', tr`Put aside`, saved]].map(([k, l, n]) =>
        `<div><span class="soft small"><i class="dot k-${k}"></i>${l}</span><b class="num clip">${money(n)}</b></div>`).join('')}</div></section>
    ${forecast()}${checkup()}${tips()}${whereItWent(out)}${goals()}${trend()}`;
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
  const f = S.check.forecast, cur = S.data.user.currency, pick = tr`<button class="btn quiet" data-salary>Choose salary incomes</button>`;
  if (S.cur !== cur || S.month !== today().slice(0, 7)) return '';
  if (!f) return tr`<section class="card"><h2>Until your next salary</h2><p class="small soft">A forecast appears here once your salary is known. It is recognised after two months, or you can choose it now.</p>${pick}</section>`;
  const whole = (c) => money(Math.round(c / 100) * 100, cur).replace(/[.,]00(?!\d)/, '');
  if (f.late) return tr`<section class="card"><h2>Until your next salary</h2><p>About ${whole(f.amount)} was expected on ${esc(dayName(f.date))}.</p><p class="small soft">It is not recorded yet. Import a new Revolut statement to update the forecast.</p>${pick}</section>`;
  const row = (label, n) => `<div class="row line"><span class="grow">${label}</span><b class="num">${n}</b></div>`;
  return tr`<section class="card"><div><h2>Until your next salary</h2><p class="small soft">Expected ${esc(dayName(f.date))}, about ${whole(f.amount)}</p></div>
    <div><p class="soft">${f.free < 0 ? tr`Likely to be short by` : tr`Free to spend`}</p><p class="left-over num ${f.free < 0 ? 'error' : ''}">${whole(Math.abs(f.free))}</p></div>
    <p>${f.free < 0 ? tr`Keep to ${whole(f.canSpend)} a day to avoid it. You usually spend ${whole(f.perDay)}.` : tr`After your bills and usual spending of ${whole(f.perDay)} a day.`}</p>
    <details><summary>How this is worked out</summary><div>${row(tr`Left from the last salary`, whole(f.now))}${f.extra.map((b) => row(esc(`${spell(b.merchant)}, ${dayName(b.date)}`), `+${whole(b.amount)}`)).join('')}${f.bills.map((b) => row(esc(`${spell(b.merchant)}, ${dayName(b.date)}`), `−${whole(b.amount)}`)).join('')}
      ${row(tr`Usual spending, ${f.left} days`, `−${whole(f.daily)}`)}${f.saving ? row(tr`Usual savings`, `−${whole(f.saving)}`) : ''}</div>
      <p class="small soft">A normal month: ${whole(f.month.income)} in, ${whole(f.month.spending)} spent, ${whole(f.month.saving)} saved, ${f.month.left < 0 ? tr`${whole(-f.month.left)} short` : tr`${whole(f.month.left)} left`}.</p>
      <p class="small soft">Based on payments up to ${esc(f.upTo === today() ? tr`today` : dayName(f.upTo))}. Deposits, top-ups and transfers between you and yourself are left out. Your bank balance is not known here.${f.short ? tr` There is less than a month of data, so this is a rough guess.` : ''}</p></details>${pick}</section>`;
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
const PLANS = () => tr`<div class="plans">
  <section class="card"><h3>Free</h3><p><b>€0</b></p><ul><li>Spending, income, savings and limits</li><li>Revolut import, as often as you like</li><li>Salary forecast and spending check</li><li>10 AI requests a month</li></ul></section>
  <section class="card plus"><h3>✨ Plus</h3><p><b>€3.99 a month</b> or €29 a year</p><ul><li>Everything in Free</li><li>AI chat, up to 30 messages a day</li><li>AI advice and all five analyses every day</li><li>AI sorting for every import</li><li>Bill scanner, up to 15 a day</li></ul></section></div>`;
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
    const result = await api('POST', 'analysis', { kind, today: today(), lang: LANG });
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
  const { available, on, tips: list, date, left, of } = S.data.ai;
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
    <p class="small soft">Sends totals per category, how many payments they hold and your salary forecast to an external AI service outside the EU. It never sends your name, notes, shops, a list of your payments, or the names of categories you created. <a href="/privacy.html">Privacy</a></p>
    ${left === null ? '' : tr`<p class="small">${left} of ${of} AI requests left this month. ${S.data.user.plan === 'plus' ? '' : tr`<button class="link" data-plans>See Plus</button>`}</p>`}
    ${on ? tr`<button class="link small soft" data-ai="off">Turn off advice and delete it</button>` : ''}</section>`;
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
      try { const r = await api('POST', 'chat', { message, history, today: today(), lang: LANG }); S.chat.push({ role: 'assistant', text: r.reply, add: r.add }); }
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

function activity() {
  const f = S.filter;
  const list = S.tx.filter((t) => t.currency === S.cur && (!f || !t.own && (t.category_id ?? 'none') === f && (f !== 'none' || t.kind === 'expense')));
  const days = Map.groupBy ? Map.groupBy(list, (t) => t.date) : list.reduce((m, t) => m.set(t.date, [...(m.get(t.date) ?? []), t]), new Map());
  const loose = S.tx.filter((t) => t.kind === 'expense' && !t.category_id && !t.own && t.currency === S.cur).length;
  return tr`${monthHeader()}${currencyTabs()}
    ${f ? tr`<div class="card row" style="display:flex"><span class="grow clip">${esc(f === 'none' ? '❔ Uncategorised' : `${catOf(f)?.emoji} ${catOf(f)?.name}`)} · <b class="num">${money(list.reduce((n, t) => n + t.amount, 0))}</b></span><button class="link" data-clear>Show all</button></div>`
      : loose ? tr`<button class="btn quiet" data-filter="none">Show ${loose} uncategorised</button>` : ''}
    ${S.data.ai.available && loose ? tr`<button class="btn quiet" data-ai="sort">🪄 Sort with AI</button>` : ''}
    ${[...days].map(([d, txs]) => `<h2 class="day">${esc(dayName(d))}</h2><section class="card list">${txs.map(txRow).join('')}</section>`).join('')
      || tr`<section class="card"><p class="soft">Nothing recorded this month.</p></section>`}
    <button class="btn quiet" data-tab="importer">Import Revolut statement</button>`;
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
    `<button class="tx row" data-cat="${c.id}"><span class="emoji">${esc(c.emoji)}</span><span class="grow clip">${esc(c.name)}</span>
     <span class="soft small num">${c.goal ? (kind === 'saving' ? tr`goal ${money(c.goal, S.data.user.currency)}` : tr`limit ${money(c.goal, S.data.user.currency)}`) : tr`Edit`}</span></button>`).join('')}</div>
     <button class="btn quiet" data-newcat="${kind}">New</button></section>`;
  return tr`<h1>Categories</h1>${block('expense', tr`Where money goes`, tr`Set a monthly limit on any of these to see how much is left.`)}
    ${block('income', tr`Where money comes from`, tr`Salary, refunds, gifts and so on.`)}${block('saving', tr`Savings goals`, tr`Set a target to see how far you have to go.`)}`;
}

function more() {
  const u = S.data.user;
  return tr`<h1>More</h1>
    ${u.admin ? tr`<section class="card"><h2>🛠 Admin</h2><p class="soft">Only you see this. Accounts, plans, AI use and payments for the whole app.</p><button class="btn" data-tab="accounts">Accounts and plans</button><button class="btn quiet" data-tab="tenants">🤖 AI use by tenant</button><button class="btn quiet" data-tab="payments">💳 Stripe payments</button></section>` : ''}
    <section class="card"><h2>Revolut</h2><p class="soft">Bring in your statement. Payments you already imported are skipped, so you can do this as often as you like. Have a joint account? Import both statements, and transfers between them cancel out.</p>
      <button class="btn" data-tab="importer">Import statement</button>
      ${S.data.imports.length ? `<div>${S.data.imports.map((b) => tr`<div class="row line"><span class="grow small">${b.n} payments<br><span class="soft">${b.first} to ${b.last}</span></span><button class="link small" data-undo="${b.id}">Remove</button></div>`).join('')}</div>` : ''}</section>
    <section class="card"><h2>On your phone</h2><p class="soft">iPhone: open this page in Safari, tap Share, then Add to Home Screen. Android: open the Chrome menu, then Add to Home screen.</p></section>
    <section class="card"><h2>Language</h2><div class="seg" role="group" aria-label="Language">${langButtons()}</div></section>
    <section class="card"><h2>Your data</h2><label class="field">Main currency<select id="currency">${[...new Set([u.currency, ...CURRENCIES])].map((c) => `<option ${c === u.currency ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <button class="btn quiet" id="export">Download everything as CSV</button></section>
    <section class="card list"><h2>People in this account</h2><p class="soft small">Everyone here sees and edits the same money, and shares one plan.</p>
      ${S.data.people.map((p) => (u.owner && !p.me ? `<button class="tx row" data-person="${p.id}"><span class="grow clip">${esc(p.username)}</span><span class="soft" aria-hidden="true">›</span></button>` : `<div class="row line"><span class="grow clip">${esc(p.username)} ${p.me ? tr`(you)` : ''}</span><span class="soft small">${p.owner ? tr`Owner` : ''}</span></div>`)).join('')}
      ${u.owner ? tr`<button class="btn quiet" id="addperson">Add person</button>` : tr`<p class="soft small">Only the owner can add or remove people.</p>`}</section>
    <section class="card"><h2>Your plan</h2><p>${u.plan === 'plus' ? tr`✨ Plus${u.given ? (u.until ? tr` until ${esc(shortDate(u.until))}` : '') : u.paid ? tr`, paid until ${esc(shortDate(u.paid))}` : ''}` : tr`Free, with ${S.data.ai.left ?? 0} of ${S.data.ai.of ?? 0} AI requests left this month`}</p><button class="btn quiet" data-plans>Compare plans</button>${S.data.pay.subscribed && u.owner ? (S.data.pay.portal ? tr`<a class="btn quiet" href="${esc(S.data.pay.portal)}">Manage or cancel subscription</a><p class="small soft">Opens Stripe. Use the email address you paid with.</p>` : tr`<p class="small soft">To cancel, use the link in your Stripe receipt or ask the administrator.</p>`) : ''}</section>
    <section class="card"><h2>Account</h2><p class="soft">Signed in as ${esc(u.username)}</p>
      <button class="btn quiet" id="pw">Change password</button><button class="btn quiet" id="logout">Log out</button>
      <a class="link small" href="/privacy.html">Privacy</a>
      <button class="btn danger" id="del">${u.owner ? tr`Delete account` : tr`Remove my login`}</button></section>`;
}

const langButtons = () => [['en', 'English'], ['ru', 'Русский']].map(([id, label]) =>
  `<button data-lang="${id}" lang="${id}" aria-pressed="${id === LANG}">${label}</button>`).join('');

/* ---------- users (admin) ---------- */
const planLine = (a) => (a.admin ? tr`Admin, always Plus` : a.mode === 'free' ? tr`Free, set by hand` : a.given ? (a.until ? tr`Plus by hand until ${esc(shortDate(a.until))}` : tr`Plus by hand, no end date`)
  : a.paid ? tr`Plus, paid until ${esc(shortDate(a.paid))}` : a.until ? tr`Free, Plus ended ${esc(shortDate(a.until))}` : tr`Free`);
const shortDate = (d) => new Date(`${d}T12:00`).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
/** Adds up AI use, for one account or all, for one month or all time. */
const usageOf = (id, month) => S.usage.reduce((o, x) => ((id && x.id !== id) || (month && x.month !== month) ? o
  : { requests: o.requests + x.requests, tokens: o.tokens + x.input + x.output, input: o.input + x.input, output: o.output + x.output, cost: o.cost + x.cost }), { requests: 0, tokens: 0, input: 0, output: 0, cost: 0 });
const count = (n) => new Intl.NumberFormat(LOCALE).format(n);
/** Millionths of a US dollar. Single requests cost a fraction of a cent, so small sums get more digits. */
const dollars = (micros) => new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', maximumFractionDigits: micros && micros < 1e6 ? 4 : 2 }).format(micros / 1e6);
function accounts() {
  if (!S.accounts) return tr`<h1>Accounts and plans</h1><p class="soft">Loading…</p>`;
  const others = S.accounts.filter((a) => !a.admin), plus = others.filter((a) => a.plan === 'plus'), paying = others.filter((a) => a.paid).length;
  const rank = (a) => (a.admin ? 2 : a.plan === 'plus' ? 0 : 1);
  const list = [...S.accounts].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  return tr`<h1>Accounts and plans</h1><p class="soft">Each account has its own private data and one plan for all its people. You manage accounts here, but you can’t see their money.</p>
    <section class="card"><div class="stats"><div><span class="soft small">Plus</span><b class="num">${plus.length}</b></div><div><span class="soft small">Paying</span><b class="num">${paying}</b></div><div><span class="soft small">Free</span><b class="num">${others.length - plus.length}</b></div></div></section>
    <button class="btn" id="addaccount">Add account</button>
    <section class="card list">${list.map((a) => `<button class="tx row" data-account="${a.id}"><span class="grow"><span class="clip" style="display:block">${esc(a.name)}</span><span class="small soft">${planLine(a)}</span><span class="small soft clip" style="display:block">${a.people.length > 1 ? tr`${a.people.length} people: ${esc(a.people.map((p) => p.username).join(', '))}` : esc(a.people[0]?.username ?? '')}</span></span><span class="soft" aria-hidden="true">›</span></button>`).join('')}</section>`;
}
/* ---------- AI use by tenant (admin) ---------- */
const FEATURES = { chat: tr`💬 Chat`, advice: tr`✨ Advice`, analysis: tr`📊 Analyses`, sort: tr`🪄 Sorting`, scan: tr`📷 Bill scanner` };
const byFeature = (rows) => Object.entries(rows.reduce((o, x) => { const f = (o[x.feature] ??= { requests: 0, tokens: 0, cost: 0 }); f.requests += x.requests; f.tokens += x.tokens; f.cost += x.cost; return o; }, {})).sort((a, b) => b[1].cost - a[1].cost);
function aiCharts(rows) {
  if (!rows.length) return tr`<p class="small soft">Nothing in the last 30 days. Daily counting starts with this version.</p>`;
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
function tenants() {
  const month = new Date().toISOString().slice(0, 7), all = usageOf(null, month), loading = !S.ai;
  if (loading) return tr`<h1>AI use by tenant</h1><p class="soft">Loading…</p>`;
  const list = S.accounts.map((u) => ({ u, x: usageOf(u.id, month) })).sort((a, b) => b.x.cost - a.x.cost || b.x.requests - a.x.requests || a.u.name.localeCompare(b.u.name));
  const widest = Math.max(1, ...list.map(({ x }) => x.cost)), active = list.filter(({ x }) => x.requests).length;
  const state = (u, x) => (u.blocked ? tr`AI off` : u.cap !== null && x.cost >= u.cap ? tr`Cost limit reached` : allowed(u) !== null && u.used >= allowed(u) ? tr`Requests used up` : '');
  return tr`<h1>AI use by tenant</h1><p class="soft">Every account is a separate tenant. You see how much AI they use, never what they ask.</p>
    <section class="card"><h2>This month</h2><div class="stats"><div><span class="soft small">Cost</span><b class="num">${dollars(all.cost)}</b></div><div><span class="soft small">Tokens</span><b class="num">${count(all.tokens)}</b></div><div><span class="soft small">Active tenants</span><b class="num">${tr`${active} of ${list.length}`}</b></div></div>
      ${S.ai.cap === null ? tr`<p class="small soft">No cost limit for all tenants together.</p>` : tr`<div><span class="track" style="display:block"><i class="k-expense" style="width:${Math.min(100, all.cost / Math.max(1, S.ai.cap) * 100)}%"></i></span><p class="small ${all.cost >= S.ai.cap ? 'error' : 'soft'}">${dollars(all.cost)} of the ${dollars(S.ai.cap)} limit for all tenants.</p></div>`}
      <button class="btn quiet" data-aicap>Set limit for all tenants</button></section>
    <section class="card"><h2>Last 30 days</h2>${aiCharts(S.ai.days)}</section>
    <section class="card list"><h2>Tenants</h2>${list.map(({ u, x }) => `<button class="tx row" data-tenant="${u.id}"><span class="grow"><span class="row"><span class="grow clip">${esc(u.name)}</span><b class="num">${dollars(x.cost)}</b></span>
      <span class="track" style="display:block;margin:6px 0"><i class="k-expense" style="width:${x.cost / widest * 100}%;${x.cost ? '' : 'min-width:0'}"></i></span>
      <span class="small soft">${tr`${count(x.requests)} requests, ${count(x.tokens)} tokens`}</span>${state(u, x) ? ` <span class="small error">· ${state(u, x)}</span>` : ''}</span><span class="soft" aria-hidden="true">›</span></button>`).join('')}</section>
    <p class="small soft">Costs are estimates in US dollars from the provider’s price list. The provider’s bill is what counts.</p>`;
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
  onSubmit($('form', sheet), async (f) => { await api('PUT', 'ai-limits', { everyone: true, cap: capOf(f.cap) }); sheet.close(); await loadAccounts(); toast(tr`Saved`); });
}
function tenantSheet(u) {
  const month = new Date().toISOString().slice(0, 7), x = usageOf(u.id, month), plus = u.admin || u.plan === 'plus';
  openSheet(tr`<form>${head(u.name)}<p class="soft">${planLine(u)}</p>
    <div class="stats"><div><span class="soft small">Cost</span><b class="num">${dollars(x.cost)}</b></div><div><span class="soft small">Requests</span><b class="num">${count(x.requests)}</b></div><div><span class="soft small">Per request</span><b class="num">${dollars(x.requests ? x.cost / x.requests : 0)}</b></div></div>
    ${u.admin ? tr`<p class="small soft">Admin accounts have no limits of their own. The limit for all tenants still applies.</p>` : tr`<section class="usage"><h3>Limits</h3>
      <label class="check"><input type="checkbox" name="on" ${u.blocked ? '' : 'checked'}>AI is allowed for this tenant</label>
      <label class="field">Requests per month (empty: ${plus ? tr`no limit` : tr`${S.data.ai.free}, as in Free`})<input name="allowance" inputmode="numeric" pattern="[0-9]*" autocomplete="off" value="${u.allowance ?? ''}"></label>
      ${capField(u.cap)}
      <p class="error" role="alert"></p><button class="btn" type="submit">Save limits</button>
      ${allowed(u) === null ? '' : tr`<button class="btn quiet" type="button" id="restart">Reset requests (${u.used} used)</button>`}
      <button class="btn quiet" type="button" id="tosub">Change plan</button></section>`}
    ${aiCharts(S.ai.days.filter((d) => d.id === u.id))}${usageTable(u)}</form>`);
  sheet.scrollTop = 0;
  if (u.admin) return;
  const done = async (text) => { sheet.close(); await loadAccounts(); toast(text); };
  onSubmit($('form', sheet), async (f) => {
    const n = String(f.allowance).trim();
    await api('PUT', 'ai-limits', { id: u.id, blocked: !f.on, allowance: n === '' ? null : Number(n), cap: capOf(f.cap) });
    await done(tr`Limits saved for ${u.name}`);
  });
  const again = $('#restart', sheet);
  if (again) again.onclick = () => attempt(async () => { await api('PUT', 'ai-limits', { id: u.id, restart: true }); await done(tr`Requests start again for ${u.name}`); });
  $('#tosub', sheet).onclick = () => accountSheet(u);
}
/* ---------- Stripe (admin) ---------- */
const HOOK = location.origin + '/api/stripe', PAID_PAGE = location.origin + '/?paid', EVENTS = ['checkout.session.completed', 'invoice.paid', 'customer.subscription.deleted'].join('<br>'), SECRET_NAME = 'STRIPE_WEBHOOK_SECRET', KEY_NAME = 'STRIPE_SECRET_KEY';
async function loadStripe() { S.stripe = await api('GET', 'pay-pages'); if (S.tab === 'payments') render(); }
function payments() {
  const p = S.stripe;
  if (!p) return tr`<h1>Stripe payments</h1><p class="soft">Loading…</p>`;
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
/** Same day n months on, or the last day of a shorter month; plus some days. */
function addMonths(date, n, days = 0) {
  const [y, m, d] = date.split('-').map(Number);
  return iso(new Date(y, m - 1 + n, Math.min(d, new Date(y, m + n, 0).getDate()) + days));
}
const allowed = (u) => u.allowance ?? (u.admin || u.plan === 'plus' ? null : S.data.ai.free);
function usageTable(u) {
  const months = S.usage.filter((x) => x.id === u.id), total = usageOf(u.id);
  return tr`<section class="usage"><h3>AI use</h3>${months.length ? tr`<div class="scroll"><table><thead><tr><th scope="col">Month</th><th scope="col">Requests</th><th scope="col">Tokens in</th><th scope="col">Tokens out</th><th scope="col">Cost</th></tr></thead><tbody>
    ${[...months.map((x) => [esc(monthName(x.month, { month: 'short', year: 'numeric' })), x]), ...(months.length > 1 ? [[tr`Total`, total]] : [])].map(([name, x]) => `<tr><td>${name}</td><td class="num">${count(x.requests)}</td><td class="num">${count(x.input)}</td><td class="num">${count(x.output)}</td><td class="num">${dollars(x.cost)}</td></tr>`).join('')}</tbody></table></div>` : tr`<p class="small soft">No AI use counted yet.</p>`}</section>`;
}
const passwordField = (label, user = '') => `<label class="field">${label}<input name="password" required minlength="8" maxlength="200" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" data-strength="${esc(user)}"><span class="strength" aria-live="polite"></span></label>`;
const nameField = tr`<label class="field">Username<input name="username" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>`;
const ownPassword = tr`<label class="field">Your own password<input type="password" name="password" required autocomplete="current-password"></label>`;
async function loadAccounts() { [S.accounts, S.usage, S.ai, S.stripe] = await Promise.all([api('GET', 'accounts'), api('GET', 'usage'), api('GET', 'ai-daily'), api('GET', 'pay-pages')]); if (['accounts', 'tenants'].includes(S.tab)) render(); }
/** Reloads the list and returns to the account, which may have changed. */
async function backTo(id, message) { await loadAccounts(); const a = S.accounts.find((x) => x.id === id); if (a) accountSheet(a); else sheet.close(); toast(message); }
function accountSheet(a) {
  const last = a.last;
  if (a.admin) { openSheet(tr`<div class="advice">${head(a.name)}<p class="soft">${planLine(a)}</p><p class="soft">This is an admin’s account. Manage its people on the More page.</p>${usageTable(a)}</div>`); return; }
  openSheet(tr`<div class="advice">${head(a.name)}<p class="soft">${planLine(a)}</p>
    <form id="planform"><h3>Plan</h3><label class="field">Plan for everyone in this account<select name="plan"><option value="auto" ${a.mode === 'auto' ? 'selected' : ''}>Automatic: Plus while they pay</option><option value="plus" ${a.mode === 'plus' ? 'selected' : ''}>✨ Plus, set by hand</option><option value="free" ${a.mode === 'free' ? 'selected' : ''}>Free, set by hand</option></select></label>
      <div id="untilbox"><label class="field">Last day of Plus (optional)<input type="date" name="until" min="${today()}" value="${a.given ? a.until ?? '' : ''}"></label>
        <div class="chips"><button type="button" data-more="1">+1 month</button><button type="button" data-more="12">+1 year</button><button type="button" data-more="0">No end date</button></div></div>
      <p class="small soft" id="planhint"></p>${a.subscribed ? tr`<p class="small error" id="stillpays">Their Stripe subscription keeps charging them. To stop it, take back the last payment below or cancel it in Stripe. A new payment switches Plus on again.</p>` : ''}
      <p class="error" role="alert"></p><button class="btn" type="submit">Save plan</button></form>
    <section class="usage"><h3>Last payment</h3>${last ? tr`<p>${money(last.amount, last.currency)} on ${esc(shortDate(last.date))}<br><span class="small soft">Pays for Plus until ${esc(shortDate(last.until))}</span></p><button class="btn quiet" type="button" id="revert">Take back this payment</button>` : tr`<p class="small soft">No Stripe payments yet.</p>`}</section>
    <section class="usage"><h3>People</h3>${a.people.map((p) => `<button class="tx row" type="button" data-p="${p.id}"><span class="grow clip">${esc(p.username)}</span><span class="soft small">${p.owner ? tr`Owner` : ''}</span><span class="soft" aria-hidden="true">›</span></button>`).join('')}<button class="btn quiet" type="button" id="addp">Add person</button></section>
    <section class="usage"><h3>Account</h3><button class="btn quiet" type="button" id="toai">🤖 AI use and limits</button><button class="btn quiet" type="button" id="rename">Rename</button><button class="btn danger" type="button" id="rm">Delete account</button></section></div>`);
  sheet.scrollTop = 0;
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
  sheet.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => personSheet(a.people.find((p) => p.id === b.dataset.p), a); });
  $('#addp', sheet).onclick = () => addPersonSheet(a);
  $('#toai', sheet).onclick = () => tenantSheet(a);
  $('#rename', sheet).onclick = () => {
    openSheet(tr`<form>${head(tr`Rename`)}<label class="field">Account name<input name="name" required maxlength="60" value="${esc(a.name)}"></label><p class="error" role="alert"></p><button class="btn" type="submit">Save</button></form>`);
    onSubmit($('form', sheet), async (f) => { await api('PUT', 'accounts', { id: a.id, name: f.name }); await backTo(a.id, tr`Saved`); });
  };
  $('#rm', sheet).onclick = () => {
    openSheet(tr`<form>${head(tr`Delete ${a.name}?`)}<p>This permanently deletes the account, the logins of everyone in it and all their payments, categories and goals. It can’t be undone.</p>${a.subscribed ? tr`<p class="error">They pay through Stripe. Cancel their subscription first, or they keep being charged.</p>` : ''}
      ${ownPassword}<p class="error" role="alert"></p><button class="btn" type="submit">Delete account</button></form>`);
    onSubmit($('form', sheet), async (f) => { await api('DELETE', 'accounts', { id: a.id, password: f.password }); sheet.close(); await loadAccounts(); toast(tr`${a.name} deleted`); });
  };
}
function revertSheet(a) {
  const p = a.last, can = S.stripe?.refunds, sum = money(p.amount, p.currency);
  openSheet(tr`<form>${head(tr`Take back this payment`)}<p>${esc(a.name)} paid ${sum} on ${esc(shortDate(p.date))}. It will no longer count, so Plus ends unless an earlier payment or your own setting still covers today.</p>
    ${can ? tr`<label class="check"><input type="checkbox" name="refund" checked>Refund ${sum} through Stripe</label><label class="check"><input type="checkbox" name="stop" ${p.ended ? '' : 'checked'}>Cancel the subscription, so they aren’t charged again</label><p class="small soft">A refund can’t be undone.</p>`
      : tr`<p class="error">This does not return the money or stop future charges: refunds aren’t connected yet. Do both in your Stripe dashboard. The Stripe payments page explains how to connect them.</p>`}
    ${ownPassword}<p class="error" role="alert"></p><button class="btn" type="submit">Take back payment</button></form>`);
  onSubmit($('form', sheet), async (f) => {
    const out = await api('POST', 'revert', { id: a.id, payment: p.id, refund: !!f.refund, stop: !!f.stop, password: f.password });
    await backTo(a.id, out.refunded ? tr`${sum} refunded` : tr`Payment taken back`);
    if (out.problem) alert(tr`The payment was taken back, but the subscription could not be cancelled. Cancel it in Stripe. Stripe says: ${out.problem}`);
  });
}
function addAccountSheet() {
  openSheet(tr`<form>${head(tr`Add account`)}
    <label class="field">Account name, for example a family or company<input name="name" maxlength="60" autocomplete="off"></label>${nameField}
    ${passwordField(tr`Password (at least 8 characters)`)}
    <label class="field">Main currency<select name="currency">${CURRENCIES.map((c) => `<option ${c === S.data.user.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <p class="small soft">This person becomes the owner and can add others. Give them the username and password.</p>
    <p class="error" role="alert"></p><button class="btn" type="submit">Add account</button></form>`);
  onSubmit($('form', sheet), async (f) => { await api('POST', 'accounts', f); sheet.close(); await loadAccounts(); toast(tr`${f.name.trim() || f.username.trim().toLowerCase()} added`); });
}
/** Used by an admin (with an account) and by an account's owner (without). */
function addPersonSheet(a) {
  openSheet(tr`<form>${head(tr`Add person`)}<p class="soft">They will see and edit all the money in ${esc(a ? a.name : tr`this account`)}.</p>${nameField}${passwordField(tr`Password (at least 8 characters)`)}
    <p class="small soft">Give them the username and password. They can change the password under More.</p>
    <p class="error" role="alert"></p><button class="btn" type="submit">Add person</button></form>`);
  $('[name=username]', sheet).focus();
  onSubmit($('form', sheet), async (f) => {
    const done = tr`${f.username.trim().toLowerCase()} added`;
    if (a) { await api('POST', 'users', { ...f, account: a.id }); await backTo(a.id, done); }
    else { await api('POST', 'people', f); sheet.close(); await refresh(); toast(done); }
  });
}
function personSheet(p, a) {
  const route = a ? 'users' : 'people', done = async (message) => { if (a) await backTo(a.id, message); else { sheet.close(); await refresh(); toast(message); } };
  openSheet(tr`<form>${head(p.username)}${passwordField(tr`New password (at least 8 characters)`, p.username)}
    <p class="small soft">This logs them out everywhere. Give them the new password yourself.</p>
    <p class="error" role="alert"></p><button class="btn" type="submit">Change password</button>
    ${a && !p.owner ? tr`<button class="btn quiet" type="button" id="own">Make owner</button>` : ''}
    ${p.owner ? tr`<p class="small soft">The owner can’t be removed. Make someone else the owner first, or delete the account.</p>` : tr`<button class="btn danger" type="button" id="rm">Remove person</button>`}</form>`);
  onSubmit($('form', sheet), async (f) => { await api('PUT', route, { id: p.id, password: f.password }); await done(tr`Password changed for ${p.username}`); });
  if ($('#own', sheet)) $('#own', sheet).onclick = () => attempt(async () => { await api('PUT', 'users', { id: p.id, owner: true }); await done(tr`${p.username} is now the owner`); });
  if ($('#rm', sheet)) $('#rm', sheet).onclick = () => {
    openSheet(tr`<form>${head(tr`Remove ${p.username}?`)}<p>They can no longer log in. The account keeps all its data.</p>${ownPassword}
      <p class="error" role="alert"></p><button class="btn" type="submit">Remove person</button></form>`);
    onSubmit($('form', sheet), async (f) => { await api('DELETE', route, { id: p.id, password: f.password }); await done(tr`${p.username} removed`); });
  };
}

/* ---------- Revolut import ---------- */
function importer() {
  if (!S.review) {
    return tr`<h1>Import from Revolut</h1><section class="card">
      <ol style="margin:0;padding-left:20px"><li>In Revolut, open your account and tap Statement.</li><li>Choose Excel and the dates you want.</li><li>Save the file, then pick it here.</li></ol>
      <div><input type="file" id="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"><label class="btn filebtn" for="file">Choose file</label></div>
      <p class="error" id="fileerr" role="alert"></p>
      <p class="small soft">You check everything before it is saved. The file itself is read on your device and is not uploaded.</p></section>`;
  }
  const { groups, skipped } = S.review;
  const n = groups.reduce((x, g) => x + (g.pick === 'skip' ? 0 : g.items.length), 0);
  const notes = [skipped.unfinished && tr`${skipped.unfinished} unfinished or reversed`, skipped.savings && tr`${skipped.savings} savings-side copies`].filter(Boolean);
  return tr`<h1>Check before saving</h1><p class="soft">Payments to the same place are grouped. Fix any category now and it is remembered next time.${notes.length ? tr` Left out: ${notes.join(', ')}.` : ''}</p>
    ${S.data.ai.available && groups.some(canSort) ? tr`<button class="btn quiet" data-ai="sortimport">🪄 Sort ${groups.filter(canSort).length} new shops with AI</button>` : ''}
    <section class="card list">${groups.map((g, i) => tr`<div class="group ${g.pick === 'skip' ? 'skip' : ''}"><div class="row"><span class="grow"><span class="clip" style="display:block">${esc(g.name)}</span>
      <span class="small soft">${g.items.length === 1 ? g.items[0].date : tr`${g.items.length} payments`}</span></span><b class="num">${g.sum > 0 ? '+' : ''}${money(g.sum, g.currency)}</b></div>
      <select data-group="${i}" aria-label="Category for ${esc(g.name)}">${options(g)}</select></div>`).join('')}</section>
    <div class="sticky two"><button class="btn quiet" id="cancel">Cancel</button><button class="btn" id="save" ${n ? '' : 'disabled'}>Save ${n}</button></div>`;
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
  const rules = new Map(S.data.rules.map((r) => [r.merchant, r]));
  const groups = new Map(), english = S.data.categories.map((c) => ({ ...c, name: storedName(c.name) }));
  for (const it of items) {
    const s = suggest(it, rules, english);
    const pick = s.skip ? 'skip' : `${s.kind}:${s.category_id ?? ''}`;
    const key = [it.merchant, it.value > 0, it.currency, pick].join('|');
    if (!groups.has(key)) groups.set(key, { name: it.description, currency: it.currency, pick, items: [], sum: 0 });
    const g = groups.get(key); g.items.push(it); g.sum += it.value;
  }
  const loose = (g) => /^(expense|income):$/.test(g.pick);
  S.review = { skipped, batch: crypto.randomUUID(), groups: [...groups.values()].sort((a, b) => loose(b) - loose(a) || Math.abs(b.sum) - Math.abs(a.sum)) };
}
async function saveImport() {
  const { groups, batch } = S.review;
  const rows = groups.filter((g) => g.pick !== 'skip').flatMap((g) => {
    const [kind, id] = g.pick.split(':');
    const own = kind === 'own', as = (it) => (own ? (it.value < 0 ? 'expense' : 'income') : kind);
    return g.items.map((it) => ({ own, kind: as(it), category_id: id || null, amount: storedAmount(as(it), it.value), currency: it.currency, date: it.date, note: it.description, merchant: it.merchant, key: it.key }));
  });
  let added = 0, skipped = 0, paired = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const r = await api('POST', 'import', { batch, rows: rows.slice(i, i + 1000) });
    added += r.added; skipped += r.skipped; paired += r.paired;
  }
  S.review = null; S.tab = 'overview'; S.filter = null;
  S.month = rows.reduce((m, r) => (r.date > m ? r.date : m), '').slice(0, 7);
  await refresh();
  scrollTo(0, 0);
  toast(added ? tr`${added} saved${skipped ? tr`, ${skipped} already there` : ''}${paired ? tr`, ${paired} between your accounts cancelled out` : ''}` : tr`Everything in this file was already saved`,
    added && tr`Undo`, async () => { await api('DELETE', 'import', { id: batch }); await refresh(); });
}

/* ---------- sheets ---------- */
function openSheet(html) {
  sheet.innerHTML = html;
  if (!sheet.open) sheet.showModal();
  $('.close', sheet).onclick = () => sheet.close();
}
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
const head = (t) => tr`<div class="head"><h2>${esc(t)}</h2><button type="button" class="close" aria-label="Close">×</button></div>`;

const EMOJI = [['🐶', /pet|dog|cat|vet/], ['👶', /kid|child|baby|school/], ['🎁', /gift|present|birthday/], ['☕', /coffee|cafe/], ['🍺', /beer|bar|drink|alcohol/], ['🚗', /car|auto/], ['⛽', /fuel|petrol|gas/], ['🏠', /home|house|rent|mortgage/], ['💡', /electric|bill|util/], ['📱', /phone|mobile/], ['🌐', /internet|web|hosting/], ['✈️', /travel|trip|holiday|vacation|flight/], ['💇', /hair|beauty|barber/], ['👕', /cloth|shoes|fashion/], ['🏋️', /gym|sport|fitness/], ['📚', /book|course|study|education/], ['💊', /health|doctor|pharm|medic/], ['🛠️', /repair|tool|renov/], ['🎮', /game/], ['🎵', /music/], ['🛡️', /insur/], ['🏦', /bank|loan|tax|debt/], ['🍔', /food|lunch|dinner|restaurant/], ['🛒', /grocer|market/], ['💍', /wedding/], ['💼', /salary|work|job|business/], ['🚬', /smok|cigar|vape/], ['❤️', /charity|donat/],
  ['🐶', /соба|кош|питом|ветерин/], ['👶', /дет|ребен|ребён|школ|садик/], ['🎁', /подар/], ['☕', /кофе/], ['🚗', /машин|авто/], ['⛽', /бензин|топлив/], ['🏠', /дом|квартир|аренд|ипотек/], ['💡', /свет|электр|коммун/], ['📱', /телефон|связь/], ['🌐', /интернет/], ['✈️', /отпуск|путеш|поездк/], ['💇', /красот|парикмах/], ['👕', /одежд|обув/], ['🏋️', /спорт|фитнес/], ['📚', /книг|курс|учеб|учёб|образов/], ['💊', /здоров|врач|лекар|аптек/], ['🛠️', /ремонт/], ['🎮', /игр/], ['🏦', /кредит|налог|долг/], ['🍔', /еда|обед|ужин|ресторан/], ['🛒', /продукт/], ['💼', /зарплат|работ/]];
const guessEmoji = (name, kind) => EMOJI.find(([, re]) => re.test(name.toLowerCase()))?.[0] ?? { expense: '🏷️', income: '➕', saving: '💰' }[kind];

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
      ${creating ? tr`<div class="newcat"><div class="line1"><input id="ce" aria-label="Emoji" maxlength="16" value="${guessEmoji('', d.kind)}"><input id="cn" aria-label="Name" maxlength="40" placeholder="${d.kind === 'expense' ? tr`Where does it go?` : tr`Name`}" autocomplete="off"><button type="button" class="btn" id="cadd">Add</button></div></div>` : ''}
      ${d.kind === 'income' ? '' : `<label class="check"><input type="checkbox" id="back" ${back ? 'checked' : ''}>${d.kind === 'saving' ? tr`Taking money out of savings` : tr`This is a refund`}</label>`}</div>`;
    pick.querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => { d.category_id = d.category_id === b.dataset.c ? null : b.dataset.c; draw(); }; });
    const box = $('#back', pick); if (box) box.onchange = () => { back = box.checked; };
    if (!creating) $('.new', pick).onclick = () => { creating = true; draw(); $('#cn', pick).focus(); };
    else {
      const name = $('#cn', pick), emoji = $('#ce', pick);
      let touched = false;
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
    const r = await api(t ? 'PUT' : 'POST', 'transactions', body);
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
    <div style="display:grid;grid-template-columns:72px minmax(0,1fr);gap:12px"><label class="field">Emoji<input name="emoji" maxlength="16" style="text-align:center" value="${esc(c?.emoji ?? guessEmoji('', kind))}"></label>
    <label class="field">Name<input name="name" maxlength="40" required autocomplete="off" value="${esc(c?.name)}"></label></div>
    ${what ? tr`<label class="field">${what} in ${esc(S.data.user.currency)} (optional)<input name="goal" inputmode="decimal" autocomplete="off" value="${c?.goal ? (c.goal / 100).toFixed(2) : ''}"></label>` : ''}
    <p class="error" role="alert"></p><button class="btn" type="submit">Save</button>${c ? tr`<button type="button" class="btn danger" id="rm">Delete category</button>` : ''}</form>`);
  const form = $('form', sheet);
  // form.name is the form's own attribute, so fields are looked up by selector.
  const name = $('[name=name]', form), emoji = $('[name=emoji]', form);
  let touched = !!c;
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

function passwordSheet(del) {
  openSheet(tr`<form>${head(del ? (S.data.user.owner ? tr`Delete account` : tr`Remove my login`) : tr`Change password`)}
    ${del && !S.data.user.owner ? tr`<p>This removes only your login. The account and its data stay with the owner.</p>` : del ? tr`<p>This permanently deletes your account, everything in it and the logins of everyone who shares it. It can’t be undone. Download your data first if you want a copy.</p>${S.data.pay.subscribed ? tr`<p class="error">Cancel your Plus subscription first. Deleting the account does not stop Stripe’s charges.</p>` : ''}` : ''}
    <input type="hidden" name="username" value="${esc(S.data.user.username)}" autocomplete="username">
    <label class="field">Current password<input type="password" name="current" required autocomplete="current-password"></label>
    ${del ? '' : tr`<label class="field">New password (at least 8 characters)<input type="password" name="next" required minlength="8" autocomplete="new-password" data-strength="${esc(S.data.user.username)}"><span class="strength" aria-live="polite"></span></label>`}
    <p class="error" role="alert"></p><button class="btn" type="submit">${del ? (S.data.user.owner ? tr`Delete everything` : tr`Remove my login`) : tr`Change password`}</button></form>`);
  onSubmit($('form', sheet), async (f) => {
    if (del) { await api('DELETE', 'account', { password: f.current }); S.data = null; S.auth = 'signup'; sheet.close(); render(); toast(tr`Account deleted`); }
    else { await api('PUT', 'password', f); sheet.close(); toast(tr`Password changed. Other devices were logged out.`); }
  });
}

/* ---------- landing ---------- */
function renderLanding() {
  const up = S.auth === 'signup';
  app.innerHTML = tr`<main class="landing"><div class="brand"><img src="/icon-192.png" alt="">Moneytrail<div class="seg langs" role="group" aria-label="Language">${langButtons()}</div></div>
    <div class="split"><div class="pitch"><h1>See where your money goes</h1>
      <p class="soft">Note what you spend in a few seconds, or bring in your Revolut statement and let it sort itself.</p>
      <ul><li style="--c:var(--out)">Your own categories, with monthly limits</li><li style="--c:var(--in)">Income and what is left over each month</li><li style="--c:var(--save)">Savings goals you can watch fill up</li></ul></div>
    <section class="card"><div class="seg" role="group" aria-label="Account"><button data-auth="signup" aria-pressed="${up}">Create account</button><button data-auth="login" aria-pressed="${!up}">Log in</button></div>
      <form><label class="field">${up ? tr`Choose a username` : tr`Username`}<input name="username" required autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="username"></label>
      <label class="field">Password${up ? tr` (at least 8 characters)` : ''}<input name="password" type="password" required ${up ? 'minlength="8" data-strength=""' : ''} autocomplete="${up ? 'new-password' : 'current-password'}"><span class="strength" aria-live="polite"></span></label>
      ${up ? tr`<label class="field">Main currency<select name="currency">${CURRENCIES.map((c) => `<option>${c}</option>`).join('')}</select></label>` : ''}
      <p class="error" role="alert"></p><button class="btn" type="submit">${up ? tr`Create account` : tr`Log in`}</button>
      ${up ? tr`<p class="small soft">Keep your password safe. There is no email reset yet.</p>` : ''}</form></section></div>
    <h2>Plans</h2>${PLANS()}<p class="small soft">You start with Free. Plus is optional. <a href="/privacy.html">Privacy</a></p></main>`;
  app.querySelectorAll('[data-auth]').forEach((b) => { b.onclick = () => { S.auth = b.dataset.auth; renderLanding(); }; });
  onSubmit($('form', app), async (f) => {
    await api('POST', S.auth, f);
    localStorage.setItem('known', '1');
    Object.assign(S, { tab: 'overview', month: today().slice(0, 7), filter: null, review: null, accounts: null, usage: [], ai: null, stripe: null, chat: [], analyses: {} });
    await refresh();
  });
}

/* ---------- events ---------- */
document.addEventListener('input', (e) => {
  const form = e.target.form, field = form && $('[data-strength]', form);
  if (!field || (e.target !== field && e.target.name !== 'username')) return;
  const level = strength(field.value, field.dataset.strength || $('[name=username]', form)?.value);
  const label = $('.strength', form);
  label.dataset.level = field.value ? level : '';
  label.textContent = field.value ? [tr`Too easy to guess`, tr`Fair password`, tr`Good password`, tr`Strong password`][level] : '';
});
app.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b?.dataset.lang) { if (b.dataset.lang !== LANG) setLang(b.dataset.lang); return; }
  if (!b || !S.data) return;
  const d = b.dataset;
  if ('add' in d) txSheet(null, S.tab === 'activity' && S.filter && catOf(S.filter) ? { kind: catOf(S.filter).kind, category_id: S.filter } : {});
  else if (d.tab) { S.tab = d.tab; S.filter = null; render(); scrollTo(0, 0); if (['accounts', 'tenants'].includes(d.tab)) attempt(loadAccounts); if (d.tab === 'payments') attempt(loadStripe); }
  else if (d.month) attempt(() => setMonth(shift(S.month, +d.month)));
  else if (d.goto) attempt(() => setMonth(d.goto));
  else if (d.cur) { S.cur = d.cur; render(); }
  else if (d.filter) { S.filter = d.filter; S.tab = 'activity'; render(); scrollTo(0, 0); }
  else if ('clear' in d) { S.filter = null; render(); }
  else if (d.tx) { const t = S.tx.find((x) => x.id === d.tx); (t.own ? ownSheet : txSheet)(t); }
  else if (d.chatadd) {
    const [i, k] = d.chatadd.split('.').map(Number), a = S.chat[i].add[k];
    b.disabled = true;
    attempt(async () => {
      try { await api('POST', 'transactions', { ...a, currency: S.data.user.currency }); a.done = true; await refresh(); toast(tr`Saved`); }
      finally { b.disabled = !!a.done; }
    });
  } else if ('plans' in d) plansSheet();
  else if (d.analysis) attempt(() => analysisSheet(d.analysis));
  else if (d.advice) attempt(() => adviceSheet(d.advice));
  else if ('salary' in d) attempt(salarySheet);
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
  else if ('aicap' in d) allCapSheet();
  else if (d.tenant) tenantSheet(S.accounts.find((a) => a.id === d.tenant));
  else if (d.account) accountSheet(S.accounts.find((a) => a.id === d.account));
  else if (d.person) personSheet(S.data.people.find((p) => p.id === d.person));
  else if (d.save) txSheet(null, { kind: 'saving', category_id: d.save });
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
  payments() {
    const form = $('#stripeform');
    if (!form) return;
    onSubmit(form, async (f) => { await api('PUT', 'pay-pages', { month: f.month.trim() || null, year: f.year.trim() || null, portal: f.portal.trim() || null }); await loadStripe(); toast(tr`Saved`); });
    $('#copyhook').onclick = () => attempt(async () => { await navigator.clipboard.writeText(HOOK); toast(tr`Copied`); });
  },
  chat: wireChat,
  accounts() { if (S.accounts) $('#addaccount').onclick = addAccountSheet; },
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
    $('#cancel').onclick = () => { S.review = null; render(); };
    $('#save').onclick = async (e) => { e.target.disabled = true; await attempt(saveImport); e.target.disabled = false; };
  },
  more() {
    $('#currency').onchange = (e) => attempt(async () => { await api('PUT', 'settings', { currency: e.target.value }); S.cur = e.target.value; await refresh(); toast(tr`Saved`); });
    $('#pw').onclick = () => passwordSheet(false);
    if ($('#addperson')) $('#addperson').onclick = () => addPersonSheet(null);
    $('#del').onclick = () => passwordSheet(true);
    $('#logout').onclick = () => attempt(async () => { await api('POST', 'logout', {}); S.data = null; S.auth = 'login'; render(); });
    $('#export').onclick = () => attempt(async () => {
      const all = await api('GET', 'transactions', null, '?month=all');
      // A leading apostrophe stops spreadsheets from running imported text as a formula.
      const cell = (x) => `"${String(x ?? '').replace(/^(?=[=+@\t]|-\D)/, "'").replace(/"/g, '""')}"`;
      const csv = [[tr`Date`, tr`Type`, tr`Category`, tr`Amount`, tr`Currency`, tr`Note`], ...all.map((t) => [t.date, t.own ? tr`Between own accounts` : KIND[t.kind], catOf(t.category_id)?.name, (t.amount / 100).toFixed(2), t.currency, t.note])].map((r) => r.map(cell).join(',')).join('\r\n');
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv' })), download: `moneytrail-${today()}.csv` });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  },
};

document.documentElement.lang = LANG;
// Only strictly necessary storage is used, so this informs and does not ask for consent.
if (!localStorage.getItem('notice')) {
  const box = $('#notice');
  box.innerHTML = tr`<div><p class="small"><b>🍪 Cookies.</b> This app uses one necessary cookie, <b>session</b>: it keeps you logged in, lasts up to 180 days and is set only by this app. Your browser also remembers your language. No tracking, no ads. <a href="/privacy.html${LANG === 'ru' ? '#cookies-ru' : '#cookies'}">Details</a></p><button class="btn quiet">Got it</button></div>`;
  box.hidden = false;
  $('button', box).onclick = () => { localStorage.setItem('notice', '1'); box.remove(); };
}
if (localStorage.getItem('known')) S.auth = 'login';
refresh().then(() => { if (new URLSearchParams(location.search).has('paid')) { history.replaceState(null, '', '/'); toast(S.data.user.paid ? tr`Thank you! Plus is on.` : tr`Thank you! Plus switches on in a minute or so.`); if (!S.data.user.paid) setTimeout(() => attempt(refresh), 20000); }
  if (location.hash === '#add') { history.replaceState(null, '', '/'); txSheet(null); } })
  .catch((e) => { if (e.status !== 401) app.innerHTML = tr`<p class="loading">${esc(T(e.message))}<br><button class="link">Try again</button></p>`, $('button', app).onclick = () => location.reload(); });
