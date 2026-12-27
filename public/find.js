// Finding payments in the whole history. Runs on the device: the words typed are never sent anywhere.
const plain = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Payments that have every word in their note, category or amount, and fit the type and dates (both days included). */
export function findPayments(list, { text = '', kind = '', from = '', to = '' }, categoryName = () => '') {
  if (from && to && from > to) [from, to] = [to, from];
  const words = plain(text).split(/\s+/).filter(Boolean).map((w) => ({
    w, amount: /^\d+([.,]\d{1,2})?$/.test(w) ? w.replace(',', '.') : /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(w) ? w.replaceAll(',', '') : null,
  }));
  return list.filter((t) => {
    // Own money moving between accounts is neither income nor spending.
    if (kind && (t.own || t.kind !== kind) || from && t.date < from || to && t.date > to) return false;
    if (!words.length) return true;
    const about = plain(`${t.note} ${t.own ? '' : categoryName(t)}`), sum = (Math.abs(t.amount) / 100).toFixed(2);
    return words.every((x) => about.includes(x.w) || x.amount && sum.startsWith(x.amount));
  });
}

/** What the found payments add up to, for each currency. Own money is left out, as everywhere else. */
export function foundTotals(list) {
  const out = {};
  for (const t of list) if (!t.own) { const c = out[t.currency] ??= {}; c[t.kind] = (c[t.kind] ?? 0) + t.amount; }
  return out;
}
