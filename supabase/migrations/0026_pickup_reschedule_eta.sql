-- Driver "picked up", admin delivery changes, live arrival times and the 3-hour WhatsApp message (07/12/2026).
--
-- * orders.picked_up_at / picked_up_by: the driver loaded the order into the car (נאסף · בדרך). mark_picked_up() for
--   staff, only today's packed delivery orders; it can be undone until the order is delivered.
-- * reschedule_order(): the admin changes a delivery, even one already FIRE'd: the client collected it himself
--   (pickup), postponed (another day), or a one-time address for this order only (orders.address_override; the
--   client's saved address does not change). A delivered order must be "undelivered" first. Cancelling is the
--   existing delete.
-- * orders.eta_at: estimated arrival, worked out by the route function ("eta" action) every 10 minutes while the
--   driver is out (from the last delivery, or the shop when the orders were loaded), with Google live traffic and
--   3.5 minutes per stop. Private customers get one WhatsApp message (approved template) when their order is
--   3 hours or less away: orders.eta_notified_at. Off until settings eta_notify = true (after Meta verification).

alter table public.orders
  add column if not exists picked_up_at timestamptz,
  add column if not exists picked_up_by text,
  add column if not exists address_override jsonb,
  add column if not exists eta_at timestamptz,
  add column if not exists eta_notified_at timestamptz;

create or replace function public.mark_picked_up(p_orders uuid[], p_undo boolean default false) returns int
language plpgsql security definer set search_path = '' as $$
declare o public.orders; n int := 0; today date := (now() at time zone 'Asia/Jerusalem')::date;
begin
  if not public.is_staff() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  for o in select * from public.orders where id = any(p_orders) and deleted_at is null for update loop
    if exists (select 1 from public.deliveries where order_id = o.id) then continue; end if;
    if p_undo then
      if o.picked_up_at is null then continue; end if;
      update public.orders set picked_up_at = null, picked_up_by = null, eta_at = null where id = o.id;
      perform public.log_action('unpicked', o.id);
    else
      if o.picked_up_at is not null or o.pickup or o.status = 'new' then continue; end if;
      if o.delivery_date <> today then raise exception 'אפשר לסמן "נאסף" רק בהזמנות של היום'; end if;
      update public.orders set picked_up_at = now(), picked_up_by = public.current_actor() where id = o.id;
      perform public.log_action('picked_up', o.id);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.mark_picked_up(uuid[], boolean) from public, anon;
grant execute on function public.mark_picked_up(uuid[], boolean) to authenticated;

-- p_patch: {delivery_date?, pickup?, address_override? (object with street…, or null to go back to the usual address)}
create or replace function public.reschedule_order(p_order uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders; v_date date; v_pickup boolean; v_addr jsonb; moved boolean;
begin
  perform public.require_admin();
  select * into o from public.orders where id = p_order for update;
  if not found or o.deleted_at is not null then raise exception 'ההזמנה לא נמצאה'; end if;
  if exists (select 1 from public.deliveries where order_id = p_order) then
    raise exception 'ההזמנה כבר סומנה כנמסרה. קודם מבטלים את המסירה, ואז משנים.';
  end if;
  v_date := coalesce(nullif(p_patch ->> 'delivery_date', '')::date, o.delivery_date);
  v_pickup := coalesce((p_patch ->> 'pickup')::boolean, o.pickup);
  v_addr := o.address_override;
  if p_patch ? 'address_override' then
    if jsonb_typeof(p_patch -> 'address_override') = 'object' and nullif(trim(p_patch -> 'address_override' ->> 'street'), '') is not null then
      v_addr := jsonb_strip_nulls(jsonb_build_object(
        'street', trim(p_patch -> 'address_override' ->> 'street'), 'building', nullif(trim(p_patch -> 'address_override' ->> 'building'), ''),
        'entrance', nullif(trim(p_patch -> 'address_override' ->> 'entrance'), ''), 'floor', nullif(trim(p_patch -> 'address_override' ->> 'floor'), ''),
        'apt', nullif(trim(p_patch -> 'address_override' ->> 'apt'), ''),
        'city', coalesce(nullif(trim(p_patch -> 'address_override' ->> 'city'), ''), 'תל אביב')));
    else
      v_addr := null;
    end if;
  end if;
  if extract(isodow from v_date) = 6 then raise exception 'בשבת החנות סגורה'; end if;
  if not v_pickup and extract(isodow from v_date) not between 1 and 5 then raise exception 'ביום ראשון יש איסוף עצמי בלבד'; end if;
  if v_date < (now() at time zone 'Asia/Jerusalem')::date then raise exception 'אי אפשר להעביר הזמנה לתאריך שעבר'; end if;
  moved := v_date <> o.delivery_date or v_pickup <> o.pickup;
  update public.orders set delivery_date = v_date, pickup = v_pickup, address_override = v_addr,
    picked_up_at = case when moved then null else picked_up_at end, picked_up_by = case when moved then null else picked_up_by end,
    eta_at = case when moved or v_addr is distinct from o.address_override then null else eta_at end,
    eta_notified_at = case when moved then null else eta_notified_at end
  where id = p_order;
  perform public.log_action('rescheduled', p_order, jsonb_strip_nulls(jsonb_build_object(
    'date', case when v_date <> o.delivery_date then jsonb_build_array(o.delivery_date, v_date) end,
    'pickup', case when v_pickup <> o.pickup then v_pickup end,
    'address', case when v_addr is distinct from o.address_override then coalesce(v_addr, '"usual"'::jsonb) end)));
  return jsonb_build_object('delivery_date', v_date, 'pickup', v_pickup, 'address_override', v_addr);
end $$;
revoke all on function public.reschedule_order(uuid, jsonb) from public, anon;
grant execute on function public.reschedule_order(uuid, jsonb) to authenticated;

insert into public.settings (key, value) values ('eta_notify', 'false'::jsonb) on conflict (key) do nothing;

-- every 10 minutes, 06:00–21:50 Israel (UTC+2 in winter, +3 in summer): arrival times and the 3-hour messages
select cron.schedule('delivery-eta', '*/10 4-19 * * 0-5', $$select public.route_cron('eta')$$);
