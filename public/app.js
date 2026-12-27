import { parseCsv, parseXlsx, readStatement, suggest, storedAmount, toCents } from './revolut.js';

const $ = (s, el = document) => el.querySelector(s);
const app = $('#app'), sheet = $('#sheet'), toastEl = $('#toast');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const KIND = { expense: 'Spent', income: 'Income', saving: 'Saved' };
const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'PLN', 'SEK', 'NOK', 'DKK', 'CZK', 'HUF', 'RON', 'BGN', 'UAH', 'AUD', 'CAD', 'MUR'];
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => iso(new Date());
const shift = (month, n) => { const [y, m] = month.split('-').map(Number); return iso(new Date(y, m - 1 + n, 1)).slice(0, 7); };
const monthName = (m, o = { month: 'long', year: 'numeric' }) => new Date(`${m}-01T12:00`).toLocaleDateString(undefined, o);
const dayName = (d) => d === today() ? 'Today' : new Date(`${d}T12:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

const S = { data: null, tab: 'overview', month: today().slice(0, 7), cur: 'EUR', tx: [], filter: null, review: null, auth: 'signup' };

function money(cents, cur = S.cur) {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(cents / 100); }
  catch { return `${(cents / 100).toFixed(2)} ${cur}`; }
}
async function api(method, route, body, query = '') {
  let res;
  try {
    res = await fetch(`/api/${route}${query}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch { throw new Error('No connection. Check your internet and try again.'); }
  const out = await res.json().catch(() => ({ error: 'Something went wrong. Please try again.' }));
  if (res.status === 401 && route !== 'login') { S.data = null; if (sheet.open) sheet.close(); render(); }
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}
let toastTimer;
function toast(text, action, run) {
  toastEl.innerHTML = `<span>${esc(text)}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
  if (action) $('button', toastEl).onclick = () => { toastEl.classList.remove('on'); attempt(run); };
  toastEl.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('on'), action ? 7000 : 3500);
}
const attempt = async (fn) => { try { await fn(); } catch (e) { toast(e.message); } };

/** Wires a form: disables its submit button while running and shows errors in place. */
function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('[type=submit]', form), err = $('.error', form);
    btn.disabled = true; err.textContent = '';
    try { await fn(Object.fromEntries(new FormData(form))); }
    catch (x) { err.textContent = x.message; }
    btn.disabled = false;
  });
}

async function refresh() {
  const [data, tx] = await Promise.all([api('GET', 'bootstrap'), api('GET', 'transactions', null, `?month=${S.month}`)]);
  if (!S.data) S.cur = data.user.currency;
  S.data = data; S.tx = tx;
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
  app.innerHTML = `<main>${{ overview, activity, categories, more, importer }[S.tab]()}</main>
    <nav class="bar"><div>${tab('overview', 'Overview')}${tab('activity', 'Activity')}
    <button class="add" data-add aria-label="Add money in or out">${svg('add')}</button>
    ${tab('categories', 'Categories')}${tab('more', 'More')}</div></nav>`;
  wire[S.tab]?.();
}
const monthHeader = () => `<div class="month"><button data-month="-1" aria-label="Previous month">‹</button>
  <h1>${esc(monthName(S.month))}</h1>
  <button data-month="1" aria-label="Next month" ${S.month >= today().slice(0, 7) ? 'disabled' : ''}>›</button></div>`;
function currencyTabs() {
  const list = [...new Set([S.data.user.currency, S.cur, ...S.data.totals.map((t) => t.currency)])];
  return list.length < 2 ? '' : `<div class="seg" role="group" aria-label="Currency">${list.map((c) =>
    `<button data-cur="${esc(c)}" aria-pressed="${c === S.cur}">${esc(c)}</button>`).join('')}</div>`;
}

function overview() {
  const inn = monthKind(S.month, 'income'), out = monthKind(S.month, 'expense'), saved = monthKind(S.month, 'saving');
  const left = inn - out - saved;
  if (!S.data.totals.length) {
    return `${monthHeader()}<section class="card"><h2>Nothing here yet</h2>
      <p class="soft">Tap + to note something you spent, or bring in your Revolut history to see where the money went.</p>
      <div class="two"><button class="btn" data-add>Add spending</button><button class="btn quiet" data-tab="importer">Import Revolut</button></div></section>`;
  }
  return `${monthHeader()}${currencyTabs()}
    <section class="card"><div><p class="soft">${left < 0 ? 'Overspent by' : 'Left over'}</p>
      <p class="left-over num">${money(Math.abs(left))}</p></div>
      <div class="stats">${[['income', 'In', inn], ['expense', 'Out', out], ['saving', 'Saved', saved]].map(([k, l, n]) =>
        `<div><span class="soft small"><i class="dot k-${k}"></i>${l}</span><b class="num clip">${money(n)}</b></div>`).join('')}</div></section>
    ${whereItWent(out)}${goals()}${trend()}`;
}
function whereItWent(out) {
  const home = S.cur === S.data.user.currency;
  const rows = S.data.totals.filter((t) => t.month === S.month && t.currency === S.cur && t.kind === 'expense').sort((a, b) => b.sum - a.sum);
  if (!rows.length) return `<section class="card"><h2>Where it went</h2><p class="soft">No spending in ${esc(monthName(S.month, { month: 'long' }))}.</p></section>`;
  const max = Math.max(...rows.map((r) => r.sum), 1);
  return `<section class="card"><h2>Where it went</h2><div>${rows.map((r) => {
    const c = catOf(r.category_id), limit = home && c?.goal;
    const note = limit ? (r.sum > limit ? `${money(r.sum - limit)} over the ${money(limit)} limit` : `${money(limit - r.sum)} left of ${money(limit)}`)
      : `${out > 0 ? Math.round(r.sum / out * 100) : 0}% of spending`;
    return `<button class="cat" data-filter="${r.category_id ?? 'none'}"><span class="emoji">${esc(c?.emoji ?? '❔')}</span>
      <span class="top"><span class="clip">${esc(c?.name ?? 'Uncategorised')}</span><b class="num">${money(r.sum)}</b></span>
      <span><span class="track" style="display:block"><i class="k-expense" style="width:${Math.max(0, r.sum / max * 100)}%"></i></span>
      <span class="small ${limit && r.sum > limit ? 'error' : 'soft'}">${note}</span></span></button>`;
  }).join('')}</div></section>`;
}
function goals() {
  const list = S.data.categories.filter((c) => c.kind === 'saving');
  const home = S.cur === S.data.user.currency;
  return `<section class="card"><h2>Savings</h2><div>${list.map((c) => {
    const sum = total((t) => t.category_id === c.id), goal = home && c.goal;
    return `<button class="cat" data-save="${c.id}"><span class="emoji">${esc(c.emoji)}</span>
      <span class="top"><span class="clip">${esc(c.name)}</span><b class="num">${money(sum)}</b></span>
      <span>${goal ? `<span class="track" style="display:block"><i class="k-saving" style="width:${Math.min(100, Math.max(0, sum / goal * 100))}%"></i></span>` : ''}
      <span class="small soft">${goal ? (sum >= goal ? `Goal of ${money(goal)} reached` : `${money(goal - sum)} to go to ${money(goal)}`) : 'Tap to put money aside'}</span></span></button>`;
  }).join('') || '<p class="soft">Create a goal and put money aside for it.</p>'}</div>
  <button class="btn quiet" data-newcat="saving">New savings goal</button></section>`;
}
function trend() {
  const months = Array.from({ length: 6 }, (_, i) => shift(today().slice(0, 7), i - 5));
  const max = Math.max(1, ...months.flatMap((m) => [monthKind(m, 'income'), monthKind(m, 'expense')]));
  const col = (k, n) => `<i class="k-${k}" style="height:${Math.max(0, n / max * 100)}%"></i>`;
  return `<section class="card"><div class="row"><h2 class="grow">Last 6 months</h2>
    <span class="small soft"><i class="dot k-income"></i>In</span><span class="small soft"><i class="dot k-expense"></i>Out</span></div>
    <div class="trend">${months.map((m) => {
      const a = monthKind(m, 'income'), b = monthKind(m, 'expense'), tip = `${monthName(m)}: in ${money(a)}, out ${money(b)}`;
      return `<button data-goto="${m}" aria-pressed="${m === S.month}" title="${esc(tip)}" aria-label="${esc(tip)}"><span class="cols">${col('income', a)}${col('expense', b)}</span>${esc(monthName(m, { month: 'short' }))}</button>`;
    }).join('')}</div></section>`;
}

function activity() {
  const f = S.filter;
  const list = S.tx.filter((t) => t.currency === S.cur && (!f || (t.category_id ?? 'none') === f && (f !== 'none' || t.kind === 'expense')));
  const days = Map.groupBy ? Map.groupBy(list, (t) => t.date) : list.reduce((m, t) => m.set(t.date, [...(m.get(t.date) ?? []), t]), new Map());
  const loose = S.tx.filter((t) => t.kind === 'expense' && !t.category_id && t.currency === S.cur).length;
  return `${monthHeader()}${currencyTabs()}
    ${f ? `<div class="card row" style="display:flex"><span class="grow clip">${esc(f === 'none' ? '❔ Uncategorised' : `${catOf(f)?.emoji} ${catOf(f)?.name}`)} · <b class="num">${money(list.reduce((n, t) => n + t.amount, 0))}</b></span><button class="link" data-clear>Show all</button></div>`
      : loose ? `<button class="btn quiet" data-filter="none">Sort ${loose} uncategorised</button>` : ''}
    ${[...days].map(([d, txs]) => `<h2 class="day">${esc(dayName(d))}</h2><section class="card list">${txs.map(txRow).join('')}</section>`).join('')
      || '<section class="card"><p class="soft">Nothing recorded this month.</p></section>'}
    <button class="btn quiet" data-tab="importer">Import Revolut statement</button>`;
}
function txRow(t) {
  const c = catOf(t.category_id), name = c?.name ?? (t.kind === 'income' ? 'Income' : t.kind === 'saving' ? 'Savings' : 'Uncategorised');
  const shown = t.kind === 'income' ? t.amount : -t.amount;
  return `<button class="tx row" data-tx="${t.id}"><span class="emoji">${esc(c?.emoji ?? { income: '➕', saving: '💰' }[t.kind] ?? '❔')}</span>
    <span class="grow"><span class="clip" style="display:block">${esc(t.note || name)}</span>${t.note ? `<span class="small soft clip" style="display:block">${esc(name)}</span>` : ''}</span>
    <b class="num"><i class="dot k-${t.kind}"></i>${shown > 0 ? '+' : ''}${money(shown, t.currency)}</b></button>`;
}

function categories() {
  const block = (kind, title, hint) => `<section class="card"><div><h2>${title}</h2><p class="small soft">${hint}</p></div><div>${cats(kind).map((c) =>
    `<button class="tx row" data-cat="${c.id}"><span class="emoji">${esc(c.emoji)}</span><span class="grow clip">${esc(c.name)}</span>
     <span class="soft small num">${c.goal ? `${kind === 'saving' ? 'goal' : 'limit'} ${money(c.goal, S.data.user.currency)}` : 'Edit'}</span></button>`).join('')}</div>
     <button class="btn quiet" data-newcat="${kind}">New</button></section>`;
  return `<h1>Categories</h1>${block('expense', 'Where money goes', 'Set a monthly limit on any of these to see how much is left.')}
    ${block('income', 'Where money comes from', 'Salary, refunds, gifts and so on.')}${block('saving', 'Savings goals', 'Set a target to see how far you have to go.')}`;
}

function more() {
  const u = S.data.user;
  return `<h1>More</h1>
    <section class="card"><h2>Revolut</h2><p class="soft">Bring in your statement. Payments you already imported are skipped, so you can do this as often as you like.</p>
      <button class="btn" data-tab="importer">Import statement</button>
      ${S.data.imports.length ? `<div>${S.data.imports.map((b) => `<div class="row line"><span class="grow small">${b.n} payments<br><span class="soft">${b.first} to ${b.last}</span></span><button class="link small" data-undo="${b.id}">Remove</button></div>`).join('')}</div>` : ''}</section>
    <section class="card"><h2>On your phone</h2><p class="soft">iPhone: open this page in Safari, tap Share, then Add to Home Screen. Android: open the Chrome menu, then Add to Home screen.</p></section>
    <section class="card"><h2>Your data</h2><label class="field">Main currency<select id="currency">${[...new Set([u.currency, ...CURRENCIES])].map((c) => `<option ${c === u.currency ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <button class="btn quiet" id="export">Download everything as CSV</button></section>
    <section class="card"><h2>Account</h2><p class="soft">Signed in as ${esc(u.username)}</p>
      <button class="btn quiet" id="pw">Change password</button><button class="btn quiet" id="logout">Log out</button>
      <button class="btn danger" id="del">Delete account</button></section>`;
}

/* ---------- Revolut import ---------- */
function importer() {
  if (!S.review) {
    return `<h1>Import from Revolut</h1><section class="card">
      <ol style="margin:0;padding-left:20px"><li>In Revolut, open your account and tap Statement.</li><li>Choose Excel and the dates you want.</li><li>Save the file, then pick it here.</li></ol>
      <div><input type="file" id="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"><label class="btn filebtn" for="file">Choose file</label></div>
      <p class="error" id="fileerr" role="alert"></p>
      <p class="small soft">You check everything before it is saved. The file itself is read on your device and is not uploaded.</p></section>`;
  }
  const { groups, skipped } = S.review;
  const n = groups.reduce((x, g) => x + (g.pick === 'skip' ? 0 : g.items.length), 0);
  const notes = [skipped.unfinished && `${skipped.unfinished} unfinished or reversed`, skipped.savings && `${skipped.savings} savings-side copies`].filter(Boolean);
  return `<h1>Check before saving</h1><p class="soft">Payments to the same place are grouped. Fix any category now and it is remembered next time.${notes.length ? ` Left out: ${notes.join(' and ')}.` : ''}</p>
    <section class="card list">${groups.map((g, i) => `<div class="group ${g.pick === 'skip' ? 'skip' : ''}"><div class="row"><span class="grow"><span class="clip" style="display:block">${esc(g.name)}</span>
      <span class="small soft">${g.items.length === 1 ? g.items[0].date : `${g.items.length} payments`}</span></span><b class="num">${g.sum > 0 ? '+' : ''}${money(g.sum, g.currency)}</b></div>
      <select data-group="${i}" aria-label="Category for ${esc(g.name)}">${options(g)}</select></div>`).join('')}</section>
    <div class="sticky two"><button class="btn quiet" id="cancel">Cancel</button><button class="btn" id="save" ${n ? '' : 'disabled'}>Save ${n}</button></div>`;
}
function options(g) {
  const opt = (value, label) => `<option value="${value}" ${g.pick === value ? 'selected' : ''}>${esc(label)}</option>`;
  const block = (kind, label, none) => `<optgroup label="${label}">${opt(`${kind}:`, none)}${cats(kind).map((c) => opt(`${kind}:${c.id}`, `${c.emoji} ${c.name}`)).join('')}</optgroup>`;
  const spend = block('expense', g.sum > 0 ? 'Refund of spending' : 'Spending', 'Uncategorised spending');
  const inc = block('income', 'Income', 'Other income, no category');
  return `${opt('skip', 'Don’t import')}${g.sum > 0 ? inc + spend : spend}${block('saving', g.sum > 0 ? 'Taken from savings' : 'Put into savings', 'Savings, no goal')}`;
}
async function readFile(file) {
  if (/\.pdf$/i.test(file.name)) throw new Error('PDF statements can’t be read. In Revolut, choose Excel instead.');
  const buffer = await file.arrayBuffer();
  const zip = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  const rows = zip[0] === 0x50 && zip[1] === 0x4b ? await parseXlsx(buffer) : parseCsv(new TextDecoder().decode(buffer));
  const { items, skipped } = readStatement(rows);
  if (!items.length) throw new Error('No completed payments in this file.');
  const rules = new Map(S.data.rules.map((r) => [r.merchant, r]));
  const groups = new Map();
  for (const it of items) {
    const s = suggest(it, rules, S.data.categories);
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
    return g.items.map((it) => ({ kind, category_id: id || null, amount: storedAmount(kind, it.value), currency: it.currency, date: it.date, note: it.description, merchant: it.merchant, key: it.key }));
  });
  let added = 0, skipped = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const r = await api('POST', 'import', { batch, rows: rows.slice(i, i + 1000) });
    added += r.added; skipped += r.skipped;
  }
  S.review = null; S.tab = 'overview'; S.filter = null;
  S.month = rows.reduce((m, r) => (r.date > m ? r.date : m), '').slice(0, 7);
  await refresh();
  scrollTo(0, 0);
  toast(added ? `${added} saved${skipped ? `, ${skipped} already there` : ''}` : 'Everything in this file was already saved',
    added && 'Undo', async () => { await api('DELETE', 'import', { id: batch }); await refresh(); });
}

