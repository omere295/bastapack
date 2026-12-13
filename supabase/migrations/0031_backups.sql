-- 0031 · Full data backups (13/12/2026)
-- Private bucket "backups" (no policies: only the service role reads and writes it) and backup_cron(), which asks the
-- Edge Function "backup" to save every public table and the login list as one JSON file and to return a 7-day signed
-- link. Run by the operator from SQL (`select public.backup_cron();`, then read net._http_response); not by the app.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('backups', 'backups', false, 52428800, array['application/json'])
on conflict (id) do nothing;

create or replace function public.backup_cron() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://hpfxgqsgshglaiwrtogb.supabase.co/functions/v1/backup',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhwZnhncXNnc2hnbGFpd3J0b2diIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ3NTU5MzcsImV4cCI6MjExMDMzMTkzN30.1jKPzkeS7VOvWCu1wxL6TItyi0CT8alxdhtuqCTXi6E',
      'x-cron-key', (select decrypted_secret from vault.decrypted_secrets where name = 'morning_cron_key')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000);
$$;
revoke all on function public.backup_cron() from public, anon, authenticated;
