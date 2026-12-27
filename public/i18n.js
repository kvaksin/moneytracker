// English is written in the code; French and Russian are looked up here. Only the fixed parts of a template
// are translated, never the values put into it, so a shop called "Cash" keeps its name.
import { FR } from './fr.js';
import { RU } from './ru.js';

const stored = globalThis.localStorage?.getItem('lang');
const device = globalThis.navigator?.language ?? 'en';
export const LANGUAGES = { en: 'English', fr: 'Français', ru: 'Русский' };
const known = (l) => Object.hasOwn(LANGUAGES, l ?? '');
export const LANG = known(stored) ? stored : known(device.slice(0, 2)) ? device.slice(0, 2) : 'en';
const TEXT = { fr: FR, ru: RU }[LANG] ?? {};
export const LOCALE = device.startsWith(LANG) ? device : { en: 'en-GB', fr: 'fr-FR', ru: 'ru-RU' }[LANG];
export function setLang(lang) { localStorage.setItem('lang', lang); location.reload(); }

const HOLE = /\u0001(\d+)\u0002/g;
/** Calls fn(key, holes) for each piece of text or label in the markup and puts its answer back. */
export function eachPhrase(markup, fn) {
  const one = (text) => {
    const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text), holes = [];
    const key = core.replace(/\s+/g, ' ').replace(HOLE, (h) => `{${holes.push(h) - 1}}`);
    return /\p{L}{2}/u.test(key.replace(/\{\d+\}/g, '')) ? before + (fn(key, holes) ?? core) + after : text;
  };
  return markup.split(/(<[^>]*>)/).map((part) => part.startsWith('<')
    ? part.replace(/(\s(?:aria-label|placeholder|alt|title)=")([^"]*)"/g, (_, a, text) => `${a}${one(text)}"`)
    : one(part)).join('');
}
export const withHoles = (parts) => parts.reduce((s, p, i) => `${s}\u0001${i - 1}\u0002${p}`);

export function tr(parts, ...values) {
  if (LANG === 'en') return parts.reduce((s, p, i) => s + values[i - 1] + p);
  return eachPhrase(withHoles(parts), (key, holes) => TEXT[key]?.replace(/\{(\d+)\}/g, (_, i) => holes[i]))
    .replace(HOLE, (_, i) => values[i]);
}
/** Whole messages, such as errors from the server. */
export const T = (text) => TEXT[text] || text;

// Starter categories are stored in English and only shown translated.
const NAMES = ['Groceries', 'Eating out', 'Transport', 'Car & fuel', 'Home & bills', 'Shopping', 'Subscriptions', 'Health', 'Fun',
  'Travel', 'Cash', 'Fees', 'Salary', 'Other income', 'Rainy day', 'Investments'];
export const shownName = (name) => (NAMES.includes(name) ? T(name) : name);
export const storedName = (name) => NAMES.find((n) => T(n).toLowerCase() === String(name).trim().toLowerCase()) ?? name;
