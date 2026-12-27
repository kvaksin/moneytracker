// Figures for the Reports page. Runs on the device from the user's own payments: no AI, nothing is sent.
import { merchantKey } from './revolut.js';

const back = (month, n) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7); };
const daysIn = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const add = (list, pick) => list.reduce((n, x) => n + pick(x), 0);
const mean = (list, pick) => (list.length ? Math.round(add(list, pick) / list.length) : 0);

/** Round steps for an axis, in cents: at most four lines above zero. */
export function axis(max) {
  let step = 100;
  for (let p = 100; ; p *= 10) { const s = [1, 2, 5].map((x) => x * p).find((x) => max / x <= 4); if (s) { step = s; break; } }
  const top = Math.max(1, Math.ceil(max / step)) * step;
  return { top, step, lines: Array.from({ length: top / step + 1 }, (_, i) => i * step) };
}

/** Everything the page shows for `span` calendar months, the last one being `to`, in one currency. Money between own accounts is left out. */
export function report(all, { span, cur, today, to = today.slice(0, 7) }) {
  const every = all.filter((t) => !t.own && t.currency === cur && t.date <= today);
  if (!every.length) return null;
  const latest = (rows) => rows.reduce((d, t) => (t.date > d ? t.date : d), ''), now = today.slice(0, 7);
  const first = every.reduce((d, t) => (t.date < d ? t.date : d), today), list = every.filter((t) => t.date.slice(0, 7) <= to), covered = latest(every), end = latest(list);
  const names = Array.from({ length: span }, (_, i) => back(to, span - 1 - i)).filter((m) => m >= first.slice(0, 7));
  // A month counts as full when it is over and the payments cover it from start to finish.
  const isFull = (m) => m < now && first <= `${m}-07` && covered >= `${m}-25`;
  const months = names.map((month) => ({ month, income: 0, expense: 0, saving: 0, full: isFull(month) })), at = new Map(months.map((m, i) => [m.month, i]));
  const inside = list.filter((t) => at.has(t.date.slice(0, 7))), cats = new Map(), shops = new Map();
  for (const t of inside) {
    const i = at.get(t.date.slice(0, 7));
    months[i][t.kind] += t.amount;
    if (t.kind !== 'expense') continue;
    const id = t.category_id ?? null, c = cats.get(id) ?? { id, sum: 0, by: months.map(() => 0) };
    c.sum += t.amount; c.by[i] += t.amount; cats.set(id, c);
    const key = merchantKey(t.note ?? '');
    if (!key) continue;
    const s = shops.get(key) ?? { name: t.note, n: 0, sum: 0, date: '' };
    s.sum += t.amount; s.n += t.amount > 0 ? 1 : 0;
    if (t.date > s.date) Object.assign(s, { name: t.note, date: t.date });
    shops.set(key, s);
  }
  for (const m of months) m.kept = m.income - m.expense;
  const full = months.filter((m) => m.full), base = full.length ? full : months, income = add(base, (m) => m.income);
  // One per shop, or the rent would fill the list.
  const largest = [], seen = new Set();
  for (const t of inside.filter((x) => x.kind === 'expense' && x.amount > 0).sort((a, b) => b.amount - a.amount || (a.date < b.date ? 1 : -1))) {
    const key = merchantKey(t.note ?? '') || t.id;
    if (!seen.has(key) && largest.length < 5) { seen.add(key); largest.push(t); }
  }
  const biggest = (x) => [...x.values()].filter((v) => v.sum > 0).sort((a, b) => b.sum - a.sum);
  const categories = biggest(cats).map((c) => ({ ...c, avg: mean(base, (m) => c.by[at.get(m.month)]) }));

  // The last full month against the full months before it.
  let changes = null;
  if (full.length >= 3) {
    const last = full.at(-1), before = full.slice(0, -1);
    const rows = [...cats.values()].map((c) => ({ id: c.id, now: c.by[at.get(last.month)], usual: mean(before, (m) => c.by[at.get(m.month)]) }))
      .map((c) => ({ ...c, diff: c.now - c.usual })).filter((c) => Math.abs(c.diff) >= 1000).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 5);
    changes = { month: last.month, rows };
  }
  const total = Object.fromEntries(['income', 'expense', 'saving'].map((k) => [k, add(months, (m) => m[k])]));
  total.left = total.income - total.expense - total.saving;
  return {
    months, total, categories, changes, end, first: first.slice(0, 7), full: full.map((m) => m.month),
    avg: { income: mean(base, (m) => m.income), expense: mean(base, (m) => m.expense), saving: mean(base, (m) => m.saving), kept: income > 0 ? add(base, (m) => m.kept) / income : null },
    shops: biggest(shops).slice(0, 8), largest,
    // One month has nothing before it, so it is compared with the three before.
    pace: at.has(end.slice(0, 7)) ? pace(list, end, span > 1 ? full.map((m) => m.month) : [3, 2, 1].map((n) => back(to, n)).filter(isFull)) : null,
  };
}

/** Spending added up day by day: the latest month against the average full month before it. */
function pace(list, end, full) {
  const month = end.slice(0, 7), before = full.filter((m) => m < month), days = daysIn(month);
  if (!before.length) return null;
  const run = (m) => {
    const by = Array(32).fill(0);
    for (const t of list) if (t.kind === 'expense' && t.date.startsWith(m)) by[+t.date.slice(8)] += t.amount;
    for (let d = 1; d < 32; d++) by[d] += by[d - 1];
    return by;
  };
  const lines = before.map(run), day = +end.slice(8);
  return { month, day, days, now: run(month).slice(1, day + 1), usual: Array.from({ length: days }, (_, i) => mean(lines, (l) => l[i === days - 1 ? 31 : i + 1])) };
}
