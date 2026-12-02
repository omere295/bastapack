-- Deliveries and route locking (02/12/2026).
--
-- deliveries: one row per delivered order. Written only through mark_delivered(), which stamps the time and the
--   device location and checks the distance to the address on the route (delivery_routes.points). A driver more than
--   300 m away (plus the phone's GPS accuracy, at most 200 m more) cannot mark it; an admin can, from anywhere.
--   Optional proof: receiver name, signature and photo. The two files live in the private Storage bucket
--   "deliveries" (only admins can open them) and are deleted after 5 days by the route function's "cleanup"
--   action, run daily by pg_cron (route_cron below); the row itself stays.
-- delivery_routes.remaining: after each delivery the route function ("progress") works out the drive from the last
--   delivered stop to every stop still left, in the same order: {after, ids, legs, total_seconds, total_meters}.
-- Route order can only be changed by an admin, and not for a day that is over: past days, or today after 22:00
--   (checked in the route function with route_locked()).

create table public.deliveries (
  order_id uuid primary key references public.orders(id) on delete cascade,
  delivered_at timestamptz not null default now(),
  actor text not null check (actor in ('employee', 'admin')),
  lat double precision,
  lng double precision,
  accuracy_m int,
  distance_m int,            -- from the address on the route, when both are known
  receiver_name text,
  signature_path text,       -- in the "deliveries" bucket, removed after files_until
  photo_path text,
  files_until timestamptz not null default now() + interval '5 days'
);
alter table public.deliveries enable row level security;
create policy deliveries_read on public.deliveries for select to authenticated using (public.is_staff());

alter table public.delivery_routes add column remaining jsonb;

/** Metres between two points (haversine). */
create or replace function public.metres(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision language sql immutable set search_path = '' as $$
  select 2 * 6371000 * asin(sqrt(power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)))
$$;

create or replace function public.mark_delivered(p_order uuid, p_lat double precision default null, p_lng double precision default null,
  p_accuracy int default null, p_receiver text default null, p_signature text default null, p_photo text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o public.orders; pt jsonb; d int; allowed int; row public.deliveries;
begin
  if not public.is_staff() then raise exception 'אין הרשאה' using errcode = '42501'; end if;
  select * into o from public.orders where id = p_order;
  if not found or o.deleted_at is not null then raise exception 'ההזמנה לא נמצאה'; end if;
  if o.pickup then raise exception 'זו הזמנה באיסוף עצמי'; end if;
  if o.status = 'new' then raise exception 'ההזמנה עוד לא סומנה כארוזה'; end if;
  if exists (select 1 from public.deliveries where order_id = p_order) then raise exception 'ההזמנה כבר סומנה כנמסרה'; end if;
  select points -> p_order::text into pt from public.delivery_routes where day = o.delivery_date;
  if p_lat is not null and p_lng is not null and pt ? 'lat' then
    d := round(public.metres(p_lat, p_lng, (pt ->> 'lat')::double precision, (pt ->> 'lng')::double precision));
  end if;
  if not public.is_admin() then
    if p_lat is null or p_lng is null then raise exception 'כדי לסמן מסירה צריך לאפשר לאפליקציה לראות את המיקום'; end if;
    allowed := 300 + least(greatest(coalesce(p_accuracy, 0), 0), 200);
    if d is not null and d > allowed then
      raise exception 'אתה במרחק % מ׳ מהכתובת. רק מנהל יכול לסמן מסירה מכאן.', d;
    end if;
  end if;
  if p_signature is not null and p_signature not like p_order::text || '/%' then raise exception 'קובץ לא תקין'; end if;
  if p_photo is not null and p_photo not like p_order::text || '/%' then raise exception 'קובץ לא תקין'; end if;
  insert into public.deliveries (order_id, actor, lat, lng, accuracy_m, distance_m, receiver_name, signature_path, photo_path)
  values (p_order, public.current_actor(), p_lat, p_lng, p_accuracy, d, nullif(trim(coalesce(p_receiver, '')), ''), p_signature, p_photo)
  returning * into row;
  perform public.log_action('delivered', p_order, jsonb_strip_nulls(jsonb_build_object('distance_m', d, 'receiver', row.receiver_name)));
  return to_jsonb(row);
end $$;
revoke all on function public.mark_delivered(uuid, double precision, double precision, int, text, text, text) from public, anon;

create or replace function public.unmark_delivered(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_admin();
  delete from public.deliveries where order_id = p_order;
  if found then perform public.log_action('undelivered', p_order); end if;
end $$;
revoke all on function public.unmark_delivered(uuid) from public, anon;

-- Is this route day closed for changes? Past days, and today from 22:00 (Israel time).
create or replace function public.route_locked(p_day date) returns boolean
language sql stable set search_path = '' as $$
  select p_day < (now() at time zone 'Asia/Jerusalem')::date
      or (p_day = (now() at time zone 'Asia/Jerusalem')::date and extract(hour from now() at time zone 'Asia/Jerusalem') >= 22)
$$;

-- ---------- proof files: private bucket, staff upload, only admins open ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('deliveries', 'deliveries', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
create policy deliveries_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'deliveries' and public.is_staff());
create policy deliveries_admin_read on storage.objects for select to authenticated
  using (bucket_id = 'deliveries' and public.is_admin());

-- Files older than 5 days (proof of finished deliveries, and uploads whose delivery was never saved).
create or replace function public.old_delivery_files() returns setof text
language sql stable security definer set search_path = '' as $$
  select name from storage.objects where bucket_id = 'deliveries' and created_at < now() - interval '5 days' limit 500
$$;
revoke all on function public.old_delivery_files() from public, anon, authenticated;
grant execute on function public.old_delivery_files() to service_role;

create or replace function public.route_cron(p_action text) returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://hpfxgqsgshglaiwrtogb.supabase.co/functions/v1/route',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhwZnhncXNnc2hnbGFpd3J0b2diIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ3NTU5MzcsImV4cCI6MjExMDMzMTkzN30.1jKPzkeS7VOvWCu1wxL6TItyi0CT8alxdhtuqCTXi6E',
      'x-cron-key', (select decrypted_secret from vault.decrypted_secrets where name = 'morning_cron_key')),
    body := jsonb_build_object('action', p_action),
    timeout_milliseconds := 60000);
$$;
revoke all on function public.route_cron(text) from public, anon, authenticated;

-- 01:30 UTC = 03:30 Israel (winter)
select cron.schedule('delivery-files-cleanup', '30 1 * * *', $$select public.route_cron('cleanup')$$);
