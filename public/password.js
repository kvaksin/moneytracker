// Judges how guessable a new password is. Runs in the browser for the meter and on the server as
// the rule. Nothing is sent anywhere.
const COMMON = new Set(`password passwort motdepasse contrasena parole qwerty qwertz azerty qwertyuiop asdfghjkl zxcvbnm iloveyou sunshine princess football baseball basketball superman batman pokemon starwars welcome letmein master monkey dragon shadow michael jennifer jordan hunter charlie computer internet samsung google facebook whatever trustno1 admin administrator changeme secret default freedom summer winter spring autumn money bitcoin revolut liverpool chelsea arsenal barcelona juventus ferrari mercedes hello test guest user root login access flower cookie chocolate family love lovely angel jesus ginger pepper cheese killer soccer hockey tigger buster maggie привет пароль йцукен любовь солнышко`.split(' '));
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };

/** 0 = refused, 1 = fair, 2 = good, 3 = strong */
export function strength(password, username = '') {
  let p = String(password ?? '');
  if (p.length < 8) return 0;
  const lower = p.toLowerCase(), name = username.trim().toLowerCase();
  const letters = (s) => s.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  const plain = lower.replace(/[013457@$!]/g, (c) => LEET[c]);
  // "Password123!" and "p@ssw0rd" are one common word with decoration.
  if ([lower, letters(lower), plain, letters(plain), letters(lower.replace(/[\d\W_]+$/u, '').replace(/[013457@$!]/g, (c) => LEET[c]))].some((s) => COMMON.has(s))) return 0;
  if (name.length >= 3) p = p.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
  // Characters that just repeat or continue the one before (aaaa, 1234) add nothing.
  let useful = 0;
  for (let i = 0; i < p.length; i++) if (i === 0 || Math.abs(p.charCodeAt(i) - p.charCodeAt(i - 1)) > 1) useful++;
  const pool = (/[a-zа-яё]/.test(p) ? 26 : 0) + (/[A-ZА-ЯЁ]/.test(p) ? 26 : 0) + (/\d/.test(p) ? 10 : 0) + (/[^\p{L}\d]/u.test(p) ? 33 : 0);
  const bits = Math.min(useful, new Set(p).size * 2) * Math.log2(pool || 1);
  return bits < 42 ? 0 : bits < 60 ? 1 : bits < 80 ? 2 : 3;
}
