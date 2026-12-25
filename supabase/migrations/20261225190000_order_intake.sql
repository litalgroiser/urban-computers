-- Order intake from WooCommerce: one call stores customer, order, lines and payments, then checks the rules.
alter table urban.orders
  add column order_number text,
  add column woo_modified_at timestamptz,
  add column status_before_hold text;
alter table urban.orders drop constraint orders_hold_reason_check,
  add constraint orders_hold_reason_check check (hold_reason in ('rules','refund','cancelled'));

-- A message is claimed inside the transaction, so two webhooks for one order send one message.
alter table urban.order_issues add column notify_claimed_at timestamptz, add column notified_at timestamptz;

create table urban.sync_state (key text primary key, value timestamptz not null);
alter table urban.sync_state enable row level security;
create policy service_access on urban.sync_state to urban_app using (true) with check (true);
grant select, insert, update on urban.sync_state to urban_app;
grant delete on urban.order_lines, urban.builds to urban_app;

-- Same rule as the Excel import: same name with the same phone or email is one customer.
-- Same contact with another name is never merged by itself. A person checks it.
create function urban.resolve_customer(p_current uuid, p_name text, p_company text, p_phone text, p_email text) returns uuid
language plpgsql set search_path = urban, pg_temp as $$
declare
  v_phone text := normalize_phone(p_phone);
  v_email text := normalize_email(p_email);
  v_name text := nullif(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), '');
  v_id uuid;
begin
  if v_name is null or (v_phone is null and v_email is null) then
    return p_current;
  end if;
  perform pg_advisory_xact_lock(hashtext('customer:' || k))
    from unnest(array[v_phone, v_email]) k where k is not null order by k;

  select id into v_id from customers
  where lower(full_name) = lower(v_name) and (phone = v_phone or email = v_email)
  order by (id = p_current) desc nulls last, created_at, id limit 1;
  if v_id is not null then
    return v_id;
  end if;

  insert into customers (full_name, company, phone, email, source)
  values (v_name, nullif(trim(p_company), ''), v_phone, v_email, 'shop') returning id into v_id;
  insert into customer_matches (customer_a, customer_b, reason)
  select least(c.id, v_id), greatest(c.id, v_id), 'same phone or email, different name'
  from customers c where c.id <> v_id and (c.phone = v_phone or c.email = v_email)
  on conflict do nothing;
  return v_id;
end $$;

create function urban.ingest_order(p jsonb) returns jsonb
language plpgsql set search_path = urban, pg_temp as $$
declare
  o orders;
  v_woo bigint := (p->>'id')::bigint;
  v_status text := p->>'status';
  v_modified timestamptz := (p->>'date_modified_gmt' || 'Z')::timestamptz;
  v_before text;
  v_after text;
  v_result jsonb;
  v_set text;
  v_notify boolean := false;
  -- A pending order may still be typed by a rep, so it is checked but nobody is alerted yet
  v_active boolean := v_status not in ('pending','failed','cancelled','refunded');
