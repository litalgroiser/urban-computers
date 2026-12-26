-- Refunded parts leave the computer, and every change of a customer or a deal is queued for the CRM.

create view urban.order_lines_net with (security_invoker = true) as
  select l.*, l.qty - coalesce((select sum(r.qty) from urban.refund_lines r where r.order_line_id = l.id), 0)::int as net_qty
  from urban.order_lines l;

insert into urban.settings (key, value, note) values
  ('returning_customer_rep', '"דנה"', 'Returning customers go to this rep'),
  ('recent_purchase_days', '30', 'Assumption: how long a rep sees the "bought recently" warning');
update urban.settings set note = 'Question 4: a partial refund freezes the lab until finance decides' where key = 'partial_refund_policy';

create table urban.reps (name text primary key, crm_user_id text not null);
alter table urban.orders add column crm_id text unique;
alter table urban.customers add column recent_until timestamptz;

-- One queue row per record. A new change bumps the version, so a change made while sending is sent again.
delete from urban.outbox;
alter table urban.outbox add column version int not null default 1;

create or replace function urban.validate_order(p_order_id uuid)
returns table (build_ref text, code text, component_code text, message text)
language sql stable set search_path = urban, pg_temp as $$
  with ord as (
    select id, created_at from orders where id = p_order_id
  ),
  lines as (
    select coalesce(l.build_ref, '1') as ref, l.code, l.qty, l.net_qty, l.unit_price,
           c.name, c.kind, c.ram_gb, c.max_per_build, c.percent_of_hardware,
           (select p.price from component_prices p
             where p.component_code = l.code and p.valid_from <= ord.created_at
             order by p.valid_from desc limit 1) as list_price
    from ord join order_lines_net l on l.order_id = ord.id
    left join components c on c.code = l.code
  ),
  refs as (
    select distinct ref from lines where net_qty > 0
    union select '1' from ord where not exists (select 1 from lines)
  ),
  bases as (
    select r.ref, count(distinct l.code) as base_count, min(l.code) as base_code,
           coalesce(sum(l.net_qty), 0)::int as computers
    from refs r left join lines l on l.ref = r.ref and l.kind = 'base' and l.net_qty > 0
    group by r.ref
  ),
  parts as (
    select l.ref, l.code, min(l.name) as name, sum(l.net_qty)::int as qty,
           min(l.max_per_build) as max_per_build, min(l.ram_gb) as ram_gb,
           b.base_code, b.base_count, b.computers
    from lines l join bases b on b.ref = l.ref
    where l.kind <> 'base' and l.net_qty > 0
    group by l.ref, l.code, b.base_code, b.base_count, b.computers
  )
  -- Exactly one base model per build
  select ref, 'BASE_COUNT', '', format('צריך בדיוק דגם בסיס אחד למחשב, ונמצאו %s', base_count)
  from bases where base_count <> 1

  union all
  select distinct ref, 'UNKNOWN_COMPONENT', code, format('הקוד %s לא קיים בקטלוג', code)
  from lines where kind is null

  union all
  select ref, 'QTY_MISMATCH', code,
         format('%s: הכמות %s לא מתאימה ל־%s מחשבים', name, qty, computers)
  from parts
  where base_count = 1 and (qty % nullif(computers, 0) <> 0 or qty > max_per_build * computers)

  union all
  select p.ref, 'RAM_LIMIT', '',
         format('הזיכרון יגיע ל־%sGB, והמקסימום בדגם הזה הוא %sGB',
                b.ram_gb + sum(p.ram_gb * ceil(p.qty::numeric / nullif(p.computers, 0))), b.max_ram_gb)
  from parts p join components b on b.code = p.base_code
  where p.base_count = 1
  group by p.ref, b.ram_gb, b.max_ram_gb
  having b.ram_gb + sum(p.ram_gb * ceil(p.qty::numeric / nullif(p.computers, 0))) > b.max_ram_gb

  union all
  select p.ref, r.issue_code, p.code, format('%s אפשרי רק עם %s', p.name, t.name)
  from parts p
  join component_rules r on r.component_code = p.code and r.rule = 'only_base'
  join components t on t.code = r.target_code
  where p.base_count = 1 and p.base_code <> r.target_code

  union all
  select p.ref, r.issue_code, p.code, format('%s כבר כלול ב%s', p.name, t.name)
  from parts p
  join component_rules r on r.component_code = p.code and r.rule = 'included_in_base'
                        and r.target_code = p.base_code
  join components t on t.code = r.target_code
  where p.base_count = 1

  union all
  -- A requirement is met by a line in the same build or by something the base includes
  select p.ref, r.issue_code, p.code, format('%s דורש %s', p.name, t.name)
  from parts p
  join component_rules r on r.component_code = p.code and r.rule = 'requires'
  join components t on t.code = r.target_code
  where not exists (select 1 from parts x where x.ref = p.ref and x.code = r.target_code)
    and not exists (select 1 from component_rules i
                    where i.component_code = r.target_code and i.rule = 'included_in_base'
                      and i.target_code = p.base_code)

  union all
  select distinct ref, 'PRICE_MISMATCH', code,
         format('%s: המחיר בהזמנה %s ₪, ובמחירון של אותו יום %s ₪', name, unit_price, list_price)
  from lines
  where kind is not null and percent_of_hardware is null
    and unit_price is distinct from list_price

  union all
  -- Warranty is a percentage of the base and physical parts in the same build
  select w.ref, 'PRICE_MISMATCH', w.code,
         format('%s: המחיר בהזמנה %s ₪, והמחיר הנכון %s ₪', w.name, w.charged, h.expected)
  from (select ref, code, min(name) as name, min(percent_of_hardware) as pct,
               sum(qty) as qty, sum(qty * unit_price) as charged
        from lines where percent_of_hardware is not null group by ref, code) w
  cross join lateral (
    select round(coalesce(sum(l.qty * l.unit_price), 0) * w.pct / 100, 2) as expected
    from lines l where l.ref = w.ref and l.kind in ('base','hardware')) h
  where abs(w.charged - h.expected) > 0.01 * w.qty