/* ---------- sheets ---------- */
function openSheet(html) {
  sheet.innerHTML = html;
  if (!sheet.open) sheet.showModal();
  $('.close', sheet).onclick = () => sheet.close();
}
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
const head = (t) => `<div class="head"><h2>${esc(t)}</h2><button type="button" class="close" aria-label="Close">×</button></div>`;

const EMOJI = [['🐶', /pet|dog|cat|vet/], ['👶', /kid|child|baby|school/], ['🎁', /gift|present|birthday/], ['☕', /coffee|cafe/], ['🍺', /beer|bar|drink|alcohol/], ['🚗', /car|auto/], ['⛽', /fuel|petrol|gas/], ['🏠', /home|house|rent|mortgage/], ['💡', /electric|bill|util/], ['📱', /phone|mobile/], ['🌐', /internet|web|hosting/], ['✈️', /travel|trip|holiday|vacation|flight/], ['💇', /hair|beauty|barber/], ['👕', /cloth|shoes|fashion/], ['🏋️', /gym|sport|fitness/], ['📚', /book|course|study|education/], ['💊', /health|doctor|pharm|medic/], ['🛠️', /repair|tool|renov/], ['🎮', /game/], ['🎵', /music/], ['🛡️', /insur/], ['🏦', /bank|loan|tax|debt/], ['🍔', /food|lunch|dinner|restaurant/], ['🛒', /grocer|market/], ['💍', /wedding/], ['💼', /salary|work|job|business/], ['🚬', /smok|cigar|vape/], ['❤️', /charity|donat/]];
const guessEmoji = (name, kind) => EMOJI.find(([, re]) => re.test(name.toLowerCase()))?.[0] ?? { expense: '🏷️', income: '➕', saving: '💰' }[kind];