begin
  if v_status in ('checkout-draft','auto-draft','trash') or jsonb_array_length(p->'line_items') = 0 then
    return jsonb_build_object('result', 'ignored', 'woo_order_id', v_woo);
  end if;

  insert into orders (woo_order_id, status, total, created_at)
  values (v_woo, v_status, (p->>'total')::numeric, (p->>'date_created_gmt' || 'Z')::timestamptz)
  on conflict (woo_order_id) do nothing;
  select * into o from orders where woo_order_id = v_woo for update;
  if o.woo_modified_at > v_modified then
    return jsonb_build_object('result', 'stale', 'woo_order_id', v_woo);
  end if;

  update orders set
    order_number = p->>'number',
    customer_id = resolve_customer(o.customer_id, concat_ws(' ', p#>>'{billing,first_name}', p#>>'{billing,last_name}'),
                                   p#>>'{billing,company}', p#>>'{billing,phone}', p#>>'{billing,email}'),
    channel = case when p->>'created_via' in ('checkout','store-api') then 'web' else 'phone' end,
    status = v_status,
    status_before_hold = case when v_status = 'rule-hold' then status_before_hold else v_status end,
    total = (p->>'total')::numeric,
    paid_at = (p->>'date_paid_gmt' || 'Z')::timestamptz,
    is_test = coalesce(p#>>'{billing,email}' like 'urban-test-%@example.com', false),
    woo_modified_at = v_modified, updated_at = now()
  where id = o.id;

  select string_agg(concat_ws(':', woo_line_id, build_ref, code, qty), ',' order by woo_line_id)
  into v_before from order_lines where order_id = o.id;
  delete from order_lines l where l.order_id = o.id
    and not exists (select 1 from jsonb_array_elements(p->'line_items') x where (x->>'id')::bigint = l.woo_line_id and (x->>'quantity')::int > 0);
  insert into order_lines (order_id, woo_line_id, build_ref, code, qty, unit_price)
  select o.id, (x->>'id')::bigint,
         (select m->>'value' from jsonb_array_elements(x->'meta_data') m where m->>'key' = 'build_ref' limit 1),
         coalesce(nullif(x->>'sku', ''), x->>'name', '?'), (x->>'quantity')::int,
         round((x->>'total')::numeric / (x->>'quantity')::int, 2)
  from jsonb_array_elements(p->'line_items') x where (x->>'quantity')::int > 0
  on conflict (order_id, woo_line_id) do update set build_ref = excluded.build_ref, code = excluded.code,
    qty = excluded.qty, unit_price = excluded.unit_price;
  select string_agg(concat_ws(':', woo_line_id, build_ref, code, qty), ',' order by woo_line_id)
  into v_after from order_lines where order_id = o.id;

  -- Content changed after release: rebuild only while no lab step is done. Otherwise leave a trace.
  if v_before is distinct from v_after and exists (select 1 from builds where order_id = o.id) then
    if exists (select 1 from builds b join build_steps s on s.build_id = b.id where b.order_id = o.id and s.done_at is not null) then
      insert into events (source, kind, order_id) values ('ingest_order', 'changed_after_lab_started', o.id);
    else
      delete from builds where order_id = o.id;
    end if;
  end if;

  insert into payments (order_id, transaction_id, status, amount, created_at)
  select o.id, a->>'transaction_id', a->>'status', (a->>'amount')::numeric, (a->>'at')::timestamptz
  from jsonb_array_elements(p->'meta_data') m
  cross join lateral jsonb_array_elements(case when jsonb_typeof(m->'value') = 'array' then m->'value' else '[]' end) a
  where m->>'key' = 'urban_payment_attempts'
  on conflict (transaction_id) do update set status = excluded.status;

  v_result := process_order(o.id);

  -- A cancelled or refunded order never moves in the lab
  update orders set hold_reason = case v_status when 'cancelled' then 'cancelled' else 'refund' end
  where id = o.id and v_status in ('cancelled','refunded') and hold_reason is distinct from 'refund';

  if v_result->>'result' = 'held' and v_active then
    if v_status not in ('rule-hold','completed') then
      v_set := 'rule-hold';
    end if;
    if exists (select 1 from order_issues where order_id = o.id and resolved_at is null and notified_at is null
               and (notify_claimed_at is null or notify_claimed_at < now() - interval '10 minutes')) then
      update order_issues set notify_claimed_at = now()
      where order_id = o.id and resolved_at is null and notified_at is null;
      v_notify := true;
    end if;
  elsif v_status = 'rule-hold' and v_result->>'result' in ('released','waiting_payment') then
    select coalesce(status_before_hold, case when paid_at is null then 'pending' else 'processing' end)
    into v_set from orders where id = o.id;
  end if;

  return v_result || jsonb_build_object('woo_order_id', v_woo, 'order_id', o.id, 'order_number', p->>'number',
    'customer', concat_ws(' ', p#>>'{billing,first_name}', p#>>'{billing,last_name}'),
    'set_woo_status', v_set, 'notify', v_notify);
end $$;

create function urban.mark_notified(p_order_id uuid) returns void
language sql set search_path = urban, pg_temp as $$
  update order_issues set notified_at = now()
  where order_id = p_order_id and notify_claimed_at is not null and notified_at is null
$$;

-- Where the 15 minute check starts, and orders whose follow-up did not finish
create function urban.reconcile_start() returns table (since text, retry_ids bigint[])
language sql stable set search_path = urban, pg_temp as $$
  select to_char(coalesce((select value from sync_state where key = 'orders') - interval '5 minutes',
                          now() - interval '7 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'),
         array(select o.woo_order_id from orders o
               where o.updated_at < now() - interval '10 minutes'
                 and ((o.hold_reason is null and o.status = 'rule-hold')
                   or (o.hold_reason = 'rules' and o.status in ('processing','on-hold'))
                   or (o.hold_reason = 'rules' and o.status in ('rule-hold','completed')
                       and exists (select 1 from order_issues i where i.order_id = o.id
                                   and i.resolved_at is null and i.notified_at is null)))
               order by o.updated_at limit 50)
$$;

create function urban.reconcile_done(p_until text) returns void
language sql set search_path = urban, pg_temp as $$
  insert into sync_state values ('orders', (p_until || 'Z')::timestamptz)
  on conflict (key) do update set value = greatest(sync_state.value, excluded.value)
$$;

revoke execute on all functions in schema urban from public;
grant execute on all functions in schema urban to urban_app;
