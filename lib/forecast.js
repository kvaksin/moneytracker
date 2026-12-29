// Predicts the next salary and the spending until then. Pure arithmetic on the user's own data.
import { ownName, isOwnMoney } from './checkup.js';
import { monthsOn, withEdits } from './bills.js';

const DAY = 864e5, EARLY = 10 * DAY, WINDOW = 42; // six weeks: long enough to smooth out, short enough to follow changes
const at = (date) => Date.parse(`${date}T00:00:00Z`), iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const median = (list) => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Payments that come about once a month. The last three decide the day and the amount.
 *  With `chosen` the user said it is monthly, so the largest payment of each month is taken as it is. */
export function monthly(rows, steady, end, chosen = false) {
  if (chosen) {
    const best = new Map();
    for (const r of rows) { const m = r.date.slice(0, 7); if (!(best.get(m)?.amount >= r.amount)) best.set(m, r); }
    rows = [...best.values()];
  }
  const last = rows.slice(-3);
  if (!chosen && (last.length < 2 || end - at(last.at(-1).date) > 45 * DAY)) return null;
  if (!chosen) for (let i = 1; i < last.length; i++) { const gap = (at(last[i].date) - at(last[i - 1].date)) / DAY; if (gap < 20 || gap > 40) return null; }
  const amounts = last.map((r) => r.amount);
  if (Math.min(...amounts) <= 0) return null;
  if (!chosen && Math.max(...amounts) > Math.min(...amounts) * steady) return null;
  // Days either side of a month end (31st, 1st) belong together, so small ones move up a month.
  let days = last.map((r) => +r.date.slice(8));
  if (Math.max(...days) - Math.min(...days) > 15) days = days.map((d) => (d < 16 ? d + 30 : d));
  const day = Math.round(median(days)), from = at(last.at(-1).date), [y, m] = last.at(-1).date.split('-').map(Number);
  const options = [-1, 0, 1, 2].map((n) => {
    const over = day > 30 && Math.max(...days) > 31, month = m - 1 + n + (over ? 1 : 0);
    return Date.UTC(y, month, Math.min(over ? day - 30 : day, new Date(Date.UTC(y, month + 1, 0)).getUTCDate()));
  });
  const next = options.sort((a, b) => Math.abs(a - from - 30.4 * DAY) - Math.abs(b - from - 30.4 * DAY))[0];
  return { next, last: last.at(-1).date, amounts };
}
const workday = (ms) => ms - ({ 6: 1, 0: 2 }[new Date(ms).getUTCDay()] ?? 0) * DAY; // paid before a weekend

/** @param rows [{ date, kind, merchant, amount }] oldest first, own-account pairs and uncounted payments already left out
 *  @param paired merchants matched as own transfers  @param chosen incomes the user picked as salary, or null to detect it
 *  @param edits the user's changes to bills, see lib/bills.js
 *  @param payday the user's own { merchant, amount, date, since } for the main salary, or null
 *  @returns null until a salary is known */
