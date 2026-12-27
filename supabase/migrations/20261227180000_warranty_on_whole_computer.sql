-- The sales workbook shows that the warranty is 10% of the whole computer, installation and license included.
alter table urban.components rename column percent_of_hardware to percent_of_computer;

-- Same functions as before. Only the warranty base changed.
create or replace function urban.validate_order(p_order_id uuid)
returns table (build_ref text, code text, component_code text, message text)
language sql stable set search_path = urban, pg_temp as $$
  with ord as (
    select id, created_at from orders where id = p_order_id
  ),
  lines as (
    select coalesce(l.build_ref, '1') as ref, l.code, l.qty, l.net_qty, l.unit_price,
           c.name, c.kind, c.ram_gb, c.max_per_build, c.percent_of_computer,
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
  where kind is not null and percent_of_computer is null
    and unit_price is distinct from list_price

  union all
  -- Warranty is a percentage of everything else in the same build
  select w.ref, 'PRICE_MISMATCH', w.code,
         format('%s: המחיר בהזמנה %s ₪, והמחיר הנכון %s ₪', w.name, w.charged, h.expected)
  from (select ref, code, min(name) as name, min(percent_of_computer) as pct,
               sum(qty) as qty, sum(qty * unit_price) as charged
        from lines where percent_of_computer is not null group by ref, code) w
  cross join lateral (
    select round(coalesce(sum(l.qty * l.unit_price), 0) * w.pct / 100, 2) as expected
    from lines l where l.ref = w.ref and l.kind is not null and l.percent_of_computer is null) h
  where abs(w.charged - h.expected) > 0.01 * w.qty
$$;

create or replace function urban.check_draft(p jsonb) returns jsonb
language plpgsql set search_path = urban, pg_temp as $$
declare
  v_order uuid;
  v_out jsonb;
begin
  if jsonb_array_length(coalesce(p->'computers', '[]')) = 0 then
    return jsonb_build_object('lines', '[]'::jsonb, 'total', 0, 'issues', jsonb_build_array('לא זוהה במייל מחשב להזמנה'));
  end if;
  begin
    insert into orders (woo_order_id, status, total, is_test, created_at)
    values (-(1 + floor(random() * 1e15))::bigint, 'pending', 0, true, now()) returning id into v_order;

    insert into order_lines (order_id, woo_line_id, build_ref, code, qty, unit_price)
    select v_order, row_number() over (order by ref, is_part, code), ref::text, code, qty,
           coalesce((select c.price from component_prices c where c.component_code = x.code and c.valid_from <= now() order by c.valid_from desc limit 1), 0)
    from (
      select ref, false as is_part, c->>'base' as code, (c->>'quantity')::int as qty from jsonb_array_elements(p->'computers') with ordinality a(c, ref)
      union all
      select ref, true, t->>'code', sum((c->>'quantity')::int * (t->>'quantity')::int)::int
      from jsonb_array_elements(p->'computers') with ordinality a(c, ref), jsonb_array_elements(coalesce(c->'parts', '[]')) t group by ref, t->>'code'
    ) x;
    -- Warranty is a percentage of everything else in the same computer
    update order_lines w set unit_price = round((
        select sum(l.qty * l.unit_price) from order_lines l join components k on k.code = l.code
        where l.order_id = v_order and l.build_ref = w.build_ref and k.percent_of_computer is null) * c.percent_of_computer / 100 / w.qty, 2)
    from components c where w.order_id = v_order and c.code = w.code and c.percent_of_computer is not null;

    select jsonb_build_object(
      'lines', (select jsonb_agg(jsonb_build_object('build_ref', l.build_ref, 'code', l.code, 'name', coalesce(c.name, l.code), 'qty', l.qty, 'unit_price', l.unit_price, 'total', l.qty * l.unit_price) order by l.woo_line_id)
                from order_lines l left join components c on c.code = l.code where l.order_id = v_order),
      'total', (select sum(qty * unit_price) from order_lines where order_id = v_order),
      'issues', (select coalesce(jsonb_agg(distinct message), '[]') from validate_order(v_order)))
    into v_out;
    raise exception 'draft only' using errcode = 'UR001';
  exception when sqlstate 'UR001' then null;
  end;
  return v_out;
end $$;
