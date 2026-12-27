// AI chat and bill scanner. The chat sends the same anonymous totals as the tips (buildPrompt),
// plus what the user types after scrub(). Conversations and photos are never stored.
import { answerIn } from './languages.js';
import { buildPrompt, monthFacts, safeLabels } from './insights.js';
import { DEFAULT_CATEGORIES } from './defaults.js';

const starters = DEFAULT_CATEGORIES.filter(([k]) => k === 'expense').map(([, n]) => n);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const whole = (s) => new RegExp(`(?<![\\p{L}\\d])${escapeRe(s)}(?![\\p{L}\\d])`, 'giu');

/** Removes what we can recognise as personal from typed text: contact details, account and card
 *  numbers, the account's name and usernames, and the user's own category names (sent as "Custom expense 1"). */
export function scrub(text, names, categories) {
  let out = String(text ?? '').slice(0, 400)
    .replace(/\S+@\S+/g, '[email]')
    .replace(/\b[A-Z]{2}\d{2}(?: ?[A-Z]{4})?(?: ?(?=[A-Z]{0,3}\d)[A-Z0-9]{2,4}){2,8}\b/gi, '[account]')
    .replace(/\+?\d(?:[ \-/]?\d){8,}/g, '[number]');
  for (const n of names) if (n.length > 2) out = out.replace(whole(n), '[me]');
  const labels = safeLabels(categories);
  for (const c of [...categories].sort((a, b) => b.name.length - a.name.length)) {
    if (labels.get(c.id) !== c.name) out = out.replace(whole(c.name), labels.get(c.id));
  }
  return out.trim();
}

const CHAT = `You are the assistant in a personal budget app. Reply in json only: {"reply":"max 60 words, plain text, in the user's language","add":[{"kind":"expense|income|saving","amount":12.5,"category":"exact name or null","note":"max 4 words","date":"YYYY-MM-DD"}]}
"add" is only for money the user says was spent, received or saved; otherwise []. The app asks the user to confirm each entry, so never say it is already saved. Never put a person's name in "note".
For "can I afford it": start with yes, no or tight, then judge by "Free until next salary": yes if the price is under half of it, tight if under all of it, otherwise no. Say when the next salary is expected and, when the answer is not yes, what would make it possible: waiting for the salary (only if a normal month leaves enough), spending less per day, or using savings. If there is no forecast, use "Usually left" instead. Quote figures exactly as given; never work out your own averages, and never use months marked incomplete or no data. Forecasts are estimates. The bank balance is unknown; mention it if it matters. No advice on investments or loans. If data is missing, say so.`;

/** Dates and sums only: who pays the salary and what the bills are for stays in the app. */
function forecastLines(f) {
  const eur = (c) => Math.round(c / 100);
  if (!f) return ['Forecast: none yet, no monthly salary recognised'];
  if (f.late) return [`Forecast: salary of about ${eur(f.amount)} was expected on ${f.date} but is not recorded yet`];
  return [`Forecast: next salary about ${eur(f.amount)} on ${f.date}, in ${f.left} days. Until then: have ${eur(f.now)} left from the last salary,${f.extraSum ? ` other salary expected ${eur(f.extraSum)},` : ''} bills due ${eur(f.billsDue)}, usual daily spending ${eur(f.perDay)} a day = ${eur(f.daily)}, usual savings ${eur(f.saving)}.`,
    `Free until next salary: ${eur(f.free)}. To stay above zero, spend at most ${eur(f.canSpend)} a day.`,
    `A normal month: salary ${eur(f.month.income)}, spending ${eur(f.month.spending)}, savings ${eur(f.month.saving)}, leaves ${eur(f.month.left)}.`];
}

