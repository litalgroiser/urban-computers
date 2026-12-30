-- The customer card shows which orders of the customer wait for a person, so the rep does not have to look for them
alter function urban.crm_record(text, uuid) rename to crm_record_lists;

create function urban.crm_record(p_kind text, p_id uuid) returns jsonb
language plpgsql stable set search_path = urban, pg_temp as $$
declare
  v_record jsonb := crm_record_lists(p_kind, p_id);
begin
  if p_kind <> 'customer' or v_record is null then return v_record; end if;
  return jsonb_set(v_record, '{body,cUrbanOpen}', coalesce((
    select to_jsonb(string_agg(format('הזמנה %s | %s | %s ₪', number, state, to_char(total, 'FM999,999,990')), E'\n' order by created_at desc))
    from (select coalesce(o.order_number, o.woo_order_id::text) as number, o.total, o.created_at, deal_details(o) ->> 'cUrbanOrderStatus' as state
          from orders o where o.customer_id = p_id) x
    where state in ('ממתינה לתשלום', 'התשלום נדחה', 'נעצרה בבדיקה', 'מוקפאת: החזר חלקי')), 'null'));
end $$;
revoke execute on function urban.crm_record(text, uuid) from public;
grant execute on function urban.crm_record(text, uuid) to urban_app;

select urban.enqueue('customer', customer_id) from (select distinct customer_id from urban.orders where customer_id is not null) c;
