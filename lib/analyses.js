// Extra AI analyses. The arithmetic is done here; the AI only explains it and suggests what to do.
//
// PRIVACY: like the tips, a prompt holds totals per category and nothing else: no names, notes,
// shops or lists of payments. Custom category names are sent as "Custom expense 1".
import { answerIn } from './languages.js';
import { safeLabels, namesBack } from './insights.js';
import { ownName, isOwnMoney } from './checkup.js';
import { monthly } from './forecast.js';

const DAY = 864e5, at = (d) => Date.parse(`${d}T00:00:00Z`), iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const eur = (c) => Math.round(c / 100), key = (r) => r.category_id ?? 'none';
const SMALL = 1000; // 10.00
const NUMBERS_LATER = 'Do not write numbers in "summary" or "text": the app shows the amounts.';

const TASKS = {
  plan: `Split the money available until the next salary over the categories, so it lasts. Needs such as groceries, transport, health, home and children come before wants. "amount" is the most to spend in that category until then. Cover every category once. The amounts together must not exceed the available money. ${NUMBERS_LATER}`,
  change: 'Explain in plain words why spending differs between the two periods: which categories drive it, and whether more payments or larger ones are behind it (xN is the number of payments). Suggest what to do about the ones that grew. Leave "amount" null.',
  regular: 'These are payments that repeat every month, added up per category. Say what is worth checking, cancelling or renegotiating, and how. Rent, energy and insurance cannot simply be cancelled. Leave "amount" null.',
  small: 'These are small payments under 10 of the last 30 days. Point out where they add up and suggest an easy habit to change. "amount" is a realistic monthly saving, lower than that category\'s total.',
  budget: `Propose a realistic monthly limit per category. "amount" is the limit. Never go below "fixed", never above "now". Cut wants more than needs, usually 5 to 25 percent. If there is an income, try to bring the total below it. Cover every category once. ${NUMBERS_LATER}`,
};
export const ANALYSES = Object.keys(TASKS);

function perCategory(rows) {
  const out = new Map();
  for (const r of rows) { const c = out.get(key(r)) ?? { id: key(r), sum: 0, n: 0 }; c.sum += r.amount; c.n++; out.set(c.id, c); }
  return out;
}
const top = (map, max) => [...map.values()].filter((c) => c.sum > 0).sort((a, b) => b.sum - a.sum).slice(0, max);

/** The numbers behind one analysis: { lines, bars: [{ id, now, ref }], ... } or { error } when there is too little to go on. */
export function facts(kind, { rows, paired, today, ahead }) {
  const me = ownName(paired), spent = rows.filter((r) => r.kind === 'expense' && r.date <= today);
  const real = spent.filter((r) => !isOwnMoney(r.merchant, true, me));
  const shops = new Map();
  for (const r of real) if (r.merchant) shops.set(r.merchant, [...(shops.get(r.merchant) ?? []), r]);
  const end = real.length ? at(real.at(-1).date) : 0;
  const bills = [...shops].flatMap(([merchant, list]) => {
    const m = monthly(list, 1.2, end), last = list.at(-1);
    return m && last.amount >= 100 ? [{ merchant, amount: last.amount, category_id: key(last), last: last.date }] : [];
  }).sort((a, b) => b.amount - a.amount);
  const billed = new Set(bills.map((b) => b.merchant));

  if (kind === 'change') {
    // Same number of days in both months; in the first week the two finished months say more.
    const [y, m, d] = today.split('-').map(Number), early = d < 8, back = early ? 1 : 0;
    const first = (n) => iso(Date.UTC(y, m - 1 - back - n, 1)), day = early ? 31 : d;
    const part = (n) => spent.filter((r) => r.date.slice(0, 7) === first(n).slice(0, 7) && +r.date.slice(8) <= day);
    const now = perCategory(part(0)), before = perCategory(part(1)), sum = (x) => [...x.values()].reduce((n, c) => n + c.sum, 0);
    if (sum(before) <= 0 || sum(now) <= 0) return { error: 'This needs spending in two months in a row' };
    const zero = { sum: 0, n: 0 };
    const bars = [...new Set([...now.keys(), ...before.keys()])].map((id) => ({ id, now: (now.get(id) ?? zero).sum, ref: (before.get(id) ?? zero).sum, n: (now.get(id) ?? zero).n, was: (before.get(id) ?? zero).n }))
      .sort((a, b) => Math.abs(b.now - b.ref) - Math.abs(a.now - a.ref)).slice(0, 8);
    return { bars, total: sum(now), before: sum(before), months: [first(1).slice(0, 7), first(0).slice(0, 7)], day: early ? null : d,
      head: `Total: was ${eur(sum(before))}, now ${eur(sum(now))}${early ? '' : ` (both up to day ${d})`}`, line: (b) => `was ${eur(b.ref)} x${b.was}, now ${eur(b.now)} x${b.n}` };
  }
  if (kind === 'regular') {
    if (!bills.length) return { error: 'No regular payments found yet. They show up after two months.' };
    const bars = top(perCategory(bills), 8).map((c) => ({ id: c.id, now: c.sum, n: c.n })), total = bills.reduce((n, b) => n + b.amount, 0);
    return { bars, total, payments: bills, head: `Together ${eur(total)} a month`, line: (b) => `${eur(b.now)} a month in ${b.n} payment${b.n > 1 ? 's' : ''}` };
  }
  if (kind === 'small') {
    const few = real.filter((r) => r.date > iso(at(today) - 30 * DAY) && r.amount > 0 && r.amount < SMALL && !billed.has(r.merchant));
    if (few.length < 5) return { error: 'Not enough small payments in the last 30 days' };
    const weekend = few.filter((r) => [0, 6].includes(new Date(at(r.date)).getUTCDay())).length, total = few.reduce((n, r) => n + r.amount, 0);
    return { bars: top(perCategory(few), 8).map((c) => ({ id: c.id, now: c.sum, n: c.n })), total, n: few.length,
      head: `Together ${eur(total)} in ${few.length} payments, ${Math.round(weekend / few.length * 100)}% of them at weekends`, line: (b) => `${eur(b.now)} in ${b.n} payments`,
      fix: (b, x) => Math.min(x, eur(b.now)) };
  }

  if (!real.length) return { error: 'Add some spending first' };
  const start = Math.max(end - 41 * DAY, at(real[0].date)), days = (end - start) / DAY + 1;
  const usual = perCategory(real.filter((r) => at(r.date) >= start && !billed.has(r.merchant)));
  if (kind === 'plan') {
    if (!ahead || ahead.late) return { error: 'This needs a salary forecast. Choose your salary incomes on the Overview first.' };
    const available = ahead.now + ahead.extraSum - ahead.billsDue;
    if (available < 100) return { error: 'Nothing is left from the last salary, so there is no money to plan with' };
    const bars = top(usual, 10).map((c) => ({ id: c.id, ref: c.sum / days * ahead.left }));
    return { bars, available, until: ahead.date, left: ahead.left, capped: available,
      head: `Available: ${eur(available)} for ${ahead.left} days, until the salary on ${ahead.date}`, line: (b) => `usually ${eur(b.ref)} in that time`, fix: (b, x) => x };
  }
  // Budget: what a normal month costs now, and the part that is fixed.
  const fixed = perCategory(bills);
  for (const [id, c] of fixed) usual.set(id, { id, sum: (usual.get(id)?.sum ?? 0) / days * 30.4 + c.sum, n: 0, done: true });
  const bars = [...usual.values()].map((c) => ({ id: c.id, ref: c.done ? c.sum : c.sum / days * 30.4, fixed: fixed.get(c.id)?.sum ?? 0 }))
    .filter((b) => b.id !== 'none' && b.ref >= 1000).sort((a, b) => b.ref - a.ref).slice(0, 10);
  if (!bars.length) return { error: 'Sort your spending into categories first' };
  return { bars, income: ahead && !ahead.late ? ahead.month.income : null, head: ahead && !ahead.late ? `Income: about ${eur(ahead.month.income)} a month` : 'Income: unknown',
    line: (b) => `now ${eur(b.ref)}${b.fixed ? `, fixed ${eur(b.fixed)}` : ''}`, fix: (b, x) => Math.max(1, Math.ceil(b.fixed / 100), Math.min(x, Math.ceil(b.ref / 100))) };
}