function txSheet(t, preset = {}) {
  const d = { kind: 'expense', category_id: null, date: today(), note: '', currency: S.cur, amount: 0, ...preset, ...t };
  let back = d.amount < 0, creating = false;
  openSheet(`<form>${head(t ? 'Edit' : 'Add')}
    <div class="seg" id="kinds" role="group" aria-label="Type">${Object.entries(KIND).map(([k, l]) => `<button type="button" data-k="${k}">${l}</button>`).join('')}</div>
    <div class="amount"><input name="amount" inputmode="decimal" autocomplete="off" placeholder="0" aria-label="Amount" value="${d.amount ? (Math.abs(d.amount) / 100).toFixed(2) : ''}"><span class="soft">${esc(d.currency)}</span></div>
    <div id="pick"></div>
    <div class="two"><label class="field">Date<input type="date" name="date" value="${d.date}" required></label><label class="field">Note (optional)<input name="note" maxlength="300" value="${esc(d.note)}" autocomplete="off"></label></div>
    <p class="error" role="alert"></p><button class="btn wide" type="submit">Save</button>
    ${t ? '<button class="btn danger" type="button" id="rm">Delete</button>' : ''}</form>`);
  const form = $('form', sheet), pick = $('#pick', sheet);
  const draw = () => {
    form.querySelectorAll('[data-k]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.k === d.kind));
    pick.innerHTML = `<div style="display:grid;gap:10px"><div class="chips">${cats(d.kind).map((c) => `<button type="button" data-c="${c.id}" aria-pressed="${c.id === d.category_id}">${esc(c.emoji)} ${esc(c.name)}</button>`).join('')}
      ${creating ? '' : '<button type="button" class="new">+ New</button>'}</div>
      ${creating ? `<div class="newcat"><div class="line1"><input id="ce" aria-label="Emoji" maxlength="16" value="${guessEmoji('', d.kind)}"><input id="cn" aria-label="Name" maxlength="40" placeholder="${d.kind === 'expense' ? 'Where does it go?' : 'Name'}" autocomplete="off"><button type="button" class="btn" id="cadd">Add</button></div></div>` : ''}
      ${d.kind === 'income' ? '' : `<label class="check"><input type="checkbox" id="back" ${back ? 'checked' : ''}>${d.kind === 'saving' ? 'Taking money out of savings' : 'This is a refund'}</label>`}</div>`;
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
          const made = { kind: d.kind, name: name.value.trim(), emoji: emoji.value };
          const { id } = await api('POST', 'categories', made);
          S.data.categories.push({ ...made, id, goal: null });
          d.category_id = id; creating = false; draw(); render();
        } catch (e) { $('.error', form).textContent = e.message; }
      };
      $('#cadd', pick).onclick = add;
      name.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    }
  };
  form.querySelectorAll('[data-k]').forEach((b) => { b.onclick = () => { if (d.kind !== b.dataset.k) { d.kind = b.dataset.k; d.category_id = null; back = false; creating = false; draw(); } }; });
  draw();
  if (!t) form.amount.focus();
  onSubmit(form, async (f) => {
    const cents = Math.abs(toCents(f.amount));
    if (!cents) { form.amount.focus(); throw new Error('Enter an amount'); }
    const body = { id: t?.id, kind: d.kind, category_id: d.category_id, currency: d.currency, date: f.date, note: f.note, amount: back && d.kind !== 'income' ? -cents : cents };
    const r = await api(t ? 'PUT' : 'POST', 'transactions', body);
    sheet.close();
    if (!t) S.month = f.date.slice(0, 7);
    await refresh();
    toast(r.also ? `Saved, and sorted ${r.also} more like it` : 'Saved');
  });
  if (t) $('#rm', form).onclick = () => attempt(async () => {
    await api('DELETE', 'transactions', { id: t.id });
    sheet.close(); await refresh();
    toast('Deleted', 'Undo', async () => { await api('DELETE', 'transactions', { id: t.id, restore: true }); await refresh(); });
  });
}

