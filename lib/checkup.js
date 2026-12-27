// The spending check. Pure arithmetic on the user's own data: no AI, nothing leaves the app.
import { sameHolder, partyOf } from './transfers.js';

const DEPOSIT = /top.?up|(?:apple|google) pay deposit/;
const WITHDRAWAL = /cash withdrawal|\batm\b/;
const SAVING = /robo portfolio|\b(?:savings|pocket|vault)\b/;

/** The user's own name, learnt from matched transfers. In a pair the shorter name is the user; the longer may include a partner. */
export function ownName(paired) {
  return paired.map(partyOf).filter(Boolean).sort((a, b) => a.length - b.length)[0];
}
export function isOwnMoney(merchant, out, me) {
  const party = partyOf(merchant);
  return (!out && DEPOSIT.test(merchant ?? '')) || !!(me && party && sameHolder(me, party));
}

/** Moves between the user's own accounts that still count, whatever category they were given. Income picked as salary stays.
 *  @param groups [{ merchant, out, currency, n, sum, last }]  @returns one row per name and direction, with a sum per currency */
export function countedTransfers(groups, paired, salary = []) {
  const me = ownName(paired), found = new Map();
  for (const g of groups) {
    if (!g.merchant || salary.includes(g.merchant) || !isOwnMoney(g.merchant, g.out, me)) continue;
    const key = `${g.out} ${g.merchant}`, f = found.get(key) ?? { merchant: g.merchant, out: g.out, n: 0, last: '', sums: [] };
    f.n += g.n; f.sums.push({ currency: g.currency, sum: g.sum });
    if (g.last > f.last) f.last = g.last;
    found.set(key, f);
  }
  return [...found.values()].sort((a, b) => b.n - a.n || (a.merchant < b.merchant ? -1 : 1));
}

/** Payments that probably distort the totals.
 *  @param merchants [{ merchant, out, kind, n, sum, checked }]  @param paired merchants already matched as own transfers
 *  @param logsCash whether the user records cash spending, which makes withdrawals count twice */
export function findFixes(merchants, paired, logsCash = false) {
  const me = ownName(paired);
  return merchants.flatMap((m) => {
    if (m.checked || !m.merchant) return [];
    const cash = logsCash && m.out && WITHDRAWAL.test(m.merchant);
    const own = cash || isOwnMoney(m.merchant, m.out, me);
    const action = own ? 'own' : m.out && m.kind === 'expense' && SAVING.test(m.merchant) ? 'saving' : null;
    return action ? [{ merchant: m.merchant, out: m.out, n: m.n, sum: m.sum, action, cash }] : [];
  });
}

/** The month worth judging: this one once it is mostly over, otherwise the last. */
export function checkMonth(today) {
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - (d >= 20 ? 1 : 2), 1)).toISOString().slice(0, 7);
}
export const monthBefore = (month) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5) - 2, 1)).toISOString().slice(0, 7);

/** Frequent spending where a limit could help. Rare, large payments such as rent are not habits, so they are left out.
 *  @param rows [{ category_id, merchant, month, n, sum }] expense rows of the checked month and the one before */
export function findHabits(rows, month, limited) {
  const cats = new Map();
  let all = 0;
  for (const r of rows) {
    const c = cats.get(r.category_id) ?? { category_id: r.category_id, sum: 0, n: 0, before: 0, top: null };
    if (r.month === month) {
      all += r.sum; c.sum += r.sum; c.n += r.n;
      if (r.merchant && r.n > 1 && r.sum > (c.top?.sum ?? 0)) c.top = { merchant: r.merchant, n: r.n, sum: r.sum };
    } else c.before += r.sum;
    cats.set(r.category_id, c);
  }
  return [...cats.values()]
    .filter((c) => c.category_id && !limited.has(c.category_id) && c.n >= 4 && c.sum >= all * 0.02)
    .map((c) => {
      // 15% less, or the two-month average when this month was a spike.
      const target = Math.min(c.sum * 0.85, c.before > 0 ? (c.sum + c.before) / 2 : Infinity);
      return { ...c, limit: Math.max(1000, Math.round(target / 1000) * 1000) };
    })
    .filter((c) => c.limit < c.sum)
    .sort((a, b) => (b.sum - b.limit) - (a.sum - a.limit)).slice(0, 4);
}
