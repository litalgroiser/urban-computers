-- What the lab board shows and what the lab may do. The screen itself holds no rules.
alter table urban.builds drop constraint builds_status_check,
  add constraint builds_status_check check (status in ('in_lab','shipped','return_pending','closed'));

create view urban.lab_board with (security_invoker = true) as
  with b as (
    select b.*, count(*) over (partition by b.order_id, b.build_ref) as computers from urban.builds b
  ),
  missing as (
    select p.build_id, string_agg(c.name, ', ' order by c.name) as names
    from urban.build_parts p join urban.components c on c.code = p.code where p.status <> 'arrived' group by p.build_id
  )
  select b.id as build_id, b.seq, b.computers, b.status, base.name as base_name,
         o.order_number, o.woo_order_id, o.hold_reason, o.status as order_status, coalesce(o.paid_at, o.created_at) as ordered_at,
         cu.full_name as customer,
         s.id as step_id, s.step, s.started_at,
         (st.value ->> s.step)::int as max_hours,
         b.status = 'in_lab' and o.hold_reason is null and s.started_at < now() - make_interval(hours => (st.value ->> s.step)::int) as overdue,
         case
           when b.status = 'return_pending' then 'החזרה מהלקוח'
           when o.status = 'refunded' then 'לעצור: הלקוח קיבל החזר מלא'
           when o.status = 'cancelled' then 'לעצור: ההזמנה בוטלה'
           when o.hold_reason = 'refund' then 'החלטה של אורית על החזר חלקי'
           when o.hold_reason = 'rules' then 'תיקון ההזמנה על ידי נציג'
           when s.step = 'assemble' and m.names is not null then 'רכיבים: ' || m.names
           else 'המעבדה' end as waiting_for,
         (select jsonb_agg(jsonb_build_object('id', p.id, 'name', c.name, 'qty', p.qty, 'status', p.status) order by c.kind, c.name)
          from urban.build_parts p join urban.components c on c.code = p.code where p.build_id = b.id) as parts,
         (select jsonb_agg(jsonb_build_object('step', x.step, 'done', x.done_at is not null) order by x.position)
          from urban.build_steps x where x.build_id = b.id) as steps,
         (select string_agg(distinct c.name, ', ') from urban.order_lines_net l join urban.components c on c.code = l.code
          where l.order_id = b.order_id and coalesce(l.build_ref, '1') = b.build_ref and l.net_qty > 0
            and c.kind in ('service','license','warranty')) as extras
  from b
  join urban.orders o on o.id = b.order_id
  join urban.components base on base.code = b.base_code
  cross join (select value from urban.settings where key = 'step_max_hours') st
  left join urban.customers cu on cu.id = o.customer_id
  left join missing m on m.build_id = b.id
  left join lateral (select * from urban.build_steps x where x.build_id = b.id and x.done_at is null order by x.position limit 1) s on true
  where b.status in ('in_lab','return_pending');

-- Orders stopped before they reached the lab, so that surprises are visible early
create view urban.lab_held_orders with (security_invoker = true) as
  select o.woo_order_id, o.order_number, cu.full_name as customer, coalesce(o.paid_at, o.created_at) as ordered_at,
         (select string_agg(i.message, ' · ' order by i.message) from urban.order_issues i where i.order_id = o.id and i.resolved_at is null) as issues
  from urban.orders o left join urban.customers cu on cu.id = o.customer_id
  where o.hold_reason = 'rules' and o.status not in ('pending','failed','cancelled','refunded')
    and not exists (select 1 from urban.builds b where b.order_id = o.id);

-- One part, or every part of the computer when p_part_id is null
create function urban.parts_arrived(p_build_id uuid, p_part_id uuid default null) returns void
language plpgsql set search_path = urban, pg_temp as $$
begin
  perform 1 from orders where id = (select order_id from builds where id = p_build_id) for update;
  if exists (select 1 from build_parts where build_id = p_build_id and status = 'needed') then
    raise exception 'הרכיבים עוד לא הוזמנו. קודם צריך לסיים את השלב "הזמנת רכיבים"' using detail = 'NOT_ORDERED';
  end if;
  update build_parts set status = 'arrived'
  where build_id = p_build_id and status = 'ordered' and (p_part_id is null or id = p_part_id);
  if not found then
    raise exception 'הרכיב כבר סומן. צריך לרענן את הלוח' using detail = 'ALREADY_DONE';
  end if;
  insert into events (source, kind, order_id, details)
  select 'lab_board', 'parts_arrived', order_id, jsonb_build_object('build_id', p_build_id, 'part_id', p_part_id) from builds where id = p_build_id;
end $$;

-- Takes a computer off the board after a full refund, a cancellation or a return
create function urban.close_build(p_build_id uuid) returns void
language plpgsql set search_path = urban, pg_temp as $$
declare
  o orders;
begin
  select * into o from orders where id = (select order_id from builds where id = p_build_id) for update;
  if o.status is null or o.status not in ('refunded','cancelled') then
    raise exception 'אפשר לסגור רק מחשב של הזמנה שזוכתה או בוטלה' using detail = 'ORDER_ACTIVE';
  end if;
  update builds set status = 'closed' where id = p_build_id and status in ('in_lab','return_pending');
  if not found then
    raise exception 'המחשב כבר ירד מהלוח' using detail = 'ALREADY_DONE';
  end if;
  insert into events (source, kind, order_id, details) values ('lab_board', 'build_closed', o.id, jsonb_build_object('build_id', p_build_id));
end $$;

grant select on urban.lab_board, urban.lab_held_orders to urban_app;
revoke execute on all functions in schema urban from public;
grant execute on all functions in schema urban to urban_app;
