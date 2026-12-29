// The user's own changes to upcoming bills, applied to the ones found in their payments.
const DAY = 864e5, EARLY = 10 * DAY; // a bill paid up to ten days early still counts as that month's
const LATE = 30 * DAY; // a single bill not seen this long after its date is no longer expected
const at = (date) => Date.parse(`${date}T00:00:00Z`);
/** The same day n months later, or the last day of a shorter month. */
export const monthsOn = (ms, n) => {
  const d = new Date(ms), y = d.getUTCFullYear(), m = d.getUTCMonth() + n;
  return Date.UTC(y, m, Math.min(d.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate()));
};

/** @param found [{ merchant, amount, next, last }] bills recognised by the app, `next` in ms and `last` as a date
 *  @param edits [{ merchant, status, name, amount, next_on, every, since, added }] status: set | not (ordinary spending) | ended (cancelled)
 *  `every` is in months; 0 is a single payment
 *  @param paidTo gives the payments to a merchant, oldest first  @param end ms of the last recorded payment
 *  @returns { bills, ended, settled } `ended` are merchants whose old payments say nothing about the future,
 *  `settled` the payments that paid a single bill */
export function withEdits(found, edits, paidTo, end) {
  const lastPaid = (merchant) => paidTo(merchant).at(-1)?.date;
  const once = edits.filter((e) => e.status === 'set' && e.every === 0), settled = new Set();
  const by = new Map(edits.filter((e) => !once.includes(e)).map((e) => [e.merchant, e])), ended = new Set();
  // A payment after the cancellation means the bill is back.
  for (const e of edits) if (e.status === 'ended' && !(lastPaid(e.merchant) > e.since)) ended.add(e.merchant);
  const bills = found.flatMap((f) => {
    const e = by.get(f.merchant);
    if (!e || e.status === 'ended' && !ended.has(f.merchant)) return [f];
    if (e.status !== 'set') return [];
    const last = at(f.last), pick = at(e.next_on);
    // The chosen date stands until that payment arrives; afterwards it repeats from there.
    const next = pick - last > EARLY ? pick : Array.from({ length: 40 }, (_, i) => monthsOn(pick, i * (e.every ?? 1))).find((d) => d - last > EARLY) ?? f.next;
    return [{ ...f, amount: e.amount, next, every: e.every ?? 1, edited: true, added: e.added, name: e.name }];
  });
  const known = new Set(found.map((f) => f.merchant));
  for (const e of edits) {
    if (!e.added || e.status !== 'set' || e.every === 0 || known.has(e.merchant)) continue;
    const last = lastPaid(e.merchant) ? at(lastPaid(e.merchant)) : -Infinity, pick = at(e.next_on);
    const every = e.every ?? 1;
    let n = 0;
    while (n < 1200 && (monthsOn(pick, n) <= end || monthsOn(pick, n) - last <= EARLY)) n += every;
    bills.push({ merchant: e.merchant, name: e.name, amount: e.amount, next: monthsOn(pick, n), every, edited: true, added: true });
  }
  for (const e of once) {
    const pick = at(e.next_on);
    // Small purchases in the same shop do not pay the bill.
    const payment = paidTo(e.merchant).find((r) => r.date >= e.since && pick - at(r.date) <= EARLY && at(r.date) - pick <= LATE && r.amount >= e.amount / 2);
    if (payment) settled.add(payment);
    else if (end - pick <= LATE) bills.push({ merchant: e.merchant, name: e.name, amount: e.amount, next: pick, every: 0, edited: true, added: true });
  }
  return { bills, ended, settled };
}
