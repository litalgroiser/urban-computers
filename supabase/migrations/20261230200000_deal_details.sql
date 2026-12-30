-- A deal in the CRM shows what was ordered, where the order stands, what the lab is doing and who the customer is.
create function urban.deal_details(o urban.orders) returns jsonb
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
             format('%s × %s | %s ₪', coalesce(c.name, l.code), l.qty, to_char(l.qty * l.unit_price, 'FM999,999,990')) as line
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

-- As before, with the details above
create or replace function urban.crm_record(p_kind text, p_id uuid) returns jsonb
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
                         when v_refunded > 0 then format('החזר חלקי של %s ₪.', to_char(v_refunded, 'FM999,999,990')) end) || deal_details(o));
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
        || coalesce('מתעניין ב: ' || p.title || '. ', '') || coalesce('הערה: ' || p.note || '. ', '')
        || case when exists (select 1 from purchases x where x.customer_id = p.customer_id) then 'שימי לב: זה לקוח קיים.' else '' end));
  end if;
  return jsonb_build_object('entity', 'Opportunity', 'body', jsonb_build_object(
    'cUrbanId', p.id, 'name', coalesce(p.title, 'הזדמנות') || ' - ' || p.contact_name,
    'stage', case p.status when 'new' then 'Prospecting' when 'in_progress' then 'Proposal' when 'won' then 'Closed Won' else 'Closed Lost' end,
    'amount', coalesce(p.amount, 0), 'amountCurrency', 'ILS', 'closeDate', coalesce(p.closed_on, p.opened_on, current_date),
    'contactsIds', case when c.crm_id is null then '[]'::jsonb else jsonb_build_array(c.crm_id) end,
    'assignedUserId', (select crm_user_id from reps where name = coalesce(c.owner_rep, p.owner_rep)),
    'cUrbanNote', case when p.source = 'mock' then 'נתוני דמה' when p.note is not null then 'מהקובץ הישן: ' || p.note end,
    'cUrbanOrderStatus', 'עסקה מהקובץ, לא הזמנה מהחנות', 'cUrbanItems', p.title,
    'cUrbanCustomer', concat_ws(E'\n', p.contact_name, p.phone, p.email)));
end $$;

-- The deal is sent again when the lab moves, and when the phone or mail of the customer changes
create function urban.queue_lab_change() returns trigger
language plpgsql set search_path = urban, pg_temp as $$
begin
  if tg_table_name = 'builds' then
    perform enqueue('deal', new.order_id);
  elsif tg_table_name = 'customers' then
    perform enqueue('deal', id) from orders where customer_id = new.id;
  else
    perform enqueue('deal', (select order_id from builds where id = new.build_id));
  end if;
  return null;
end $$;
create trigger queue_deal after insert or update of status on urban.builds for each row execute function urban.queue_lab_change();
create trigger queue_deal after update of done_at on urban.build_steps for each row execute function urban.queue_lab_change();
create trigger queue_deal after update of status on urban.build_parts for each row execute function urban.queue_lab_change();
create trigger queue_deal after update on urban.customers for each row
  when ((old.full_name, old.company, old.phone, old.email) is distinct from (new.full_name, new.company, new.phone, new.email))
  execute function urban.queue_lab_change();
grant execute on function urban.deal_details(urban.orders), urban.queue_lab_change() to urban_app;
revoke execute on function urban.deal_details(urban.orders), urban.queue_lab_change() from public;

-- Deals that are already in the CRM get the details too
select urban.enqueue('deal', id) from urban.orders;
select urban.enqueue(kind, id) from urban.opportunities where kind = 'opportunity';
