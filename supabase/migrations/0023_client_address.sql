-- Business client addresses can be changed in BastaPack and stay changed (02/12/2026).
--
-- Before: the morning client sync (twice a day) copied morning's address over the app's, and nothing in the app or
-- Emily could change a business address (Emily filed "update קן הקוקיה's address" as an app-change request).
-- Now: clients.address_manual is set whenever the address is changed anywhere except by the sync (trigger), and the
-- sync leaves such addresses alone. wa_set_client_address() lets Emily change one.

alter table public.clients add column address_manual boolean not null default false;

create or replace function public.mark_address_manual() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.address is distinct from old.address and coalesce(current_setting('bastapack.syncing', true), '') <> 'on' then
    new.address_manual := true;
  end if;
  return new;
end $$;
create trigger clients_address_manual before update of address on public.clients
  for each row execute function public.mark_address_manual();

create or replace function public.sync_morning_clients(p_clients jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c jsonb; v_id uuid; added int := 0; updated int := 0;
begin
  perform set_config('bastapack.syncing', 'on', true);
  for c in select * from jsonb_array_elements(p_clients) loop
    select id into v_id from public.clients where morning_id = c ->> 'morning_id';
    if v_id is null and coalesce(c ->> 'company_number', '') <> '' then
      select id into v_id from public.clients where morning_id is null and company_number = c ->> 'company_number' limit 1;
    end if;
    if v_id is null then
      select id into v_id from public.clients where morning_id is null
        and (business_name = c ->> 'name' or legal_name = c ->> 'name') limit 1;
    end if;
    if v_id is null then
      insert into public.clients (morning_id, business_name, legal_name, company_number, contact_name, phone, address, active, synced_at)
      values (c ->> 'morning_id', c ->> 'name', c ->> 'name', nullif(c ->> 'company_number', ''), nullif(c ->> 'contact_name', ''),
              nullif(c ->> 'phone', ''), coalesce(c -> 'address', '{}'::jsonb), coalesce((c ->> 'active')::boolean, true), now());
      added := added + 1;
    else
      update public.clients set morning_id = c ->> 'morning_id', legal_name = c ->> 'name',
        company_number = coalesce(nullif(c ->> 'company_number', ''), company_number),
        contact_name = coalesce(nullif(c ->> 'contact_name', ''), contact_name),
        phone = coalesce(nullif(c ->> 'phone', ''), phone),
        -- an address changed in BastaPack (address_manual) is kept
        address = case when not address_manual and coalesce(c -> 'address' ->> 'street', '') <> '' then c -> 'address' else address end,
        active = coalesce((c ->> 'active')::boolean, active), synced_at = now()
      where id = v_id;
      updated := updated + 1;
    end if;
  end loop;
  perform set_config('bastapack.syncing', '', true);
  return jsonb_build_object('added', added, 'updated', updated);
end $$;

create or replace function public.wa_set_client_address(p_client uuid, p_address jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a jsonb; c public.clients;
begin
  a := jsonb_strip_nulls(jsonb_build_object(
    'street', nullif(trim(p_address ->> 'street'), ''), 'building', nullif(trim(p_address ->> 'building'), ''),
    'entrance', nullif(trim(p_address ->> 'entrance'), ''), 'floor', nullif(trim(p_address ->> 'floor'), ''),
    'apt', nullif(trim(p_address ->> 'apt'), ''), 'city', coalesce(nullif(trim(p_address ->> 'city'), ''), 'תל אביב')));
  if a ->> 'street' is null then raise exception 'חסר רחוב'; end if;
  update public.clients set address = a where id = p_client returning * into c;
  if not found then raise exception 'לקוח לא נמצא'; end if;
  return jsonb_build_object('client', c.business_name, 'address', c.address);
end $$;
revoke all on function public.wa_set_client_address(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.wa_set_client_address(uuid, jsonb) to service_role;
