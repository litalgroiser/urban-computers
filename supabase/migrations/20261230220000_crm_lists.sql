-- The lists in the CRM show the facts a rep needs: what the customer bought and when, what a deal is about, what a lead wants.
-- The record itself is built as before, and these short fields are added to it.
alter function urban.crm_record(text, uuid) rename to crm_record_base;

create function urban.crm_record(p_kind text, p_id uuid) returns jsonb
language plpgsql stable set search_path = urban, pg_temp as $$
declare
  v_record jsonb := crm_record_base(p_kind, p_id);
  v_more jsonb;
begin
  if v_record is null or p_kind = 'return_task' then return v_record; end if;
  if p_kind = 'customer' then
    select jsonb_build_object(
      'cUrbanCount', count(*),
      'cUrbanLastDate', to_char(max(bought_at) at time zone 'Asia/Jerusalem', 'YYYY-MM-DD'),
      'cUrbanLastItems', left((array_agg(items order by bought_at desc nulls last))[1], 250)) into v_more
    from purchases where customer_id = p_id;
  elsif p_kind = 'deal' then
    select jsonb_build_object('cUrbanBuyer', c.full_name, 'cUrbanSummary', left((
      select string_agg(coalesce(p.name, l.code) || case when l.qty > 1 then chr(8207) || ' × ' || l.qty else '' end, ', ' order by l.woo_line_id)
      from order_lines l left join components p on p.code = l.code where l.order_id = o.id), 250)) into v_more
    from orders o left join customers c on c.id = o.customer_id where o.id = p_id;
  else
    select case when p.kind = 'lead'
      then jsonb_build_object('cUrbanInterest', left(p.title, 250), 'cUrbanOpened', p.opened_on,
        'cUrbanExisting', case when exists (select 1 from purchases x where x.customer_id = p.customer_id) then 'לקוח קיים' end)
      else jsonb_build_object('cUrbanBuyer', p.contact_name, 'cUrbanSummary', left(p.title, 250)) end into v_more
    from opportunities p where p.id = p_id;
  end if;
  return jsonb_set(v_record, '{body}', (v_record -> 'body') || coalesce(v_more, '{}'));
end $$;
revoke execute on function urban.crm_record(text, uuid) from public;
grant execute on function urban.crm_record(text, uuid) to urban_app;

-- Records that are already in the CRM get the new fields too
select urban.enqueue('customer', id) from urban.customers;
select urban.enqueue('deal', id) from urban.orders;
select urban.enqueue(kind, id) from urban.opportunities;
