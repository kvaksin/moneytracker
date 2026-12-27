// AI predictions of bills the monthly calculation cannot see: yearly, quarterly or uneven ones.
//
// PRIVACY: only shop names the user ticked, the months they were paid and "same" or "varies" are sent.
// No amounts, exact dates, categories, notes or usernames. Transfers are never offered, because they name people.
// The AI only says how often a bill returns; dates and amounts are worked out here from the user's own payments.
import { answerIn } from './languages.js';
import { monthsOn } from './bills.js';
import { ownName, isOwnMoney } from './checkup.js';
import { canSend, looksLikePerson } from '../public/names.js';

export const EVERY = [1, 2, 3, 6, 12], MAX_SHOPS = 30;
const DAY = 864e5, at = (d) => Date.parse(`${d}T00:00:00Z`), iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const median = (list) => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
const NOT_BILLS = new Set(['Groceries', 'Eating out', 'Cash']);

/** Payments per shop, oldest first, without money between one's own accounts. */
export function perShop(rows, paired) {
  const me = ownName(paired), out = new Map();
  for (const r of rows) {
    if (r.kind !== 'expense' || !(r.amount > 0) || !canSend(r.merchant) || isOwnMoney(r.merchant, true, me)) continue;
    if (out.has(r.merchant)) out.get(r.merchant).push(r); else out.set(r.merchant, [r]);
  }
  return out;
}
/** The first payment of each month: a bill comes at most once a month. */
const monthly = (list) => [...new Map([...list].reverse().map((r) => [r.date.slice(0, 7), r])).values()].reverse();
const steady = (list) => { const a = list.slice(-3).map((r) => r.amount); return Math.max(...a) <= Math.min(...a) * 1.05; };

/** Shops that could be bills and are not known as one yet. Repeated ones first, then the largest.
 *  @param rows [{ date, kind, merchant, amount, category }] oldest first  @param known merchants already listed or answered */
export function candidates(rows, paired, known) {
  return [...perShop(rows, paired)].flatMap(([merchant, list]) => {
    const months = monthly(list), last = list.at(-1);
    // Several visits a month is shopping, not a bill.
    if (known.has(merchant) || NOT_BILLS.has(last.category) || list.length > months.length * 1.3 || last.amount < (months.length > 1 ? 500 : 2000)) return [];
    return [{ merchant, months: months.slice(-8).map((r) => r.date.slice(0, 7)), same: months.length > 1 ? steady(months) : null, amount: last.amount, person: looksLikePerson(merchant) }];
  }).sort((a, b) => (b.months.length > 1) - (a.months.length > 1) || b.amount - a.amount).slice(0, MAX_SHOPS);
}

const SYSTEM = `You recognise household bills in bank payments, mostly in Europe. Input: shop number, name, months it was paid, and whether the amount stayed the same. Decide which are bills that will come again, such as insurance, energy, water, tax, internet, membership, subscription or school, and after how many months: 1, 2, 3, 6 or 12. A bill paid once can still be yearly if that kind of bill usually is. Leave out ordinary shops, restaurants, travel and one-off purchases, and any you are unsure about.
Reply in json only, by shop number: {"4":{"every":12,"why":"max 6 words, what kind of bill"}}. Reply {} if there are none.`;

export function guessPrompt(shops, today, lang) {
  const lines = shops.map((s, i) => `${i + 1} ${s.merchant.replace(/\s+/g, ' ').slice(0, 60)}: ${s.months.join(' ')}${s.same === null ? '' : s.same ? ' same' : ' varies'}`);
  return { system: SYSTEM, maxTokens: 700, user: `Now: ${today.slice(0, 7)}\n${lines.join('\n')}${answerIn(lang) ? `\nWrite "why" in ${answerIn(lang)}.` : ''}` };
}

/** Whether the past payments allow this rhythm. One payment allows any. */
function fits(list, every) {
  const days = monthly(list).map((r) => at(r.date)), gaps = days.slice(1).map((d, i) => (d - days[i]) / DAY);
  return !gaps.length || Math.abs(median(gaps) - every * 30.4) <= (every === 1 ? 12 : 20);
}
/** Accepts only known shop numbers and rhythms that match the payments. */
export function readGuesses(text, shops, rows, paired) {
  let map;
  try { map = JSON.parse(text); } catch { return null; }
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
  const all = perShop(rows, paired);
  return shops.flatMap(({ merchant }, i) => {
    const x = map[i + 1], every = Number(x?.every);
    return EVERY.includes(every) && fits(all.get(merchant) ?? [], every) ? [{ merchant, every, why: typeof x.why === 'string' ? x.why.trim().slice(0, 80) : '' }] : [];
  });
}

/** What to show: the next date and amount of each saved prediction, soonest first.
 *  Ones long overdue have probably ended, and ones already listed or answered are left out. */
export function expected(guesses, rows, paired, known, today) {
  const all = perShop(rows.filter((r) => r.date <= today), paired);
  return guesses.flatMap(({ merchant, every, why }) => {
    const list = all.get(merchant);
    if (!list || known.has(merchant)) return [];
    const last = list.at(-1), before = list.at(-2), next = monthsOn(at(last.date), every);
    if (next < at(today) - (every === 1 ? 20 : 45) * DAY) return [];
    const same = steady(list), rose = before && last.amount >= before.amount * 1.03 && last.amount <= before.amount * 1.5 && last.amount - before.amount >= 100;
    return [{ merchant, every, why, date: iso(next), amount: same || rose || list.length < 3 ? last.amount : median(list.slice(-3).map((r) => r.amount)), last: last.date, was: rose ? before.amount : null }];
  }).sort((a, b) => (a.date < b.date ? -1 : 1));
}
