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
-- The user looked at this unusual payment and called it fine, so it is not shown again.
alter table transactions add column if not exists noted boolean not null default false;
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
  ended boolean not null default false
);
create index if not exists stripe_subs_user on stripe_subs (user_id);
-- Kept apart from plan_until, so a payment never overwrites what an admin gave by hand, or the other way round.
alter table users add column if not exists stripe_until date;
-- An account (tenant) owns the data, the plan and the AI limits. Its users only log in to it.
-- In every table except sessions, user_id holds the ACCOUNT's id: accounts made before this change
-- took over the id of their only user, so existing rows needed no rewriting.
create table if not exists accounts (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  currency text not null default 'EUR',
  plan text not null default 'auto' check (plan in ('auto','plus','free')), -- auto follows payments; the others are set by an admin
  plan_since date,
  plan_until date,
  stripe_until date,
  ai_opt_in boolean not null default false,
  ai_month text,
  ai_used int not null default 0,
  ai_blocked boolean not null default false,
  ai_allowance int,
  ai_cap_micros bigint,
  salary text[],
  created_at timestamptz not null default now()
);
alter table users add column if not exists account_id uuid;
alter table users add column if not exists owner boolean not null default false; -- replaced by members.owner
create index if not exists users_account on users (account_id);
alter table categories drop constraint if exists categories_user_id_fkey;
alter table categories drop constraint if exists categories_account_fkey;
alter table categories add constraint categories_account_fkey foreign key (user_id) references accounts(id) on delete cascade;
alter table transactions drop constraint if exists transactions_user_id_fkey;
alter table transactions drop constraint if exists transactions_account_fkey;
alter table transactions add constraint transactions_account_fkey foreign key (user_id) references accounts(id) on delete cascade;
alter table rules drop constraint if exists rules_user_id_fkey;
alter table rules drop constraint if exists rules_account_fkey;
alter table rules add constraint rules_account_fkey foreign key (user_id) references accounts(id) on delete cascade;
alter table insights drop constraint if exists insights_user_id_fkey;
alter table insights drop constraint if exists insights_account_fkey;
alter table insights add constraint insights_account_fkey foreign key (user_id) references accounts(id) on delete cascade;
alter table ai_usage drop constraint if exists ai_usage_user_id_fkey;
alter table ai_usage drop constraint if exists ai_usage_account_fkey;
alter table ai_usage add constraint ai_usage_account_fkey foreign key (user_id) references accounts(id) on delete cascade;
alter table ai_daily drop constraint if exists ai_daily_user_id_fkey;
alter table ai_daily drop constraint if exists ai_daily_account_fkey;
alter table ai_daily add constraint ai_daily_account_fkey foreign key (user_id) references accounts(id) on delete cascade;
alter table stripe_subs drop constraint if exists stripe_subs_user_id_fkey;
alter table stripe_subs drop constraint if exists stripe_subs_account_fkey;
alter table stripe_subs add constraint stripe_subs_account_fkey foreign key (user_id) references accounts(id) on delete cascade;
-- Each paid Stripe invoice. A reverted one no longer counts towards the paid date.
create table if not exists payments (
  id text primary key,
  sub_id text not null,
  amount bigint not null,
  currency text not null,
  paid_at timestamptz not null,
  paid_until date not null,
  reverted_at timestamptz,
  refund_id text
);
create index if not exists payments_sub on payments (sub_id);
alter table stripe_subs drop column if exists paid_until;
-- The admin's own notes about customers: status, how to reach them, when to get back to them.
create table if not exists crm (
  account_id uuid primary key references accounts(id) on delete cascade,
  stage text not null default 'new' check (stage in ('new','active','risk','lost')),
  contact text not null default '',
  follow_up date
);
create table if not exists crm_notes (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  text text not null,
  created_at timestamptz not null default now()
);
create index if not exists crm_notes_account on crm_notes (account_id, created_at desc);
-- An admin can open a tenant's account for an hour to help. Each time is recorded, and the tenant sees it under More.
alter table sessions add column if not exists as_account uuid references accounts(id) on delete set null;
alter table sessions add column if not exists as_until timestamptz;
create table if not exists admin_visits (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts(id) on delete cascade,
  admin_id uuid references users(id) on delete set null,
  at timestamptz not null default now()
);
create index if not exists admin_visits_account on admin_visits (account_id, at desc);
-- Who can log in to which tenant. One login can use several; each tenant has one owner.
create table if not exists members (
  user_id uuid not null references users(id) on delete cascade,
  account_id uuid not null references accounts(id) on delete cascade,
  owner boolean not null default false,
  primary key (user_id, account_id)
);
create index if not exists members_account on members (account_id);
create unique index if not exists members_one_owner on members (account_id) where owner;
-- users.account_id is now only the tenant used last, always one the user belongs to. So this also stays right when run again.
insert into members (user_id, account_id, owner)
  select u.id, u.account_id, u.owner and not exists (select 1 from members m where m.account_id=u.account_id and m.owner)
  from users u where u.account_id is not null on conflict do nothing;
drop index if exists users_one_owner;
alter table users alter column account_id drop not null;
alter table users drop constraint if exists users_account_id_fkey;
alter table users add constraint users_account_id_fkey foreign key (account_id) references accounts(id) on delete set null;
-- The tenant chosen in this login. Null: not chosen yet.
alter table sessions add column if not exists account_id uuid references accounts(id) on delete set null;

-- Feature requests. Everyone sees the titles an admin approved; anything else only its author and the admins.
create table if not exists ideas (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null,
  detail text not null default '',
  status text not null default 'new' check (status in ('new', 'approved', 'declined', 'done')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists ideas_user on ideas (user_id);

-- What people changed about upcoming bills: set (their own amount and date), not (ordinary spending) or ended (cancelled).
create table if not exists bills (
  account_id uuid not null references accounts(id) on delete cascade,
  merchant text not null,
  currency text not null,
  status text not null check (status in ('set', 'not', 'ended')),
  name text not null default '',
  amount_cents bigint check (amount_cents > 0),
  next_on date,
  added boolean not null default false,
  since date not null default current_date,
  primary key (account_id, merchant, currency),
  check (status <> 'set' or (amount_cents is not null and next_on is not null))
);
-- How many months apart the bill comes. 0 is a single payment.
alter table bills add column if not exists every int not null default 1;
alter table bills drop constraint if exists bills_every_check;
alter table bills add constraint bills_every_check check (every in (0, 1, 2, 3, 6, 12));

-- The user's own date and amount for the next salary: { merchant, currency, amount, date, since }. Null means the app's estimate.
alter table accounts add column if not exists payday jsonb;

-- Bills the AI expects: [{ merchant, every, why }]. Dates and amounts are worked out from the payments.
create table if not exists bill_guesses (
  account_id uuid primary key references accounts(id) on delete cascade,
  guesses jsonb not null,
  created_at timestamptz not null default now()
);
