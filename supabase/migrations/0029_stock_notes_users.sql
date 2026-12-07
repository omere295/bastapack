-- 0029 (07/12/2026)
-- 1. "אין במלאי": staff mark an item out of stock while packing. It is removed from the order (same money rules as a
--    removed item: a private customer gets its line price back, a business client is not charged), but stays visible
--    as out of stock and can be brought back.
-- 2. Notes on manual orders (the new-order form has a הערות field).
-- 3. Users and permissions: staff_users holds each login's tag (super_admin / admin / employee / driver), display name
--    and permissions. Users are created and changed only by the `users` Edge Function (service role), which also sets
--    the login's role (admin / employee) for the database. Each user reads his own row; users with the "users"
--    permission read all rows.

-- ---------- 1. out of stock ----------
alter table public.order_items add column if not exists out_of_stock boolean not null default false;

create or replace function public.set_out_of_stock(p_item uuid, p_out boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare it public.order_items; o public.orders;
begin
  select * into it from public.order_items where id = p_item;
  if not found then raise exception 'הפריט לא נמצא'; end if;
  o := public.editable_order(it.order_id);
  if p_out then
    if it.removed_at is not null then return; end if;
    update public.order_items set removed_at = now(), out_of_stock = true, confirmed = false, final_amount = null where id = p_item;
    if o.status = 'packed' and not exists (select 1 from public.order_items where order_id = o.id and removed_at is null) then
      update public.orders set status = 'new', packed_at = null where id = o.id;
    end if;
    perform public.log_action('out_of_stock', o.id, jsonb_build_object('item', it.name));
  else
    if it.removed_at is null or not it.out_of_stock then return; end if;
    update public.order_items set removed_at = null, out_of_stock = false where id = p_item;
    -- the item is back and needs its weight, so the order is not packed any more
    if o.status = 'packed' then update public.orders set status = 'new', packed_at = null where id = o.id; end if;
    perform public.log_action('back_in_stock', o.id, jsonb_build_object('item', it.name));
  end if;
end $$;
revoke all on function public.set_out_of_stock(uuid, boolean) from public, anon;
grant execute on function public.set_out_of_stock(uuid, boolean) to authenticated;

-- ---------- 2. notes on manual orders ----------
create or replace function public.create_manual_order(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_kind text := p ->> 'kind';
  v_id uuid; v_num text; i jsonb; pr public.products; pos int := 0; amt numeric;
begin
  perform public.require_admin();
  if v_kind not in ('private', 'business') then raise exception 'סוג הזמנה לא תקין'; end if;
  if jsonb_array_length(coalesce(p -> 'items', '[]'::jsonb)) = 0 then raise exception 'הוסיפו לפחות מוצר אחד'; end if;
  v_num := case when v_kind = 'business' then 'B-' || nextval('public.business_order_seq')
                else 'M-' || nextval('public.manual_order_seq') end;
  insert into public.orders (kind, number, delivery_date, time_window, pickup, customer_name, phone, address, client_id, delivery_fee, source, notes)
  values (v_kind, v_num, (p ->> 'delivery_date')::date, p ->> 'time_window', coalesce((p ->> 'pickup')::boolean, false),
          p ->> 'customer_name', p ->> 'phone', coalesce(p -> 'address', '{}'::jsonb),
          (p ->> 'client_id')::uuid, coalesce((p ->> 'delivery_fee')::numeric, 0), 'manual', nullif(trim(p ->> 'notes'), ''))
  returning id into v_id;
  for i in select * from jsonb_array_elements(p -> 'items') loop
    select * into pr from public.products where id = (i ->> 'product_id')::uuid;
    if not found then raise exception 'מוצר לא נמצא'; end if;
    amt := (i ->> 'amount')::numeric;
    if amt is null or amt <= 0 or (pr.unit = 'unit' and amt <> trunc(amt)) then raise exception 'כמות לא תקינה עבור %', pr.name; end if;
    pos := pos + 1;
    insert into public.order_items (order_id, product_id, name, unit, ordered_count, ordered_kg, line_price, position)
    values (v_id, pr.id, pr.name, pr.unit,
            case when pr.unit = 'unit' then amt end, case when pr.unit = 'kg' then amt end,
            case when v_kind = 'private' and pr.site_price is not null then round(amt * pr.site_price, 2) end, pos);
    if v_kind = 'business' and (i ->> 'price') is not null then
      insert into public.client_prices (client_id, product_id, price, updated_by)
      values ((p ->> 'client_id')::uuid, pr.id, (i ->> 'price')::numeric, 'admin')
      on conflict (client_id, product_id) do update set price = excluded.price, updated_at = now(), updated_by = 'admin';
    end if;
  end loop;
  perform public.log_action('created', v_id);
  return v_id;
end $$;

-- ---------- 3. users and permissions ----------
create table if not exists public.staff_users (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique,
  display_name text not null default '',
  tag text not null check (tag in ('super_admin', 'admin', 'employee', 'driver')),
  perms text[] not null default '{}',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.staff_users enable row level security;

/** Does the signed-in user have this permission? (super admins have all) */
create or replace function public.app_perm(p text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff_users s where s.id = auth.uid() and s.active
                 and (s.tag = 'super_admin' or p = any (s.perms)))
$$;
revoke all on function public.app_perm(text) from public, anon;
grant execute on function public.app_perm(text) to authenticated;

drop policy if exists staff_users_read on public.staff_users;
create policy staff_users_read on public.staff_users for select to authenticated
  using (id = auth.uid() or public.app_perm('users'));

-- the two first logins: the owner's admin login is the super admin, the shared staff login an employee
insert into public.staff_users (id, username, display_name, tag, perms)
select u.id, 'admin', 'עומר', 'super_admin', array['private','business','prep','deliver','prices','edit','fire','settings','users']
from auth.users u where u.email = 'admin@bastadagim.co.il'
on conflict (id) do nothing;
insert into public.staff_users (id, username, display_name, tag, perms)
select u.id, 'basta', 'צוות החנות', 'employee', array['private','business','prep','deliver']
from auth.users u where u.email = 'staff@bastadagim.co.il'
on conflict (id) do nothing;
update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"tag":"super_admin"}' where email = 'admin@bastadagim.co.il';
update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"tag":"employee"}' where email = 'staff@bastadagim.co.il';
