-- The sales team's workbook has a closing date and notes that the mock data did not have.
alter table urban.opportunities add column closed_on date, add column note text;

-- An old deal was bought on the day it was closed, not on the day it was opened
create or replace view urban.purchases with (security_invoker = true) as
  select o.customer_id, o.id as order_id, o.paid_at as bought_at,
         o.total - coalesce((select sum(amount) from urban.refunds r where r.order_id = o.id), 0) as amount,
         'הזמנה ' || coalesce(o.order_number, o.woo_order_id::text) as title,
         (select string_agg(coalesce(c.name, l.code) || case when l.net_qty > 1 then ' × ' || l.net_qty else '' end, ', ' order by l.woo_line_id)
          from urban.order_lines_net l left join urban.components c on c.code = l.code where l.order_id = o.id and l.net_qty > 0) as items
  from urban.orders o where o.deal_status = 'won' and o.paid_at is not null and o.status not in ('cancelled','refunded')
  union all
  select customer_id, null, coalesce(closed_on, opened_on)::timestamp at time zone 'Asia/Jerusalem', amount, 'מהקובץ הישן', title
  from urban.opportunities where kind = 'opportunity' and status = 'won' and customer_id is not null;

drop trigger queue_update on urban.opportunities;
create trigger queue_update after update on urban.opportunities for each row
  when ((old.status, old.amount, old.title, old.customer_id, old.owner_rep, old.contact_name, old.phone, old.email, old.opened_on, old.closed_on, old.note)
        is distinct from (new.status, new.amount, new.title, new.customer_id, new.owner_rep, new.contact_name, new.phone, new.email, new.opened_on, new.closed_on, new.note))
  execute function urban.queue_change();

-- Same function as before. Only imported leads and deals changed: closing date, interest and notes.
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
        || coalesce('מתעניין ב: ' || p.title || '. ', '') || coalesce('הערה: ' || p.note || '. ', '')
        || case when exists (select 1 from purchases x where x.customer_id = p.customer_id) then 'שימי לב: זה לקוח קיים.' else '' end));
  end if;
  return jsonb_build_object('entity', 'Opportunity', 'body', jsonb_build_object(
    'cUrbanId', p.id, 'name', coalesce(p.title, 'הזדמנות') || ' - ' || p.contact_name,
    'stage', case p.status when 'new' then 'Prospecting' when 'in_progress' then 'Proposal' when 'won' then 'Closed Won' else 'Closed Lost' end,
    'amount', coalesce(p.amount, 0), 'amountCurrency', 'ILS', 'closeDate', coalesce(p.closed_on, p.opened_on, current_date),
    'contactsIds', case when c.crm_id is null then '[]'::jsonb else jsonb_build_array(c.crm_id) end,
    'assignedUserId', (select crm_user_id from reps where name = coalesce(c.owner_rep, p.owner_rep)),
    'cUrbanNote', case when p.source = 'mock' then 'נתוני דמה' when p.note is not null then 'מהקובץ הישן: ' || p.note end));
end $$;