function catSheet(c, kind = c.kind) {
  const what = { expense: 'Monthly limit', saving: 'Target amount' }[kind];
  openSheet(`<form>${head(c ? 'Edit category' : { expense: 'New place money goes', income: 'New income source', saving: 'New savings goal' }[kind])}
    <div style="display:grid;grid-template-columns:72px minmax(0,1fr);gap:12px"><label class="field">Emoji<input name="emoji" maxlength="16" style="text-align:center" value="${esc(c?.emoji ?? guessEmoji('', kind))}"></label>
    <label class="field">Name<input name="name" maxlength="40" required autocomplete="off" value="${esc(c?.name)}"></label></div>
    ${what ? `<label class="field">${what} in ${esc(S.data.user.currency)} (optional)<input name="goal" inputmode="decimal" autocomplete="off" value="${c?.goal ? (c.goal / 100).toFixed(2) : ''}"></label>` : ''}
    <p class="error" role="alert"></p><button class="btn" type="submit">Save</button>${c ? '<button type="button" class="btn danger" id="rm">Delete category</button>' : ''}</form>`);
  const form = $('form', sheet);
  // form.name is the form's own attribute, so fields are looked up by selector.
  const name = $('[name=name]', form), emoji = $('[name=emoji]', form);
  let touched = !!c;
  emoji.oninput = () => { touched = true; };
  name.oninput = () => { if (!touched) emoji.value = guessEmoji(name.value, kind); };
  if (!c) name.focus();
  onSubmit(form, async (f) => {
    await api(c ? 'PUT' : 'POST', 'categories', { id: c?.id, kind, name: f.name, emoji: f.emoji, goal: Math.abs(toCents(f.goal)) || null });
    sheet.close(); await refresh();
  });
  if (c) $('#rm', form).onclick = () => attempt(async () => {
    if (!confirm(`Delete “${c.name}”? Its payments stay, but become uncategorised.`)) return;
    await api('DELETE', 'categories', { id: c.id });
    if (S.filter === c.id) S.filter = null;
    sheet.close(); await refresh();
  });
}

