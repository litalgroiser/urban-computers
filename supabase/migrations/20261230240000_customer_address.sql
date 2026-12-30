-- The rep needs the address of the customer. The shop sends it with every order, and it was not kept.
alter table urban.orders add column address text;

-- Where to deliver: the shipping address, or the billing address when no other one was given
create function urban.order_address(p jsonb) returns text
language sql immutable set search_path = urban, pg_temp as $$
  select nullif(concat_ws(', ', nullif(trim(a->>'address_1'), ''), nullif(trim(a->>'address_2'), ''), nullif(trim(a->>'city'), ''), nullif(trim(a->>'postcode'), '')), '')
  from (select case when trim(coalesce(p#>>'{shipping,address_1}', '')) <> '' then p->'shipping' else p->'billing' end as a) x;
$$;

alter function urban.ingest_order(jsonb) rename to ingest_order_base;

create function urban.ingest_order(p jsonb) returns jsonb
language plpgsql set search_path = urban, pg_temp as $$
declare
  v_result jsonb := ingest_order_base(p);
  v_address text := order_address(p);
  o orders;
begin
  if v_result->>'result' in ('ignored', 'stale') or v_address is null then return v_result; end if;
  update orders set address = v_address where woo_order_id = (p->>'id')::bigint and address is distinct from v_address returning * into o;
  if o.id is not null then
    perform enqueue('customer', o.customer_id);
    perform enqueue('deal', o.id);
  end if;
  return v_result;
end $$;

alter function urban.crm_record(text, uuid) rename to crm_record_open;

create function urban.crm_record(p_kind text, p_id uuid) returns jsonb
language plpgsql stable set search_path = urban, pg_temp as $$
declare
  v_record jsonb := crm_record_open(p_kind, p_id);
  v_address text;
begin
  if v_record is null then return null; end if;
  if p_kind = 'customer' then
    -- The address of the last order. Without one nothing is sent, so an address that a rep wrote stays
    select address into v_address from orders where customer_id = p_id and address is not null order by created_at desc limit 1;
    if v_address is not null then v_record := jsonb_set(v_record, '{body,cUrbanAddress}', to_jsonb(v_address)); end if;
  elsif p_kind = 'deal' then
    select address into v_address from orders where id = p_id;
    if v_address is not null then
      v_record := jsonb_set(v_record, '{body,cUrbanCustomer}', to_jsonb(concat_ws(E'\n', v_record#>>'{body,cUrbanCustomer}', v_address)));
    end if;
  end if;
  return v_record;
end $$;

revoke execute on function urban.order_address(jsonb), urban.ingest_order(jsonb), urban.crm_record(text, uuid) from public;
grant execute on function urban.order_address(jsonb), urban.ingest_order(jsonb), urban.crm_record(text, uuid) to urban_app;
