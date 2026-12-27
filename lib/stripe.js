import { createHmac, timingSafeEqual } from 'node:crypto';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Stripe signs "time.body" with the endpoint's secret. Old messages are refused so they can't be replayed. */
export function signed(raw, header, secret, now = Date.now()) {
  const parts = String(header ?? '').split(',').map((x) => x.trim().split('='));
  const t = parts.find(([k]) => k === 't')?.[1];
  if (!secret || !/^\d+$/.test(t ?? '') || Math.abs(now / 1000 - t) > 300) return false;
  const want = createHmac('sha256', secret).update(`${t}.${raw}`).digest();
  return parts.some(([k, x]) => k === 'v1' && /^[0-9a-f]{64}$/.test(x ?? '') && timingSafeEqual(Buffer.from(x, 'hex'), want));
}

/**
 * Answers Stripe's webhook. Messages can arrive twice or out of order, so each one only
 * records its own fact about the subscription, and the account's paid date is worked out from all of them.
 */
export async function stripeHook(q, secret, raw, header, now) {
  if (!secret) return { status: 503, body: { error: 'Webhook secret is not set' } };
  if (!signed(raw, header, secret, now)) return { status: 400, body: { error: 'Bad signature' } };
  const { type, data } = JSON.parse(raw), o = data?.object ?? {};
  const idOf = (x) => (typeof x === 'string' ? x : x?.id);
  let sub = null;
  if (type === 'checkout.session.completed' && o.mode === 'subscription' && UUID.test(o.client_reference_id ?? '')) {
    // Who bought it. The account may have been deleted meanwhile, then nothing is stored.
    sub = idOf(o.subscription);
    if (sub) await q(`insert into stripe_subs (id, user_id) select $1, id from users where id=$2
      on conflict (id) do update set user_id=coalesce(stripe_subs.user_id, excluded.user_id)`, [sub, o.client_reference_id]);
  } else if (type === 'invoice.paid') {
    // Newer Stripe versions moved the subscription's id into "parent".
    sub = idOf(o.parent?.subscription_details?.subscription ?? o.subscription);
    const end = Math.max(0, ...(o.lines?.data ?? []).map((l) => l.period?.end ?? 0));
    if (sub && end) await q(`insert into stripe_subs (id, paid_until) values ($1, to_timestamp($2::float8)::date)
      on conflict (id) do update set paid_until=greatest(stripe_subs.paid_until, excluded.paid_until)`, [sub, end]);
  } else if (type === 'customer.subscription.deleted') {
    sub = o.id;
    if (sub) await q(`insert into stripe_subs (id, ended) values ($1, true) on conflict (id) do update set ended=true`, [sub]);
  }
  if (sub) await q(`update users u set stripe_until=(select max(paid_until) from stripe_subs where user_id=u.id and not ended)
    where id=(select user_id from stripe_subs where id=$1)`, [sub]);
  return { status: 200, body: { received: true } };
}

/** Only Stripe's own pages may be linked, so a mistyped or swapped address can't send customers elsewhere. */
export function stripeLink(text, portal = false) {
  if (text == null || text === '') return null;
  let u;
  try { u = new URL(String(text).trim()); } catch { return undefined; }
  const ok = u.protocol === 'https:' && !u.port && !u.username && (portal ? u.hostname === 'billing.stripe.com' && /^\/p\/login\/\w+$/.test(u.pathname) : u.hostname === 'buy.stripe.com' && /^\/\w+$/.test(u.pathname));
  return ok ? u.origin + u.pathname : undefined;
}
