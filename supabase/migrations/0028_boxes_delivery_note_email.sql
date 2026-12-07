-- 0028 (07/12/2026)
-- 1. Box weight for products sold by the piece (oysters: a box of 48 = 5.5 kg). Used for the handling and packing fee
--    (אגרה טיפול ואריזה, SKU 000), which is charged per kg: 48 oysters count as 5.5 kg. Admin edits it in Settings.
-- 2. orders.morning_doc_emailed: where morning emailed the delivery note at FIRE (empty when the client has no email).

alter table public.products
  add column if not exists box_units integer check (box_units is null or box_units > 0),
  add column if not exists box_kg numeric(8,3) check (box_kg is null or box_kg > 0);
comment on column public.products.box_units is 'Pieces in a box (products sold by the piece). With box_kg, the pieces count toward the handling fee by weight.';
comment on column public.products.box_kg is 'Weight of a full box in kg, for the handling fee.';

update public.products set box_units = 48, box_kg = 5.5
where catalog = 'business' and unit = 'unit' and (name like '%גילארדו%' or name like '%יוטה%');

alter table public.orders add column if not exists morning_doc_emailed text;
comment on column public.orders.morning_doc_emailed is 'Emails the delivery note was sent to by morning at FIRE ('''' = client has no email in morning).';

-- reopen_order clears the document fields; clear this one too
create or replace function public.clear_doc_emailed() returns trigger language plpgsql as $$
begin
  if new.morning_doc_id is null and old.morning_doc_id is not null then new.morning_doc_emailed := null; end if;
  return new;
end $$;
drop trigger if exists orders_clear_doc_emailed on public.orders;
create trigger orders_clear_doc_emailed before update of morning_doc_id on public.orders
  for each row execute function public.clear_doc_emailed();
