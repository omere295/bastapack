-- Admin can delete any order, also a fired one, and edit a fired one after a warning (02/12/2026, owner's request).
--
-- Before: fired orders were locked (no edit, no delete) and the Trash promised 30 days (nothing emptied it).
-- Now:
--   * delete_orders also deletes fired orders. The morning delivery note is not touched; the app warns to cancel it
--     in morning.
--   * Deleted orders stay in the Trash ("נמחקו לאחרונה") for 3 days, then the nightly job orders-purge removes them
--     for good (items and delivery records go with them; the activity log keeps the order number).
--   * reopen_order(): an admin "opens" a fired order for editing. It goes back to 'packed', the delivery note it had
--     is kept in orders.previous_docs, and FIRE can be pressed again for a new note. The old note must be cancelled
--     in morning by hand.
--   * Staff (drivers) can read orders deleted in the last 3 days, so the deliver page can say "deleted, do not
--     deliver" for a box that was already packed. Their items stay hidden.

alter table public.orders add column if not exists previous_docs jsonb not null default '[]'::jsonb;

-- Soft-deletes orders (fired ones too). Returns how many were deleted.
create or replace function public.delete_orders(p_ids uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0;
begin
  perform public.require_admin();
  for r in select id, status, morning_doc_number from public.orders where id = any(p_ids) and deleted_at is null loop
    update public.orders set deleted_at = now() where id = r.id;
    perform public.log_action('deleted', r.id, case when r.status = 'fired' then jsonb_build_object('doc', r.morning_doc_number) else '{}'::jsonb end);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Opens a fired order for editing (admin): back to packed, its delivery note moves to previous_docs.
create or replace function public.reopen_order(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  perform public.require_admin();
  select * into o from public.orders where id = p_order for update;
  if not found or o.deleted_at is not null then raise exception 'ההזמנה לא נמצאה'; end if;
  if o.status <> 'fired' then return; end if;
  update public.orders set status = 'packed', fired_at = null, fire_started_at = null,
    previous_docs = previous_docs || jsonb_build_array(jsonb_build_object('number', o.morning_doc_number, 'id', o.morning_doc_id,
      'url', o.morning_doc_url, 'fired_at', o.fired_at, 'reopened_at', now())),
    morning_doc_id = null, morning_doc_number = null, morning_doc_url = null
  where id = p_order;
  perform public.log_action('reopened', p_order, jsonb_build_object('doc', o.morning_doc_number));
end $$;
revoke all on function public.reopen_order(uuid) from public, anon;
grant execute on function public.reopen_order(uuid) to authenticated;

-- Deleted orders are kept 3 days.
create or replace function public.purge_deleted_orders() returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  delete from public.orders where deleted_at < now() - interval '3 days';
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.purge_deleted_orders() from public, anon, authenticated;
select cron.schedule('orders-purge', '15 2 * * *', 'select public.purge_deleted_orders()');

drop policy orders_read on public.orders;
create policy orders_read on public.orders for select to authenticated
  using (public.is_staff() and (deleted_at is null or public.is_admin() or deleted_at > now() - interval '3 days'));
