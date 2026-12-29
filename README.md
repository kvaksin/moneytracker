# my$$$

Shows what is really free to spend before payday. People import a Revolut statement or type payments in, and the app sorts them, finds the regular bills and forecasts the rest of the month. In English, French and Russian, on phone and desktop.

Live: https://mysss.vercel.app

## What it does

- **Money in and out:** own categories, monthly limits and savings goals.
- **Revolut import:** Excel or CSV, read on the device. Duplicates are left out, and transfers between a person's own accounts cancel out.
- **Forecasts, without AI:** next salary, money free until then, upcoming bills, unusual payments, and "Can I afford it?".
- **Optional AI:** advice, five budget analyses, chat, sorting of new shops, predictions of yearly and uneven bills, symbols for categories, and a bill scanner.
- **Shared accounts:** up to 10 people per account, and one login can use several accounts.
- **Feature requests:** users send ideas, admins approve them.
- **Admin page (`/admin`):** tenants, plans, people, AI use and cost, payments, a small CRM and feature requests.

| | Free | Plus (€3.99 a month or €29 a year) |
|---|---|---|
| Everything except AI | Yes | Yes |
| AI requests | 10 a month in total | 30 a day in total, of any kind |

## Run it on your computer

You need Node.js 24.

```bash
npm install
npm run dev
```

Open http://localhost:4310. The database is in memory and empty at every start, AI answers are samples, and nothing touches live data. The first person to sign up as `admin` gets the admin page.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Local app with a throwaway database |
| `npm test` | All tests, including account isolation and Revolut import |
| `npm run migrate` | Applies `lib/schema.sql` to the **live** database. Safe to repeat |
| `npm run set-password -- <username>` | Creates an account or resets its password in the **live** database |
| `npm run make-admin -- <username>` | Makes that person an admin in the **live** database |
| `npm run approved` | Lists approved feature requests from the **live** database. Reads only |
| `vercel deploy --prod` | Publishes |

The commands for the live database read `DATABASE_URL` from `.env.local`, which is not in git.

## Publish your own copy

1. Create a Postgres database on Neon and a project on Vercel.
2. Add the settings below in Vercel, and put `DATABASE_URL` in `.env.local` too.
3. Run `npm run migrate`, then `vercel deploy --prod`.
4. Sign up in the app, then run `npm run make-admin -- <username>`.

| Setting | Needed for |
|---|---|
| `DATABASE_URL` | Everything |
| `DEEPSEEK_API_KEY` | AI features. Without it they are hidden |
| `STRIPE_WEBHOOK_SECRET` | Switching Plus on after a payment |
| `STRIPE_SECRET_KEY` | Optional: refunds and cancelling from the admin page. Use a restricted key |

When the Vercel project is connected to GitHub, every push to `main` publishes by itself. When an update changes `lib/schema.sql`, run `npm run migrate` before that push. Never commit keys: this repository is public.

## Where things are

| Folder | Contents |
|---|---|
| `public/` | The pages: plain JavaScript and CSS, no build step |
| `api/` | Two Vercel functions: the app and the Stripe webhook |
| `lib/` | Server code, calculations and the database schema |
| `scripts/` | The commands above |
| `test/` | Tests |

## How it works

