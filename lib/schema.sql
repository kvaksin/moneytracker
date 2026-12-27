create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique check (username = lower(username)),
  password_hash text not null,
  currency text not null default 'EUR',
  plan text not null default 'free',            -- for paid subscriptions later
  ai_opt_in boolean not null default false,     -- no AI analysis unless the user turns it on
  created_at timestamptz not null default now()
);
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
create table if not exists rules (
  user_id uuid not null references users(id) on delete cascade,
  merchant text not null,
  kind text not null,
  category_id uuid not null,
  primary key (user_id, merchant),
  foreign key (category_id, user_id, kind) references categories (id, user_id, kind) on delete cascade
);
create table if not exists attempts (
  key text not null,
  at timestamptz not null default now()
);
create index if not exists attempts_key on attempts (key, at);
