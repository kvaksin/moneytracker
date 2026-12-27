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
export async function stripeHook(q, secret, raw, header, now = Date.now()) {
  if (!secret) return { status: 503, body: { error: 'Webhook secret is not set' } };
  if (!signed(raw, header, secret, now)) return { status: 400, body: { error: 'Bad signature' } };
  const { type, data } = JSON.parse(raw), o = data?.object ?? {};
  const idOf = (x) => (typeof x === 'string' ? x : x?.id);
  let sub = null;
  if (type === 'checkout.session.completed' && o.mode === 'subscription' && UUID.test(o.client_reference_id ?? '')) {
    // Who bought it. The account may have been deleted meanwhile, then nothing is stored.
    sub = idOf(o.subscription);
    const linked = sub ? await q(`insert into stripe_subs (id, user_id) select $1, id from accounts where id=$2
      on conflict (id) do update set user_id=excluded.user_id where stripe_subs.user_id is null returning id`, [sub, o.client_reference_id]) : [];
    if (linked.length) await backToAuto(q, sub);
  } else if (type === 'invoice.paid') {
    // Newer Stripe versions moved the subscription's id into "parent".
    sub = idOf(o.parent?.subscription_details?.subscription ?? o.subscription);
    const end = Math.max(0, ...(o.lines?.data ?? []).map((l) => l.period?.end ?? 0));
    if (sub && end && o.id) {
      const fresh = await q(`insert into payments (id, sub_id, amount, currency, paid_at, paid_until)
        values ($1,$2,$3,$4,to_timestamp($5::float8),to_timestamp($6::float8)::date) on conflict (id) do nothing returning id`,
        [o.id, sub, o.amount_paid ?? 0, String(o.currency ?? 'eur').toUpperCase(), o.status_transitions?.paid_at ?? o.created ?? now / 1000, end]);
      await q(`insert into stripe_subs (id) values ($1) on conflict (id) do nothing`, [sub]);
      if (fresh.length) await backToAuto(q, sub);
    }
  } else if (type === 'customer.subscription.deleted') {
    sub = o.id;
    if (sub) await q(`insert into stripe_subs (id, ended) values ($1, true) on conflict (id) do update set ended=true`, [sub]);
  }
  if (sub) await countPaid(q, sub);
  return { status: 200, body: { received: true } };
}

/** Someone who pays gets what they paid for, even if an admin had set the account to Free before. */
const backToAuto = (q, sub) => q(`update accounts set plan='auto' where plan='free' and id=(select user_id from stripe_subs where id=$1)`, [sub]);

/** Works out until when the account behind a subscription is paid. */
export const countPaid = (q, sub) => q(`update accounts a set stripe_until=(select max(p.paid_until) from payments p join stripe_subs s on s.id=p.sub_id
    where s.user_id=a.id and not s.ended and p.reverted_at is null)
  where id=(select user_id from stripe_subs where id=$1)`, [sub]);

/** The two things an admin can ask Stripe to do. Needs a restricted key that may refund and cancel. */
export function stripeApi(key, fetcher = fetch) {
  if (!key) return null;
  async function call(method, path, params, idempotency) {
    const res = await fetcher(`https://api.stripe.com/v1/${path}`, {
      method, signal: AbortSignal.timeout(20000), body: params ? new URLSearchParams(params) : undefined,
      headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': '2026-12-16.endive', ...(idempotency ? { 'Idempotency-Key': idempotency } : {}) },
    });
    const out = await res.json();
    if (!res.ok) throw Object.assign(new Error(out.error?.message ?? `HTTP ${res.status}`), { code: out.error?.code });
    return out;
  }
  return {
    /** Gives the whole invoice back. The same invoice can never be refunded twice. */
    async refund(invoice) {
      const { data } = await call('GET', `invoice_payments?invoice=${encodeURIComponent(invoice)}&status=paid`);
      const p = data?.[0]?.payment, id = p?.payment_intent ?? p?.charge;
      if (!id) throw new Error('No payment found for this invoice');
      const target = typeof id === 'string' ? id : id.id;
      try { return (await call('POST', 'refunds', { [p.payment_intent ? 'payment_intent' : 'charge']: target }, `refund-${invoice}`)).id; }
      catch (e) { if (e.code === 'charge_already_refunded') return 'already refunded'; throw e; }
    },
    async cancel(sub) {
      try { await call('DELETE', `subscriptions/${encodeURIComponent(sub)}`); }
      catch (e) { if (e.code !== 'resource_missing') throw e; }
    },
  };
}

/** Only Stripe's own pages may be linked, so a mistyped or swapped address can't send customers elsewhere. */
export function stripeLink(text, portal = false) {
  if (text == null || text === '') return null;
  let u;
  try { u = new URL(String(text).trim()); } catch { return undefined; }
  const ok = u.protocol === 'https:' && !u.port && !u.username && (portal ? u.hostname === 'billing.stripe.com' && /^\/p\/login\/\w+$/.test(u.pathname) : u.hostname === 'buy.stripe.com' && /^\/\w+$/.test(u.pathname));
  return ok ? u.origin + u.pathname : undefined;
}
