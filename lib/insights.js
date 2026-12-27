// AI saving tips.
//
// RULE: everything sent to a provider for tips comes from buildPrompt() (sorting has its own
// rules in sorting.js). It is an allow-list: month
// position, type, category label and rounded totals. It never includes usernames, ids, notes,
// merchants or bank descriptions. Category names a user typed could hold a person's name, so
// only our own starter names pass through; the rest become "Custom expense 1" etc.
// Callers must check users.ai_opt_in first (and users.plan once plans exist).
import { answerIn } from './languages.js';
import { DEFAULT_CATEGORIES } from './defaults.js';

const SAFE = new Set(DEFAULT_CATEGORIES.map(([kind, name]) => `${kind}|${name}`));
const MAX_ROWS = 12; // smaller categories are merged to keep the prompt short

export function safeLabels(categories) {
  const counts = {};
  return new Map(categories.map((c) => [c.id, SAFE.has(`${c.kind}|${c.name}`) ? c.name
    : `Custom ${c.kind} ${(counts[c.kind] = (counts[c.kind] ?? 0) + 1)}`]));
}

/** What is left each month, worked out here because the model is bad at sums and at spotting gaps.
 *  A month at the start of the history with far fewer payments than the busiest one is only partly imported. */
export function monthFacts(totals, currency, today) {
  const [y, m, d] = today.split('-').map(Number), current = today.slice(0, 7);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const months = [2, 1, 0].map((back) => ({ month: new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 7), n: 0, left: 0 }));
  for (const t of totals) {
    const row = t.currency === currency && months.find((x) => x.month === t.month);
    if (!row) continue;
    row.left += t.kind === 'income' ? t.sum : -t.sum;
    if (t.kind !== 'saving') row.n += t.n ?? 0; // round-ups would hide how little was imported
  }
  const busiest = Math.max(...months.map((x) => x.n));
  let started = false;
  for (const x of months) {
    started ||= x.n > 0 && x.n >= busiest / 4;
    x.state = !x.n ? 'no data' : x.month === current && d < lastDay ? `up to day ${d}` : started ? 'complete' : 'incomplete';
  }
  const full = months.filter((x) => x.state === 'complete');
  return { months, usual: full.length ? full.reduce((s, x) => s + x.left, 0) / full.length : null, full: full.length };
}

const SYSTEM = `You find ways to cut personal spending. Input: totals per category for 3 months, oldest first. Never judge by months marked incomplete or no data. xN is the number of payments in the last month.
Reply in json only: {"tips":[{"title":"max 8 words","why":"max 25 words, cite the numbers","category":"the one category it is about, exactly as in the input","save":monthly amount as integer}]}
Give 2 to 4 tips, largest realistic saving first. "save" must be lower than that category's spending. Use category names exactly as given. Do not guess what is inside "Uncategorised" or "Custom" categories. No advice on investments, loans or income.`;

/** @returns {{system, user} | null} null when there is no spending to analyse */
export function buildPrompt(categories, totals, currency, today, lang) {
  const info = monthFacts(totals, currency, today).months, months = info.map((x) => x.month);
  const labels = safeLabels(categories), rows = new Map(), visits = new Map();
  for (const t of totals) {
    const at = months.indexOf(t.month);
    if (at < 0 || t.currency !== currency) continue;
    const label = t.kind === 'expense' ? labels.get(t.category_id) ?? 'Uncategorised' : t.kind === 'income' ? 'INCOME' : 'SAVED';
    const row = rows.get(label) ?? [0, 0, 0];
    row[at] += t.sum;
    if (at === 2 && t.kind === 'expense') visits.set(label, (visits.get(label) ?? 0) + (t.n ?? 0));
    rows.set(label, row);
  }
  const total = (r) => r[0] + r[1] + r[2];
  const spend = [...rows].filter(([l, r]) => l !== 'INCOME' && l !== 'SAVED' && total(r) > 0).sort((a, b) => total(b[1]) - total(a[1]));
  if (!spend.length) return null;
  const rest = spend.splice(MAX_ROWS);
  if (rest.length) spend.push(['Other small', rest.reduce((s, [, r]) => s.map((x, i) => x + r[i]), [0, 0, 0])]);
  const line = ([label, r]) => `${label}: ${r.map((c) => Math.round(c / 100)).join(' ')}${visits.get(label) ? ` x${visits.get(label)}` : ''}`;
  const extra = ['INCOME', 'SAVED'].filter((l) => rows.has(l)).map((l) => [l, rows.get(l)]);
  return { system: SYSTEM, user: `${currency}. Months: ${info.map((x) => `${x.month} ${x.state}`).join(', ')}\n${[...extra, ...spend].map(line).join('\n')}${answerIn(lang) ? `\nWrite title and why in ${answerIn(lang)}. Translate category names there, but keep "Custom ..." labels exactly. "category" stays exactly as in the input.` : ''}` };
}

/** Turns the labels in a reply back into the user's own categories. */
export function namesBack(categories) {
  const labels = safeLabels(categories), names = new Map(categories.map((c) => [labels.get(c.id), c.name]));
  return {
    idOf(x) { const l = String(x ?? '').trim().toLowerCase(); return l === 'uncategorised' ? 'none' : categories.find((c) => c.kind === 'expense' && labels.get(c.id).toLowerCase() === l)?.id ?? null; },
    clean: (s, max) => String(s ?? '').replace(/Custom (?:expense|income|saving) \d+/g, (l) => names.get(l) ?? l).trim().slice(0, max),
  };
}

/** Checks the model's reply and puts the user's own category names back in. */
export function readTips(text, categories) {
  const { clean, idOf } = namesBack(categories);
  let list;
  try { list = JSON.parse(text).tips; } catch { return null; }
  if (!Array.isArray(list)) return null;
  const tips = list.slice(0, 4).map((t) => ({
    title: clean(t?.title, 120), why: clean(t?.why, 400), category_id: idOf(t?.category),
    save: Number.isFinite(t?.save) && t.save > 0 && t.save < 1e9 ? Math.round(t.save) : null,
  })).filter((t) => t.title);
  return tips.length ? tips : null;
}
