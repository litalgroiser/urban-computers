-- Schema `urban`. Not exposed through the Supabase Data API.
create schema if not exists urban;
revoke all on schema urban from public;

create table urban.settings (
  key text primary key,
  value jsonb not null,
  note text
);

insert into urban.settings (key, value, note) values
  ('partial_refund_policy', '"freeze"', 'freeze | keep. Provisional until question 4 is answered'),
  ('step_max_hours', '{"order_parts":24,"assemble":24,"install":8,"test":8,"ship":24}', 'Assumption: hours before a step counts as stuck');

-- Loaded from rules/catalog.json by scripts/load-catalog.mjs. Never edited by hand.
create table urban.components (
  code text primary key,
  name text not null,
  kind text not null check (kind in ('base','hardware','service','license','warranty')),
  ram_gb int not null default 0,
  max_ram_gb int,
  max_per_build int,
  percent_of_hardware numeric(5,2),
  check ((kind = 'base') = (max_ram_gb is not null))
);

create table urban.component_rules (
  component_code text not null references urban.components(code) on delete cascade,
  rule text not null check (rule in ('requires','only_base','included_in_base')),
  target_code text not null references urban.components(code) on delete cascade,
  issue_code text not null,
  primary key (component_code, rule, target_code)
);

-- Price history, so an old order is always checked against the price of its own day.
create table urban.component_prices (
  component_code text not null references urban.components(code) on delete cascade,
  valid_from timestamptz not null,
  price numeric(12,2) not null check (price >= 0),
  primary key (component_code, valid_from)
);

create table urban.import_batches (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('mock','excel')),
  file_name text not null,
  file_sha256 text not null,
  summary jsonb,
  loaded_at timestamptz not null default now(),
  unique (source, file_sha256)
);

create table urban.staging_rows (
  batch_id uuid not null references urban.import_batches(id) on delete cascade,
  sheet text not null,
  row_number int not null,
  raw jsonb not null,
  outcome text not null check (outcome in ('loaded','merged','pending','skipped')),
  reason text,
  primary key (batch_id, sheet, row_number)
);

create table urban.customers (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  company text,
  phone text,
  email text,
  owner_rep text,
  crm_id text unique,
  source text not null check (source in ('mock','excel','shop')),
  import_batch_id uuid references urban.import_batches(id),
  created_at timestamptz not null default now()
);
create index on urban.customers (phone);
create index on urban.customers (email);

create table urban.customer_matches (
  id uuid primary key default gen_random_uuid(),
  customer_a uuid not null references urban.customers(id) on delete cascade,
  customer_b uuid not null references urban.customers(id) on delete cascade,
  reason text not null,
  status text not null default 'pending' check (status in ('pending','same','different')),
  created_at timestamptz not null default now(),
  check (customer_a < customer_b),
  unique (customer_a, customer_b)
);

create table urban.opportunities (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('mock','excel')),
  source_key text not null,
  kind text not null check (kind in ('lead','opportunity')),
  customer_id uuid references urban.customers(id) on delete set null,
  contact_name text,
  phone text,
  email text,
  title text,
  amount numeric(12,2),
  status text not null check (status in ('new','in_progress','won','lost')),
  owner_rep text,
  opened_on date,
  crm_id text unique,
  import_batch_id uuid references urban.import_batches(id),
  unique (source, source_key)
);
create index on urban.opportunities (customer_id);

create table urban.orders (
  id uuid primary key default gen_random_uuid(),
  woo_order_id bigint not null unique,
  customer_id uuid references urban.customers(id),
  channel text not null default 'web' check (channel in ('web','phone','email','store')),
  status text not null,
  deal_status text not null default 'open' check (deal_status in ('open','won')),
  hold_reason text check (hold_reason in ('rules','refund')),
  total numeric(12,2) not null check (total >= 0),
  paid_at timestamptz,
  is_test boolean not null default false,
  created_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index on urban.orders (customer_id);
create index on urban.orders (paid_at);

create table urban.order_lines (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references urban.orders(id) on delete cascade,
  woo_line_id bigint not null,
  -- Null when a rep typed the order by hand. Then all lines count as one build.
  build_ref text,
  code text not null, -- no foreign key: an unknown code must be stored and reported
  qty int not null check (qty > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0), -- price actually charged
  unique (order_id, woo_line_id)
);

create table urban.payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references urban.orders(id) on delete cascade,
  transaction_id text not null unique,
  status text not null check (status in ('approved','declined','no_response')),
  amount numeric(12,2) not null,
  created_at timestamptz not null default now()
);
create index on urban.payments (order_id);

create table urban.order_issues (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references urban.orders(id) on delete cascade,
  build_ref text not null,
  code text not null,
  component_code text not null default '',
  message text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create unique index on urban.order_issues (order_id, build_ref, code, component_code) where resolved_at is null;

create table urban.refunds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references urban.orders(id) on delete cascade,
  woo_refund_id bigint not null unique,
  amount numeric(12,2) not null check (amount > 0),
  refunded_at timestamptz not null
);
create index on urban.refunds (order_id);

create table urban.refund_lines (
  refund_id uuid not null references urban.refunds(id) on delete cascade,
  order_line_id uuid not null references urban.order_lines(id) on delete cascade,
  qty int not null check (qty >= 0),
  amount numeric(12,2) not null check (amount >= 0),
  primary key (refund_id, order_line_id)
);

-- One row per physical computer. Whether it is frozen is read from orders.hold_reason.
create table urban.builds (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references urban.orders(id) on delete cascade,
  build_ref text not null,
  seq int not null,
  base_code text not null references urban.components(code),
  status text not null default 'in_lab' check (status in ('in_lab','shipped','return_pending')),
  created_at timestamptz not null default now(),
  unique (order_id, build_ref, seq)
);

create table urban.build_steps (
  id uuid primary key default gen_random_uuid(),
  build_id uuid not null references urban.builds(id) on delete cascade,
  step text not null check (step in ('order_parts','assemble','install','test','ship')),
  position int not null,
  started_at timestamptz,
  done_at timestamptz,
  unique (build_id, position),
  unique (build_id, step)
);

create table urban.build_parts (
  id uuid primary key default gen_random_uuid(),
  build_id uuid not null references urban.builds(id) on delete cascade,
  code text not null references urban.components(code),
  qty int not null check (qty > 0),
  status text not null default 'needed' check (status in ('needed','ordered','arrived')),
  unique (build_id, code)
);

create table urban.events (
  id bigint generated always as identity primary key,
  happened_at timestamptz not null default now(),
  source text not null,
  kind text not null,
  order_id uuid references urban.orders(id) on delete cascade,
  details jsonb not null default '{}'
);
create index on urban.events (order_id);

create table urban.outbox (
  id bigint generated always as identity primary key,
  dedupe_key text not null unique,
  kind text not null,
  payload jsonb not null,
  attempts int not null default 0,
  last_error text,
  next_try_at timestamptz not null default now(),
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index on urban.outbox (next_try_at) where sent_at is null;
