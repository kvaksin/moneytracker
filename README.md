# Moneytrail

Multi-user money tracker. Static frontend in `public/`, one Vercel function in `api/`, Postgres on Neon.

| Command | What it does |
|---|---|
| `npm run dev` | Local app on http://localhost:4310 with a throwaway in-memory database |
| `npm test` | Tests, including account isolation and Revolut import |
| `npm run migrate` | Applies `lib/schema.sql` to the **live** database |
| `npm run set-password -- <username>` | Creates an account or resets its password in the **live** database |
| `npm run make-admin -- <username>` | Makes that person an admin (More → Admin) in the **live** database |
| `vercel deploy --prod` | Publishes |

- **Plans:** Free has 10 AI requests a month, Plus has daily limits. An account owns the data and the plan, and up to 10 people can log in to it (`user_id` in the data tables is the account's id). Admins manage accounts under More → Accounts and plans and set AI limits per account under More → AI use by tenant.
- **Stripe:** admins paste payment links under More → Stripe payments. Stripe reports to `/api/stripe` (`checkout.session.completed`, `invoice.paid`, `customer.subscription.deleted`), signed with `STRIPE_WEBHOOK_SECRET` in Vercel. In each payment link, set the page after payment to `https://<your site>/?paid`. Taking back a payment under Accounts and plans can also refund it and cancel the subscription when `STRIPE_SECRET_KEY` (a restricted key) is set in Vercel. Refunds made in Stripe itself don't end Plus.
- **AI tips:** opt-in per user. `lib/insights.js` is the only place that builds what DeepSeek receives, and it holds no personal data. Needs `DEEPSEEK_API_KEY` in Vercel (never in this repository); without it the feature is hidden. AI sorting (`lib/sorting.js`) sends only the shop names the user confirms on screen, never transfers, amounts or dates. The chat and bill scanner (`lib/assistant.js`) store neither conversations nor photos. Daily limits per user: 10 advice updates, 15 analyses, 5 sorts, 30 messages, 15 scans; 300 calls in total, and unchanged numbers reuse the saved tips.
- **Languages:** English is written in the code, Russian lives in `public/ru.js`. A test fails when a phrase has no translation.
- **Password safety:** `public/password.js` refuses guessable passwords. Logins are blocked per address after 10 tries in 15 minutes or 30 in a day, and per username after 40 an hour.
