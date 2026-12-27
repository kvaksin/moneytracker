create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (username = lower(username)),
  password_hash text not null,
  currency text not null default 'EUR',
  plan text not null default 'free',            -- for paid subscriptions later
  ai_opt_in boolean not null default false,     -- no AI analysis unless the user turns it on
  created_at timestamptz not null default now()
);
alter table users add column if not exists is_admin boolean not null default false;
create table if not exists sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
create table if not exists categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null check (kind in ('expense','income','saving')),
  name text not null,
  emoji text not null default '🏷️',
  goal_cents bigint check (goal_cents > 0),
  created_at timestamptz not null default now(),
  unique (id, user_id, kind)
);
create unique index if not exists categories_name on categories (user_id, kind, lower(name));
-- The composite foreign keys make it impossible for a row to point at another
-- account's category, or at a category of a different kind.
create table if not exists transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null check (kind in ('expense','income','saving')),
  category_id uuid,
  amount_cents bigint not null check (amount_cents <> 0),
  currency text not null,
  date date not null,
  note text not null default '',
  merchant text,
  import_key text,
  batch_id uuid,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  foreign key (category_id, user_id, kind) references categories (id, user_id, kind)
    on delete set null (category_id),
  unique (user_id, import_key)
);
create index if not exists transactions_user_date on transactions (user_id, date desc);
-- Two rows sharing a pair_id are both sides of a move between the user's own accounts.
-- They are left out of all totals. pair_off records that the user rejected a match.
alter table transactions add column if not exists pair_id uuid;
alter table transactions add column if not exists pair_off boolean not null default false;
-- The user's own money moving in or out (e.g. a card top-up): listed, but in no totals.
alter table transactions add column if not exists ignored boolean not null default false;
-- The user classified this payment in the spending check, so it is not asked about again.
alter table transactions add column if not exists reviewed boolean not null default false;
-- Paid in cash. Once someone logs these, ATM withdrawals would count the same money twice.
alter table transactions add column if not exists cash boolean not null default false;
create table if not exists rules (
  user_id uuid not null references users(id) on delete cascade,
  merchant text not null,
  kind text not null,
  category_id uuid not null,
  primary key (user_id, merchant),
  foreign key (category_id, user_id, kind) references categories (id, user_id, kind) on delete cascade
);
-- kind 'own' means "never count this", and has no category. checked: the user has answered the
-- spending check's question about this merchant.
alter table rules alter column category_id drop not null;
alter table rules add column if not exists checked boolean not null default false;
-- The latest AI tips per user. The fingerprint avoids paying for the same analysis twice.
create table if not exists insights (
  user_id uuid primary key references users(id) on delete cascade,
  fingerprint text not null,
  tips jsonb not null,
  tokens int not null,
  created_at timestamptz not null default now()
);
create table if not exists attempts (
  key text not null,
  at timestamptz not null default now()
);
create index if not exists attempts_key on attempts (key, at);
-- Incomes the user picked as salary for the forecast. Null means the app decides.
alter table users add column if not exists salary text[];
-- AI answers used this month on the free plan.
alter table users add column if not exists ai_month text;
alter table users add column if not exists ai_used int not null default 0;
-- Plus can have a last day; after it the account counts as free again. Null means no end.
alter table users add column if not exists plan_since date;
alter table users add column if not exists plan_until date;
-- What each account's AI requests used, per month. Cost is an estimate in millionths of a US dollar.
create table if not exists ai_usage (
  user_id uuid not null references users(id) on delete cascade,
  month text not null,
  requests int not null default 0,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cost_micros bigint not null default 0,
  primary key (user_id, month)
);
-- The same by day and feature, for the admin's charts.
create table if not exists ai_daily (
  user_id uuid not null references users(id) on delete cascade,
  day date not null,
  feature text not null,
  requests int not null default 0,
  tokens bigint not null default 0,
  cost_micros bigint not null default 0,
  primary key (user_id, day, feature)
);
-- Set by an admin: AI switched off, own monthly number of requests, monthly cost limit. Null means the plan's default, or no limit.
alter table users add column if not exists ai_blocked boolean not null default false;
alter table users add column if not exists ai_allowance int;
alter table users add column if not exists ai_cap_micros bigint;
create table if not exists settings (key text primary key, value bigint);
-- Stripe: payment page addresses (not secret) and what each subscription has paid for.
alter table settings add column if not exists words text;
create table if not exists stripe_subs (
  id text primary key,
  user_id uuid references users(id) on delete cascade,
  paid_until date,
  ended boolean not null default false
);
create index if not exists stripe_subs_user on stripe_subs (user_id);
-- Kept apart from plan_until, so a payment never overwrites what an admin gave by hand, or the other way round.
alter table users add column if not exists stripe_until date;
