// Reads Revolut account statements (CSV or Excel). Runs in the browser and in Node tests.

export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  const first = text.slice(0, text.indexOf('\n') + 1 || undefined);
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}

async function unzip(buffer) {
  const view = new DataView(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This Excel file could not be read.');
  const files = {};
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLen));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    files[name] = async () => {
      const raw = new Blob([new Uint8Array(buffer, start, size)]);
      return method === 0 ? raw.text() : new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    };
    at += 46 + nameLen + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}
const unxml = (s) => s.replace(/&#(x?)([0-9a-f]+);/gi, (_, x, d) => String.fromCodePoint(parseInt(d, x ? 16 : 10)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const texts = (xml) => unxml([...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => m[1]).join(''));

export async function parseXlsx(buffer) {
  const files = await unzip(buffer);
  const sheet = Object.keys(files).filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort()[0];
  if (!sheet) throw new Error('This Excel file has no sheets.');
  const strings = files['xl/sharedStrings.xml']
    ? [...(await files['xl/sharedStrings.xml']()).matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => texts(m[1])) : [];
  const xml = await files[sheet]();
  return [...xml.matchAll(/<(?:\w+:)?row[\s>][\s\S]*?<\/(?:\w+:)?row>/g)].map(([rowXml]) => {
    const row = [];
    for (const [, attrs, inner = ''] of rowXml.matchAll(/<(?:\w+:)?c((?:\s[^>]*?)?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const ref = /\sr="([A-Z]+)/.exec(attrs)?.[1];
      const col = ref ? [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : row.length;
      const type = /\st="(\w+)"/.exec(attrs)?.[1];
      const value = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)?.[1] ?? '';
      row[col] = type === 's' ? strings[+value] ?? '' : type === 'inlineStr' ? texts(inner) : unxml(value);
    }
    return Array.from(row, (x) => x ?? '');
  }).filter((r) => r.some((x) => x.trim()));
}

export function toCents(s) {
  s = String(s ?? '').replace(/[^\d.,+-]/g, '');
  if (!/\d/.test(s)) return 0;
  const dot = s.lastIndexOf('.'), comma = s.lastIndexOf(',');
  if (comma > dot && (dot >= 0 || s.length - comma <= 3)) s = s.replace(/\./g, '').replace(',', '.');
  else s = s.replace(/,/g, '');
  return Math.round(Number(s) * 100) || 0;
}

function toDate(s) {
  s = s.trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Math.round((Number(s) - 25569) * 86400) * 1000).toISOString().slice(0, 19).replace('T', ' ');
  let m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d?):(\d\d)(?::(\d\d))?)?/.exec(s);
  let y, mo, d;
  if (m) [, y, mo, d] = m;
  else {
    m = /^(\d\d?)[/.](\d\d?)[/.](\d{4})(?:,?\s+(\d\d?):(\d\d)(?::(\d\d))?)?/.exec(s);
    if (!m) return null;
    [, d, mo, y] = m;
    if (+mo > 12) [d, mo] = [mo, d];
  }
  const p = (x) => String(x ?? 0).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)} ${p(m[4])}:${p(m[5])}:${p(m[6])}`;
}

export const merchantKey = (s) =>
  s.toLowerCase().replace(/[\d*#./_-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || s.toLowerCase().trim().slice(0, 200);

const COLUMNS = ['type', 'product', 'started', 'completed', 'description', 'amount', 'fee', 'currency', 'state', 'balance'];
const HEADER = { type: /^type$/, product: /^product$/, started: /^started date/, completed: /^completed date/, description: /^description$/, amount: /^amount$/, fee: /^fee$/, currency: /^currency$/, state: /^(state|status)$/, balance: /^balance$/ };

/** Turns raw rows into { items, skipped }. `value` is signed: negative means money left the account. */
export function readStatement(rows) {
  const headAt = rows.findIndex((r) => r.filter((c) => Object.values(HEADER).some((h) => h.test(c.trim().toLowerCase()))).length >= 5);
  let col = {}, start = headAt + 1;
  if (headAt >= 0) rows[headAt].forEach((c, i) => { for (const k of COLUMNS) if (HEADER[k].test(c.trim().toLowerCase())) col[k] ??= i; });
  else {
    // Revolut translates the headings but keeps the column order.
    start = rows.findIndex((r) => r.length >= 9 && toDate(r[2]) && /^[A-Z]{3,5}$/.test(r[7].trim()));
    if (start >= 0) COLUMNS.forEach((k, i) => { col[k] = i; });
  }
  if (start < 0 || ['description', 'amount', 'currency'].some((k) => col[k] === undefined) || (col.started ?? col.completed) === undefined) {
    throw new Error('This does not look like a Revolut account statement. In Revolut, open the account, tap Statement and choose Excel.');
  }
  const items = [], seen = new Map(), whole = new Set();
  const skipped = { unfinished: 0, savings: 0, repeated: 0 };
  for (const r of rows.slice(start)) {
    const get = (k) => (r[col[k]] ?? '').trim();
    const when = toDate(get('started')) ?? toDate(get('completed'));
    if (!when) continue;
    if ((col.completed !== undefined && !get('completed')) || /revert|declin|fail|pending/i.test(get('state'))) { skipped.unfinished++; continue; }
    const type = get('type').toLowerCase().replace(/_/g, ' ');
    // Savings and pocket rows mirror a transfer already listed under the current account.
    if (/saving|deposit|pocket|vault/i.test(get('product')) && !/interest/.test(type)) { skipped.savings++; continue; }
    const value = toCents(get('amount')) - Math.abs(toCents(get('fee')));
    if (!value) continue;
    // A second real payment changes the balance, so an identical row is the same payment listed twice.
    const line = r.map((x) => String(x ?? '').trim()).join('|');
    if (get('balance') && whole.has(line)) { skipped.repeated++; continue; }
    whole.add(line);
    const description = get('description') || get('type') || 'Revolut', currency = get('currency').toUpperCase();
    const base = [when, description, value, currency, get('product')].join('|').slice(0, 580);
    const nth = seen.get(base) ?? 0;
    seen.set(base, nth + 1);
    items.push({ key: `${base}|${nth}`, date: when.slice(0, 10), description, value, currency, type, merchant: merchantKey(description) });
  }
  return { items, skipped };
}

const GUESSES = [
  ['Subscriptions', /netflix|spotify|youtube|icloud|apple\.com|google (one|storage)|disney|hbo|\bmax\.com|openai|chatgpt|anthropic|claude|github|adobe|microsoft|audible|patreon/],
  ['Groceries', /lidl|aldi|rimi|maxima|\biki\b|norfa|tesco|carrefour|auchan|kaufland|\brewe\b|edeka|penny|spar\b|albert heijn|jumbo|coop|migros|sainsbury|asda|morrisons|waitrose|mercadona|biedronka|prisma|selver|\bbarbora\b|grocer|supermarket|delhaize|colruyt/],
  ['Eating out', /mcdonald|burger|kfc|subway|starbucks|caf[eé]|coffee|restaurant|pizza|sushi|kebab|bakery|wolt|deliveroo|just ?eat|uber ?eats|bolt ?food|glovo|hesburger|\bbar\b|\bpub\b|bistro/],
  ['Car & fuel', /circle k|shell\b|\bbp\b|\besso\b|neste|orlen|viada|\bomv\b|petrol|fuel|parking|easypark/],
  ['Transport', /\buber\b|\bbolt\b|free ?now|lyft|taxi|train|railway|\bmetro\b|\bbus\b|trafi|citybee|\blime\b|\btier\b|transport/],
  ['Travel', /booking\.com|airbnb|ryanair|wizz|easyjet|lufthansa|airbaltic|\bhotel|hostel|airline|expedia|airport/],
  ['Health', /pharma|apotek|apothek|vaistin|aptieka|clinic|dental|dentist|doctor|hospital|\bgym\b|fitness/],
  ['Home & bills', /\brent\b|electric|energy|water|internet|telecom|telia|vodafone|\bo2\b|t-mobile|orange|insurance|ikea|utilit/],
  ['Shopping', /amazon|ebay|zalando|\bzara\b|h&m|\bh & m\b|primark|decathlon|aliexpress|temu|shein|etsy|media ?markt|uniqlo/],
  ['Fun', /cinema|steam|playstation|nintendo|xbox|ticket|theatre|museum|concert/],
];

/** Suggests { kind, category_id, skip } for a statement line, from learned rules first, then known shops. */
export function suggest(item, rules, categories) {
  const out = item.value < 0;
  const named = (kind, name) => categories.find((c) => c.kind === kind && c.name.toLowerCase() === name.toLowerCase())?.id ?? null;
  const rule = rules.get(item.merchant);
  if (rule?.kind === 'own') return { kind: 'own', category_id: null };
  if (rule?.category_id && !(out && rule.kind === 'income')) return { kind: rule.kind, category_id: rule.category_id };
  const text = item.description.toLowerCase();
  if (/exchange/.test(item.type)) return { skip: true, kind: out ? 'expense' : 'income', category_id: null };
  if (/^(to|from|transfer to|transfer from)\b.*(pocket|saving|vault|deposit|flexible cash)/.test(text)) {
    const goals = categories.filter((c) => c.kind === 'saving');
    return { kind: 'saving', category_id: goals.length === 1 ? goals[0].id : null };
  }
  const guess = GUESSES.find(([, re]) => re.test(text))?.[0];
  if (/refund|chargeback/.test(item.type) || (!out && guess && !/transfer|top ?up/.test(item.type))) {
    return { kind: 'expense', category_id: guess ? named('expense', guess) : null };
  }
  if (!out) return { kind: 'income', category_id: /salary|payroll|wage/.test(text) ? named('income', 'Salary') : null };
  if (/^atm|cash withdrawal/.test(item.type)) return { kind: 'expense', category_id: named('expense', 'Cash') };
  if (/fee|charge/.test(item.type)) return { kind: 'expense', category_id: named('expense', 'Fees') };
  return { kind: 'expense', category_id: guess ? named('expense', guess) : null };
}

/** Signed bank value -> stored amount. Refunds become negative spending; savings withdrawals negative saving. */
export const storedAmount = (kind, value) => (kind === 'income' ? value : -value);