export function chatPrompt({ message, history, names, categories, totals, currency, today, lang, ahead }) {
  const labels = safeLabels(categories);
  const data = buildPrompt(categories, totals, currency, today)?.user ?? `${currency}, no spending recorded yet`;
  const limits = categories.filter((c) => c.kind === 'expense' && c.goal).map((c) => `${labels.get(c.id)} ${Math.round(c.goal / 100)}`);
  const saved = totals.reduce((n, t) => n + (t.kind === 'saving' && t.currency === currency ? t.sum : 0), 0);
  const { months, usual, full } = monthFacts(totals, currency, today), known = months.filter((x) => x.state !== 'no data');
  const facts = [`Today ${today}. Totals for 3 months, oldest first (xN = payments this month):`, data,
    known.length && `Left over (income minus spending and savings): ${known.map((x) => `${x.month} ${Math.round(x.left / 100)} (${x.state})`).join(', ')}`,
    `Usually left per month: ${usual === null ? 'unknown, no complete month yet' : `${Math.round(usual / 100)}, from ${full} complete month${full > 1 ? 's' : ''}`}`,
    ...forecastLines(ahead),
    `Savings in total: ${Math.round(saved / 100)}`, limits.length && `Monthly limits: ${limits.join(', ')}`,
    `Categories: ${categories.filter((c) => c.kind === 'expense').map((c) => labels.get(c.id)).join(', ')}`].filter(Boolean).join('\n');
  // Only the last two exchanges: enough for follow-ups, and it keeps the token count flat.
  const past = (Array.isArray(history) ? history : []).slice(-4).map((h) => ({
    role: h?.role === 'assistant' ? 'assistant' : 'user', content: scrub(h?.text, names, categories),
  })).filter((h) => h.content);
  const language = answerIn(lang) ? `\nReply and write notes in ${answerIn(lang)} unless the user writes in another language. In the reply translate category names, but keep "Custom ..." labels exactly. In "category" always use the exact name from the list.` : '';
  return { system: `${CHAT}${language}\n\n${facts}`, history: past, user: scrub(message, names, categories), maxTokens: 350 };
}

const isDate = (s) => /^20\d\d-\d\d-\d\d$/.test(s ?? '') && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
const cents = (n) => (Number.isFinite(n) && Math.abs(n) >= 0.01 && Math.abs(n) < 1e8 ? Math.round(Math.abs(n) * 100) : 0);
const parse = (text) => { try { const o = JSON.parse(text); return o && typeof o === 'object' ? o : null; } catch { return null; } };

export function readChat(text, categories, today) {
  const out = parse(text), labels = safeLabels(categories);
  if (!out || typeof out.reply !== 'string' || !out.reply.trim()) return null;
  const real = new Map(categories.map((c) => [labels.get(c.id), c.name]));
  const add = (Array.isArray(out.add) ? out.add : []).slice(0, 5).flatMap((a) => {
    const amount = cents(a?.amount);
    if (!amount || !['expense', 'income', 'saving'].includes(a.kind)) return [];
    const cat = categories.find((c) => c.kind === a.kind && labels.get(c.id).toLowerCase() === String(a.category ?? '').toLowerCase());
    return [{ kind: a.kind, amount, category_id: cat?.id ?? null, note: String(a.note ?? '').slice(0, 60), date: isDate(a.date) && a.date <= today ? a.date : today }];
  });
  return { reply: out.reply.trim().slice(0, 800).replace(/Custom (?:expense|income|saving) \d+/g, (l) => real.get(l) ?? l), add };
}

export function scanPrompt(image) {
  return {
    system: `Read the shop receipt or bill in the photo. Reply in json only: {"total":12.5,"currency":"EUR","date":"YYYY-MM-DD or null","shop":"name or null","category":"one of: ${starters.join(', ')}, or null"}. "total" is the final amount paid. If it is not a receipt or the total is unreadable, use {"total":null}. Never output names of people, card numbers or addresses.`,
    user: 'Read this receipt.', image, maxTokens: 150,
  };
}

export function readScan(text, categories, today, currency) {
  const out = parse(text), amount = cents(out?.total);
  if (!out) return null;
  if (!amount) return { amount: 0 };
  return {
    amount, currency: /^[A-Z]{3}$/.test(out.currency ?? '') ? out.currency : currency,
    date: isDate(out.date) && out.date <= today ? out.date : today,
    note: typeof out.shop === 'string' ? out.shop.trim().slice(0, 60) : '',
    category_id: categories.find((c) => c.kind === 'expense' && c.name === out.category && starters.includes(c.name))?.id ?? null,
  };
}
