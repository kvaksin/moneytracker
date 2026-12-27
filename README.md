# Moneytrail

Multi-user money tracker. Static frontend in `public/`, one Vercel function in `api/`, Postgres on Neon.

| Command | What it does |
|---|---|
| `npm run dev` | Local app on http://localhost:4310 with a throwaway in-memory database |
| `npm test` | Tests, including account isolation and Revolut import |
| `npm run migrate` | Applies `lib/schema.sql` to the **live** database |
| `npm run set-password -- <username>` | Creates an account or resets its password in the **live** database |
| `npm run make-admin -- <username>` | Lets that account manage users (More → Users) in the **live** database |
| `vercel deploy --prod` | Publishes |

- **Subscriptions later:** `users.plan` (everyone is `free`).
- **AI tips:** opt-in per user. `lib/insights.js` is the only place that builds what DeepSeek receives, and it holds no personal data. Needs `DEEPSEEK_API_KEY` in Vercel (never in this repository); without it the feature is hidden. AI sorting (`lib/sorting.js`) sends only the shop names the user confirms on screen, never transfers, amounts or dates. The chat and bill scanner (`lib/assistant.js`) store neither conversations nor photos. Daily limits per user: 3 analyses, 5 sorts, 30 messages, 15 scans; 300 calls in total, and unchanged numbers reuse the saved tips.
- **Languages:** English is written in the code, Russian lives in `public/ru.js`. A test fails when a phrase has no translation.
- **Password safety:** `public/password.js` refuses guessable passwords. Logins are blocked per address after 10 tries in 15 minutes or 30 in a day, and per username after 40 an hour.