$$;

create or replace function urban.process_order(p_order_id uuid) returns jsonb
language plpgsql set search_path = urban, pg_temp as $$
declare
  o orders;
  v_issues jsonb;
  v_new int;
  v_result text;
  v_created int := 0;
begin
  select * into o from orders where id = p_order_id for update;
  if not found then
    raise exception 'order % not found', p_order_id using errcode = 'no_data_found';
  end if;

  update order_issues i set resolved_at = now()
  where i.order_id = o.id and i.resolved_at is null
    and not exists (select 1 from validate_order(o.id) v
                    where v.build_ref = i.build_ref and v.code = i.code
                      and v.component_code = i.component_code);

  insert into order_issues (order_id, build_ref, code, component_code, message)
  select distinct on (v.build_ref, v.code, v.component_code)
         o.id, v.build_ref, v.code, v.component_code, v.message
  from validate_order(o.id) v
  on conflict (order_id, build_ref, code, component_code) where resolved_at is null do nothing;
  get diagnostics v_new = row_count;

  select coalesce(jsonb_agg(jsonb_build_object('build_ref', build_ref, 'code', code,
           'component', component_code, 'message', message) order by build_ref, code, component_code), '[]')
  into v_issues from order_issues where order_id = o.id and resolved_at is null;

  if o.hold_reason = 'refund' or o.status = 'refunded' then
    v_result := 'refund_hold';
  elsif jsonb_array_length(v_issues) > 0 then
    v_result := 'held';
    update orders set hold_reason = 'rules', updated_at = now() where id = o.id;
  elsif o.paid_at is null or o.status in ('pending','on-hold','failed','cancelled') then
    v_result := 'waiting_payment';
    update orders set hold_reason = null, updated_at = now() where id = o.id;
  else
    v_result := 'released';
    update orders set hold_reason = null, updated_at = now() where id = o.id;

    with b as (
      insert into builds (order_id, build_ref, seq, base_code)
      select o.id, coalesce(l.build_ref, '1'), g.seq, l.code
      from (select build_ref, code, sum(net_qty)::int as qty from order_lines_net
            where order_id = o.id and net_qty > 0 group by build_ref, code) l
      join components c on c.code = l.code and c.kind = 'base'
      cross join lateral generate_series(1, l.qty) as g(seq)
      on conflict (order_id, build_ref, seq) do nothing
      returning id, build_ref, base_code
    ),
    computers as (
      select build_ref, count(*) as n from b group by build_ref
    ),
    parts as (
      select coalesce(l.build_ref, '1') as ref, l.code, c.kind, sum(l.net_qty) as qty
      from order_lines_net l join components c on c.code = l.code
      where l.order_id = o.id and l.net_qty > 0 group by 1, 2, 3
    ),
    ins_parts as (
      insert into build_parts (build_id, code, qty)
      select b.id, p.code, (p.qty / n.n)::int
      from b join computers n on n.build_ref = b.build_ref
      join parts p on p.ref = b.build_ref and p.kind in ('base','hardware')
    ),
    ins_steps as (
      insert into build_steps (build_id, step, position, started_at)
      select b.id, s.step, s.position, case when s.position = 1 then now() end
      from b cross join (values ('order_parts',1),('assemble',2),('install',3),('test',4),('ship',5)) s(step, position)
      where s.step <> 'install'
         or exists (select 1 from parts p where p.ref = b.build_ref and p.code = 'INSTALL')
    )
    select count(*) into v_created from b;
  end if;

  -- A paid order closes the deal, even while its content is being corrected
  if o.paid_at is not null and v_result in ('held','released') and o.deal_status <> 'won' then
    update orders set deal_status = 'won' where id = o.id;
  end if;

  insert into events (source, kind, order_id, details)
  values ('process_order', v_result, o.id,
          jsonb_build_object('new_issues', v_new, 'builds_created', v_created));

  return jsonb_build_object('result', v_result, 'issues', v_issues,
                            'new_issues', v_new, 'builds_created', v_created);
