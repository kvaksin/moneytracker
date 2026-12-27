import { hashPassword, verifyPassword, newToken, hashToken } from './auth.js';
import { DEFAULT_CATEGORIES } from './defaults.js';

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
  password(x) { return typeof x === 'string' && x.length >= 8 && x.length <= 200 ? x : bad('Password needs at least 8 characters'); },
};

export async function createUser(q, username, password, currency = 'EUR') {
  // One statement, so an account never exists without its starter categories.
  const rows = await q(
    `with u as (insert into users (username, password_hash, currency) values ($1,$2,$3)
       on conflict (username) do nothing returning id),
     c as (insert into categories (user_id, kind, name, emoji, created_at)
       select u.id, d.kind, d.name, d.emoji, now() + d.ord * interval '1 millisecond'
       from u, jsonb_to_recordset($4::jsonb) as d(kind text, name text, emoji text, ord int))
     select id from u`,
    [username, await hashPassword(password), currency,
      JSON.stringify(DEFAULT_CATEGORIES.map(([kind, name, emoji], ord) => ({ kind, name, emoji, ord })))]);
  return rows[0]?.id ?? null;
}

const TX = `id, kind, category_id, amount_cents::float8 as amount, currency,
  to_char(date,'YYYY-MM-DD') as date, note, (import_key is not null) as imported`;

