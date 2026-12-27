// Finds money moved between a person's own accounts (e.g. current -> joint) when both
// statements are imported, so the two sides cancel out instead of counting as spending and income.

const PARTY = /^(?:transfer |payment )?(to|from) (.+)$/;
const MAX_GAP_MS = 10 * 60 * 1000; // Revolut books both sides within moments of each other

const words = (s) => new Set(s.replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 1));
/** "Ann Lee" matches "Ann Lee & Bob Ray" (joint), but not "Tom Lee". */
export const partyOf = (merchant) => PARTY.exec(merchant ?? '')?.[2] ?? null;
export function sameHolder(a, b) {
  const [small, big] = [words(a), words(b)].sort((x, y) => x.size - y.size);
  return small.size >= 2 && [...small].every((w) => big.has(w));
}

/** @param rows [{ id, batch_id, merchant, currency, value, at }] value is signed, `at` is "YYYY-MM-DD HH:MM:SS"
 *  @returns [[outId, inId], ...] each row used at most once, closest in time first */
export function matchTransfers(rows) {
  const parsed = rows.flatMap((r) => {
    const m = PARTY.exec(r.merchant ?? ''), time = Date.parse(`${r.at.replace(' ', 'T')}Z`);
    // Wording and sign must agree, which leaves out things like a reversed transfer.
    return m && !Number.isNaN(time) && (m[1] === 'to') === (r.value < 0) ? [{ ...r, party: m[2], time }] : [];
  });
  const incoming = parsed.filter((r) => r.value > 0), options = [];
  for (const o of parsed) {
    if (o.value > 0) continue;
    for (const i of incoming) {
      const gap = Math.abs(o.time - i.time);
      if (o.value === -i.value && o.currency === i.currency && o.batch_id !== i.batch_id
        && gap <= MAX_GAP_MS && sameHolder(o.party, i.party)) options.push([gap, o.id, i.id]);
    }
  }
  const used = new Set();
  return options.sort((a, b) => a[0] - b[0]).flatMap(([, o, i]) =>
    used.has(o) || used.has(i) ? [] : (used.add(o).add(i), [[o, i]]));
}

const VALUE = `case when kind='income' then amount_cents else -amount_cents end`;

export const candidates = (q, userId) => q(
  `select id, batch_id, merchant, currency, (${VALUE})::float8 as value, split_part(import_key,'|',1) as at
   from transactions where user_id=$1 and not deleted and import_key is not null and pair_id is null and not pair_off
     and merchant ~ '^(transfer |payment )?(to|from) '`, [userId]);

/** Releases pairs that no longer balance (one side deleted or edited), then pairs new matches. Returns how many. */
export async function relinkTransfers(q, userId) {
  await q(`update transactions set pair_id=null where user_id=$1 and pair_id in (
      select pair_id from transactions where user_id=$1 and pair_id is not null
      group by pair_id having count(*) filter (where not deleted) <> 2 or sum(${VALUE}) <> 0)`, [userId]);
  const pairs = matchTransfers(await candidates(q, userId));
  if (pairs.length) {
    await q(`update transactions t set pair_id=p.pair from jsonb_to_recordset($2::jsonb) as p(id uuid, pair uuid)
      where t.id=p.id and t.user_id=$1`,
      [userId, JSON.stringify(pairs.flatMap(([o, i]) => [{ id: o, pair: o }, { id: i, pair: o }]))]);
  }
  return pairs.length;
}