end $$;

create or replace function urban.apply_refund(
  p_woo_refund_id bigint, p_woo_order_id bigint, p_amount numeric,
  p_refunded_at timestamptz, p_lines jsonb default '[]'
) returns jsonb
language plpgsql set search_path = urban, pg_temp as $$
declare
  o orders;
  v_refund uuid;
  v_total numeric;
  v_full boolean;
  v_freeze boolean;
begin
  select * into o from orders where woo_order_id = p_woo_order_id for update;
  if not found then
    raise exception 'order % not found', p_woo_order_id using errcode = 'no_data_found';
  end if;

  insert into refunds (order_id, woo_refund_id, amount, refunded_at)
  values (o.id, p_woo_refund_id, p_amount, p_refunded_at)
  on conflict (woo_refund_id) do nothing returning id into v_refund;
  if v_refund is null then
    return jsonb_build_object('result', 'duplicate');
  end if;

  select sum(amount) into v_total from refunds where order_id = o.id;
  if v_total > o.total then
    raise exception 'refunds (%) exceed order total (%)', v_total, o.total;
  end if;

  insert into refund_lines (refund_id, order_line_id, qty, amount)
  select v_refund, l.id, x.qty, x.amount
  from jsonb_to_recordset(p_lines) as x(woo_line_id bigint, qty int, amount numeric)
  join order_lines l on l.order_id = o.id and l.woo_line_id = x.woo_line_id;
  if (select count(*) from refund_lines where refund_id = v_refund) <> jsonb_array_length(p_lines) then
    raise exception 'refund % has a line that is not in the order', p_woo_refund_id;
  end if;

  v_full := v_total = o.total;
  v_freeze := v_full or (select value #>> '{}' from settings where key = 'partial_refund_policy') = 'freeze';

  update orders set
    status = case when v_full then 'refunded' else status end,
    deal_status = case when v_full then 'open' else deal_status end,
    hold_reason = case when v_freeze then 'refund' else hold_reason end,
    updated_at = now()
  where id = o.id;

  -- A computer that already left does not go back to the lab. It waits for a return.
  if v_full then
    update builds set status = 'return_pending' where order_id = o.id and status = 'shipped';
  end if;

  insert into events (source, kind, order_id, details)
  values ('apply_refund', case when v_full then 'full_refund' else 'partial_refund' end, o.id,
          jsonb_build_object('woo_refund_id', p_woo_refund_id, 'amount', p_amount));

  return jsonb_build_object('result', case when v_full then 'full' else 'partial' end, 'frozen', v_freeze);
end $$;

create or replace function urban.ingest_order(p jsonb) returns jsonb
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
  v_refunds int := jsonb_array_length(coalesce(p->'refunds', '[]'));
  -- Set by the order action "continue in the lab": how many refunds finance has answered
  v_resumed int := coalesce((select (m->>'value')::int from jsonb_array_elements(p->'meta_data') m where m->>'key' = 'urban_resume_lab' limit 1), 0);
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

  -- Finance answered every partial refund, so the lab may go on with what is left in the order
  if o.hold_reason = 'refund' and v_status not in ('cancelled','refunded') and v_refunds > 0
     and v_refunds = (select count(*) from refunds where order_id = o.id)
     and v_resumed >= v_refunds then
    update orders set hold_reason = null where id = o.id;
    if exists (select 1 from builds b join build_steps s on s.build_id = b.id where b.order_id = o.id and s.done_at is not null) then
      insert into events (source, kind, order_id) values ('ingest_order', 'resumed_after_lab_started', o.id);
    else
      delete from builds where order_id = o.id;
    end if;
  end if;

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
    'set_woo_status', v_set, 'notify', v_notify,
    'new_refunds', exists (select 1 from jsonb_array_elements(coalesce(p->'refunds', '[]')) r
                           where not exists (select 1 from refunds x where x.woo_refund_id = (r->>'id')::bigint)));
