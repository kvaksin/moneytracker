// AI saving tips.
//
// RULE: everything sent to a provider for tips comes from buildPrompt() (sorting has its own
// rules in sorting.js). It is an allow-list: month
// position, type, category label and rounded totals. It never includes usernames, ids, notes,
// merchants or bank descriptions. Category names a user typed could hold a person's name, so
// only our own starter names pass through; the rest become "Custom expense 1" etc.
// Callers must check users.ai_opt_in first (and users.plan once plans exist).
import { DEFAULT_CATEGORIES } from './defaults.js';

const SAFE = new Set(DEFAULT_CATEGORIES.map(([kind, name]) => `${kind}|${name}`));
const MAX_ROWS = 12; // smaller categories are merged to keep the prompt short

export function safeLabels(categories) {
  const counts = {};
  return new Map(categories.map((c) => [c.id, SAFE.has(`${c.kind}|${c.name}`) ? c.name
    : `Custom ${c.kind} ${(counts[c.kind] = (counts[c.kind] ?? 0) + 1)}`]));
}

const SYSTEM = `You find ways to cut personal spending. Input: totals per category for 3 months, oldest first; the last month may be partial. xN is the number of payments in the last month.
Reply in json only: {"tips":[{"title":"max 8 words","why":"max 25 words, cite the numbers","save":monthly amount as integer}]}
Give 2 to 4 tips, largest realistic saving first. "save" must be lower than that category's spending. Use category names exactly as given. Do not guess what is inside "Uncategorised" or "Custom" categories. No advice on investments, loans or income.`;

/** @returns {{system, user} | null} null when there is no spending to analyse */
export function buildPrompt(categories, totals, currency, today, lang) {
  const [y, m] = today.split('-').map(Number);
  const months = [2, 1, 0].map((back) => new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 7));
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
  return { system: SYSTEM, user: `${currency}, day ${Number(today.slice(8))} of last month\n${[...extra, ...spend].map(line).join('\n')}${lang === 'ru' ? '\nWrite title and why in Russian. Translate category names, but keep "Custom ..." labels exactly.' : ''}` };
}

/** Checks the model's reply and puts the user's own category names back in. */
export function readTips(text, categories) {
  const names = new Map([...safeLabels(categories)].map(([id, label]) => [label, categories.find((c) => c.id === id).name]));
  const clean = (s, max) => String(s ?? '').replace(/Custom (?:expense|income|saving) \d+/g, (l) => names.get(l) ?? l).trim().slice(0, max);
  let list;
  try { list = JSON.parse(text).tips; } catch { return null; }
  if (!Array.isArray(list)) return null;
  const tips = list.slice(0, 4).map((t) => ({
    title: clean(t?.title, 120), why: clean(t?.why, 400),
    save: Number.isFinite(t?.save) && t.save > 0 && t.save < 1e9 ? Math.round(t.save) : null,
  })).filter((t) => t.title);
  return tips.length ? tips : null;
}