export function forecast(rows, paired, today, chosen = null, edits = [], payday = null) {
  const picked = new Set(chosen ?? []), isPicked = (r) => r.kind === 'income' && picked.has(r.merchant);
  const me = ownName(paired);
  rows = rows.filter((r) => r.date <= today && (r.kind === 'saving' || isPicked(r) || !isOwnMoney(r.merchant, r.kind === 'expense', me)));
  if (!rows.length) return null;
  const end = at(rows.at(-1).date), groups = new Map();
  for (const r of rows) {
    if (!r.merchant || r.kind === 'saving') continue;
    const key = `${r.kind}|${r.merchant}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  // A corrected salary is known to be monthly, even when it comes on an unusual day.
  const known = (r) => isPicked(r) || r.kind === 'income' && r.merchant === payday?.merchant;
  const found = [...groups].map(([key, list]) => ({ kind: key.split('|')[0], merchant: list[0].merchant, ...monthly(list, key.startsWith('income') ? 2 : 1.2, end, known(list[0])) })).filter((x) => x.next);
  // The lowest recent salary is used, so a bonus month does not raise expectations.
  // The largest salary sets the period; other picked ones are added when they fall inside it.
  const pays = found.filter((x) => x.kind === 'income' && (!picked.size || picked.has(x.merchant))).map((x) => ({ ...x, amount: Math.min(...x.amounts), date: iso(workday(x.next)) })).sort((a, b) => b.amount - a.amount);
  const pay = pays[0], others = picked.size ? pays.slice(1).filter((x) => at(x.date) > end) : [];
  if (!pay) return null;
  // The user's date stands until that salary arrives; afterwards it repeats every month from there.
  const edited = payday?.merchant === pay.merchant;
  let next = workday(pay.next);
  if (edited) {
    const pick = at(payday.date), last = at(pay.last);
    pay.amount = payday.amount; next = pick;
    if (pay.last >= payday.since) for (let n = 1; next - last <= EARLY; n++) next = workday(monthsOn(pick, n));
  }
  if (next <= end) return { late: true, edited, date: iso(next), amount: pay.amount, salary: [pay, ...others].map((x) => x.merchant) };

  const changed = withEdits(found.filter((x) => x.kind === 'expense' && x.amounts.at(-1) >= 500).map((x) => ({ merchant: x.merchant, amount: x.amounts.at(-1), next: x.next, last: x.last })), edits, (merchant) => groups.get(`expense|${merchant}`) ?? [], end);
  const bills = changed.bills.map((b) => ({ merchant: b.merchant, amount: b.amount, next: b.next, every: b.every ?? 1 }));
  // A single bill says nothing about other purchases in the same shop, and is no part of a normal month.
  const regular = bills.filter((b) => b.every), isBill = new Set([...regular.map((b) => b.merchant), ...changed.ended]);
  const start = Math.max(end - (WINDOW - 1) * DAY, at(rows[0].date)), days = (end - start) / DAY + 1;
  const sum = (test) => rows.reduce((n, r) => n + (test(r) ? r.amount : 0), 0);
  const recent = (r) => at(r.date) >= start, since = (r) => r.date >= pay.last;
  const perDay = Math.max(0, sum((r) => recent(r) && r.kind === 'expense' && !isBill.has(r.merchant) && !changed.settled.has(r)) / days);
  const savePerDay = Math.max(0, sum((r) => recent(r) && r.kind === 'saving') / days);
  // Counted from the last recorded payment: what happened after it is not known yet.
  const left = Math.max(1, Math.round((next - end) / DAY) - 1);
  // With a later payday a bill can come twice before it.
  const due = bills.flatMap((b) => {
    const out = [];
    for (let n = 0, day = b.next; day < next; day = monthsOn(b.next, n += b.every)) { if (day > end) out.push({ merchant: b.merchant, amount: b.amount, date: iso(day) }); if (!b.every) break; }
    return out;
  }).sort((a, b) => (a.date < b.date ? -1 : 1));
  const now = sum((r) => since(r) && r.kind === 'income') - sum((r) => since(r) && r.kind !== 'income');
  const extra = others.filter((x) => x.date < iso(next)).map(({ merchant, amount, date }) => ({ merchant, amount, date })), extraSum = extra.reduce((n, x) => n + x.amount, 0);
  const income = pay.amount + others.reduce((n, x) => n + x.amount, 0);
  const billsDue = due.reduce((n, b) => n + b.amount, 0), daily = Math.round(perDay * left), saving = Math.round(savePerDay * left);
  const month = Math.round(perDay * 30.4 + regular.reduce((n, b) => n + b.amount / b.every, 0)), monthSaving = Math.round(savePerDay * 30.4);
  return {
    edited, date: iso(next), amount: pay.amount, salary: [pay, ...others].map((x) => x.merchant), last: pay.last, upTo: iso(end), left, now, extra, extraSum, bills: due, billsDue, daily, saving,
    free: now + extraSum - billsDue - daily - saving, perDay: Math.round(perDay), canSpend: Math.max(0, Math.floor((now + extraSum - billsDue - saving) / left)),
    month: { income, spending: month, saving: monthSaving, left: income - month - monthSaving }, short: days < 28,
  };
}
