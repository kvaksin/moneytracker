// Upcoming bills and unusual payments. Pure arithmetic on the user's own data: no AI, nothing leaves the app.
import { ownName, isOwnMoney } from './checkup.js';
import { monthsOn, withEdits } from './bills.js';
import { monthly } from './forecast.js';
import { partyOf } from './transfers.js';

const DAY = 864e5, AHEAD = 30, RECENT = 35;
const at = (date) => Date.parse(`${date}T00:00:00Z`), iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const median = (list) => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Real spending per shop, oldest first. */
function shops(rows, paired, today) {
  const me = ownName(paired), out = new Map();
  for (const r of rows) {
    if (r.kind !== 'expense' || !r.merchant || r.amount <= 0 || r.date > today || isOwnMoney(r.merchant, true, me)) continue;
    out.set(r.merchant, [...(out.get(r.merchant) ?? []), r]);
  }
  return out;
}

/** Bills expected in the next 30 days. `missed` ones were expected before today but are not recorded.
 *  `later` ones are the user's own that come after those 30 days, once each. */
export function upcoming(rows, paired, today, edits = []) {
  const end = rows.reduce((d, r) => (r.date <= today && r.date > d ? r.date : d), ''), until = at(today) + AHEAD * DAY;
  if (!end && !edits.length) return [];
  const groups = shops(rows, paired, today), to = end ? at(end) : at(today) - DAY;
  const found = [...groups].flatMap(([merchant, list]) => {
    const m = monthly(list, 1.2, to), last = list.at(-1);
    return m && last.amount >= 500 ? [{ merchant, amount: last.amount, next: m.next, last: m.last }] : [];
  });
  return withEdits(found, edits, (merchant) => groups.get(merchant) ?? [], to).bills.flatMap((b) => {
    const out = [], category_id = groups.get(b.merchant)?.at(-1).category_id ?? null;
    const every = b.every ?? 1, add = (day) => out.push({ merchant: b.merchant, name: b.name || b.merchant, amount: b.amount, category_id, date: iso(day), every, missed: iso(day) < today, later: day > until, edited: !!b.edited, added: !!b.added });
    if (!every) { add(b.next); return out; }
    for (let n = 0, day = b.next; day <= until; day = monthsOn(b.next, n += every)) add(day);
    if (!out.length && b.edited) add(b.next);
    return out;
  }).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.amount - a.amount));
}

/** Recent payments worth a second look, newest first. Ones the user called fine (`noted`) are left out.
 *  twice: same shop, day and amount · rise: a steady monthly bill went up · large: the most ever paid there, far above the usual */
export function unusual(rows, paired, today) {
  const from = iso(at(today) - RECENT * DAY), out = [];
  const end = rows.reduce((d, r) => (r.date <= today && r.date > d ? r.date : d), '');
  for (const [merchant, list] of shops(rows, paired, today)) {
    const add = (type, r, more) => { if (r.date >= from && !r.noted) out.push({ type, id: r.id, merchant, date: r.date, amount: r.amount, ...more }); };
    const same = new Map();
    for (const r of list) { const k = `${r.date}|${r.amount}`; same.set(k, [...(same.get(k) ?? []), r]); }
    const doubles = [...same.values()].filter((g) => g.length > 1);
    // Someone who often buys the same thing twice a day, such as tickets, needs no warning.
    if (doubles.length === 1 && doubles[0][0].amount >= 1000 && !doubles[0].some((r) => r.noted)) add('twice', doubles[0].at(-1), { n: doubles[0].length });

    const last = list.at(-1), before = list.slice(0, -1).map((r) => r.amount);
    const steady = before.length >= 2 && Math.max(...before.slice(-3)) <= Math.min(...before.slice(-3)) * 1.02;
    if (steady && last.amount >= before.at(-1) * 1.03 && last.amount - before.at(-1) >= 100 && monthly(list, 3, at(end))) {
      add('rise', last, { was: before.at(-1), year: (last.amount - before.at(-1)) * 12 });
      continue;
    }
    if (partyOf(merchant)) continue; // payments to people vary by nature
    list.forEach((r, i) => {
      const others = list.filter((_, j) => j !== i).map((x) => x.amount);
      if (r.date < from || others.length < 4) return;
      const usual = Math.round(median(others));
      if (r.amount >= usual * 3 && r.amount - usual >= 5000 && r.amount > Math.max(...others)) add('large', r, { usual });
    });
  }
  return out.sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : b.amount - a.amount)).slice(0, 6);
}