/** Builds the API. `q(sql, params)` runs one statement and resolves to its rows. */
export function createApp(q, { secure = true } = {}) {
  const cookie = (value, age) =>
    `session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`;

  async function startSession(ctx, userId) {
    const token = newToken();
    await q(`insert into sessions values ($1,$2, now() + $3 * interval '1 day')`, [hashToken(token), userId, SESSION_DAYS]);
    ctx.setCookie = cookie(token, SESSION_DAYS * 86400);
  }

  // Counts the attempt first, then checks, so parallel requests cannot slip past the limit.
  async function limit(key, max, minutes) {
    await q(`insert into attempts (key) values ($1)`, [key]);
    const [{ n }] = await q(
      `select count(*)::int as n from attempts where key=$1 and at > now() - $2 * interval '1 minute'`, [key, minutes]);
    if (n > max) throw new HttpError(429, 'Too many attempts. Please wait a while and try again.');
  }

  const publicRoutes = {
    async 'POST signup'({ body, ip }, ctx) {
      const username = v.username(body.username), password = v.password(body.password);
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
      await limit(`login:${ip}`, 10, 15);
      await limit(`login-user:${username}`, 40, 60);
      const [user] = await q(`select id, password_hash from users where username=$1`, [username]);
      // Hash even for unknown users so response time doesn't reveal which names exist.
      const ok = user ? await verifyPassword(password, user.password_hash) : (await hashPassword(password), false);
      if (!ok) throw new HttpError(401, 'Wrong username or password');
      await q(`delete from attempts where key = any($1) or at < now() - interval '1 day'`,
        [[`login:${ip}`, `login-user:${username}`]]);
      await q(`delete from sessions where expires_at < now()`);
      await startSession(ctx, user.id);
      return { ok: true };
    },
  };

  const routes = {
    async 'POST logout'({ token }, ctx) {
      await q(`delete from sessions where token_hash=$1`, [hashToken(token)]);
      ctx.setCookie = cookie('', 0);
      return { ok: true };
    },
    async 'GET bootstrap'({ user }) {
      const [categories, totals, rules, imports] = await Promise.all([
        q(`select id, kind, name, emoji, goal_cents::float8 as goal from categories where user_id=$1 order by created_at`, [user.id]),
        q(`select to_char(date,'YYYY-MM') as month, currency, kind, category_id,
             sum(amount_cents)::float8 as sum, count(*)::int as n
           from transactions where user_id=$1 and not deleted group by 1,2,3,4`, [user.id]),
        q(`select merchant, kind, category_id from rules where user_id=$1`, [user.id]),
        q(`select batch_id as id, count(*)::int as n, to_char(min(date),'YYYY-MM-DD') as first,
             to_char(max(date),'YYYY-MM-DD') as last
           from transactions where user_id=$1 and batch_id is not null and not deleted
           group by batch_id order by max(created_at) desc limit 10`, [user.id]),
      ]);
      return { user: { username: user.username, currency: user.currency, plan: user.plan }, categories, totals, rules, imports };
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
      const [row] = await q(`insert into transactions (user_id,kind,category_id,amount_cents,currency,date,note)
        values ($1,$2,$3,$4,$5,$6::date,$7) returning id`,
        [user.id, kind, cat, v.amount(b.amount), v.currency(b.currency), v.date(b.date), v.note(b.note)]);
      return row;
    },
    async 'PUT transactions'({ user, body: b }) {
      const id = v.id(b.id), kind = v.kind(b.kind), cat = v.optId(b.category_id);
      await ownCategory(user.id, cat, kind);
      const [row] = await q(`update transactions set kind=$3, category_id=$4, amount_cents=$5, date=$6::date, note=$7
        where id=$1 and user_id=$2 and not deleted returning merchant`,
        [id, user.id, kind, cat, v.amount(b.amount), v.date(b.date), v.note(b.note)]);
      if (!row) throw new HttpError(404, 'Not found');
      let also = 0;
      if (row.merchant && cat) {
        // Learn from the correction, and tidy up other uncategorised payments to the same place.
        await saveRules(user.id, [{ merchant: row.merchant, kind, category_id: cat }]);
        also = (await q(`update transactions set category_id=$3 where user_id=$1 and merchant=$2 and kind=$4
          and category_id is null and not deleted returning id`, [user.id, row.merchant, cat, kind])).length;
      }
      return { also };
    },
    // Soft delete: importing the same statement again must not bring the row back.
    async 'DELETE transactions'({ user, body: b }) {
      await q(`update transactions set deleted=$3 where id=$1 and user_id=$2`, [v.id(b.id), user.id, !b.restore]);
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
          merchant: v.note(r.merchant), import_key: v.str(r.key, 600, 'Row key'),
        };
      });
      const added = await q(`insert into transactions
          (user_id,batch_id,kind,category_id,amount_cents,currency,date,note,merchant,import_key)
        select $1,$2,r.* from jsonb_to_recordset($3::jsonb) as r(kind text, category_id uuid, amount_cents bigint,
          currency text, date date, note text, merchant text, import_key text)
        on conflict (user_id, import_key) do nothing returning id`, [user.id, batch, JSON.stringify(rows)]);
      await saveRules(user.id, rows.filter((r) => r.category_id && r.merchant));
      return { added: added.length, skipped: rows.length - added.length };
    },
    async 'DELETE import'({ user, body: b }) {
      // Hard delete, so the same file can be imported again after an undo.
      await q(`delete from transactions where batch_id=$1 and user_id=$2`, [v.id(b.id), user.id]);
      return { ok: true };
    },
    async 'PUT settings'({ user, body: b }) {
      await q(`update users set currency=$2 where id=$1`, [user.id, v.currency(b.currency)]);
      return { ok: true };
    },
    async 'PUT password'({ user, body: b, token }) {
      const next = v.password(b.next);
      await confirmPassword(user, b.current);
      await q(`update users set password_hash=$2 where id=$1`, [user.id, await hashPassword(next)]);
      await q(`delete from sessions where user_id=$1 and token_hash<>$2`, [user.id, hashToken(token)]);
      return { ok: true };
    },
    async 'DELETE account'({ user, body: b }, ctx) {
      await confirmPassword(user, b.password);
      await q(`delete from users where id=$1`, [user.id]);
      ctx.setCookie = cookie('', 0);
      return { ok: true };
    },
  };

  async function confirmPassword(user, password) {
    await limit(`confirm:${user.id}`, 10, 15);
    const [row] = await q(`select password_hash from users where id=$1`, [user.id]);
    if (!(await verifyPassword(String(password ?? '').slice(0, 200), row.password_hash))) {
      throw new HttpError(403, 'Current password is wrong');
    }
  }
  async function ownCategory(userId, id, kind) {
    if (id && !(await q(`select 1 from categories where id=$1 and user_id=$2 and kind=$3`, [id, userId, kind])).length) {
      bad('Unknown category');
    }
  }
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
  return async function handle({ method, route, query, body, cookieHeader, ip, contentType }) {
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
      else if (Object.hasOwn(routes, name)) {
        req.token = /(?:^|;\s*)session=([\w-]+)/.exec(cookieHeader ?? '')?.[1];
        const [user] = req.token ? await q(`select u.id, u.username, u.currency, u.plan from sessions s join users u on u.id=s.user_id
          where s.token_hash=$1 and s.expires_at > now()`, [hashToken(req.token)]) : [];
        if (!user) throw new HttpError(401, 'Please log in');
        req.user = user;
        result = await routes[name](req, ctx);
      } else throw new HttpError(404, 'Not found');
      return { status: 200, body: result, setCookie: ctx.setCookie };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
      console.error(e);
      return { status: 500, body: { error: 'Something went wrong. Please try again.' } };
    }
  };
}
