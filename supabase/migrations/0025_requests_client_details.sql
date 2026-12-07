-- Emily without GitHub (07/12/2026).
--
-- * app_requests: changes to the app itself that someone asked Emily for (after their YES). They are listed in
--   Settings → "בקשות לשינוי" and done in the next work session with Claude (no GitHub connection needed).
-- * Client phone / contact name: Emily can change them (wa_set_client_details), the app too, and the morning sync then
--   keeps them (clients.phone_manual, set by the same trigger as address_manual).
-- * wa_messages.actions: what Emily actually did for each reply (tool + order number). Shown to her in the chat
--   history, because she only saw her own text before and sometimes wrongly said she had not done things.

create table public.app_requests (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  details text not null default '',
  requested_by text,
  status text not null default 'open' check (status in ('open', 'done', 'declined')),
  note text,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
alter table public.app_requests enable row level security;
create policy app_requests_admin_read on public.app_requests for select to authenticated using (public.is_admin());
create policy app_requests_admin_update on public.app_requests for update to authenticated using (public.is_admin()) with check (public.is_admin());
grant select, update on public.app_requests to authenticated;

alter table public.wa_messages add column if not exists actions jsonb;

alter table public.clients add column phone_manual boolean not null default false;

create or replace function public.mark_address_manual() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('bastapack.syncing', true), '') <> 'on' then
    if new.address is distinct from old.address then new.address_manual := true; end if;
    if new.phone is distinct from old.phone or new.contact_name is distinct from old.contact_name then new.phone_manual := true; end if;
  end if;
  return new;
end $$;
drop trigger clients_address_manual on public.clients;
create trigger clients_address_manual before update of address, phone, contact_name on public.clients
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
        -- a phone / contact / address changed in BastaPack is kept
        contact_name = case when phone_manual then contact_name else coalesce(nullif(c ->> 'contact_name', ''), contact_name) end,
        phone = case when phone_manual then phone else coalesce(nullif(c ->> 'phone', ''), phone) end,
        address = case when not address_manual and coalesce(c -> 'address' ->> 'street', '') <> '' then c -> 'address' else address end,
        active = coalesce((c ->> 'active')::boolean, active), synced_at = now()
      where id = v_id;
      updated := updated + 1;
    end if;
  end loop;
  perform set_config('bastapack.syncing', '', true);
  return jsonb_build_object('added', added, 'updated', updated);
end $$;

-- Emily: change a business client's address, phone and/or contact name. Only the parts given change.
create or replace function public.wa_set_client_details(p_client uuid, p_details jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.clients; a jsonb; ph text;
begin
  select * into c from public.clients where id = p_client for update;
  if not found then raise exception 'לקוח לא נמצא'; end if;
  if nullif(trim(p_details ->> 'street'), '') is not null then
    a := jsonb_strip_nulls(jsonb_build_object(
      'street', trim(p_details ->> 'street'), 'building', nullif(trim(p_details ->> 'building'), ''),
      'entrance', nullif(trim(p_details ->> 'entrance'), ''), 'floor', nullif(trim(p_details ->> 'floor'), ''),
      'apt', nullif(trim(p_details ->> 'apt'), ''), 'city', coalesce(nullif(trim(p_details ->> 'city'), ''), 'תל אביב')));
    update public.clients set address = a where id = p_client;
  end if;
  if p_details ? 'phone' then
    ph := nullif(regexp_replace(coalesce(p_details ->> 'phone', ''), '[^0-9+]', '', 'g'), '');
    if ph is not null and length(regexp_replace(ph, '\D', '', 'g')) not between 9 and 13 then raise exception 'מספר טלפון לא תקין'; end if;
    update public.clients set phone = ph where id = p_client;
  end if;
  if p_details ? 'contact_name' then
    update public.clients set contact_name = nullif(trim(p_details ->> 'contact_name'), '') where id = p_client;
  end if;
  select * into c from public.clients where id = p_client;
  return jsonb_build_object('client', c.business_name, 'address', c.address, 'phone', c.phone, 'contact_name', c.contact_name);
end $$;
revoke all on function public.wa_set_client_details(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.wa_set_client_details(uuid, jsonb) to service_role;
