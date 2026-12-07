-- 0030 (07/12/2026)
-- 1. Permissions: "הזמנות עסקיות" is split into viewing (business) and packing (business_pack). Everyone who could
--    see business orders until now keeps packing them.
-- 2. Private storage bucket "docs" for PDFs that open in a new browser tab: morning delivery notes (saved by the
--    docs Edge Function) and the deliveries list (saved by the app). They are opened with a signed link (1 hour).
--    A file is replaced each time it is made again (one per order / one per day).

update public.staff_users set perms = array_append(perms, 'business_pack'), updated_at = now()
where 'business' = any (perms) and not 'business_pack' = any (perms);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('docs', 'docs', false, 10485760, array['application/pdf'])
on conflict (id) do nothing;
drop policy if exists docs_staff_insert on storage.objects;
drop policy if exists docs_staff_update on storage.objects;
drop policy if exists docs_staff_read on storage.objects;
create policy docs_staff_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'docs' and public.is_staff());
create policy docs_staff_update on storage.objects for update to authenticated
  using (bucket_id = 'docs' and public.is_staff()) with check (bucket_id = 'docs' and public.is_staff());
create policy docs_staff_read on storage.objects for select to authenticated
  using (bucket_id = 'docs' and public.is_staff());
