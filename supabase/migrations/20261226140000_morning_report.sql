-- Money, upgrades and stuck work for one day in Israel time. Every number is computed here, from the price that was charged.
create function urban.morning_report(p_day date, p_test boolean default false) returns jsonb
language sql stable set search_path = urban, pg_temp as $$
  with span as (
    select p_day::timestamp at time zone 'Asia/Jerusalem' as a, (p_day + 1)::timestamp at time zone 'Asia/Jerusalem' as b
  ),
  paid as (select o.* from orders o, span where o.is_test = p_test and o.paid_at >= a and o.paid_at < b),
  back as (select r.* from refunds r join orders o on o.id = r.order_id, span where o.is_test = p_test and r.refunded_at >= a and r.refunded_at < b),
  moves as (
    select l.code, l.qty as sold_qty, l.qty * l.unit_price as sold, 0 as back_qty, 0::numeric as refunded from paid p join order_lines l on l.order_id = p.id
    union all
    select l.code, 0, 0, f.qty, f.amount from back r join refund_lines f on f.refund_id = r.id join order_lines l on l.id = f.order_line_id
  ),
  items as (
    select m.code, coalesce(c.name, m.code) as name, coalesce(c.kind = 'base', false) as is_base,
           sum(sold_qty)::int as sold_qty, sum(sold) as sold, sum(back_qty)::int as refunded_qty, sum(refunded) as refunded, sum(sold) - sum(refunded) as net
    from moves m left join components c on c.code = m.code group by m.code, c.name, c.kind
  ),
  money as (
    select (select coalesce(sum(total), 0) from paid) as money_in, (select count(*) from paid) as orders,
           (select coalesce(sum(amount), 0) from back) as refunded, (select count(*) from back) as refunds
  ),
  frozen as (
    select o.order_number, cu.full_name as customer, coalesce(o.paid_at, o.created_at) as since,
           case o.hold_reason when 'refund' then 'מחכה להחלטה של אורית על החזר חלקי'
             else 'מחכה לתיקון של נציג: ' || coalesce((select string_agg(distinct i.message, ' · ') from order_issues i where i.order_id = o.id and i.resolved_at is null), 'אין פירוט') end as reason
    from orders o left join customers cu on cu.id = o.customer_id
    where o.is_test = p_test and o.hold_reason in ('rules','refund') and o.status not in ('pending','failed','cancelled','refunded')
  ),
  stuck as (
    select b.order_number, b.customer, b.step, b.waiting_for, count(*) as computers,
           floor(extract(epoch from now() - min(b.started_at)) / 3600)::int as hours
    from lab_board b join orders o on o.woo_order_id = b.woo_order_id
    where o.is_test = p_test and b.overdue group by 1, 2, 3, 4
  )
  select jsonb_build_object('day', p_day, 'money_in', m.money_in, 'orders', m.orders, 'refunded', m.refunded, 'refunds', m.refunds, 'net', m.money_in - m.refunded,
    'items', (select coalesce(jsonb_agg(to_jsonb(i) order by i.is_base desc, i.net desc, i.code), '[]') from items i),
    -- Money that belongs to no single part, such as a refund given as a sum only. Keeps the table equal to the total.
    'unassigned', m.money_in - m.refunded - (select coalesce(sum(net), 0) from items),
    'frozen', (select coalesce(jsonb_agg(to_jsonb(f) order by f.since), '[]') from frozen f),
    'stuck', (select coalesce(jsonb_agg(to_jsonb(s) order by s.hours desc), '[]') from stuck s))
  from money m
$$;

-- What was sent, so that a day is mailed once and can be read again later
create table urban.morning_reports (
  day date primary key,
  data jsonb not null,
  claimed_at timestamptz not null default now(),
  sent_at timestamptz
);
alter table urban.morning_reports enable row level security;
create policy service_access on urban.morning_reports to urban_app using (true) with check (true);
grant select, insert, update on urban.morning_reports to urban_app;

-- Returns yesterday's report if it still has to be sent, and no row otherwise. A send that failed is claimed again.
create function urban.morning_report_claim() returns table (report jsonb)
language sql set search_path = urban, pg_temp as $$
  insert into morning_reports as r (day, data)
  select d, morning_report(d) from (select (now() at time zone 'Asia/Jerusalem')::date - 1 as d) x
  on conflict (day) do update set data = excluded.data, claimed_at = now()
    where r.sent_at is null and r.claimed_at < now() - interval '10 minutes'
  returning data
$$;

revoke execute on all functions in schema urban from public;
grant execute on all functions in schema urban to urban_app;
