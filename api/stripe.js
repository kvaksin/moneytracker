import { neon } from '@neondatabase/serverless';
import { stripeHook } from '../lib/stripe.js';

const sql = neon(process.env.DATABASE_URL || 'postgresql://none:none@localhost/none');
/** Separate from the main function because the signature covers the exact text Stripe sent. */
export async function POST(request) {
  try {
    const out = await stripeHook((text, params) => sql.query(text, params), process.env.STRIPE_WEBHOOK_SECRET, await request.text(), request.headers.get('stripe-signature'));
    return Response.json(out.body, { status: out.status });
  } catch (e) {
    console.error('Stripe:', e.message);
    return Response.json({ error: 'Failed' }, { status: 500 }); // Stripe tries again later
  }
}