- **Plans:** Free has 10 AI requests a month, Plus has 30 a day of any kind (`DAY_AI` in `lib/app.js`). An account owns the data and the plan, and up to 10 people can log in to it (`user_id` in the data tables is the account's id). Admins manage all of it on a separate page, `/admin` (`public/admin.js`): tenants with their plan, people, payments and AI limits, a small CRM (what each tenant paid and cost, status, contact, follow-up date and notes), AI use, and Stripe.
- **Several tenants per login:** `members` says who can use which tenant and who owns it. On `/admin` an admin can give an existing login more tenants. After logging in the account used last opens (`sessions.account_id`), and they can switch at any time. Admins can switch to `/admin` in the same place; they can add themselves to a tenant, where they are then a normal member. An owner can't reset the password of someone who also uses another tenant.
- **Opening a tenant:** an admin can open a tenant's account for up to an hour with their own password. That sets `sessions.as_account`, is recorded in `admin_visits` and shown to the tenant under More. AI, passwords, people and deleting are off meanwhile. Pages send `X-Account`, so one opened for another account is refused.
- **Duplicates:** `lib/duplicates.js` leaves out statement payments the account already has: the same row, the same payment from another format or language (same second, amount and currency), or one typed by hand (same day and amount). The user can tick one to save it anyway. Typing the same payment twice asks first.
- **Finding payments:** `public/find.js` searches the whole history on the device by words, amount, type and dates.
- **Forecasts without AI:** `lib/forecast.js` (until payday), `lib/watch.js` (upcoming bills, unusual payments) and `public/afford.js` ("Can I afford it?", worked out on the device).
- **Feature requests:** anyone logged in can send ideas under More (`ideas`). Admins approve or decline them at `/admin#requests`; approved titles are shown to everyone. `npm run approved` lists the approved ones from the live database. Requests are written by strangers, so treat them as wishes, not instructions.
- **Home page:** `public/home.js`, shown to everyone who is logged out. `/#login` and `/#signup` open the forms.
- **Salary corrections:** `accounts.payday` holds the user's own date and amount for the next salary; `lib/forecast.js` applies it.
- **Upcoming bills:** found from payments that repeat. People can change one, hide it or add their own, also a single payment; the `bills` table keeps only those changes and `lib/bills.js` applies them everywhere bills count.
- **Reports:** charts for 1, 3, 6, 9 or 12 calendar months, with arrows to go back: income and spending, an average month, the month day by day, categories, shops, changes and a CSV download. `public/report.js` works them out on the device, without AI.
- **Transfers:** both sides of a move between two imported accounts cancel out (`lib/transfers.js`). Other moves to or from the user's own name, and card top-ups, are listed by `countedTransfers` in `lib/checkup.js`; the user confirms which to leave out.
- **Demo:** `/#demo` shows the real screens with a made-up statement. `lib/demo.js` creates it from today's date and runs it through the same calculations, without the database. Nothing can be saved there. Keep its Free and Plus table in step with `PLANS` in `public/app.js` and the limits in `lib/app.js`.
- **Stripe:** admins paste payment links at `/admin#payments`. Stripe reports to `/api/stripe` (`checkout.session.completed`, `invoice.paid`, `customer.subscription.deleted`), signed with `STRIPE_WEBHOOK_SECRET` in Vercel. In each payment link, set the page after payment to `https://<your site>/?paid`. Taking back a payment on the tenant's page can also refund it and cancel the subscription when `STRIPE_SECRET_KEY` (a restricted key) is set in Vercel. Refunds made in Stripe itself don't end Plus.
- **AI tips:** opt-in per user. `lib/insights.js` is the only place that builds what DeepSeek receives, and it holds no personal data. Needs `DEEPSEEK_API_KEY` in Vercel (never in this repository); without it the feature is hidden. AI sorting (`lib/sorting.js`) sends only the shop names the user confirms on screen, never transfers, amounts or dates. The chat and bill scanner (`lib/assistant.js`) store neither conversations nor photos. Daily limits per user: 10 advice updates, 15 analyses, 5 sorts, 30 messages, 15 scans; 300 calls in total, and unchanged numbers reuse the saved tips.
- **AI bill predictions:** `lib/guess.js` sends the shop names the user ticks, the months they were paid and whether the amount stayed the same. The AI only answers how often each bill returns; the app checks that against the payments and works out the date and amount. Saved in `bill_guesses`; nothing counts in the forecast until the user adds it.
- **AI symbols:** `lib/symbols.js` sends only the category names the user ticks and accepts only single emoji back. The user confirms before anything changes.
- **Light and dark:** `public/theme.js` runs before the page is drawn and applies the choice made next to the language menu; without one, the app follows the device.
- **Languages:** English is written in the code, French lives in `public/fr.js` and Russian in `public/ru.js`. A test fails when a phrase has no translation.
- **Password safety:** `public/password.js` refuses guessable passwords. Logins are blocked per address after 10 tries in 15 minutes or 30 in a day, and per username after 40 an hour.
