// Finds payments in a statement that the account already has, so they are not saved twice.

/** The bank's time in a payment's key, in ms, or null when the statement gave only a date. */
const timeOf = (key) => {
  const at = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\|/.exec(key ?? '');
  return at && at[2] !== '00:00:00' ? Date.parse(`${at[1]}T${at[2]}Z`) : null;
};

/** @param items [{ key, value, currency, date }] from the statement; value is signed, negative means money left
 *  @param saved [{ id, key, batch_id, value, currency, date, note }] what the account has; key is null for typed entries
 *  @param fileKeys every key in the same file. A saved payment that is itself in the file can't be the twin of another
 *    one: a purchase and its round-up into savings share the second and the amount, yet are two payments.
 *  @returns Map key -> { why, id, note }: `saved` the very same row, `bank` the same payment from a different kind of
 *    statement, `typed` an entry the user made by hand. Each saved payment answers for one item only. */
export function findDuplicates(items, saved, fileKeys, batch = null) {
  const found = new Map(), used = new Set(), byKey = new Map(saved.filter((s) => s.key).map((s) => [s.key, s])), inFile = new Set(fileKeys);
  const take = (item, why, s) => { used.add(s.id); found.set(item.key, { why, id: s.id, note: s.note }); };
  for (const i of items) if (byKey.has(i.key)) take(i, 'saved', byKey.get(i.key));
  const alike = (i, s) => !used.has(s.id) && s.value === i.value && s.currency === i.currency;
  for (const i of items) {
    const at = timeOf(i.key);
    if (found.has(i.key) || at === null) continue;
    // Excel stores times as fractions, which can move them by a second.
    const s = saved.find((x) => x.key && alike(i, x) && x.batch_id !== batch && !inFile.has(x.key) && timeOf(x.key) !== null && Math.abs(timeOf(x.key) - at) <= 1000);
    if (s) take(i, 'bank', s);
  }
  for (const i of items) {
    if (found.has(i.key)) continue;
    const s = saved.find((x) => !x.key && alike(i, x) && x.date === i.date);
    if (s) take(i, 'typed', s);
  }
  return found;
}
