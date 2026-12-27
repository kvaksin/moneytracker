// "Can I afford it?" Works on the device from the forecast: the price typed is never sent anywhere.
const monthsOn = (date, n) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, new Date(Date.UTC(y, m + n, 0)).getUTCDate()))).toISOString().slice(0, 10);
};
const LIMIT = 24, SOON = 3;

/** @param f the forecast: money free until the next salary, and what a normal month leaves over  @param price in cents
 *  @returns { answer, ... } once: yes | tight | saving | wait | no, every month: yes | saving | no */
export function afford(f, price, monthly = false) {
  const over = f.month.left, save = f.month.saving;
  if (monthly) {
    if (price <= over) return { answer: 'yes', left: over - price };
    if (price <= over + save) return { answer: 'saving', use: price - over, save };
    return { answer: 'no', cut: price - over };
  }
  const left = f.free - price;
  // Less than three usual days of spending is a thin cushion.
  if (left >= 0) return { answer: left < f.perDay * 3 ? 'tight' : 'yes', left };
  if (price <= f.free + f.saving) return { answer: 'saving', use: price - f.free, save: f.saving };
  if (over > 0) {
    const n = Math.ceil((price - f.free) / over);
    if (n <= LIMIT) return { answer: 'wait', months: n, date: monthsOn(f.date, n - 1), left: f.free + n * over - price };
  }
  return { answer: 'no', cut: Math.ceil((price - f.free) / SOON) - over, soon: SOON };
}
