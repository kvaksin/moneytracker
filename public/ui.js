// Pieces shared by the app (app.js) and the admin page (admin.js).
import { LANG, LANGUAGES, LOCALE, tr, T } from './i18n.js';
import { strength } from './password.js';

export const $ = (s, el = document) => el.querySelector(s);
export const sheet = $('#sheet');
const toastEl = $('#toast');
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'PLN', 'SEK', 'NOK', 'DKK', 'CZK', 'HUF', 'RON', 'BGN', 'UAH', 'AUD', 'CAD', 'MUR'];
export const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const today = () => iso(new Date());
export const caps = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const monthName = (m, o = { month: 'long', year: 'numeric' }) => caps(new Date(`${m}-01T12:00`).toLocaleDateString(LOCALE, o).replace(/\s+г\.$/, ''));
export const shortDate = (d) => new Date(`${d}T12:00`).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
export function sum(cents, cur) {
  try { return new Intl.NumberFormat(LOCALE, { style: 'currency', currency: cur }).format(cents / 100); }
  catch { return `${(cents / 100).toFixed(2)} ${cur}`; }
}

/** What a page does when the login has ended or the free AI requests are used up. */
export const on = { loggedOut() {}, limit() {}, account: null, demo: null };
export async function api(method, route, body, query = '') {
  if (on.demo) return on.demo(method, route, body, query); // the demo answers from its own data and never saves
  let res;
  try {
    res = await fetch(`/api/${route}${query}`, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(on.account ? { 'X-Account': on.account } : {}) }, body: body && JSON.stringify(body) });
  } catch { throw new Error(tr`No connection. Check your internet and try again.`); }
  const out = await res.json().catch(() => ({ error: tr`Something went wrong. Please try again.` }));
  if (res.status === 401 && route !== 'login') on.loggedOut();
  // The login now shows another account, for example because an admin opened a tenant in a second tab.
  if (res.status === 412) location.reload();
  if (res.status === 402) setTimeout(() => on.limit(out.error));
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}
/** Saves rows as a CSV file. */
export function saveCsv(name, rows) {
  // A leading apostrophe stops spreadsheets from running imported text as a formula.
  const cell = (x) => `"${String(x ?? '').replace(/^(?=[=+@\t]|-\D)/, "'").replace(/"/g, '""')}"`;
  const csv = rows.map((r) => r.map(cell).join(',')).join('\r\n');
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv' })), download: [name, today()].join('-') + '.csv' });
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
let toastTimer;
export function toast(text, action, run) {
  toastEl.innerHTML = `<span>${esc(T(text))}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
  if (action) $('button', toastEl).onclick = () => { toastEl.classList.remove('on'); attempt(run); };
  toastEl.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('on'), action ? 7000 : 3500);
}
export const attempt = async (fn) => { try { await fn(); } catch (e) { if (e.status !== 402) toast(e.message); } };

/** Wires a form: disables its submit button while running and shows errors in place. */
export function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('[type=submit]', form), err = $('.error', form);
    btn.disabled = true; err.textContent = '';
    try { await fn(Object.fromEntries(new FormData(form))); }
    catch (x) { err.textContent = T(x.message); }
    btn.disabled = false;
  });
}

export function openSheet(html, wide = false) {
  sheet.classList.toggle('wide-sheet', wide);
  sheet.innerHTML = html;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
  $('.close', sheet).onclick = () => sheet.close();
}
sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
export const head = (t) => tr`<div class="head"><h2>${esc(t)}</h2><button type="button" class="close" aria-label="Close">×</button></div>`;

// Drawn, because Windows shows flag emoji as plain letters.
const stripes = (list, down) => list.map((color, i) => `<rect x="${down ? 0 : i * 6}" y="${down ? i * 4 : 0}" width="${down ? 18 : 6}" height="${down ? 4 : 12}" fill="${color}"/>`).join('');
const FLAGS = {
  en: '<rect width="18" height="12" fill="#012169"/><path d="M0 0l18 12M18 0L0 12" stroke="#fff" stroke-width="2.6"/><path d="M0 0l18 12M18 0L0 12" stroke="#c8102e" stroke-width="1"/><path d="M9 0v12M0 6h18" stroke="#fff" stroke-width="4"/><path d="M9 0v12M0 6h18" stroke="#c8102e" stroke-width="2.4"/>',
  fr: stripes(['#0055a4', '#fff', '#ef4135']), ru: stripes(['#fff', '#0039a6', '#d52b1e'], true),
};
const flag = (id) => `<svg class="flag" viewBox="0 0 18 12" aria-hidden="true">${FLAGS[id]}</svg>`;
/** Language choice: a menu that shows the flag and name in use. Give `up` where there is no room below it. */
export const langMenu = (place = '') => `<details class="langs ${place}"><summary>${tr`<span class="hide">Language</span>`}${flag(LANG)}<span>${LANGUAGES[LANG]}</span><span aria-hidden="true">▾</span></summary>
  <div>${Object.entries(LANGUAGES).map(([id, name]) => `<button type="button" data-lang="${id}" lang="${id}" ${id === LANG ? 'aria-current="true"' : ''}>${flag(id)}<span>${name}</span></button>`).join('')}</div></details>`;
const LOOKS = {
  '': [() => tr`System`, '<circle cx="12" cy="12" r="8"/><path fill="currentColor" d="M12 4a8 8 0 0 1 0 16z"/>'],
  light: [() => tr`Light`, '<circle cx="12" cy="12" r="4"/><path d="M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4m0-12.8L17 7M7 17l-1.4 1.4"/>'],
  dark: [() => tr`Dark`, '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>'],
};
const look = (id) => `<svg class="look" viewBox="0 0 24 24" aria-hidden="true">${LOOKS[id][1]}</svg>`;
const themeParts = () => { const now = document.documentElement.dataset.theme ?? '';
  return tr`<summary title="Appearance"><span class="hide">Appearance: ${LOOKS[now][0]()}</span>${look(now)}<span aria-hidden="true">▾</span></summary>
    <div>${Object.keys(LOOKS).map((id) => `<button type="button" data-theme-choice="${id}" ${id === now ? 'aria-current="true"' : ''}>${look(id)}<span>${LOOKS[id][0]()}</span></button>`).join('')}</div>`; };
/** Light, dark or like the device, next to the language. The choice is kept in this browser by theme.js. */
export const themeMenu = (place = '') => `<details class="langs looks ${place}">${themeParts()}</details>`;
document.addEventListener('click', (e) => {
  const b = e.target.closest?.('[data-theme-choice]');
  if (!b) return;
  const menu = b.closest('details');
  setTheme(b.dataset.themeChoice);
  document.querySelectorAll('.looks').forEach((m) => { m.innerHTML = themeParts(); m.open = false; });
  menu.querySelector('summary').focus();
});
const closeMenus = (keep) => document.querySelectorAll('.langs[open]').forEach((m) => { if (!keep || !m.contains(keep)) m.open = false; });
document.addEventListener('pointerdown', (e) => closeMenus(e.target));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const m = document.querySelector('.langs[open]'); if (m) { closeMenus(); m.querySelector('summary').focus(); } } });

export const passwordField = (label, user = '') => `<label class="field">${label}<input name="password" required minlength="8" maxlength="200" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" data-strength="${esc(user)}"><span class="strength" aria-live="polite"></span></label>`;
export const nameField = tr`<label class="field">Username<input name="username" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"></label>`;
export const ownPassword = tr`<label class="field">Your own password<input type="password" name="password" required autocomplete="current-password"></label>`;
/** Used by an admin for any account and by an owner for their own. `save` sends the form, `done` gets the message to show. */
export function addPersonSheet(where, save, done) {
  openSheet(tr`<form>${head(tr`Add person`)}<p class="soft">They will see and edit all the money in ${esc(where)}.</p>${nameField}${passwordField(tr`Password (at least 8 characters)`)}
    <p class="small soft">Give them the username and password. They can change the password under More.</p>
    <p class="error" role="alert"></p><button class="btn" type="submit">Add person</button></form>`);
  $('[name=username]', sheet).focus();
  onSubmit($('form', sheet), async (f) => { await save(f); await done(tr`${f.username.trim().toLowerCase()} added`); });
}
/** `route` is users for an admin, who may also change the owner, or people for an owner. `account` is the tenant the admin is looking at. */
export function personSheet(p, route, done, account, assign) {
  openSheet(tr`<form>${head(p.username)}${p.admin ? tr`<p class="soft">This is an administrator.</p>` : tr`${passwordField(tr`New password (at least 8 characters)`, p.username)}
    <p class="small soft">This logs them out everywhere. Give them the new password yourself.</p>
    <p class="error" role="alert"></p><button class="btn" type="submit">Change password</button>`}
    ${assign ? tr`<button class="btn quiet" type="button" id="assignto">Give access to another tenant</button>` : ''}
    ${route === 'users' && !p.owner && !p.admin ? tr`<button class="btn quiet" type="button" id="own">Make owner</button>` : ''}
    ${p.owner ? tr`<p class="small soft">The owner can’t be removed. Make someone else the owner first, or delete the account.</p>` : tr`<button class="btn danger" type="button" id="rm">Remove person</button>`}</form>`);
  onSubmit($('form', sheet), async (f) => { await api('PUT', route, { id: p.id, password: f.password }); await done(tr`Password changed for ${p.username}`); });
  if (assign) $('#assignto', sheet).onclick = assign;
  if ($('#own', sheet)) $('#own', sheet).onclick = () => attempt(async () => { await api('PUT', 'users', { id: p.id, account, owner: true }); await done(tr`${p.username} is now the owner`); });
  if ($('#rm', sheet)) $('#rm', sheet).onclick = () => {
    openSheet(tr`<form>${head(tr`Remove ${p.username}?`)}<p>They lose access to this account. If they have no other account, their login is deleted. The account keeps all its data.</p>${ownPassword}
      <p class="error" role="alert"></p><button class="btn" type="submit">Remove person</button></form>`);
    onSubmit($('form', sheet), async (f) => { await api('DELETE', route, { id: p.id, account, password: f.password }); await done(tr`${p.username} removed`); });
  };
}

document.addEventListener('input', (e) => {
  const form = e.target.form, field = form && $('[data-strength]', form);
  if (!field || (e.target !== field && e.target.name !== 'username')) return;
  const level = strength(field.value, field.dataset.strength || $('[name=username]', form)?.value);
  const label = $('.strength', form);
  label.dataset.level = field.value ? level : '';
  label.textContent = field.value ? [tr`Too easy to guess`, tr`Fair password`, tr`Good password`, tr`Strong password`][level] : '';
});
