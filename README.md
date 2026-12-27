# Moneytrail

Multi-user money tracker. Static frontend in `public/`, one Vercel function in `api/`, Postgres on Neon.

| Command | What it does |
|---|---|
| `npm run dev` | Local app on http://localhost:4310 with a throwaway in-memory database |
| `npm test` | Tests, including account isolation and Revolut import |
| `npm run migrate` | Applies `lib/schema.sql` to the **live** database |
| `npm run set-password -- <username>` | Creates an account or resets its password in the **live** database |
| `vercel deploy --prod` | Publishes |

- **Subscriptions later:** `users.plan` (everyone is `free`).
- **AI tips later:** `users.ai_opt_in` is off by default. Only send a provider the output of `anonymousTotals()` in `lib/insights.js`; it contains no personal data.
