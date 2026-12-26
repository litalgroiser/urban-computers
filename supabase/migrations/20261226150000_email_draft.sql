-- Prices and checks a draft with the same validate_order as a real order. The order it writes is always rolled back.
create function urban.check_draft(p jsonb) returns jsonb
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
    -- Warranty is a percentage of the base and physical parts of the same computer
    update order_lines w set unit_price = round((
        select sum(l.qty * l.unit_price) from order_lines l join components k on k.code = l.code
        where l.order_id = v_order and l.build_ref = w.build_ref and k.kind in ('base','hardware')) * c.percent_of_hardware / 100 / w.qty, 2)
    from components c where w.order_id = v_order and c.code = w.code and c.percent_of_hardware is not null;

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

revoke execute on all functions in schema urban from public;
grant execute on all functions in schema urban to urban_app;
