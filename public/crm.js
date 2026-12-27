// Sums for the CRM: what tenants paid for Plus. Different currencies are never added together.

/** Payments that still count, added up per currency. */
export function received(payments, month = '') {
  const out = {};
  for (const p of payments) if (!p.reverted && p.date.startsWith(month)) out[p.currency] = (out[p.currency] ?? 0) + p.amount;
  return out;
}
/** What a payment is worth per month: a yearly one counts for a twelfth. */
export function perMonth(p) {
  return p.amount / Math.max(1, Math.round((Date.parse(p.until) - Date.parse(p.date)) / 864e5 / 30.44));
}
/** Income per month from tenants whose payment covers today. */
export function monthlyIncome(accounts) {
  const out = {};
  for (const a of accounts) if (!a.admin && a.paid && a.last) out[a.last.currency] = (out[a.last.currency] ?? 0) + perMonth(a.last);
  return out;
}
/** The last n months, oldest first, up to the given one. */
export function lastMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - n + i, 1)).toISOString().slice(0, 7));
}
