// AI sorting of uncategorised payments. Sends shop names only: no amounts, dates, notes or
// usernames. public/names.js decides which names are eligible.
import { DEFAULT_CATEGORIES } from './defaults.js';
const STARTER = new Set(DEFAULT_CATEGORIES.filter(([k]) => k === 'expense').map(([, name]) => name));
const SYSTEM = `Match each shop to the best category number, or 0 if unsure. Shops are mostly in Europe. Reply in json only, shop number to category number, e.g. {"1":3,"2":0}`;

/** Only our own starter categories are offered: names the user typed could hold personal data. */
export function sortPrompt(merchants, categories) {
  const offered = categories.filter((c) => c.kind === 'expense' && STARTER.has(c.name));
  const list = (names) => names.map((n, i) => `${i + 1} ${n}`).join('\n');
  return { offered, prompt: { system: SYSTEM, maxTokens: 600, user: `Categories\n${list(offered.map((c) => c.name))}\nShops\n${list(merchants.map((m) => m.slice(0, 60)))}` } };
}

/** Accepts nothing but known numbers, so odd text in a shop name cannot do anything. */
export function readSort(text, merchants, offered) {
  let map;
  try { map = JSON.parse(text); } catch { return null; }
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
  return merchants.map((merchant, i) => ({ merchant, category_id: offered[Number(map[i + 1]) - 1]?.id ?? null }));
}