function passwordSheet(del) {
  openSheet(`<form>${head(del ? 'Delete account' : 'Change password')}
    ${del ? '<p>This permanently deletes your account and everything in it. It can’t be undone. Download your data first if you want a copy.</p>' : ''}
    <input type="hidden" name="username" value="${esc(S.data.user.username)}" autocomplete="username">
    <label class="field">Current password<input type="password" name="current" required autocomplete="current-password"></label>
    ${del ? '' : '<label class="field">New password (at least 8 characters)<input type="password" name="next" required minlength="8" autocomplete="new-password"></label>'}
    <p class="error" role="alert"></p><button class="btn" type="submit">${del ? 'Delete everything' : 'Change password'}</button></form>`);
  onSubmit($('form', sheet), async (f) => {
    if (del) { await api('DELETE', 'account', { password: f.current }); S.data = null; S.auth = 'signup'; sheet.close(); render(); toast('Account deleted'); }
    else { await api('PUT', 'password', f); sheet.close(); toast('Password changed. Other devices were logged out.'); }
  });
}

/* ---------- landing ---------- */
function renderLanding() {
  const up = S.auth === 'signup';
  app.innerHTML = `<main class="landing"><div class="brand"><img src="/icon-192.png" alt="">Moneytrail</div>
    <div class="split"><div class="pitch"><h1>See where your money goes</h1>
      <p class="soft">Note what you spend in a few seconds, or bring in your Revolut statement and let it sort itself.</p>
      <ul><li style="--c:var(--out)">Your own categories, with monthly limits</li><li style="--c:var(--in)">Income and what is left over each month</li><li style="--c:var(--save)">Savings goals you can watch fill up</li></ul></div>
    <section class="card"><div class="seg" role="group" aria-label="Account"><button data-auth="signup" aria-pressed="${up}">Create account</button><button data-auth="login" aria-pressed="${!up}">Log in</button></div>
      <form><label class="field">${up ? 'Choose a username' : 'Username'}<input name="username" required autocapitalize="none" autocorrect="off" spellcheck="false" autocomplete="username"></label>
      <label class="field">Password${up ? ' (at least 8 characters)' : ''}<input name="password" type="password" required ${up ? 'minlength="8"' : ''} autocomplete="${up ? 'new-password' : 'current-password'}"></label>
      ${up ? `<label class="field">Main currency<select name="currency">${CURRENCIES.map((c) => `<option>${c}</option>`).join('')}</select></label>` : ''}
      <p class="error" role="alert"></p><button class="btn" type="submit">${up ? 'Create account' : 'Log in'}</button>
      ${up ? '<p class="small soft">Keep your password safe. There is no email reset yet.</p>' : ''}</form></section></div></main>`;
  app.querySelectorAll('[data-auth]').forEach((b) => { b.onclick = () => { S.auth = b.dataset.auth; renderLanding(); }; });
  onSubmit($('form', app), async (f) => {
    await api('POST', S.auth, f);
    localStorage.setItem('known', '1');
    Object.assign(S, { tab: 'overview', month: today().slice(0, 7), filter: null, review: null });
    await refresh();
  });
}

