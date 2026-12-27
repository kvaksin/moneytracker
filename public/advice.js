// Finds the payments behind a recommendation and marks the ones worth a look.
// Runs on the device: the AI only ever sees monthly totals, never single payments.
import { merchantKey } from './revolut.js';

const median = (list) => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; };

/** @param rows expense payments [{ id, date, note, amount }] of the analysed months
 *  @param target cents to save a month; enough payments are marked to reach it, when there are enough */
export function analyse(rows, months, month, target) {
  const all = rows.map((t) => ({ ...t, shop: merchantKey(t.note) || '?' }));
  // One similar payment each month is a bill such as rent, not a habit.
  const seen = Map.groupBy ? Map.groupBy(all, (t) => t.shop) : all.reduce((m, t) => m.set(t.shop, [...(m.get(t.shop) ?? []), t]), new Map());
  const bills = new Set([...seen].filter(([, list]) => {
    const amounts = list.map((t) => t.amount);
    return list.length > 1 && new Set(list.map((t) => t.date.slice(0, 7))).size === list.length && Math.min(...amounts) > 0 && Math.max(...amounts) <= Math.min(...amounts) * 1.2;
  }).map(([shop]) => shop));

  const now = all.filter((t) => t.date.startsWith(month)), open = now.filter((t) => t.amount > 0 && !bills.has(t.shop));
  const large = Math.max(1000, median(open.map((t) => t.amount)) * 2.5);
  const visits = open.reduce((m, t) => m.set(t.shop, (m.get(t.shop) ?? 0) + 1), new Map());
  let picks = [
    ...open.filter((t) => t.amount >= large).sort((a, b) => b.amount - a.amount).map((t) => ({ ...t, reason: 'large' })),
    ...open.filter((t) => t.amount < large && visits.get(t.shop) >= 4).sort((a, b) => visits.get(b.shop) - visits.get(a.shop) || b.amount - a.amount).map((t) => ({ ...t, reason: 'often', visits: visits.get(t.shop) })),
  ];
  if (!picks.length) picks = [...open].sort((a, b) => b.amount - a.amount).slice(0, 3).map((t) => ({ ...t, reason: 'biggest' }));
  const marked = [];
  let sum = 0;
  for (const p of picks) { if (marked.length >= 15 || (target && sum >= target)) break; marked.push(p); sum += p.amount; }

  const ids = new Set(marked.map((t) => t.id)), shops = new Map();
  for (const t of now) {
    const s = shops.get(t.shop) ?? { shop: t.shop, n: 0, sum: 0, marked: 0 };
    s.n++; s.sum += t.amount; if (ids.has(t.id)) s.marked += t.amount;
    shops.set(t.shop, s);
  }
  const ranked = [...shops.values()].filter((s) => s.sum > 0).sort((a, b) => b.sum - a.sum), rest = ranked.splice(ranked.length > 7 ? 6 : 7);
  if (rest.length) ranked.push(rest.reduce((o, s) => ({ shop: null, n: o.n + s.n, sum: o.sum + s.sum, marked: o.marked + s.marked }), { n: 0, sum: 0, marked: 0 }));
  return { marked, sum, shops: ranked, total: now.reduce((n, t) => n + t.amount, 0), n: now.length, all,
    months: months.map((m) => ({ month: m, sum: all.reduce((n, t) => n + (t.date.startsWith(m) ? t.amount : 0), 0) })) };
}

/** Advice saved before categories were stored with it: look for a category name in its text. */
export function categoryIn(text, categories) {
  const low = text.toLowerCase();
  return categories.filter((c) => c.names.some((n) => n && low.includes(n.toLowerCase()))).sort((a, b) => Math.max(...b.names.map((n) => n.length)) - Math.max(...a.names.map((n) => n.length)))[0]?.id ?? null;
}
