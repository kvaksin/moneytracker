import { findDuplicates } from './duplicates.js';
import { createHash } from 'node:crypto';
import { hashPassword, verifyPassword, newToken, hashToken } from './auth.js';
import { DEFAULT_CATEGORIES } from './defaults.js';
import { relinkTransfers } from './transfers.js';
import { countedTransfers, findFixes, findHabits, checkMonth, monthBefore } from './checkup.js';
import { forecast } from './forecast.js';
import { unusual, upcoming } from './watch.js';
import { demo } from './demo.js';
import { ANALYSES, facts, analysisPrompt, readAnalysis } from './analyses.js';
import { buildPrompt, readTips } from './insights.js';
import { chatPrompt, readChat, scanPrompt, readScan } from './assistant.js';
import { stripeLink, countPaid } from './stripe.js';
import { sortPrompt, readSort } from './sorting.js';
import { symbolPrompt, readSymbols } from './symbols.js';
import { EVERY, MAX_SHOPS, candidates, expected, guessPrompt, readGuesses } from './guess.js';
import { strength } from '../public/password.js';
import { MAX_NAMES, canSend, looksLikePerson } from '../public/names.js';

const KINDS = ['expense', 'income', 'saving'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SESSION_DAYS = 180;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (m) => { throw new HttpError(400, m); };

const v = {
  str(x, max, label) {
    if (typeof x !== 'string' || !x.trim() || x.length > max) bad(`${label} is missing or too long`);
    return x.trim();
  },
  note(x) { return typeof x === 'string' ? x.trim().slice(0, 300) : ''; },
  kind(x) { return KINDS.includes(x) ? x : bad('Unknown type'); },
  id(x) { return typeof x === 'string' && UUID.test(x) ? x : bad('Bad id'); },
  optId(x) { return x == null || x === '' ? null : v.id(x); },
  amount(x) { return Number.isSafeInteger(x) && x !== 0 && Math.abs(x) < 1e13 ? x : bad('Enter an amount'); },
  goal(x) { return x == null ? null : Number.isSafeInteger(x) && x > 0 && x < 1e13 ? x : bad('Enter a valid amount'); },
  currency(x) { return typeof x === 'string' && /^[A-Z]{3,5}$/.test(x) ? x : bad('Bad currency'); },
  date(x) {
    const ok = typeof x === 'string' && /^(19|20)\d\d-\d\d-\d\d$/.test(x)
      && !Number.isNaN(Date.parse(x)) && new Date(x).toISOString().startsWith(x);
    return ok ? x : bad('Bad date');
  },
  username(x) {
    const u = String(x ?? '').trim().toLowerCase();
    return /^[a-z0-9._@+-]{3,60}$/.test(u) ? u : bad('Username needs 3–60 letters, numbers or . _ - @');
  },
  password(x, username) {
    if (typeof x !== 'string' || x.length < 8 || x.length > 200) bad('Password needs at least 8 characters');
    return strength(x, username) ? x : bad('That password is too easy to guess. Make it longer, for example with three unrelated words.');
  },
};

const taken = (e) => { if (e.code === '23505') return []; throw e; };

/** Creates an account with its first user, the owner. Returns that user's id, or null when the username is taken. */
export async function createUser(q, username, password, currency = 'EUR', name = username) {
  // One statement, so an account never exists without its owner and starter categories.
  const rows = await q(
    `with a as (insert into accounts (name, currency) select $5, $3 where not exists (select 1 from users where username=$1) returning id),
     u as (insert into users (username, password_hash, account_id) select $1, $2, a.id from a returning id),
     m as (insert into members (user_id, account_id, owner) select u.id, a.id, true from u, a),
     c as (insert into categories (user_id, kind, name, emoji, created_at)
       select a.id, d.kind, d.name, d.emoji, now() + d.ord * interval '1 millisecond'
       from a, jsonb_to_recordset($4::jsonb) as d(kind text, name text, emoji text, ord int))
     select id from u`,
    [username, await hashPassword(password), currency,
      JSON.stringify(DEFAULT_CATEGORIES.map(([kind, label, emoji], ord) => ({ kind, name: label, emoji, ord }))), name]).catch(taken);
  return rows[0]?.id ?? null;
}

const TX = `id, kind, category_id, amount_cents::float8 as amount, currency,
  to_char(date,'YYYY-MM-DD') as date, note, (import_key is not null) as imported, (pair_id is not null) as paired, (pair_id is not null or ignored) as own`;

// SQL: did the money leave the account?
const OUT = `((kind='income') = (amount_cents < 0))`;

/** Free: 10 AI answers a month for the whole account. Plus: only the daily limits. */
const FREE_AI = 10;
// AI requests of any kind in 24 hours, for each account. This is what Plus includes; Free also has its monthly allowance.
const DAY_AI = 30;
// SQL: the plan as it counts today, and the AI answers used this month.
// Every query using these reads from accounts.
const GIVEN = `(plan='plus' and (plan_until is null or plan_until >= current_date))`;
// Three days of grace, because Stripe charges a little after the period ends and may need to try again.
const PAID = `(plan<>'free' and coalesce(stripe_until + 3 >= current_date, false))`;
const PLAN = `case when ${GIVEN} or ${PAID} then 'plus' else 'free' end`;
// Given by an admin: until when, null meaning no end. Paid through Stripe: the paid date.
const PLAN_DATES = `to_char(case when ${GIVEN} or not ${PAID} then plan_until end,'YYYY-MM-DD') as until, ${GIVEN} as given, to_char(case when ${PAID} then stripe_until end,'YYYY-MM-DD') as paid`;
const AI_USED = `case when ai_month=to_char(now(),'YYYY-MM') then ai_used else 0 end`;
// Needs the alias a for accounts. An account owned by an admin always has Plus. One an admin was only added to stays normal.
const HOUSE = `exists(select 1 from members h join users hu on hu.id=h.user_id where h.account_id=a.id and h.owner and hu.is_admin)`;
const SUBSCRIBED = `exists(select 1 from stripe_subs x where x.user_id=a.id and not x.ended)`;
const MAX_PEOPLE = 10;
// An admin helping in a tenant's account can see and edit it, but not change who can log in, delete it, or spend its AI requests.
const NOT_AS_ADMIN = new Set(['PUT password', 'DELETE account', 'POST people', 'PUT people', 'DELETE people', 'PUT ai', 'POST tips', 'POST analysis', 'POST chat', 'POST scan', 'POST sort', 'POST bill-guess', 'POST symbols', 'POST ideas', 'DELETE ideas']);
const isPlus = (user) => user.plan === 'plus' || user.house;
/** AI answers allowed this month; null means no monthly limit. An admin can set another number for one account. */
const aiKey = (account) => `ai-day:${account.id}`;
const allowance = (user) => user.ai_allowance ?? (isPlus(user) ? null : FREE_AI);

/** Builds the API. `q(sql, params)` runs one statement and resolves to its rows. */
export function createApp(q, { secure = true, ai = null, stripe = false, refunds = null } = {}) {
  const cookie = (value, age) =>
    `session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`;

  async function startSession(ctx, userId) {
    const token = newToken();
    await q(`insert into sessions (token_hash, user_id, expires_at, account_id) select $1, id, now() + $3 * interval '1 day', account_id from users where id=$2`, [hashToken(token), userId, SESSION_DAYS]);
    ctx.setCookie = cookie(token, SESSION_DAYS * 86400);
  }

  // Counts the attempt first, then checks, so parallel requests cannot slip past the limit.
  async function limit(key, max, minutes, message = 'Too many attempts. Please wait a while and try again.') {
    await q(`insert into attempts (key) values ($1)`, [key]);
    await recent(key, max, minutes, message);
  }
  async function recent(key, max, minutes, message = 'Too many attempts. Please wait a while and try again.') {
    const [{ n }] = await q(
      `select count(*)::int as n from attempts where key=$1 and at > now() - $2 * interval '1 minute'`, [key, minutes]);
    if (n > max) throw new HttpError(429, message);
  }

  const publicRoutes = {
    // Made-up data for the public demo. No account and no database involved.
    'GET demo': async ({ query }) => demo(v.date(query.get('today'))),
    async 'POST signup'({ body, ip }, ctx) {
      const username = v.username(body.username), password = v.password(body.password, username);
      const currency = v.currency(body.currency ?? 'EUR');
      await limit(`signup:${ip}`, 10, 60);
      const id = await createUser(q, username, password, currency);
      if (!id) throw new HttpError(409, 'That username is taken');
      await startSession(ctx, id);
      return { ok: true };
    },
    async 'POST login'({ body, ip }, ctx) {
      const username = String(body.username ?? '').trim().toLowerCase().slice(0, 60);
      const password = String(body.password ?? '').slice(0, 200);
      await limit(`login:${ip}`, 30, 1440, 'Too many wrong passwords. For safety, logging in from here is blocked for up to 24 hours.');
      await recent(`login:${ip}`, 10, 15);
      await limit(`login-user:${username}`, 40, 60);
      const [user] = await q(`select id, password_hash from users where username=$1`, [username]);
      // Hash even for unknown users so response time doesn't reveal which names exist.
      const ok = user ? await verifyPassword(password, user.password_hash) : (await hashPassword(password), false);
      if (!ok) throw new HttpError(401, 'Wrong username or password');
      // Only this attempt is forgiven for the address. Clearing them all would let someone with an
      // account of their own reset the counter while guessing another person's password.
      await q(`delete from attempts where key=$1 or at < now() - interval '1 day'
        or ctid = (select ctid from attempts where key=$2 order by at desc limit 1)`, [`login-user:${username}`, `login:${ip}`]);
      await q(`delete from sessions where expires_at < now()`);
      await startSession(ctx, user.id);
      return { ok: true };
    },
  };

  async function payPages() {
    const saved = Object.fromEntries((await q(`select key, words from settings where key in ('stripe_month','stripe_year','stripe_portal')`)).map((x) => [x.key, x.words]));
    return { month: saved.stripe_month ?? null, year: saved.stripe_year ?? null, portal: saved.stripe_portal ?? null };
  }
  /** Payment pages for the owner. Hidden until Stripe can report payments, so nobody pays without getting Plus, and while a subscription runs, so nobody pays twice. */
  async function payFor(user) {
    const pages = await payPages(), buy = (link) => (link && stripe && user.owner && !user.subscribed && !isPlus(user) ? `${link}?client_reference_id=${user.id}` : null);
    return { month: buy(pages.month), year: buy(pages.year), portal: user.subscribed && user.owner ? pages.portal : null, subscribed: user.subscribed, onSale: !!(stripe && (pages.month || pages.year)) };
  }

  // Account management only. Nothing here returns anyone's payments, categories or totals; for that an admin
  // has to open the account with `POST open`, which is recorded.
  const adminRoutes = {
    async 'GET accounts'({ user }) {
      return q(`select a.id, a.id=$1 as own, a.name, ${PLAN} as plan, a.plan as mode, ${HOUSE} as admin, to_char(a.created_at,'YYYY-MM-DD') as created, ${AI_USED} as used,
        to_char(plan_since,'YYYY-MM-DD') as since, ${PLAN_DATES}, ${SUBSCRIBED} as subscribed,
        ai_blocked as blocked, ai_allowance as allowance, ai_cap_micros::float8 as cap,
        (select coalesce(json_agg(json_build_object('id', p.id, 'username', p.username, 'owner', m.owner, 'admin', p.is_admin, 'me', p.id=$2) order by m.owner desc, p.username), '[]') from members m join users p on p.id=m.user_id where m.account_id=a.id) as people,
        (select json_build_object('id', p.id, 'amount', p.amount, 'currency', p.currency, 'date', to_char(p.paid_at,'YYYY-MM-DD'), 'until', to_char(p.paid_until,'YYYY-MM-DD'), 'ended', x.ended)
          from payments p join stripe_subs x on x.id=p.sub_id where x.user_id=a.id and p.reverted_at is null order by p.paid_at desc, p.id limit 1) as last
        from accounts a order by a.name`, [user.id, user.login]);
    },
    async 'POST accounts'({ body: b }) {
      const username = v.username(b.username);
      const id = await createUser(q, username, v.password(b.password, username), v.currency(b.currency ?? 'EUR'), b.name ? v.str(b.name, 60, 'Name') : username);
      if (!id) throw new HttpError(409, 'That username is taken');
      return { ok: true };
    },
    async 'PUT accounts'({ user, body: b }) {
      const target = await otherAccount(user, b.id);
      if (b.plan === undefined) {
        await q(`update accounts set name=$2 where id=$1`, [target.id, v.str(b.name, 60, 'Name')]);
        return { ok: true };
      }
      if (!['auto', 'plus', 'free'].includes(b.plan)) bad('Unknown type');
      const until = b.plan === 'plus' && b.until ? v.date(b.until) : null;
      if (until && until < new Date().toISOString().slice(0, 10)) bad('The end date is in the past');
      // Extending keeps the original start; a new or returning Plus starts today.
      await q(`update accounts set plan_since = case when $2<>'plus' then null when ${GIVEN} then coalesce(plan_since, current_date) else current_date end,
        plan=$2, plan_until=$3 where id=$1`, [target.id, b.plan, until]);
      return { ok: true };
    },
    async 'DELETE accounts'({ user, body: b }) {
      const target = await otherAccount(user, b.id);
      await confirmPassword(user, b.password);
      await deleteAccount(target.id);
      return { ok: true };
    },
    // Takes back the latest payment: optionally refunds it and stops the subscription in Stripe, then stops counting it here.
    async 'POST revert'({ user, body: b }) {
      const target = await otherAccount(user, b.id);
      const [last] = await q(`select p.id, p.sub_id, p.amount::float8 as amount from payments p join stripe_subs x on x.id=p.sub_id
        where x.user_id=$1 and p.reverted_at is null order by p.paid_at desc, p.id limit 1`, [target.id]);
      // The admin confirmed one particular payment. If a newer one arrived meanwhile, they should look again.
      if (!last || last.id !== b.payment) throw new HttpError(409, 'The payments have changed. Please look again.');
      if ((b.refund === true || b.stop === true) && !refunds) bad('Refunds are not connected to Stripe yet');
      await confirmPassword(user, b.password);
      let refund = null, problem = null;
      if (b.refund === true && last.amount > 0) {
        try { refund = await refunds.refund(last.id); }
        catch (e) { throw new HttpError(502, `Stripe: ${e.message}`); } // nothing was changed
      }
      await q(`update payments set reverted_at=now(), refund_id=$2 where id=$1`, [last.id, refund]);
      if (b.stop === true) {
        try {
          await refunds.cancel(last.sub_id);
          await q(`update stripe_subs set ended=true where id=$1`, [last.sub_id]);
        } catch (e) { problem = e.message; }
      }
      await countPaid(q, last.sub_id);
      return { refunded: !!refund, problem };
    },
    // Tokens and estimated cost per account and month. Counts only, never what was asked.
    async 'GET usage'() {
      return q(`select user_id as id, month, requests, input_tokens::float8 as input, output_tokens::float8 as output, cost_micros::float8 as cost
        from ai_usage order by month desc`);
    },
    async 'GET pay-pages'() { return { ...await payPages(), hook: !!stripe, refunds: !!refunds }; },
    async 'PUT pay-pages'({ body: b }) {
      const links = { stripe_month: stripeLink(b.month), stripe_year: stripeLink(b.year), stripe_portal: stripeLink(b.portal, true) };
      if (links.stripe_month === undefined || links.stripe_year === undefined) bad('Payment links start with https://buy.stripe.com/');
      if (links.stripe_portal === undefined) bad('The customer portal link starts with https://billing.stripe.com/p/login/');
      for (const [key, words] of Object.entries(links)) await q(`insert into settings (key, words) values ($1, $2) on conflict (key) do update set words=excluded.words`, [key, words]);
      return { ok: true };
    },
    async 'GET ai-daily'() {
      const [days, [cap]] = await Promise.all([
        q(`select user_id as id, to_char(day,'YYYY-MM-DD') as day, feature, requests, tokens::float8 as tokens, cost_micros::float8 as cost
           from ai_daily where day > current_date - 30 order by day`),
        q(`select value::float8 as value from settings where key='ai_cap_micros'`),
      ]);
      return { days, cap: cap?.value ?? null, free: FREE_AI };
    },
    // One account's AI limits, or with `everyone` the cost limit for all accounts together.
    async 'PUT ai-limits'({ user, body: b }) {
      const whole = (x, max) => (x == null ? null : Number.isSafeInteger(x) && x >= 0 && x <= max ? x : bad('Enter a valid limit'));
      const cap = whole(b.cap, 1e11);
      if (b.everyone === true) {
        await q(`insert into settings (key, value) values ('ai_cap_micros', $1) on conflict (key) do update set value=excluded.value`, [cap]);
        return { ok: true };
      }
      const target = await otherAccount(user, b.id);
      if (b.restart === true) { await q(`update accounts set ai_used=0 where id=$1`, [target.id]); await q(`delete from attempts where key=$1`, [aiKey(target)]); }
      else await q(`update accounts set ai_blocked=$2, ai_allowance=$3, ai_cap_micros=$4 where id=$1`, [target.id, b.blocked === true, whole(b.allowance, 100000), cap]);
      return { ok: true };
    },
    // Payments for Plus and the admin's own notes about tenants. A deleted tenant's payments stay in the sums, without a name.
    async 'GET crm'() {
      const [payments, people, notes] = await Promise.all([
        q(`select p.id, a.id as account, p.amount::float8 as amount, p.currency, to_char(p.paid_at,'YYYY-MM-DD') as date, to_char(p.paid_until,'YYYY-MM-DD') as until,
             p.reverted_at is not null as reverted, p.refund_id is not null as refunded
           from payments p left join stripe_subs x on x.id=p.sub_id left join accounts a on a.id=x.user_id order by p.paid_at desc, p.id`),
        q(`select account_id as id, stage, contact, to_char(follow_up,'YYYY-MM-DD') as follow from crm`),
        q(`select id, account_id as account, text, to_char(created_at,'YYYY-MM-DD') as date from crm_notes order by created_at desc, id`),
      ]);
      return { payments, people, notes };
    },
    async 'PUT crm'({ user, body: b }) {
      const target = await otherAccount(user, b.id);
      if (!['new', 'active', 'risk', 'lost'].includes(b.stage)) bad('Unknown type');
      const contact = typeof b.contact === 'string' ? b.contact.trim().slice(0, 200) : '';
      await q(`insert into crm (account_id, stage, contact, follow_up) values ($1,$2,$3,$4)
        on conflict (account_id) do update set stage=excluded.stage, contact=excluded.contact, follow_up=excluded.follow_up`, [target.id, b.stage, contact, b.follow ? v.date(b.follow) : null]);
      return { ok: true };
    },
    async 'POST crm'({ user, body: b }) {
      const target = await otherAccount(user, b.id);
      await q(`insert into crm_notes (account_id, text) values ($1,$2)`, [target.id, v.str(b.text, 1000, 'Note')]);
      return { ok: true };
    },
    async 'DELETE crm'({ body: b }) {
      await q(`delete from crm_notes where id=$1`, [v.id(b.note)]);
      return { ok: true };
    },
    // Feature requests from everyone. Approving only marks one as wanted; nothing is built by itself.
    async 'GET requests'() {
      return q(`select i.id, i.title, i.detail, i.status, u.username, to_char(i.created_at,'YYYY-MM-DD') as date from ideas i join users u on u.id=i.user_id
        order by array_position(array['new','approved','done','declined'], i.status), i.created_at desc, i.id`);
    },
    async 'PUT requests'({ body: b }) {
      if (!['new', 'approved', 'declined', 'done'].includes(b.status)) bad('Unknown type');
      const rows = await q(`update ideas set status=$2, decided_at=case when $2='new' then null else now() end where id=$1 returning id`, [v.id(b.id), b.status]);
      if (!rows.length) throw new HttpError(404, 'Not found');
      return { ok: true };
    },
    async 'POST users'({ user, body: b }) { return addPerson((await otherAccount(user, b.account)).id, b); },
    // Gives an existing login access to one more tenant.
    async 'POST assign'({ user, body: b }) {
      const target = await otherUser(user, b.id, true), account = await ownOr(user, b.account);
      const [{ n, already }] = await q(`select count(*)::int as n, coalesce(bool_or(user_id=$2), false) as already from members where account_id=$1`, [account, target.id]);
      if (already) bad('This person is already in that account');
      if (n >= MAX_PEOPLE) bad('An account can have up to 10 people');
      await q(`insert into members (user_id, account_id, owner) values ($1,$2, not exists(select 1 from members where account_id=$2)) on conflict do nothing`, [target.id, account]);
      return { ok: true };
    },
    // From now on this login shows the tenant's account, for an hour or until `POST leave`.
    async 'POST open'({ user, body: b, token }) {
      const target = await otherAccount(user, b.id);
      await confirmPassword(user, b.password);
      await q(`insert into admin_visits (account_id, admin_id) values ($1,$2)`, [target.id, user.login]);
      await q(`update sessions set as_account=$2, as_until=now() + interval '1 hour' where token_hash=$1`, [hashToken(token), target.id]);
      return { ok: true };
    },
    async 'PUT users'({ user, body: b }) {
      const target = await otherUser(user, b.id);
      if (b.owner === true) {
        const { id } = await otherAccount(user, b.account);
        if (!(await q(`select 1 from members where user_id=$1 and account_id=$2`, [target.id, id])).length) throw new HttpError(404, 'Not found');
        await q(`update members set owner=false where account_id=$1`, [id]);
        await q(`update members set owner=true where account_id=$1 and user_id=$2`, [id, target.id]);
      } else await setPassword(target, b.password);
      return { ok: true };
    },
    async 'DELETE users'({ user, body: b }) {
      const target = await otherUser(user, b.id, true), account = await otherAccount(user, b.account);
      const [member] = await q(`select owner from members where user_id=$1 and account_id=$2`, [target.id, account.id]);
      if (!member) throw new HttpError(404, 'Not found');
      if (member.owner) bad('Make someone else the owner first, or delete the whole account');
      await confirmPassword(user, b.password);
      await removeMember(target.id, account.id);
      return { ok: true };
    },
  };
  // Admins manage other people's accounts here; their own goes through the normal screens.
  async function otherAccount(admin, id) {
    const [target] = await q(`select a.id, ${HOUSE} as house from accounts a where a.id=$1`, [v.id(id)]);
    if (!target) throw new HttpError(404, 'Not found');
    if (target.id === admin.id || target.house) throw new HttpError(403, 'Admin accounts can’t be changed here');
    return target;
  }
  /** Like otherAccount, but the admin's own account is fine too. */
  const ownOr = async (admin, id) => (v.id(id) === admin.id ? admin.id : (await otherAccount(admin, id)).id);
  /** Anyone who isn't an admin, unless they share another admin's account. With `self`, admins may also choose themselves. */
  async function otherUser(admin, id, self = false) {
    if (self && id === admin.login) return { id, username: admin.username };
    const [target] = await q(`select u.id, u.username, u.is_admin or exists(select 1 from members m join accounts a on a.id=m.account_id where m.user_id=u.id and a.id is distinct from $2 and ${HOUSE}) as closed
      from users u where u.id=$1`, [v.id(id), admin.id]);
    if (!target) throw new HttpError(404, 'Not found');
    if (target.closed) throw new HttpError(403, 'Admin accounts can’t be changed here');
    return target;
  }
  /** Takes away access to one account. A login with no other account is deleted. Owners stay. */
  async function removeMember(id, account) {
    const gone = await q(`delete from users u where id=$1 and exists(select 1 from members where user_id=u.id and account_id=$2 and not owner)
      and not exists(select 1 from members where user_id=u.id and account_id<>$2) returning id`, [id, account]);
    if (gone.length) return;
    // users.account_id must never name an account the user has left, see schema.sql.
    await q(`update users set account_id=(select account_id from members where user_id=$1 and account_id<>$2 order by account_id limit 1) where id=$1 and account_id=$2`, [id, account]);
    await q(`delete from members where user_id=$1 and account_id=$2 and not owner`, [id, account]);
    await q(`update sessions set account_id=null where user_id=$1 and account_id=$2`, [id, account]);
  }
  /** Deletes an account with its data, and the logins that can't use any other account. */
  const deleteAccount = (id) => q(`with last as (delete from users u where exists(select 1 from members where user_id=u.id and account_id=$1)
      and not exists(select 1 from members where user_id=u.id and account_id<>$1))
    delete from accounts where id=$1`, [id]);
  async function addPerson(account, b) {
    const username = v.username(b.username), hash = await hashPassword(v.password(b.password, username));
    const [{ n }] = await q(`select count(*)::int as n from members where account_id=$1`, [account]);
    if (n >= MAX_PEOPLE) bad('An account can have up to 10 people');
    const rows = await q(`with u as (insert into users (username, password_hash, account_id) values ($1,$2,$3) on conflict (username) do nothing returning id)
      insert into members (user_id, account_id, owner) select id, $3, not exists(select 1 from members where account_id=$3) from u returning user_id`, [username, hash, account]);
    if (!rows.length) throw new HttpError(409, 'That username is taken');
    return { ok: true };
  }
  async function setPassword(target, password) {
    await q(`update users set password_hash=$2 where id=$1`, [target.id, await hashPassword(v.password(password, target.username))]);
    await q(`delete from sessions where user_id=$1`, [target.id]);
    await q(`delete from attempts where key=$1`, [`login-user:${target.username}`]);
  }
  async function duplicatesOf(account, items, others = [], batch = null) {
    if (!Array.isArray(others) || others.length > 50000 || others.some((k) => typeof k !== 'string')) bad('Bad request');
    if (!items.length) return new Map();
    const dates = items.map((i) => i.date).sort(), keys = items.map((i) => i.key);
    // Deleted bank payments count too: another statement must not bring them back. Cash never shows up at the bank.
    const saved = await q(`select id, import_key as key, batch_id, (case when kind='income' then amount_cents else -amount_cents end)::float8 as value, currency, to_char(date,'YYYY-MM-DD') as date, note
      from transactions where user_id=$1 and (import_key = any($2::text[]) or (date between $3::date - 1 and $4::date + 1 and (import_key is not null or not (deleted or cash))))
      order by created_at`, [account, keys, dates[0], dates.at(-1)]);
    return findDuplicates(items, saved, [...keys, ...others], batch);
  }
  const ownerOnly = (user) => { if (!user.owner) throw new HttpError(403, 'Only the account owner can do this'); };
  /** Someone else in the owner's own account. */
  async function colleague(user, id) {
    ownerOnly(user);
    const [target] = await q(`select u.id, u.username, u.is_admin as admin, exists(select 1 from members x where x.user_id=u.id and x.account_id<>$2) as elsewhere
      from users u join members m on m.user_id=u.id and m.account_id=$2 where u.id=$1 and u.id<>$3`, [v.id(id), user.id, user.login]);
    if (!target) throw new HttpError(404, 'Not found');
    return target;
  }

  // Here user.id is the ACCOUNT's id, which everyone in the account shares. user.login is the person.
  const routes = {
    async 'POST people'({ user, body: b }) {
      ownerOnly(user);
      await limit(`people:${user.id}`, 30, 1440);
      return addPerson(user.id, b);
    },
    async 'PUT people'({ user, body: b }) {
      const target = await colleague(user, b.id);
      // Otherwise the owner of one account could log in to this person's other accounts.
      if (target.admin) throw new HttpError(403, 'Admin accounts can’t be changed here');
      if (target.elsewhere) throw new HttpError(403, 'This person also uses another account. Only they or an administrator can change the password.');
      await setPassword(target, b.password);
      return { ok: true };
    },
    async 'DELETE people'({ user, body: b }) {
      const target = await colleague(user, b.id);
      if (target.admin && !target.elsewhere) throw new HttpError(403, 'Admin accounts can’t be changed here'); // it would delete an admin's login
      await confirmPassword(user, b.password);
      await removeMember(target.id, user.id);
      return { ok: true };
    },
    // Chooses which of their accounts this login shows.
    async 'POST tenant'({ user, body: b, token }) {
      const [member] = await q(`select account_id as id from members where user_id=$1 and account_id=$2`, [user.login, v.id(b.id)]);
      if (!member) throw new HttpError(404, 'Not found');
      await q(`update sessions set account_id=$2, as_account=null, as_until=null where token_hash=$1`, [hashToken(token), member.id]);
      await q(`update users set account_id=$2 where id=$1`, [user.login, member.id]);
      return { ok: true };
    },
    async 'POST leave'({ token }) {
      await q(`update sessions set as_account=null, as_until=null where token_hash=$1`, [hashToken(token)]);
      return { ok: true };
    },
    async 'POST logout'({ token }, ctx) {
      await q(`delete from sessions where token_hash=$1`, [hashToken(token)]);
      ctx.setCookie = cookie('', 0);
      return { ok: true };
    },
    async 'GET bootstrap'({ user }) {
      const [categories, totals, rules, imports, [insight], pay, people, visits, tenants, [asked]] = await Promise.all([
        q(`select id, kind, name, emoji, goal_cents::float8 as goal from categories where user_id=$1 order by created_at`, [user.id]),
        q(`select to_char(date,'YYYY-MM') as month, currency, kind, category_id,
             sum(amount_cents)::float8 as sum, count(*)::int as n
           from transactions where user_id=$1 and not deleted and pair_id is null and not ignored group by 1,2,3,4`, [user.id]),
        q(`select merchant, kind, category_id from rules where user_id=$1`, [user.id]),
        q(`select batch_id as id, count(*)::int as n, to_char(min(date),'YYYY-MM-DD') as first,
             to_char(max(date),'YYYY-MM-DD') as last
           from transactions where user_id=$1 and batch_id is not null and not deleted
           group by batch_id order by max(created_at) desc limit 10`, [user.id]),
        savedTips(user.id),
        payFor(user),
        q(`select u.id, u.username, m.owner, u.is_admin as admin, u.id=$2 as me from members m join users u on u.id=m.user_id where m.account_id=$1 order by m.owner desc, u.username`, [user.id, user.login]),
        q(`select to_char(at,'YYYY-MM-DD') as date from admin_visits where account_id=$1 group by 1 order by 1 desc limit 5`, [user.id]),
        q(`select a.id, a.name from members m join accounts a on a.id=m.account_id where m.user_id=$1 order by a.name, a.id`, [user.login]),
        q(`select count(*)::int as n from attempts where key=$1 and at > now() - interval '1 day'`, [aiKey(user)]),
      ]);
      return { pay, people, tenants, visits: visits.map((x) => x.date), user: { id: user.id, acting: user.acting, username: user.username, account: user.name, owner: user.owner, currency: user.currency, plan: isPlus(user) ? 'plus' : 'free', given: user.given, until: user.given ? user.until : null, paid: user.paid, admin: user.is_admin },
        ai: { available: !!ai && !user.ai_blocked && !user.acting, on: user.ai_opt_in, left: allowance(user) === null ? null : Math.max(0, allowance(user) - user.ai_used), of: allowance(user), day: { left: Math.max(0, DAY_AI - asked.n), of: DAY_AI }, free: FREE_AI, ...insight }, categories, totals, rules, imports };
    },
    async 'GET transactions'({ user, query }) {
      const month = query.get('month');
      if (month === 'all') {
        return q(`select ${TX} from transactions where user_id=$1 and not deleted order by date desc, created_at desc`, [user.id]);
      }
      const start = v.date(`${month}-01`);
      return q(`select ${TX} from transactions where user_id=$1 and not deleted
        and date >= $2::date and date < $2::date + interval '1 month' order by date desc, created_at desc`, [user.id, start]);
    },
    async 'POST transactions'({ user, body: b }) {
      const kind = v.kind(b.kind), cat = v.optId(b.category_id);
      await ownCategory(user.id, cat, kind);
      const values = [user.id, kind, cat, v.amount(b.amount), v.currency(b.currency), v.date(b.date), v.note(b.note), b.cash === true];
      if (b.again !== true) {
        // Same day, kind and amount. Two typed entries with different notes or categories are different payments,
        // and something paid in cash can't be a bank payment.
        const [twin] = await q(`select note, to_char(date,'YYYY-MM-DD') as date, category_id from transactions
          where user_id=$1 and not deleted and kind=$2 and amount_cents=$4 and currency=$5 and date=$6::date and case when import_key is not null then not $8::boolean
            else (note='' or $7::text='' or lower(note)=lower($7::text)) and (category_id is null or $3::uuid is null or category_id=$3::uuid) end
          order by created_at limit 1`, values);
        if (twin) return { twin }; // nothing saved; the user can insist
      }
      const [row] = await q(`insert into transactions (user_id,kind,category_id,amount_cents,currency,date,note,cash)
        values ($1,$2,$3,$4,$5,$6::date,$7,$8) returning id`, values);
      return row;
    },
    async 'PUT transactions'({ user, body: b }) {
      const id = v.id(b.id), kind = v.kind(b.kind), cat = v.optId(b.category_id);
      await ownCategory(user.id, cat, kind);
      const [was] = await q(`select merchant, kind, ${OUT} as out from transactions where id=$1 and user_id=$2 and not deleted`, [id, user.id]);
      const [row] = await q(`update transactions set kind=$3, category_id=$4, amount_cents=$5, date=$6::date, note=$7
        where id=$1 and user_id=$2 and not deleted returning merchant`,
        [id, user.id, kind, cat, v.amount(b.amount), v.date(b.date), v.note(b.note)]);
      if (!row) throw new HttpError(404, 'Not found');
      let also = 0;
      if (row.merchant && b.all === true) also = await changeAll(user.id, was, kind, cat);
      else if (row.merchant && cat) {
        // Learn from the correction, and tidy up other uncategorised payments to the same place.
        await saveRules(user.id, [{ merchant: row.merchant, kind, category_id: cat }]);
        also = (await q(`update transactions set category_id=$3 where user_id=$1 and merchant=$2 and kind=$4
          and category_id is null and not deleted returning id`, [user.id, row.merchant, cat, kind])).length;
      }
      await relinkTransfers(q, user.id);
      return { also };
    },
    // Soft delete: importing the same statement again must not bring the row back.
    async 'DELETE transactions'({ user, body: b }) {
      await q(`update transactions set deleted=$3 where id=$1 and user_id=$2`, [v.id(b.id), user.id, !b.restore]);
      await relinkTransfers(q, user.id);
      return { ok: true };
    },
    // The user's own money: keep it in the list but out of the totals, or count it again.
    async 'PUT own'({ user, body: b }) {
      const own = b.own === true;
      const [t] = await q(`update transactions set ignored=$3 where id=$1 and user_id=$2 returning merchant, ${OUT} as out`, [v.id(b.id), user.id, own]);
      if (!t) throw new HttpError(404, 'Not found');
      return { n: b.all === true && t.merchant ? await setOwn(user.id, t.merchant, t.out, own) : 1 };
    },
    // Stops counting the chosen moves between own accounts, now and in later imports. Only what the app itself found can be chosen.
    async 'PUT transfers'({ user, body: b }) {
      if (!Array.isArray(b.items) || !b.items.length) bad('Nothing to save');
      const chosen = new Set(b.items.map((x) => `${x?.out === true} ${x?.merchant}`)), rows = (await stillCounted(user.id)).filter((f) => chosen.has(`${f.out} ${f.merchant}`));
      if (!rows.length) bad('Nothing to save');
      let n = 0;
      for (const f of rows) n += await setOwn(user.id, f.merchant, f.out, true);
      return { n };
    },
    async 'GET checkup'({ user, query }) {
      const today = v.date(query.get('today')), month = checkMonth(today), before = monthBefore(month);
      const [merchants, paired, rows, limited, cash, past, transfers] = await Promise.all([
        q(`select t.merchant, ${OUT.replace('kind', 't.kind')} as out, min(t.kind) as kind, count(*)::int as n, abs(sum(amount_cents))::float8 as sum,
             coalesce(bool_or(r.checked), false) as checked
           from transactions t left join rules r on r.user_id=t.user_id and r.merchant=t.merchant
           where t.user_id=$1 and not deleted and pair_id is null and not ignored and not reviewed and t.merchant is not null and currency=$2
             and t.kind <> 'saving' group by 1,2 order by 5 desc`, [user.id, user.currency]),
        q(`select distinct merchant from transactions where user_id=$1 and pair_id is not null and not deleted`, [user.id]),
        q(`select category_id, merchant, to_char(date,'YYYY-MM') as month, count(*)::int as n, sum(amount_cents)::float8 as sum
           from transactions where user_id=$1 and kind='expense' and not deleted and pair_id is null and not ignored
             and currency=$2 and to_char(date,'YYYY-MM') in ($3,$4) group by 1,2,3`, [user.id, user.currency, month, before]),
        q(`select id from categories where user_id=$1 and goal_cents is not null`, [user.id]),
        q(`select 1 from transactions where user_id=$1 and cash and not deleted limit 1`, [user.id]),
        history(user, today),
        stillCounted(user.id),
      ]);
      const fixes = findFixes(merchants, paired.map((p) => p.merchant), cash.length > 0).slice(0, 8);
      // Until those are answered, they must not turn into advice about spending habits.
      const doubtful = new Set(fixes.filter((f) => f.out).map((f) => f.merchant));
      const bills = upcoming(past.rows, past.paired, today, past.edits);
      return { month, fixes, transfers, forecast: past.ahead, upcoming: bills, guesses: await guessesOf(user, past, bills),
        hiddenBills: past.edits.filter((e) => e.status === 'not' || e.status === 'ended' && !past.rows.some((r) => r.kind === 'expense' && r.merchant === e.merchant && r.date > e.since)).map((e) => ({ merchant: e.merchant, name: e.name || e.merchant, ended: e.status === 'ended' })),
        unusual: unusual(past.rows, past.paired, today), habits: findHabits(rows.filter((r) => !doubtful.has(r.merchant)), month, new Set(limited.map((c) => c.id))) };
    },
    // Incomes that can be picked as salary for the forecast. None picked means the app decides.
    async 'GET salary'({ user, query }) {
      const [incomes, ahead] = await Promise.all([incomesOf(user), lookAhead(user, v.date(query.get('today')))]);
      const used = new Set(ahead?.salary);
      return incomes.map((r) => ({ ...r, on: used.has(r.merchant) }));
    },
    async 'PUT salary'({ user, body: b }) {
      if (!Array.isArray(b.merchants)) bad('Bad request');
      const chosen = (await incomesOf(user)).map((r) => r.merchant).filter((m) => b.merchants.includes(m));
      await q(`update accounts set salary=$2 where id=$1`, [user.id, chosen.length ? chosen : null]);
      return { n: chosen.length };
    },
    // The user's own date and amount for the next salary, instead of the app's estimate.
    async 'PUT payday'({ user, body: b }) {
      const today = v.date(b.today), date = v.date(b.date), amount = v.goal(b.amount) ?? bad('Enter an amount');
      if (date < today || Date.parse(date) > Date.parse(today) + 62 * 864e5) bad('Choose a date from today to two months ahead');
      const merchant = (await lookAhead(user, today))?.salary[0] ?? bad('Bad request');
      await q(`update accounts set payday=$2::jsonb where id=$1`, [user.id, JSON.stringify({ merchant, currency: user.currency, amount, date, since: today })]);
      return { ok: true };
    },
    async 'DELETE payday'({ user }) {
      await q(`update accounts set payday=null where id=$1`, [user.id]);
      return { ok: true };
    },
    // The payments behind one question of the spending check. A POST, so names stay out of URLs.
    async 'POST payments'({ user, body: b }) {
      return q(`select ${TX} from transactions where user_id=$1 and merchant=$2 and ${OUT}=$3 and not deleted
        and pair_id is null and not ignored and not reviewed and currency=$4 and kind <> 'saving' order by date desc, created_at desc limit 2000`,
        [user.id, v.str(b.merchant, 300, 'Shop'), b.out === true, user.currency]);
    },
    // Classifies chosen payments. With `all`, future imports from the same place follow too.
    async 'PUT payments'({ user, body: b }) {
      const own = b.own === true, kind = own ? null : v.kind(b.kind), cat = own ? null : v.optId(b.category_id);
      if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 2000) bad('Choose at least one payment');
      if (!own) await ownCategory(user.id, cat, kind);
      const rows = own
        ? await q(`update transactions set ignored=true, reviewed=true where user_id=$1 and id = any($2::uuid[]) and not deleted returning merchant, ${OUT} as out`, [user.id, b.ids.map(v.id)])
        : await q(`update transactions set kind=$3, category_id=$4, reviewed=true,
            amount_cents = case when (kind='income') = ($3='income') then amount_cents else -amount_cents end
            where user_id=$1 and id = any($2::uuid[]) and not deleted returning merchant, ${OUT} as out`, [user.id, b.ids.map(v.id), kind, cat]);
      const merchant = rows[0]?.merchant;
      if (b.all === true && merchant && rows.every((r) => r.merchant === merchant)) {
        if (own || cat) await saveRules(user.id, [{ merchant, kind: own ? 'own' : kind, category_id: cat }]);
        else await answered(user.id, merchant, kind);
      }
      return { n: rows.length };
    },
    async 'PUT checkup'({ user, body: b }) {
      const merchant = v.str(b.merchant, 300, 'Shop'), out = b.out === true;
      if (b.action === 'own') return { n: await setOwn(user.id, merchant, out, true) };
      if (b.action === 'saving') {
        await q(`insert into categories (user_id, kind, name, emoji) values ($1,'saving','Investments','📈')
          on conflict (user_id, kind, lower(name)) do nothing`, [user.id]);
        const [c] = await q(`select id from categories where user_id=$1 and kind='saving' and lower(name)='investments'`, [user.id]);
        return { n: await changeAll(user.id, { merchant, out, kind: 'expense' }, 'saving', c.id) };
      }
      // "Leave it": remember the answer without changing anything.
      await answered(user.id, merchant, out ? 'expense' : 'income');
      return { n: 0 };
    },
    // Feature requests: one's own, and the titles an admin approved.
    async 'GET ideas'({ user }) {
      return q(`select id, title, case when user_id=$1 then detail else '' end as detail, status, user_id=$1 as mine, to_char(created_at,'YYYY-MM-DD') as date
        from ideas where user_id=$1 or status in ('approved','done') order by created_at desc, id limit 200`, [user.login]);
    },
    async 'POST ideas'({ user, body: b }) {
      const title = v.str(b.title, 100, 'Title'), detail = typeof b.detail === 'string' ? b.detail.trim().slice(0, 1000) : '';
      await limit(`idea:${user.login}`, 10, 1440, 'You can send 10 ideas a day. Please try again tomorrow.');
      await q(`insert into ideas (user_id, title, detail) values ($1,$2,$3)`, [user.login, title, detail]);
      return { ok: true };
    },
    async 'DELETE ideas'({ user, body: b }) {
      const rows = await q(`delete from ideas where id=$1 and user_id=$2 and status='new' returning id`, [v.id(b.id), user.login]);
      if (!rows.length) throw new HttpError(404, 'Not found');
      return { ok: true };
    },
    // An unusual payment the user has looked at and called fine.
    async 'PUT unusual'({ user, body: b }) {
      const rows = await q(`update transactions set noted=true where id=$1 and user_id=$2 and not deleted returning id`, [v.id(b.id), user.id]);
      if (!rows.length) throw new HttpError(404, 'Not found');
      return { ok: true };
    },
    // Changes to one upcoming bill: its amount and date, or why it should not be expected any more.
    async 'PUT bills'({ user, body: b }) {
      const merchant = v.str(b.merchant, 300, 'Name'), today = v.date(b.today), hide = b.hide ?? null, every = b.every ?? 1;
      if (hide !== null && hide !== 'not' && hide !== 'ended' || every !== 0 && !EVERY.includes(every)) bad('Bad request');
      const amount = hide ? null : v.goal(b.amount) ?? bad('Enter an amount'), date = hide ? null : v.date(b.date);
      if (date && (date < today || Date.parse(date) > Date.parse(today) + 366 * 864e5)) bad('Choose a date from today to a year ahead');
      await q(`delete from bills where account_id=$1 and every=0 and next_on < $2::date - 130`, [user.id, today]); // long over
      const [{ n }] = await q(`select count(*)::int as n from bills where account_id=$1 and merchant<>$2`, [user.id, merchant]);
      if (n >= 200) bad('Too many changed bills');
      const [was] = await q(`select added, every from bills where account_id=$1 and merchant=$2 and currency=$3`, [user.id, merchant, user.currency]);
      if (every === 0 && b.isNew !== true && !was?.added) bad('Bad request'); // the app's own bills repeat
      // A paid single bill is no longer listed, so its name is free again.
      if (was && b.isNew === true && was.added && was.every !== 0) throw new HttpError(409, 'You already have a bill with that name');
      await q(`insert into bills (account_id, merchant, currency, status, name, amount_cents, next_on, added, since, every) values ($1,$2,$3,$4,$5,$6,$7::date,$8,$9::date,$10)
        on conflict (account_id, merchant, currency) do update set status=excluded.status, name=case when excluded.name='' then bills.name else excluded.name end,
          amount_cents=excluded.amount_cents, next_on=excluded.next_on, added=bills.added or excluded.added, since=excluded.since, every=excluded.every`,
        [user.id, merchant, user.currency, hide ?? 'set', b.name ? v.str(b.name, 60, 'Name') : '', amount, date, b.isNew === true, today, every]);
      return { ok: true };
    },
    // Forgets the changes: the app's own estimate counts again, and a bill added by hand is gone.
    async 'DELETE bills'({ user, body: b }) {
      await q(`delete from bills where account_id=$1 and merchant=$2 and currency=$3`, [user.id, v.str(b.merchant, 300, 'Name'), user.currency]);
      return { ok: true };
    },
    async 'POST categories'({ user, body: b }) {
      const [row] = await q(`insert into categories (user_id,kind,name,emoji,goal_cents) values ($1,$2,$3,$4,$5)
        on conflict (user_id, kind, lower(name)) do nothing returning id`,
        [user.id, v.kind(b.kind), v.str(b.name, 40, 'Name'), v.str(b.emoji || '🏷️', 16, 'Emoji'), v.goal(b.goal)]);
      if (!row) throw new HttpError(409, 'You already have one with that name');
      return row;
    },
    async 'PUT categories'({ user, body: b }) {
      const name = v.str(b.name, 40, 'Name'), id = v.id(b.id);
      const clash = await q(`select 1 from categories a join categories b on b.id=$1 and b.user_id=$2
        where a.user_id=$2 and a.id<>$1 and a.kind=b.kind and lower(a.name)=lower($3)`, [id, user.id, name]);
      if (clash.length) throw new HttpError(409, 'You already have one with that name');
      const rows = await q(`update categories set name=$3, emoji=$4, goal_cents=$5 where id=$1 and user_id=$2 returning id`,
        [id, user.id, name, v.str(b.emoji || '🏷️', 16, 'Emoji'), v.goal(b.goal)]);
      if (!rows.length) throw new HttpError(404, 'Not found');
      return { ok: true };
    },
    async 'DELETE categories'({ user, body: b }) {
      await q(`delete from categories where id=$1 and user_id=$2`, [v.id(b.id), user.id]);
      return { ok: true };
    },
    // Which payments of a statement the account already has. Saves nothing.
    async 'POST import-check'({ user, body: b }) {
      if (!Array.isArray(b.items) || !b.items.length || b.items.length > 2000) bad('Nothing to import');
      const items = b.items.map((r) => ({ key: v.str(r.key, 600, 'Row key'), value: v.amount(r.value), currency: v.currency(r.currency), date: v.date(r.date) }));
      return [...await duplicatesOf(user.id, items, b.others)].map(([key, d]) => ({ key, why: d.why, note: d.note }));
    },
    async 'POST import'({ user, body: b }) {
      const batch = v.id(b.batch);
      if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 2000) bad('Nothing to import');
      const own = new Set((await q(`select id, kind from categories where user_id=$1`, [user.id])).map((c) => c.kind + c.id));
      const check = (kind, id) => (!id || own.has(kind + id) ? id : bad('Unknown category'));
      const rows = b.rows.map((r) => {
        const kind = v.kind(r.kind);
        return {
          kind, category_id: check(kind, v.optId(r.category_id)), amount_cents: v.amount(r.amount),
          currency: v.currency(r.currency), date: v.date(r.date), note: v.note(r.note),
          merchant: v.note(r.merchant), ignored: r.own === true, import_key: v.str(r.key, 600, 'Row key'), again: r.again === true,
        };
      });
      const twins = await duplicatesOf(user.id, rows.filter((r) => !r.again).map((r) => ({ key: r.import_key, value: r.kind === 'income' ? r.amount_cents : -r.amount_cents, currency: r.currency, date: r.date })), b.others, batch);
      const fresh = rows.filter((r) => !twins.has(r.import_key)), typed = rows.filter((r) => twins.get(r.import_key)?.why === 'typed');
      // A typed entry stays as the user wrote it and takes the bank's key, so later statements recognise it.
      if (typed.length) await q(`update transactions t set import_key=r.key, merchant=r.merchant, note=case when t.note='' then r.note else t.note end,
          category_id=case when t.category_id is null and t.kind=r.kind then r.category_id else t.category_id end
        from jsonb_to_recordset($2::jsonb) as r(id uuid, key text, merchant text, note text, kind text, category_id uuid)
        where t.id=r.id and t.user_id=$1 and t.import_key is null`, [user.id, JSON.stringify(typed.map((r) => ({ ...r, id: twins.get(r.import_key).id, key: r.import_key })))]);
      const added = await q(`insert into transactions
          (user_id,batch_id,kind,category_id,amount_cents,currency,date,note,merchant,ignored,import_key)
        select $1,$2,r.* from jsonb_to_recordset($3::jsonb) as r(kind text, category_id uuid, amount_cents bigint,
          currency text, date date, note text, merchant text, ignored boolean, import_key text)
        on conflict (user_id, import_key) do nothing returning id`, [user.id, batch, JSON.stringify(fresh.map(({ again, ...r }) => r))]);
      await saveRules(user.id, rows.filter((r) => r.merchant && (r.category_id || r.ignored))
        .map((r) => (r.ignored ? { ...r, kind: 'own', category_id: null } : r)));
      const paired = await relinkTransfers(q, user.id);
      return { added: added.length, skipped: rows.length - added.length, paired };
    },
    async 'DELETE import'({ user, body: b }) {
      // Hard delete, so the same file can be imported again after an undo.
      await q(`delete from transactions where batch_id=$1 and user_id=$2`, [v.id(b.id), user.id]);
      await relinkTransfers(q, user.id);
      return { ok: true };
    },
    // The user says a matched pair is not a move between their own accounts.
    async 'DELETE pair'({ user, body: b }) {
      await q(`update transactions set pair_id=null, pair_off=true where user_id=$2 and pair_id=
        (select pair_id from transactions where id=$1 and user_id=$2)`, [v.id(b.id), user.id]);
      return { ok: true };
    },
    async 'PUT settings'({ user, body: b }) {
      await q(`update accounts set currency=$2 where id=$1`, [user.id, v.currency(b.currency)]);
      return { ok: true };
    },
    async 'PUT ai'({ user, body: b }) {
      ownerOnly(user);
      await q(`update accounts set ai_opt_in=$2 where id=$1`, [user.id, b.on === true]);
      if (b.on !== true) await Promise.all([q(`delete from insights where user_id=$1`, [user.id]), q(`delete from bill_guesses where account_id=$1`, [user.id])]);
      return { ok: true };
    },
    async 'POST tips'({ user, body: b }) {
      if (!ai) throw new HttpError(503, 'Saving tips are not available yet');
      if (!user.ai_opt_in) throw new HttpError(403, 'Turn on saving tips first');
      const { categories, totals } = await moneyFacts(user.id);
      const prompt = buildPrompt(categories, totals, user.currency, v.date(b.today), b.lang);
      if (!prompt) bad('Add some spending first');
      // Same numbers, same tips: only a real change is worth paying for. The day alone is not.
      const fingerprint = createHash('sha256').update(`2${prompt.user.replace(/day \d+/, '')}`).digest('hex');
      const [old] = await q(`select 1 from insights where user_id=$1 and fingerprint=$2`, [user.id, fingerprint]);
      if (old) return { fresh: false };
      const reply = await askAi(user, 'advice', prompt, (x) => { const tips = readTips(x.text, categories); return tips && { tips, tokens: x.tokens }; });
      if (!reply) throw new HttpError(502, 'Could not get tips right now. Please try again later.');
      await q(`insert into insights (user_id, fingerprint, tips, tokens) values ($1,$2,$3::jsonb,$4)
        on conflict (user_id) do update set fingerprint=excluded.fingerprint, tips=excluded.tips,
          tokens=excluded.tokens, created_at=now()`, [user.id, fingerprint, JSON.stringify(reply.tips), reply.tokens]);
      return { fresh: true };
    },
    // One of the extra analyses. The result is not stored.
    async 'POST analysis'({ user, body: b }) {
      if (!ai) throw new HttpError(503, 'AI analyses are not available yet');
      if (!user.ai_opt_in) throw new HttpError(403, 'Turn on saving tips first');
      if (!ANALYSES.includes(b.kind)) bad('Unknown type');
      const [data, { categories }] = await Promise.all([history(user, v.date(b.today)), moneyFacts(user.id)]);
      const found = facts(b.kind, data);
      if (found.error) throw new HttpError(422, found.error);
      const out = await askAi(user, 'analysis', analysisPrompt(b.kind, found, categories, user.currency, b.lang), (x) => readAnalysis(b.kind, x.text, found, categories));
      if (!out) throw new HttpError(502, 'No answer right now. Please try again.');
      return out;
    },
    // Nothing from the conversation is stored. Entries are only proposed; the user adds them.
    async 'POST chat'({ user, body: b }) {
      if (!ai) throw new HttpError(503, 'The AI chat is not available yet');
      if (!user.ai_opt_in) throw new HttpError(403, 'Turn on the AI chat first');
      const message = v.str(b.message, 400, 'Message'), today = v.date(b.today);
      const [{ categories, totals }, ahead, people] = await Promise.all([moneyFacts(user.id), lookAhead(user, today), q(`select u.username from members m join users u on u.id=m.user_id where m.account_id=$1`, [user.id])]);
      const out = await askAi(user, 'chat', chatPrompt({ message, history: b.history, names: [user.name, ...people.map((p) => p.username)], categories, totals, currency: user.currency, today, lang: b.lang, ahead }), (x) => readChat(x.text, categories, today));
      if (!out) throw new HttpError(502, 'No answer right now. Please try again.');
      return out;
    },
    // The photo is passed on and forgotten: it is not stored or logged.
    async 'POST scan'({ user, body: b }) {
      if (!ai) throw new HttpError(503, 'The bill scanner is not available yet');
      if (typeof b.image !== 'string' || b.image.length > 2e6 || !/^\/9j\/[A-Za-z0-9+/]+=*$/.test(b.image)) bad('That photo could not be used');
      const today = v.date(b.today);
      const categories = await q(`select id, kind, name from categories where user_id=$1`, [user.id]);
      const out = await askAi(user, 'scan', scanPrompt(b.image), (x) => readScan(x.text, categories, today, user.currency));
      if (!out) throw new HttpError(502, 'Could not read the bill right now. Please try again.');
      if (!out.amount) throw new HttpError(422, 'No total found on this photo. Try a sharper one, or type the amount.');
      return out;
    },
    // Shops the user could send for AI sorting. Nothing leaves the app here.
    async 'GET sort'({ user }) {
      return (await unsorted(user.id)).slice(0, MAX_NAMES).map((r) => ({ ...r, person: looksLikePerson(r.merchant) }));
    },
    // Sends the shop names the user just confirmed, and returns suggestions without saving them.
    async 'POST sort'({ user, body: b }) {
      if (!ai) throw new HttpError(503, 'AI sorting is not available yet');
      const chosen = new Set(Array.isArray(b.merchants) ? b.merchants : []);
      // From the import screen the payments are not saved yet, so there is nothing to look up.
      const known = b.fresh === true ? [...chosen].filter((m) => typeof m === 'string' && m.length <= 200 && canSend(m))
        : (await unsorted(user.id)).map((r) => r.merchant).filter((m) => chosen.has(m));
      const merchants = known.slice(0, MAX_NAMES);
      if (!merchants.length) bad('Choose at least one shop');
      const { prompt, offered } = sortPrompt(merchants,
        await q(`select id, kind, name from categories where user_id=$1 order by created_at, id`, [user.id]));
      if (!offered.length) bad('AI sorting needs at least one of the starter categories, such as Groceries');
      const found = await askAi(user, 'sort', prompt, (x) => readSort(x.text, merchants, offered));
      if (!found) throw new HttpError(502, 'Could not sort right now. Please try again later.');
      return found;
    },
    // Suggests symbols for the categories whose names the user just confirmed. Saves nothing.
    async 'POST symbols'({ user, body: b }) {
      if (!ai) throw new HttpError(503, 'AI symbols are not available yet');
      if (!Array.isArray(b.ids) || !b.ids.length) bad('Choose at least one category');
      const list = await q(`select id, name from categories where user_id=$1 and id = any($2::uuid[]) order by created_at, id limit 60`, [user.id, b.ids.map(v.id)]);
      if (!list.length) bad('Choose at least one category');
      const found = await askAi(user, 'symbols', symbolPrompt(list), (x) => readSymbols(x.text, list));
      if (!found) throw new HttpError(502, 'No answer right now. Please try again.');
      return found;
    },
    async 'PUT symbols'({ user, body: b }) {
      if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 60) bad('Nothing to save');
      const rows = b.rows.map((r) => ({ id: v.id(r.id), emoji: v.str(r.emoji, 16, 'Emoji') }));
      const done = await q(`update categories c set emoji=r.emoji from jsonb_to_recordset($2::jsonb) as r(id uuid, emoji text) where c.id=r.id and c.user_id=$1 returning c.id`, [user.id, JSON.stringify(rows)]);
      return { n: done.length };
    },
    // Shops that could be a yearly or uneven bill. Nothing leaves the app here.
    async 'GET bill-guess'({ user, query }) {
      return (await maybeBills(user, v.date(query.get('today')))).shops.map(({ merchant, person }) => ({ merchant, person }));
    },
    // Asks which of the shops the user just confirmed are bills, and how often they come.
    async 'POST bill-guess'({ user, body: b }) {
      if (!ai) throw new HttpError(503, 'AI predictions are not available yet');
      const today = v.date(b.today), chosen = new Set(Array.isArray(b.merchants) ? b.merchants : []), { shops, rows, paired } = await maybeBills(user, today);
      const asked = shops.filter((s) => chosen.has(s.merchant)).slice(0, MAX_SHOPS);
      if (!asked.length) bad('Choose at least one shop');
      const found = await askAi(user, 'bills', guessPrompt(asked, today, b.lang), (x) => readGuesses(x.text, asked, rows, paired));
      if (!found) throw new HttpError(502, 'No answer right now. Please try again.');
      const names = new Set(asked.map((s) => s.merchant)), kept = (await savedGuesses(user)).filter((g) => !names.has(g.merchant));
      await q(`insert into bill_guesses (account_id, guesses) values ($1,$2::jsonb)
        on conflict (account_id) do update set guesses=excluded.guesses, created_at=now()`, [user.id, JSON.stringify([...found, ...kept].slice(0, 100))]);
      return { n: expected(found, rows, paired, new Set(), today).length };
    },
    // Saves what the user accepted, and remembers it so the next import needs no AI.
    async 'PUT sort'({ user, body: b }) {
      if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > MAX_NAMES) bad('Nothing to save');
      const own = new Set((await q(`select id from categories where user_id=$1 and kind='expense'`, [user.id])).map((c) => c.id));
      const rows = b.rows.map((r) => ({
        merchant: v.str(r?.merchant, 300, 'Shop'), kind: 'expense', category_id: own.has(r.category_id) ? r.category_id : bad('Unknown category'),
      }));
      const done = await q(`update transactions t set category_id=r.category_id
        from jsonb_to_recordset($2::jsonb) as r(merchant text, category_id uuid)
        where t.user_id=$1 and t.merchant=r.merchant and t.kind='expense' and t.category_id is null and not t.deleted returning t.id`,
        [user.id, JSON.stringify(rows)]);
      await saveRules(user.id, rows);
      return { sorted: done.length };
    },
    async 'PUT password'({ user, body: b, token }) {
      const next = v.password(b.next, user.username);
      await confirmPassword(user, b.current);
      await q(`update users set password_hash=$2 where id=$1`, [user.login, await hashPassword(next)]);
      await q(`delete from sessions where user_id=$1 and token_hash<>$2`, [user.login, hashToken(token)]);
      return { ok: true };
    },
    async 'DELETE account'({ user, body: b }, ctx) {
      await confirmPassword(user, b.password);
      // The owner deletes the account with its data; anyone else only gives up their own access.
      if (user.owner) await deleteAccount(user.id);
      else await removeMember(user.login, user.id);
      // Someone with another account stays logged in and goes on there.
      const more = (await q(`select 1 from users where id=$1`, [user.login])).length > 0;
      if (!more) ctx.setCookie = cookie('', 0);
      return { ok: true, more };
    },
  };

  const unsorted = async (userId) => (await q(`select merchant, count(*)::int as n from transactions
    where user_id=$1 and kind='expense' and category_id is null and pair_id is null and not ignored and not deleted and merchant is not null
    group by merchant order by sum(amount_cents) desc`, [userId])).filter((r) => canSend(r.merchant));
  /** Asks the AI and returns read(reply), or null. Every account has a daily limit, and the free plan a monthly allowance that counts only usable answers. */
  async function askAi(user, feature, prompt, read) {
    if (user.ai_blocked) throw new HttpError(403, 'AI is switched off for this account');
    // Checked before each request, so the last one may go slightly over.
    const [cost] = await q(`select coalesce(sum(cost_micros) filter (where user_id=$1),0)::float8 as mine, coalesce(sum(cost_micros),0)::float8 as everyone,
      (select value::float8 from settings where key='ai_cap_micros') as cap from ai_usage where month=to_char(now(),'YYYY-MM')`, [user.id]);
    if (user.ai_cap !== null && cost.mine >= user.ai_cap) throw new HttpError(429, 'The AI budget of this account is used up for this month');
    if (cost.cap !== null && cost.everyone >= cost.cap) throw new HttpError(429, 'The AI is taking a break until next month');
    const [ok] = await q(`update accounts set ai_used = ${AI_USED}+1, ai_month=to_char(now(),'YYYY-MM')
      where id=$1 and ($2::int is null or ${AI_USED} < $2::int) returning ai_used`, [user.id, allowance(user)]);
    if (!ok) throw new HttpError(402, 'You have used all your AI requests for this month');
    let out = null, unanswered = false;
    // Added first and counted after, so requests sent at once can't slip past. One that is refused or gets no reply is taken back.
    const takeBack = () => q(`delete from attempts where ctid = (select ctid from attempts where key=$1 order by at desc limit 1)`, [aiKey(user)]);
    try {
      unanswered = true;
      await limit(aiKey(user), DAY_AI, 1440, 'You have used all 30 AI requests for today. Please try again tomorrow.');
      await limit('ai:everyone', 300, 1440, 'The AI is busy today. Please try again tomorrow.');
      let reply = null;
      try { reply = await ai(prompt); } catch (e) { console.error('AI:', e.message); }
      if (reply) {
        unanswered = false;
        // Recorded even when the answer turns out unusable, because it is paid for all the same.
        await q(`insert into ai_usage (user_id, month, requests, input_tokens, output_tokens, cost_micros) values ($1, to_char(now(),'YYYY-MM'), 1, $2, $3, $4)
          on conflict (user_id, month) do update set requests=ai_usage.requests+1, input_tokens=ai_usage.input_tokens+excluded.input_tokens,
            output_tokens=ai_usage.output_tokens+excluded.output_tokens, cost_micros=ai_usage.cost_micros+excluded.cost_micros`,
          [user.id, reply.input ?? 0, reply.output ?? 0, reply.cost ?? 0]);
        await q(`insert into ai_daily (user_id, day, feature, requests, tokens, cost_micros) values ($1, current_date, $2, 1, $3, $4)
          on conflict (user_id, day, feature) do update set requests=ai_daily.requests+1, tokens=ai_daily.tokens+excluded.tokens, cost_micros=ai_daily.cost_micros+excluded.cost_micros`,
          [user.id, feature, (reply.input ?? 0) + (reply.output ?? 0), reply.cost ?? 0]);
        out = read(reply);
      }
      return out;
    } finally {
      if (unanswered) await takeBack();
      if (!out) await q(`update accounts set ai_used = greatest(ai_used-1, 0) where id=$1`, [user.id]);
    }
  }
  const incomesOf = (user) => q(`select merchant, count(*)::int as n, to_char(max(date),'YYYY-MM-DD') as last, (array_agg(amount_cents order by date desc))[1]::float8 as amount
    from transactions where user_id=$1 and currency=$2 and kind='income' and merchant is not null and not deleted and pair_id is null and not ignored
    group by merchant order by max(amount_cents) desc limit 40`, [user.id, user.currency]);
  /** Four months of payments that count, oldest first, and what is needed to read them. */
  async function history(user, today) {
    const [rows, paired, [own], edits] = await Promise.all([
      q(`select to_char(date,'YYYY-MM-DD') as date, id, kind, merchant, category_id, amount_cents::float8 as amount, noted from transactions
         where user_id=$1 and currency=$2 and not deleted and pair_id is null and not ignored and date > $3::date - 125 order by date`, [user.id, user.currency, today]),
      q(`select distinct merchant from transactions where user_id=$1 and pair_id is not null and not deleted`, [user.id]),
      q(`select salary, payday from accounts where id=$1`, [user.id]),
      q(`select merchant, status, name, amount_cents::float8 as amount, to_char(next_on,'YYYY-MM-DD') as next_on, to_char(since,'YYYY-MM-DD') as since, added, every
         from bills where account_id=$1 and currency=$2 order by merchant`, [user.id, user.currency]),
    ]);
    const names = paired.map((p) => p.merchant);
    return { rows, paired: names, today, edits, ahead: forecast(rows, names, today, own.salary, edits, own.payday?.currency === user.currency ? own.payday : null) };
  }
  /** Two years of spending: long enough to see a yearly bill twice. With `only`, just those shops. */
  const twoYears = (user, today, only = null) => q(`select to_char(t.date,'YYYY-MM-DD') as date, t.kind, t.merchant, t.amount_cents::float8 as amount, c.name as category
    from transactions t left join categories c on c.id=t.category_id where t.user_id=$1 and t.currency=$2 and t.kind='expense' and t.merchant is not null and not t.deleted
      and t.pair_id is null and not t.ignored and t.date > $3::date - 760 and t.date <= $3::date and ($4::text[] is null or t.merchant = any($4::text[])) order by t.date, t.id`, [user.id, user.currency, today, only]);
  const savedGuesses = async (user) => (await q(`select guesses from bill_guesses where account_id=$1`, [user.id]))[0]?.guesses ?? [];
  const knownBills = (past, bills) => new Set([...bills, ...past.edits].map((x) => x.merchant));
  async function maybeBills(user, today) {
    const [past, rows] = await Promise.all([history(user, today), twoYears(user, today)]);
    return { rows, paired: past.paired, shops: candidates(rows, past.paired, knownBills(past, upcoming(past.rows, past.paired, today, past.edits))) };
  }
  async function guessesOf(user, past, bills) {
    const saved = await savedGuesses(user);
    return saved.length ? expected(saved, await twoYears(user, past.today, saved.map((g) => g.merchant)), past.paired, knownBills(past, bills), past.today) : [];
  }
  const lookAhead = async (user, today) => (await history(user, today)).ahead;
  async function moneyFacts(userId) {
    const [categories, totals] = await Promise.all([
      q(`select id, kind, name, goal_cents::float8 as goal from categories where user_id=$1 order by created_at, id`, [userId]),
      q(`select to_char(date,'YYYY-MM') as month, currency, kind, category_id, sum(amount_cents)::float8 as sum, count(*)::int as n
         from transactions where user_id=$1 and not deleted and pair_id is null and not ignored group by 1,2,3,4 order by 1,2,3,4`, [userId]),
    ]);
    return { categories, totals };
  }
  const savedTips = (userId) => q(`select tips, to_char(created_at,'YYYY-MM-DD') as date from insights where user_id=$1`, [userId]);
  async function stillCounted(userId) {
    const [groups, paired, [account]] = await Promise.all([
      q(`select merchant, ${OUT} as out, currency, count(*)::int as n, abs(sum(amount_cents))::float8 as sum, to_char(max(date),'YYYY-MM-DD') as last
         from transactions where user_id=$1 and not deleted and pair_id is null and not ignored and merchant is not null and kind <> 'saving' group by 1,2,3 order by 3`, [userId]),
      q(`select distinct merchant from transactions where user_id=$1 and pair_id is not null and not deleted`, [userId]),
      q(`select salary from accounts where id=$1`, [userId]),
    ]);
    return countedTransfers(groups, paired.map((p) => p.merchant), account?.salary ?? []);
  }
  /** Counts or stops counting every payment with this merchant in one direction, and remembers it. */
  async function setOwn(userId, merchant, out, own) {
    const rows = await q(`update transactions set ignored=$4 where user_id=$1 and merchant=$2 and ${OUT}=$3 and not deleted returning id`,
      [userId, merchant, out, own]);
    if (own) await saveRules(userId, [{ merchant, kind: 'own', category_id: null }]);
    else await q(`delete from rules where user_id=$1 and merchant=$2 and kind='own'`, [userId, merchant]);
    return rows.length;
  }
  /** Files every payment to the same place, in the same direction, the same way. */
  async function changeAll(userId, { merchant, out }, kind, categoryId) {
    const rows = await q(`update transactions set kind=$4, category_id=$5,
        amount_cents = case when (kind='income') = ($4='income') then amount_cents else -amount_cents end
      where user_id=$1 and merchant=$2 and not deleted and ${OUT}=$3 returning id`, [userId, merchant, out, kind, categoryId]);
    if (categoryId) await saveRules(userId, [{ merchant, kind, category_id: categoryId }]);
    return rows.length;
  }
  async function confirmPassword(user, password) {
    await limit(`confirm:${user.login}`, 10, 15);
    const [row] = await q(`select password_hash from users where id=$1`, [user.login]);
    if (!(await verifyPassword(String(password ?? '').slice(0, 200), row.password_hash))) {
      throw new HttpError(403, 'Current password is wrong');
    }
  }
  async function ownCategory(userId, id, kind) {
    if (id && !(await q(`select 1 from categories where id=$1 and user_id=$2 and kind=$3`, [id, userId, kind])).length) {
      bad('Unknown category');
    }
  }
  const answered = (userId, merchant, kind) => q(`insert into rules (user_id, merchant, kind, checked) values ($1,$2,$3,true)
    on conflict (user_id, merchant) do update set checked=true`, [userId, merchant, kind]);
  async function saveRules(userId, list) {
    const unique = [...new Map(list.map((r) => [r.merchant, r])).values()]
      .map(({ merchant, kind, category_id }) => ({ merchant, kind, category_id }));
    if (!unique.length) return;
    await q(`insert into rules (user_id, merchant, kind, category_id)
      select $1, r.* from jsonb_to_recordset($2::jsonb) as r(merchant text, kind text, category_id uuid)
      on conflict (user_id, merchant) do update set kind=excluded.kind, category_id=excluded.category_id`,
      [userId, JSON.stringify(unique)]);
  }

  /** Transport-free entry point; returns { status, body, setCookie }. */
  return async function handle({ method, route, query, body, cookieHeader, ip, contentType, account }) {
    const ctx = {};
    try {
      const name = `${method} ${route}`;
      if (method !== 'GET') {
        // Together with SameSite=Lax this blocks cross-site form posts.
        if (!String(contentType).startsWith('application/json')) throw new HttpError(415, 'JSON only');
        if (!body || typeof body !== 'object' || Array.isArray(body)) bad('Bad request');
      }
      const req = { query, body, ip };
      let result;
      if (Object.hasOwn(publicRoutes, name)) result = await publicRoutes[name](req, ctx);
      else if (Object.hasOwn(routes, name) || Object.hasOwn(adminRoutes, name)) {
        req.token = /(?:^|;\s*)session=([\w-]+)/.exec(cookieHeader ?? '')?.[1];
        const [user] = req.token ? await q(`select a.id, u.home, (select o.account_id from members o where o.user_id=u.login and o.owner order by o.account_id limit 1) as owned, a.id<>u.home as acting, u.login, u.username, u.is_admin, exists(select 1 from members m where m.user_id=u.login and m.account_id=a.id and m.owner) as owner, a.name, a.currency, ${PLAN} as plan, ${HOUSE} as house, ${SUBSCRIBED} as subscribed, a.ai_opt_in, ${AI_USED} as ai_used, a.ai_blocked, a.ai_allowance, a.ai_cap_micros::float8 as ai_cap, ${PLAN_DATES}
          from (select s.token_hash, s.expires_at, s.as_account, s.as_until, u.id as login, u.username, u.is_admin, h.account_id as home
            from sessions s join users u on u.id=s.user_id
            -- The account open in this login, or else the one used last, or else their own.
            join lateral (select account_id from members m where m.user_id=u.id order by m.account_id is not distinct from s.account_id desc, m.account_id is not distinct from u.account_id desc, m.owner desc, m.account_id limit 1) h on true) u
          join accounts a on a.id=case when u.is_admin and u.as_until > now() then coalesce(u.as_account, u.home) else u.home end
          where u.token_hash=$1 and u.expires_at > now()`, [hashToken(req.token)]) : [];
        if (!user) throw new HttpError(401, 'Please log in');
        req.user = user;
        if (Object.hasOwn(adminRoutes, name)) {
          if (!user.is_admin) throw new HttpError(403, 'Admins only');
          req.user = { ...user, id: user.owned }; // on the admin page this is always the admin's own account, whichever one is open
        } else {
          if (user.acting && NOT_AS_ADMIN.has(name)) throw new HttpError(403, 'Not available while you are in a tenant’s account');
          // A page opened before the account changed must not show or save things in the wrong one.
          if (account && account !== user.id && !['GET bootstrap', 'POST logout', 'POST leave', 'POST tenant'].includes(name)) throw new HttpError(412, 'This page belongs to another account. Please reload it.');
        }
        result = await (routes[name] ?? adminRoutes[name])(req, ctx);
      } else throw new HttpError(404, 'Not found');
      return { status: 200, body: result, setCookie: ctx.setCookie };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
      console.error(e);
      return { status: 500, body: { error: 'Something went wrong. Please try again.' } };
    }
  };
}