end $$;

-- Translates a WooCommerce refund and tells what the message to lab and finance should say
create function urban.ingest_refund(p_woo_order_id bigint, r jsonb) returns jsonb
language plpgsql set search_path = urban, pg_temp as $$
declare
  v_lines jsonb;
  v_result jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('woo_line_id', line, 'qty', qty, 'amount', amount)), '[]') into v_lines
  from (select (select (m->>'value')::bigint from jsonb_array_elements(x->'meta_data') m where m->>'key' = '_refunded_item_id') as line,
               sum(abs((x->>'quantity')::int)) as qty, sum(abs((x->>'total')::numeric)) as amount
        from jsonb_array_elements(coalesce(r->'line_items', '[]')) x group by 1) l;
  v_result := apply_refund((r->>'id')::bigint, p_woo_order_id, abs((r->>'amount')::numeric), (r->>'date_created_gmt' || 'Z')::timestamptz, v_lines);
  return v_result || (
    select jsonb_build_object('order_number', o.order_number, 'woo_order_id', o.woo_order_id, 'amount', abs((r->>'amount')::numeric),
      'reason', coalesce(r->>'reason', ''),
      'items', (select coalesce(string_agg(coalesce(c.name, l.code) || ' × ' || f.qty, ', '), '') from refunds x join refund_lines f on f.refund_id = x.id and f.qty > 0
                join order_lines l on l.id = f.order_line_id left join components c on c.code = l.code where x.woo_refund_id = (r->>'id')::bigint),
      'in_lab', (select count(*) from builds b where b.order_id = o.id and b.status = 'in_lab'),
      'to_return', (select count(*) from builds b where b.order_id = o.id and b.status = 'return_pending'),
      'lab_started', exists (select 1 from builds b join build_steps s on s.build_id = b.id where b.order_id = o.id and s.done_at is not null))
    from orders o where o.woo_order_id = p_woo_order_id);
