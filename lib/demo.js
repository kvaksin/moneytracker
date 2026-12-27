// The demo: a made-up statement run through the app's real calculations. Reads and saves nothing.
import { DEFAULT_CATEGORIES } from './defaults.js';
import { checkMonth, findHabits, monthBefore } from './checkup.js';
import { forecast } from './forecast.js';
import { unusual, upcoming } from './watch.js';

const DAY = 864e5, at = (d) => Date.parse(`${d}T00:00:00Z`), iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const LIMITS = { Groceries: 45000, Transport: 9000, 'Rainy day': 300000 };
// Fixed "random" numbers per day, so the demo looks the same all day and moves on slowly.
const chance = (day, salt) => { const x = Math.sin((day / DAY) * 12.9898 + salt * 78.233) * 43758.5453; return x - Math.floor(x); };

/** Six months of made-up payments up to yesterday. */
function statement(today) {
  const [y, m] = today.split('-').map(Number), start = Date.UTC(y, m - 6, 1), end = at(today) - DAY, rows = [];
  const add = (ms, kind, category, note, eur) => { if (ms >= start && ms <= end) rows.push({ date: iso(ms), kind, category, note, merchant: note.toLowerCase(), amount: Math.round(eur * 100) }); };
  const internet = [];
  for (let n = 0; n < 6; n++) {
    const on = (d) => Date.UTC(y, m - 6 + n, d), pay = on(25), late = { 6: 1, 0: 2 }[new Date(pay).getUTCDay()] ?? 0;
    add(pay - late * DAY, 'income', 'Salary', 'Payment from Example Company', 3300);
    add(on(1), 'expense', 'Home & bills', 'Sunny Street Rent', 980);
    if (on(4) <= end) internet.push(on(4));
    add(on(8), 'expense', 'Home & bills', 'City Energy', 74);
    add(on(12), 'expense', 'Subscriptions', 'Hello Mobile', 19);
    add(on(15), 'expense', 'Health', 'Fit Club', 35);
    add(on(18), 'expense', 'Subscriptions', 'Movie Stream', 12.99);
    add(on(26), 'saving', 'Rainy day', 'Rainy day pot', 250);
  }
  internet.forEach((ms, i) => add(ms, 'expense', 'Home & bills', 'Fast Internet', i === internet.length - 1 ? 36 : 30));
  for (let ms = start; ms <= end; ms += DAY) {
    const weekday = new Date(ms).getUTCDay(), r = (salt) => chance(ms, salt);
    if ([1, 3, 6].includes(weekday)) add(ms, 'expense', 'Groceries', r(1) > 0.4 ? 'Corner Market' : 'Green Grocer', 18 + r(2) * 30);
    if (r(3) > 0.55) add(ms, 'expense', 'Eating out', ['Blue Cup Coffee', 'Noodle House', 'Pizza Corner'][Math.floor(r(4) * 3)], 4 + r(5) * 20);
    if (weekday % 6 && r(6) > 0.6) add(ms, 'expense', 'Transport', 'City Bus', 2.6);
    if (r(7) > 0.93) add(ms, 'expense', 'Shopping', ['Book Nook', 'Shoe Garden'][Math.floor(r(8) * 2)], 20 + r(9) * 45);
    if (r(10) > 0.95) add(ms, 'expense', 'Fun', 'Star Cinema', 13 + r(11) * 12);
  }
  // Two things worth noticing, always recent.
  for (const _ of [1, 2]) add(end - 3 * DAY, 'expense', 'Travel', 'Harbour Hotel', 84);
  add(end - 7 * DAY, 'expense', 'Groceries', 'Corner Market', 189);
  return rows;
}

/** Everything the app asks for when it opens, for the made-up account. */
export function demo(today) {
  const categories = DEFAULT_CATEGORIES.map(([kind, name, emoji], i) => ({ id: `c${i}`, kind, name, emoji, goal: LIMITS[name] ?? null }));
  const idOf = (name) => categories.find((c) => c.name === name).id;
  const finish = (list) => list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).map((r, i) => ({ ...r, id: `t${i}`, category_id: idOf(r.category) }));
  let rows = finish(statement(today)), ahead = forecast(rows, [], today);
  // Around a weekend payday the salary may look overdue for a day or two: here it simply came yesterday.
  if (ahead && (ahead.late || ahead.date < today)) { rows = finish([...rows, { date: iso(at(today) - DAY), kind: 'income', category: 'Salary', note: 'Payment from Example Company', merchant: 'payment from example company', amount: 330000 }]); ahead = forecast(rows, [], today); }
  const recent = rows.filter((r) => r.date > iso(at(today) - 125 * DAY));
  const totals = new Map(), habits = new Map(), month = checkMonth(today), before = monthBefore(month);
  for (const r of rows) {
    const m = r.date.slice(0, 7), k = `${m}|${r.category_id}`, t = totals.get(k) ?? { month: m, currency: 'EUR', kind: r.kind, category_id: r.category_id, sum: 0, n: 0 };
    t.sum += r.amount; t.n++; totals.set(k, t);
    if (r.kind !== 'expense' || m !== month && m !== before) continue;
    const h = habits.get(`${k}|${r.merchant}`) ?? { category_id: r.category_id, merchant: r.merchant, month: m, n: 0, sum: 0 };
    h.sum += r.amount; h.n++; habits.set(`${k}|${r.merchant}`, h);
  }
  return {
    bootstrap: {
      pay: {}, people: [], tenants: [], visits: [], rules: [], imports: [], categories, totals: [...totals.values()], ai: { available: false, on: false },
      user: { id: 'demo', acting: false, username: 'demo', account: 'Demo', owner: true, currency: 'EUR', plan: 'free', given: false, until: null, paid: null, admin: false },
    },
    transactions: rows.map((r) => ({ id: r.id, kind: r.kind, category_id: r.category_id, amount: r.amount, currency: 'EUR', date: r.date, note: r.note, imported: true, paired: false, own: false })).reverse(),
    checkup: {
      transfers: [],
      month, fixes: [], hiddenBills: [], guesses: [], forecast: forecast(recent, [], today), upcoming: upcoming(recent, [], today), unusual: unusual(recent, [], today),
      habits: findHabits([...habits.values()], month, new Set(categories.filter((c) => c.goal).map((c) => c.id))),
    },
  };
}