export function analysisPrompt(kind, f, categories, currency, lang) {
  const labels = safeLabels(categories), label = (id) => (id === 'none' ? 'Uncategorised' : labels.get(id));
  return {
    system: `You help someone improve a personal budget. ${TASKS[kind]}
Reply in json only: {"summary":"max 30 words","items":[{"category":"exactly as in the input","title":"max 6 words","text":"max 25 words","amount":integer or null}]}
${kind === 'plan' || kind === 'budget' ? '' : 'At most 5 items, most useful first. '}Use only figures from the input. Do not guess what is inside "Uncategorised" or "Custom" categories. Be kind and concrete. No advice on investments or loans.${answerIn(lang) ? `\nWrite summary, title and text in ${answerIn(lang)}. Translate category names there, but keep "Custom ..." labels exactly. "category" stays exactly as in the input.` : ''}`,
    user: `${currency}\n${f.head}\n${f.bars.map((b) => `${label(b.id)}: ${f.line(b)}`).join('\n')}`,
    maxTokens: 900,
  };
}

/** Checks the reply: known categories only, each once, and amounts that respect the real numbers. */
export function readAnalysis(kind, text, f, categories) {
  let out;
  try { out = JSON.parse(text); } catch { return null; }
  const { clean, idOf } = namesBack(categories), bars = new Map(f.bars.map((b) => [b.id, b])), seen = new Set();
  const items = (Array.isArray(out?.items) ? out.items : []).flatMap((x) => {
    const id = idOf(x?.category), bar = bars.get(id);
    if (!bar || seen.has(id)) return [];
    const amount = f.fix && Number.isFinite(x.amount) && x.amount > 0 ? Math.round(f.fix(bar, x.amount)) : null;
    if ((kind === 'plan' || kind === 'budget') && !amount) return [];
    seen.add(id);
    return [{ category_id: id, title: clean(x.title, 120), text: clean(x.text, 400), amount }];
  }).slice(0, 10);
  if (f.capped) {
    const sum = items.reduce((n, x) => n + x.amount, 0), most = Math.floor(f.capped / 100);
    if (sum > most) for (const x of items) x.amount = Math.floor(x.amount * most / sum);
  }
  const summary = clean(out?.summary, 500);
  if (!summary || !items.length) return null;
  const chosen = new Map(items.map((x) => [x.category_id, x.amount]));
  const { total, before, months, day, payments, n, available, until, left, income } = f;
  return { kind, summary, items, total, before, months, day, payments, n, available, until, left, income,
    bars: f.bars.flatMap((b) => (b.now === undefined ? (chosen.has(b.id) ? [{ id: b.id, now: chosen.get(b.id) * 100, ref: Math.round(b.ref) }] : []) : [{ id: b.id, now: b.now, ref: b.ref, n: b.n }])) };
}