end $$;

-- What a customer bought: paid orders that were not fully refunded, and won deals from the old file
create view urban.purchases with (security_invoker = true) as
  select o.customer_id, o.id as order_id, o.paid_at as bought_at,
         o.total - coalesce((select sum(amount) from urban.refunds r where r.order_id = o.id), 0) as amount,
         'הזמנה ' || coalesce(o.order_number, o.woo_order_id::text) as title,
         (select string_agg(coalesce(c.name, l.code) || case when l.net_qty > 1 then ' × ' || l.net_qty else '' end, ', ' order by l.woo_line_id)
          from urban.order_lines_net l left join urban.components c on c.code = l.code where l.order_id = o.id and l.net_qty > 0) as items
  from urban.orders o where o.deal_status = 'won' and o.paid_at is not null and o.status not in ('cancelled','refunded')
  union all
  select customer_id, null, opened_on::timestamp at time zone 'Asia/Jerusalem', amount, 'מהקובץ הישן', title
  from urban.opportunities where kind = 'opportunity' and status = 'won' and customer_id is not null;

create function urban.enqueue(p_kind text, p_id uuid) returns void
language sql set search_path = urban, pg_temp as $$
  insert into outbox (dedupe_key, kind, payload) select p_kind || ':' || p_id, p_kind, jsonb_build_object('id', p_id) where p_id is not null
  on conflict (dedupe_key) do update set version = outbox.version + 1, sent_at = null, attempts = 0, last_error = null, next_try_at = now()
$$;

