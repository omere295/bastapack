-- The "order on the way" WhatsApp template (07/12/2026): submitted to Meta and its approval followed automatically.
-- The WhatsApp account id (settings waba_id) is saved by the whatsapp function from the next incoming message.
-- Every hour, while the template is not approved yet, the route function's eta_setup creates it (once) and refreshes
-- its status in settings eta_template. Nothing is sent to customers until an admin switches eta_notify on.
create or replace function public.eta_template_check() returns bigint
language sql security definer set search_path = '' as $$
  select public.route_cron('eta_setup')
  where exists (select 1 from public.settings where key = 'waba_id')
    and not exists (select 1 from public.settings where key = 'eta_template' and value ->> 'status' = 'APPROVED');
$$;
revoke all on function public.eta_template_check() from public, anon, authenticated;
select cron.schedule('eta-template-check', '7 * * * *', $$select public.eta_template_check()$$);