/* ---------- events ---------- */
app.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || !S.data) return;
  const d = b.dataset;
  if ('add' in d) txSheet(null, S.tab === 'activity' && S.filter && catOf(S.filter) ? { kind: catOf(S.filter).kind, category_id: S.filter } : {});
  else if (d.tab) { S.tab = d.tab; S.filter = null; render(); scrollTo(0, 0); }
  else if (d.month) attempt(() => setMonth(shift(S.month, +d.month)));
  else if (d.goto) attempt(() => setMonth(d.goto));
  else if (d.cur) { S.cur = d.cur; render(); }
  else if (d.filter) { S.filter = d.filter; S.tab = 'activity'; render(); scrollTo(0, 0); }
  else if ('clear' in d) { S.filter = null; render(); }
  else if (d.tx) txSheet(S.tx.find((t) => t.id === d.tx));
  else if (d.save) txSheet(null, { kind: 'saving', category_id: d.save });
  else if (d.cat) catSheet(catOf(d.cat));
  else if (d.newcat) catSheet(null, d.newcat);
  else if (d.undo) attempt(async () => {
    if (!confirm('Remove every payment from this import?')) return;
    await api('DELETE', 'import', { id: d.undo }); await refresh(); toast('Import removed');
  });
});
const wire = {
  importer() {
    const file = $('#file');
    if (file) {
      file.onchange = async () => {
        if (!file.files[0]) return;
        try { await readFile(file.files[0]); render(); scrollTo(0, 0); }
        catch (e) { $('#fileerr').textContent = e.message; file.value = ''; }
      };
      return;
    }
    app.querySelectorAll('[data-group]').forEach((s) => { s.onchange = () => { S.review.groups[+s.dataset.group].pick = s.value; const y = scrollY; render(); scrollTo(0, y); }; });
    $('#cancel').onclick = () => { S.review = null; render(); };
    $('#save').onclick = async (e) => { e.target.disabled = true; await attempt(saveImport); e.target.disabled = false; };
  },
  more() {
    $('#currency').onchange = (e) => attempt(async () => { await api('PUT', 'settings', { currency: e.target.value }); S.cur = e.target.value; await refresh(); toast('Saved'); });
    $('#pw').onclick = () => passwordSheet(false);
    $('#del').onclick = () => passwordSheet(true);
    $('#logout').onclick = () => attempt(async () => { await api('POST', 'logout', {}); S.data = null; S.auth = 'login'; render(); });
    $('#export').onclick = () => attempt(async () => {
      const all = await api('GET', 'transactions', null, '?month=all');
      // A leading apostrophe stops spreadsheets from running imported text as a formula.
      const cell = (x) => `"${String(x ?? '').replace(/^(?=[=+@\t]|-\D)/, "'").replace(/"/g, '""')}"`;
      const csv = [['Date', 'Type', 'Category', 'Amount', 'Currency', 'Note'], ...all.map((t) => [t.date, KIND[t.kind], catOf(t.category_id)?.name, (t.amount / 100).toFixed(2), t.currency, t.note])].map((r) => r.map(cell).join(',')).join('\r\n');
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv' })), download: `moneytrail-${today()}.csv` });
      a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  },
};

if (localStorage.getItem('known')) S.auth = 'login';
refresh().then(() => { if (location.hash === '#add') { history.replaceState(null, '', '/'); txSheet(null); } })
  .catch((e) => { if (e.status !== 401) app.innerHTML = `<p class="loading">${esc(e.message)}<br><button class="link">Try again</button></p>`, $('button', app).onclick = () => location.reload(); });