create function urban.touch_customer(p_id uuid) returns void
language plpgsql set search_path = urban, pg_temp as $$
begin
  if exists (select 1 from purchases where customer_id = p_id) then
    update customers set owner_rep = (select value #>> '{}' from settings where key = 'returning_customer_rep')
    where id = p_id and owner_rep is distinct from (select value #>> '{}' from settings where key = 'returning_customer_rep');
  end if;
  perform enqueue('customer', p_id);
end $$;

create function urban.queue_change() returns trigger
language plpgsql set search_path = urban, pg_temp as $$
begin
  case tg_table_name
    when 'customers' then perform enqueue('customer', new.id);
    when 'customer_matches' then perform enqueue('customer', new.customer_a), enqueue('customer', new.customer_b);
    when 'orders' then
      perform enqueue('deal', new.id);
      perform touch_customer(new.customer_id) where new.customer_id is not null;
      if tg_op = 'UPDATE' and old.customer_id is distinct from new.customer_id then perform enqueue('customer', old.customer_id); end if;
    when 'refunds' then
      perform enqueue('deal', new.order_id);
      perform enqueue('customer', (select customer_id from orders where id = new.order_id));
    when 'opportunities' then
      perform enqueue(new.kind, new.id);
      perform touch_customer(new.customer_id) where new.customer_id is not null;
    when 'builds' then perform enqueue('return_task', new.order_id);
  end case;
  return null;
end $$;

create trigger queue_insert after insert on urban.customers for each row execute function urban.queue_change();
create trigger queue_update after update on urban.customers for each row
  when ((old.full_name, old.company, old.phone, old.email, old.owner_rep) is distinct from (new.full_name, new.company, new.phone, new.email, new.owner_rep))
  execute function urban.queue_change();
create trigger queue_insert after insert or update of status on urban.customer_matches for each row execute function urban.queue_change();
create trigger queue_insert after insert on urban.orders for each row execute function urban.queue_change();
create trigger queue_update after update on urban.orders for each row
  when ((old.status, old.deal_status, old.hold_reason, old.total, old.paid_at, old.customer_id, old.order_number)
        is distinct from (new.status, new.deal_status, new.hold_reason, new.total, new.paid_at, new.customer_id, new.order_number))
  execute function urban.queue_change();
create trigger queue_insert after insert on urban.refunds for each row execute function urban.queue_change();
create trigger queue_insert after insert on urban.opportunities for each row execute function urban.queue_change();
create trigger queue_update after update on urban.opportunities for each row
  when ((old.status, old.amount, old.title, old.customer_id, old.owner_rep, old.contact_name, old.phone, old.email, old.opened_on)
        is distinct from (new.status, new.amount, new.title, new.customer_id, new.owner_rep, new.contact_name, new.phone, new.email, new.opened_on))
  execute function urban.queue_change();
create trigger queue_update after update on urban.builds for each row
  when (new.status = 'return_pending' and old.status <> 'return_pending') execute function urban.queue_change();

-- The CRM record as it should look right now. Null when the row no longer exists.
create function urban.crm_record(p_kind text, p_id uuid) returns jsonb
language plpgsql stable set search_path = urban, pg_temp as $$
declare
  c customers;
  o orders;
  p opportunities;
  v_count int;
  v_total numeric;
  v_last record;
  v_days int := (select (value #>> '{}')::int from settings where key = 'recent_purchase_days');
  v_refunded numeric;
begin
  if p_kind = 'customer' then
    select * into c from customers where id = p_id;
    if not found then return null; end if;
    select count(*), sum(amount) into v_count, v_total from purchases where customer_id = c.id;
    select * into v_last from purchases where customer_id = c.id order by bought_at desc nulls last limit 1;
    return jsonb_build_object('entity', 'Contact', 'body', jsonb_build_object(
      'cUrbanId', c.id,
      'firstName', case when c.full_name like '% %' then split_part(c.full_name, ' ', 1) else '' end,
      'lastName', case when c.full_name like '% %' then substr(c.full_name, strpos(c.full_name, ' ') + 1) else c.full_name end,
      'emailAddress', c.email, 'phoneNumber', c.phone, 'description', c.company,
      'assignedUserId', (select crm_user_id from reps where name = c.owner_rep),
      'cUrbanStatus', case when v_count > 0 then 'לקוח קיים' else 'עוד לא קנה' end,
      'cUrbanTotal', coalesce(v_total, 0),
      'cUrbanWarning', case when v_last.bought_at > now() - make_interval(days => v_days)
        then format('קנה לאחרונה: %s, %s ₪. לבדוק לפני שמציעים מחשב נוסף.', to_char(v_last.bought_at at time zone 'Asia/Jerusalem', 'DD/MM/YYYY'), to_char(v_last.amount, 'FM999,999,990')) end,
      'cUrbanCheck', (select 'ייתכן שזה אותו לקוח: ' || string_agg(x.full_name, ', ') from customer_matches m
                      join customers x on x.id = case when m.customer_a = c.id then m.customer_b else m.customer_a end
                      where m.status = 'pending' and c.id in (m.customer_a, m.customer_b)),
      'cUrbanPurchases', (select string_agg(concat_ws(' | ', to_char(bought_at at time zone 'Asia/Jerusalem', 'DD/MM/YYYY'), title, to_char(amount, 'FM999,999,990') || ' ₪', items), E'\n' order by bought_at desc nulls last)
                          from (select * from purchases where customer_id = c.id order by bought_at desc nulls last limit 10) t)));
  end if;

  if p_kind in ('deal','return_task') then
    select * into o from orders where id = p_id;
    if not found then return null; end if;
    select * into c from customers where id = o.customer_id;
    select coalesce(sum(amount), 0) into v_refunded from refunds where order_id = o.id;
    if p_kind = 'return_task' then
      select count(*) into v_count from builds where order_id = o.id and status = 'return_pending';
      if v_count = 0 then return null; end if;
      return jsonb_build_object('entity', 'Task', 'body', jsonb_build_object(
        'cUrbanId', o.id, 'name', format('תיאום החזרה של %s מחשבים, הזמנה %s', v_count, o.order_number), 'priority', 'High',
        'description', 'ההזמנה זוכתה במלואה אחרי שהמחשב נשלח. צריך לתאם איסוף מהלקוח.',
        'assignedUserId', (select crm_user_id from reps where name = c.owner_rep))
        || case when c.crm_id is null then '{}' else jsonb_build_object('parentType', 'Contact', 'parentId', c.crm_id) end);
    end if;
    return jsonb_build_object('entity', 'Opportunity', 'body', jsonb_build_object(
      'cUrbanId', o.id, 'name', 'הזמנה ' || coalesce(o.order_number, o.woo_order_id::text),
      'stage', case when o.status = 'cancelled' then 'Closed Lost' when o.deal_status = 'won' then 'Closed Won'
                    when v_refunded > 0 then 'Negotiation' else 'Proposal' end,
      'amount', o.total - v_refunded, 'amountCurrency', 'ILS',
      'closeDate', to_char(coalesce(o.paid_at, o.created_at) at time zone 'Asia/Jerusalem', 'YYYY-MM-DD'),
      'contactsIds', case when c.crm_id is null then '[]'::jsonb else jsonb_build_array(c.crm_id) end,
      'assignedUserId', case when exists (select 1 from purchases x where x.customer_id = o.customer_id and x.order_id is distinct from o.id)
                             then (select crm_user_id from reps where name = c.owner_rep) end,
      'cUrbanNote', case when o.status = 'refunded' then format('הלקוח קיבל החזר מלא של %s ₪. העסקה נפתחה מחדש.', to_char(v_refunded, 'FM999,999,990'))
                         when o.hold_reason = 'refund' then format('החזר חלקי של %s ₪. המעבדה מחכה להחלטה של אורית.', to_char(v_refunded, 'FM999,999,990'))
                         when o.hold_reason = 'rules' then 'ההזמנה נעצרה בבדיקה. צריך לתקן אותה בחנות.'
                         when o.status = 'failed' then 'התשלום נדחה.'
                         when v_refunded > 0 then format('החזר חלקי של %s ₪.', to_char(v_refunded, 'FM999,999,990')) end));
  end if;

  select * into p from opportunities where id = p_id;
  if not found then return null; end if;
  select * into c from customers where id = p.customer_id;
  if p.kind = 'lead' then
    return jsonb_build_object('entity', 'Lead', 'body', jsonb_build_object(
      'cUrbanId', p.id,
      'firstName', case when p.contact_name like '% %' then split_part(p.contact_name, ' ', 1) else '' end,
      'lastName', case when p.contact_name like '% %' then substr(p.contact_name, strpos(p.contact_name, ' ') + 1) else p.contact_name end,
      'emailAddress', p.email, 'phoneNumber', p.phone,
      'status', case p.status when 'new' then 'New' when 'in_progress' then 'In Process' when 'won' then 'Converted' else 'Dead' end,
      'assignedUserId', (select crm_user_id from reps where name = coalesce(c.owner_rep, p.owner_rep)),
      'description', case when p.source = 'mock' then 'נתוני דמה. ' else '' end
        || case when exists (select 1 from purchases x where x.customer_id = p.customer_id) then 'שימי לב: זה לקוח קיים.' else '' end));
  end if;
  return jsonb_build_object('entity', 'Opportunity', 'body', jsonb_build_object(
    'cUrbanId', p.id, 'name', coalesce(p.title, 'הזדמנות') || ' - ' || p.contact_name,
    'stage', case p.status when 'new' then 'Prospecting' when 'in_progress' then 'Proposal' when 'won' then 'Closed Won' else 'Closed Lost' end,
    'amount', coalesce(p.amount, 0), 'amountCurrency', 'ILS', 'closeDate', coalesce(p.opened_on, current_date),
    'contactsIds', case when c.crm_id is null then '[]'::jsonb else jsonb_build_array(c.crm_id) end,
    'assignedUserId', (select crm_user_id from reps where name = coalesce(c.owner_rep, p.owner_rep)),
    'cUrbanNote', case when p.source = 'mock' then 'נתוני דמה' end));
end $$;

-- Takes a few changes to send. A deal waits until its customer exists in the CRM.
create function urban.outbox_next(p_limit int) returns table (outbox_id bigint, version int, entity text, urban_id text, body jsonb)
language plpgsql set search_path = urban, pg_temp as $$
declare
  r outbox;
  v jsonb;
begin
  perform enqueue('customer', c.id) from customers c where c.recent_until < now();
  update customers set recent_until = null where recent_until < now();

  for r in
    select x.* from outbox x
    left join orders o on x.kind in ('deal','return_task') and o.id = (x.payload->>'id')::uuid
    left join opportunities p on x.kind in ('lead','opportunity') and p.id = (x.payload->>'id')::uuid
    left join customers c on c.id = coalesce(o.customer_id, p.customer_id)
    where x.sent_at is null and x.next_try_at <= now() and (c.id is null or c.crm_id is not null)
    order by (x.kind <> 'customer'), x.id limit p_limit for update of x skip locked
  loop
    v := crm_record(r.kind, (r.payload->>'id')::uuid);
    if v is null then
      update outbox set sent_at = now() where id = r.id;
      continue;
    end if;
    -- If the sender dies, the row is taken again after this lease
    update outbox set attempts = attempts + 1, next_try_at = now() + interval '3 minutes' where id = r.id;
    if r.kind = 'customer' then
      update customers c set recent_until = (select max(bought_at) + make_interval(days => (select (value #>> '{}')::int from settings where key = 'recent_purchase_days'))
        from purchases where customer_id = c.id having max(bought_at) + make_interval(days => (select (value #>> '{}')::int from settings where key = 'recent_purchase_days')) > now())
      where c.id = (r.payload->>'id')::uuid;
    end if;
    outbox_id := r.id; version := r.version; entity := v->>'entity'; urban_id := v#>>'{body,cUrbanId}'; body := v->'body';
    return next;
  end loop;
end $$;

-- Stores the answer of the CRM. Returns true when a person should be told, once, after five failures.
create function urban.outbox_result(p_id bigint, p_version int, p_crm_id text, p_error text) returns boolean
language plpgsql set search_path = urban, pg_temp as $$
declare
  r outbox;
  v_id uuid;
begin
  select * into r from outbox where id = p_id for update;
  if not found then return false; end if;
  v_id := (r.payload->>'id')::uuid;
  if p_crm_id is null then
    update outbox set last_error = left(coalesce(p_error, 'unknown'), 500),
      next_try_at = now() + make_interval(mins => power(2, least(r.attempts, 6))::int) where id = p_id;
    return r.attempts = 5;
  end if;
  if r.kind = 'customer' then update customers set crm_id = p_crm_id where id = v_id;
  elsif r.kind = 'deal' then update orders set crm_id = p_crm_id where id = v_id;
  elsif r.kind in ('lead','opportunity') then update opportunities set crm_id = p_crm_id where id = v_id;
  end if;
  update outbox set last_error = null, attempts = 0,
    sent_at = case when r.version = p_version then now() end, next_try_at = now() where id = p_id;
  return false;
end $$;

alter table urban.reps enable row level security;
create policy service_access on urban.reps to urban_app using (true) with check (true);
grant select on urban.reps, urban.order_lines_net, urban.purchases to urban_app;
revoke execute on all functions in schema urban from public;
grant execute on all functions in schema urban to urban_app;

-- Queue everything that is already in the database
select urban.touch_customer(id) from urban.customers;
select urban.enqueue(kind, id) from urban.opportunities;
select urban.enqueue('deal', id) from urban.orders;
