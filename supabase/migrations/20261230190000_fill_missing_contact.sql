-- A customer who orders again and gives a phone or a mail that was missing gets it added to the card.
-- Something that is already there is never replaced: a different number may belong to someone else.
create or replace function urban.resolve_customer(p_current uuid, p_name text, p_company text, p_phone text, p_email text) returns uuid
language plpgsql set search_path = urban, pg_temp as $$
declare
  v_phone text := normalize_phone(p_phone);
  v_email text := normalize_email(p_email);
  v_name text := nullif(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'), '');
  v_id uuid;
begin
  if v_name is null or (v_phone is null and v_email is null) then
    return p_current;
  end if;
  perform pg_advisory_xact_lock(hashtext('customer:' || k))
    from unnest(array[v_phone, v_email]) k where k is not null order by k;

  select id into v_id from customers
  where lower(full_name) = lower(v_name) and (phone = v_phone or email = v_email)
  order by (id = p_current) desc nulls last, created_at, id limit 1;
  if v_id is not null then
    update customers set phone = coalesce(phone, v_phone), email = coalesce(email, v_email)
    where id = v_id and ((phone is null and v_phone is not null) or (email is null and v_email is not null));
    if not found then
      return v_id;
    end if;
  else
    insert into customers (full_name, company, phone, email, source)
    values (v_name, nullif(trim(p_company), ''), v_phone, v_email, 'shop') returning id into v_id;
  end if;

  insert into customer_matches (customer_a, customer_b, reason)
  select least(c.id, v_id), greatest(c.id, v_id), 'same phone or email, different name'
  from customers c where c.id <> v_id and (c.phone = v_phone or c.email = v_email)
  on conflict do nothing;
  return v_id;
end $$;
