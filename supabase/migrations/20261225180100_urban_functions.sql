-- Israeli phone in any common form -> +972XXXXXXXXX. Null when it is not a valid number.
create function urban.normalize_phone(p text) returns text
language sql immutable set search_path = urban, pg_temp as $$
  with d as (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as x),
  n as (select regexp_replace(regexp_replace(x, '^(00)?972', ''), '^0', '') as x from d)
  select case when x ~ '^([23489]\d{7}|[57]\d{8})$' then '+972' || x end from n
$$;

create function urban.normalize_email(p text) returns text
language sql immutable set search_path = urban, pg_temp as $$
  select case when lower(trim(p)) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then lower(trim(p)) end
$$;

-- Returns every rule the order breaks, not only the first one.
create function urban.validate_order(p_order_id uuid)
returns table (build_ref text, code text, component_code text, message text)
language sql stable set search_path = urban, pg_temp as $$
  with ord as (
    select id, created_at from orders where id = p_order_id
  ),
  lines as (
    select coalesce(l.build_ref, '1') as ref, l.code, l.qty, l.unit_price,
           c.name, c.kind, c.ram_gb, c.max_per_build, c.percent_of_hardware,
           (select p.price from component_prices p
             where p.component_code = l.code and p.valid_from <= ord.created_at
             order by p.valid_from desc limit 1) as list_price
    from ord join order_lines l on l.order_id = ord.id
    left join components c on c.code = l.code
  ),
  refs as (
    select distinct ref from lines
    union select '1' from ord where not exists (select 1 from lines)
  ),
  bases as (
    select r.ref, count(distinct l.code) as base_count, min(l.code) as base_code,
           coalesce(sum(l.qty), 0)::int as computers
    from refs r left join lines l on l.ref = r.ref and l.kind = 'base'
    group by r.ref
  ),
  parts as (
    select l.ref, l.code, min(l.name) as name, sum(l.qty)::int as qty,
           min(l.max_per_build) as max_per_build, min(l.ram_gb) as ram_gb,
           b.base_code, b.base_count, b.computers
    from lines l join bases b on b.ref = l.ref
    where l.kind <> 'base'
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

-- Validates, holds or releases an order. Safe to run again on the same order.
create function urban.process_order(p_order_id uuid) returns jsonb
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
      from (select build_ref, code, sum(qty)::int as qty from order_lines
            where order_id = o.id group by build_ref, code) l
      join components c on c.code = l.code and c.kind = 'base'
      cross join lateral generate_series(1, l.qty) as g(seq)
      on conflict (order_id, build_ref, seq) do nothing
      returning id, build_ref, base_code
    ),
    computers as (
      select build_ref, count(*) as n from b group by build_ref
    ),
    parts as (
      select coalesce(l.build_ref, '1') as ref, l.code, c.kind, sum(l.qty) as qty
      from order_lines l join components c on c.code = l.code
      where l.order_id = o.id group by 1, 2, 3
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
    insert into outbox (dedupe_key, kind, payload)
    values ('order-won:' || o.id, 'deal_won', jsonb_build_object('order_id', o.id))
    on conflict (dedupe_key) do nothing;
  end if;

  insert into events (source, kind, order_id, details)
  values ('process_order', v_result, o.id,
          jsonb_build_object('new_issues', v_new, 'builds_created', v_created));

  return jsonb_build_object('result', v_result, 'issues', v_issues,
                            'new_issues', v_new, 'builds_created', v_created);
end $$;

-- Finishes a lab step, or refuses with a Hebrew message. DETAIL holds a stable code.
create function urban.advance_step(p_step_id uuid) returns void
language plpgsql set search_path = urban, pg_temp as $$
declare
  s build_steps;
  v_order orders;
  v_missing text;
begin
  -- Lock the order first, in the same sequence as apply_refund
  select o.* into v_order from orders o
  join builds b on b.order_id = o.id join build_steps st on st.build_id = b.id
  where st.id = p_step_id for update of o;
  if not found then
    raise exception 'השלב לא נמצא' using detail = 'STEP_NOT_FOUND';
  end if;
  select * into s from build_steps where id = p_step_id for update;

  if v_order.hold_reason is not null then
    raise exception 'ההזמנה מוקפאת, אי אפשר לקדם אותה' using detail = 'ORDER_FROZEN';
  end if;
  if s.done_at is not null then
    raise exception 'השלב כבר הסתיים' using detail = 'ALREADY_DONE';
  end if;
  if exists (select 1 from build_steps where build_id = s.build_id
             and position < s.position and done_at is null) then
    raise exception 'יש שלב קודם שעוד לא הסתיים' using detail = 'STEP_SKIPPED';
  end if;
  if s.step = 'assemble' then
    select string_agg(c.name, ', ' order by c.name) into v_missing
    from build_parts p join components c on c.code = p.code
    where p.build_id = s.build_id and p.status <> 'arrived';
    if v_missing is not null then
      raise exception 'חסרים רכיבים: %', v_missing using detail = 'PARTS_MISSING';
    end if;
  end if;

  update build_steps set done_at = now() where id = s.id;
  update build_steps set started_at = now()
  where id = (select id from build_steps where build_id = s.build_id and done_at is null
              order by position limit 1);
  if s.step = 'order_parts' then
    update build_parts set status = 'ordered' where build_id = s.build_id and status = 'needed';
  elsif s.step = 'ship' then
    update builds set status = 'shipped' where id = s.build_id;
  end if;

  insert into events (source, kind, order_id, details)
  values ('advance_step', 'step_done', v_order.id, jsonb_build_object('build_id', s.build_id, 'step', s.step));
end $$;

-- Records a refund and updates deal and lab together. The same refund twice changes nothing.
create function urban.apply_refund(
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

  insert into outbox (dedupe_key, kind, payload)
  values ('refund:' || p_woo_refund_id, case when v_full then 'deal_reopened' else 'deal_amount_changed' end,
          jsonb_build_object('order_id', o.id, 'refund_id', v_refund));
  insert into events (source, kind, order_id, details)
  values ('apply_refund', case when v_full then 'full_refund' else 'partial_refund' end, o.id,
          jsonb_build_object('woo_refund_id', p_woo_refund_id, 'amount', p_amount));

  return jsonb_build_object('result', case when v_full then 'full' else 'partial' end, 'frozen', v_freeze);
end $$;

-- Service role for n8n and the lab board. Login and password are set outside Git.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'urban_app') then
    create role urban_app nologin;
  end if;
end $$;
grant usage on schema urban to urban_app;
grant select, insert, update on all tables in schema urban to urban_app;
revoke insert, update on urban.components, urban.component_rules, urban.component_prices, urban.settings from urban_app;
revoke all on urban.schema_migrations from urban_app;
revoke execute on all functions in schema urban from public;
grant execute on all functions in schema urban to urban_app;

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'urban' loop
    execute format('alter table urban.%I enable row level security', t);
    if t <> 'schema_migrations' then
      execute format('create policy service_access on urban.%I to urban_app using (true) with check (true)', t);
    end if;
  end loop;
end $$;
