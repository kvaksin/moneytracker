// Groundwork for AI saving tips. Nothing calls an AI provider yet.
//
// RULE: anything sent to a provider (DeepSeek, Anthropic, ...) must come from
// anonymousTotals(). It is an allow-list: month, type, category label, currency,
// amount, count. It never includes usernames, ids, notes, merchants or bank
// descriptions. Category names a user typed could hold a person's name, so only
// our own starter names pass through; the rest become "Custom expense 1" etc.
// Callers must also check users.ai_opt_in (and users.plan once plans exist).
import { DEFAULT_CATEGORIES } from './defaults.js';

const SAFE = new Set(DEFAULT_CATEGORIES.map(([kind, name]) => `${kind}|${name}`));

/** @param categories,totals the shapes returned by GET /api/bootstrap */
export function anonymousTotals(categories, totals) {
  const labels = new Map(), counts = {};
  for (const c of categories) {
    labels.set(c.id, SAFE.has(`${c.kind}|${c.name}`) ? c.name
      : `Custom ${c.kind} ${(counts[c.kind] = (counts[c.kind] ?? 0) + 1)}`);
  }
  return totals.map((t) => ({
    month: t.month, type: t.kind, category: labels.get(t.category_id) ?? 'Uncategorised',
    currency: t.currency, amount: t.sum / 100, payments: t.n,
  }));
}
