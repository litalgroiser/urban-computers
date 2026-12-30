-- A name that ends in English (Windows, 16GB) turned the quantity and the price around on the screen.
-- chr(8207) is an invisible right-to-left mark that keeps them in order.
create or replace function urban.deal_details(o urban.orders) returns jsonb
language sql stable set search_path = urban, pg_temp as $$
  with b as (
    select b.status, base.name as base, coalesce(s.step, 'done') as step,
           coalesce(s.step = 'assemble' and exists (select 1 from build_parts p where p.build_id = b.id and p.status <> 'arrived'), false) as waits
    from builds b join components base on base.code = b.base_code
    left join lateral (select step from build_steps x where x.build_id = b.id and x.done_at is null order by x.position limit 1) s on true
    where b.order_id = o.id
  )
  select jsonb_build_object(
    'cUrbanOrderStatus', case
      when o.status = 'refunded' then 'הוחזר כל הכסף'
      when o.status = 'cancelled' then 'בוטלה'
      when o.status = 'failed' then 'התשלום נדחה'
      when o.hold_reason = 'refund' then 'מוקפאת: החזר חלקי'
      when o.hold_reason = 'rules' then 'נעצרה בבדיקה'
      when o.status in ('pending','on-hold') then 'ממתינה לתשלום'
      when exists (select 1 from b where status = 'in_lab') then 'שולמה, במעבדה'
      when exists (select 1 from b where status = 'shipped') then 'נשלחה ללקוח'
      else 'שולמה' end,
    'cUrbanItems', (select string_agg(line, E'\n' order by build_ref nulls first, is_base desc, line) from (
      select l.build_ref, coalesce(c.kind = 'base', false) as is_base,
             format('%s%s × %s%s | %s ₪', coalesce(c.name, l.code), chr(8207), l.qty, chr(8207), to_char(l.qty * l.unit_price, 'FM999,999,990')) as line
      from order_lines l left join components c on c.code = l.code where l.order_id = o.id) x),
    -- The same computers in the same step are one line: an order of 20 computers stays readable
    'cUrbanLab', (select string_agg(format('%s × %s: %s', base, n, what), E'\n' order by base, what) from (
      select base, count(*) as n, case
        when status = 'shipped' then 'נשלח' when status = 'return_pending' then 'מחכה להחזרה מהלקוח' when status = 'closed' then 'העבודה נעצרה'
        when waits then 'הרכבה, מחכה לרכיבים'
        else case step when 'order_parts' then 'הזמנת רכיבים' when 'assemble' then 'הרכבה' when 'install' then 'התקנה' when 'test' then 'בדיקה' when 'ship' then 'משלוח' else 'הסתיים' end
        end as what
      from b group by 1, 3) y),
    'cUrbanCustomer', (select concat_ws(E'\n', c.full_name, c.company, c.phone, c.email) from customers c where c.id = o.customer_id));
$$;

select urban.enqueue('deal', id) from urban.orders;
