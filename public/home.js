// The public home page: why the app is useful, what Free and Plus include. All figures in the picture are made up.
import { tr } from './i18n.js';
import { langMenu, sum, themeMenu } from './ui.js';

const eur = (n) => sum(n * 100, 'EUR').replace(/[.,]00(?!\d)/, '');
export const brandBar = (action) => tr`<header class="brand"><a href="#home"><img src="/icon-192.png" alt="">my$$$</a>${langMenu()}${themeMenu()}${action}</header>`;

const picture = () => {
  const row = (name, n, of, color) => `<div class="ex-row"><span class="row"><span class="grow">${name}</span><b class="num">${eur(n)}</b></span><span class="track"><i style="width:${n / of * 100}%;background:var(--${color})"></i></span></div>`;
  return tr`<figure class="example"><div class="card"><div><p class="soft">Free to spend until payday</p><p class="left-over num">${eur(531)}</p></div>
    <p class="small soft">After your bills and usual spending of ${eur(45)} a day.</p></div>
    <div class="card">${row(tr`Home`, 900, 900, 'out')}${row(tr`Groceries`, 410, 900, 'out')}${row(tr`Eating out`, 185, 900, 'out')}</div>
    <div class="card"><div class="row"><span class="grow"><b>Internet</b><span class="small" style="display:block">Went up from ${eur(30)}. That is ${eur(72)} more a year.</span></span><b class="num">${eur(36)}</b></div></div>
    <figcaption class="small soft">Example with made-up numbers</figcaption></figure>`;
};
const table = () => {
  const yes = tr`<td><span aria-hidden="true">✓</span><span class="hide">Included</span></td>`, line = (name, free = yes, plus = yes) => `<tr><th scope="row">${name}</th>${free}${plus}</tr>`, cell = (t) => `<td>${t}</td>`;
  return tr`<div class="compare"><table><thead><tr><td></td><th scope="col">Free<span>€0</span></th><th scope="col">✨ Plus<span>€3.99 a month</span><span class="small">or €29 a year</span></th></tr></thead>
    <tbody>${line(tr`Spending, income, savings and limits`)}${line(tr`Revolut import with duplicate check`)}${line(tr`Salary forecast and upcoming bills`)}${line(tr`Alerts for unusual payments`)}${line(tr`Reports with charts`)}${line(tr`“Can I afford it?” planner`)}${line(tr`Shared account for up to 10 people`)}</tbody>
    <tbody>${line(tr`<b>AI requests</b>`, cell(tr`10 a month in total`), cell(tr`Daily limits`))}${line(tr`AI chat about your money`, yes, cell(tr`30 a day`))}${line(tr`AI analyses of your budget`, yes, cell(tr`15 a day`))}${line(tr`AI advice on where to save`, yes, cell(tr`10 a day`))}${line(tr`AI sorting of imports`, yes, cell(tr`5 a day`))}${line(tr`AI predictions of yearly and uneven bills`, yes, cell(tr`5 a day`))}${line(tr`Bill scanner for cash`, yes, cell(tr`15 a day`))}</tbody></table></div>`;
};
export function homePage() {
  const start = tr`<a class="btn" href="#signup">Create free account</a>`, demo = tr`<a class="btn quiet" href="#demo">See the demo</a>`;
  return tr`<main class="landing home">${brandBar(tr`<a class="btn quiet" href="#login">Log in</a><a class="btn" href="#signup">Register</a>`)}
    <section class="hero"><div class="pitch"><h1>Know what you can spend before payday</h1>
      <p class="lead soft">my$$$ sorts your Revolut statement, finds your regular bills and shows what is really free to spend until your next salary.</p>
      <div class="go"><div class="pair2">${start}${demo}</div><p class="small soft">No card needed. No access to your bank login.</p></div></div>${picture()}</section>
    <section class="why"><h2>Your balance doesn’t tell the whole story</h2>
      <p>Part of the money in your account is already promised to rent, bills and the next two weeks of food. When you can’t see that part, small purchases feel fine until the last days of the month. my$$$ does that sum for you.</p></section>
    <section><h2>How it works</h2><ol class="steps">
      <li><h3>Bring in your payments</h3><p class="soft">Upload a Revolut statement, or add a payment by hand in a few seconds. Repeated payments are left out.</p></li>
      <li><h3>Check the sorting once</h3><p class="soft">Shops go into categories you choose. The app remembers your choice for the next import.</p></li>
      <li><h3>See what is left</h3><p class="soft">After two salaries it knows your payday, and counts down your bills and usual spending until then.</p></li></ol>
      <p>Want to look first? <a href="#demo">Open the demo with made-up payments</a></p></section>
    <section><h2>What it does for you</h2><div class="gains">
      <div><h3>No surprise bills</h3><p class="soft">See the rent, phone and subscriptions due in the next 30 days, with dates and the total.</p></div>
      <div><h3>Mistakes get noticed</h3><p class="soft">The app points out double charges, quiet price rises and payments far above your usual.</p></div>
      <div><h3>An answer before you buy</h3><p class="soft">Type a price. You see if it fits now, takes from your savings, or when you could afford it.</p></div>
      <div><h3>Less waste, more savings</h3><p class="soft">Find habits that cost more than you think, set monthly limits and watch your goals fill up.</p></div>
      <div><h3>One budget for two</h3><p class="soft">Share an account with your partner or family. Everyone logs in with their own password.</p></div>
      <div><h3>Help in plain words</h3><p class="soft">Ask the AI about your spending, or photograph a cash bill and let it fill in the details.</p></div></div></section>
    <section id="plans"><h2>Free and Plus</h2><p class="soft">Start with Free and stay as long as you like. Plus is for people who want AI help every day.</p>${table()}</section>
    <section class="why"><h2>Your money data stays yours</h2>
      <p>No ads and no tracking. Your data is stored in Germany, and you can download or delete it at any time. AI is off until you switch it on, and your list of payments is never sent to it.</p><p><a href="/privacy.html">Read the privacy page</a></p></section>
    <section class="end"><h2>Find out what is free to spend</h2><div class="pair2">${start}${demo}</div></section>
    <footer class="small soft">my$$$ is independent and not connected with Revolut. Forecasts are estimates, not financial advice.<br>${langMenu('up')}${themeMenu('up')}</footer></main>`;
}
