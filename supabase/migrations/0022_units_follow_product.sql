-- Units follow the product (02/12/2026).
--
-- The website's emails give both a weight and a count for some fish (e.g. "פילה לברק טרי": 3 pcs, 0.66 kg). Intake used
-- to pick kg whenever a weight was there, so staff packed by counting fish but the app stored it as kg.
-- 1. ingest_email(): the product's unit decides (same as 0011 otherwise).
-- 2. Changing a product's unit (settings, either catalog) converts its not-yet-packed items in upcoming orders
--    (not fired, not deleted, today or later): kg → unit keeps the count; unit → kg means "pieces, weighed at packing".
-- 3. דניס שלם / לברק שלם / פילה דניס / פילה לברק (website) are sold by the piece; their business versions by kg (4). Their items are converted, including
--    packed ones: every final amount entered for them was a count (checked 02/12/2026), so price differences become right.

create or replace function public.ingest_email(p_gmail_id text, p_subject text, p_received timestamptz, p_parsed jsonb, p_problem text, p_html text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ex public.email_inbox; o public.orders; v_order uuid; i jsonb; pr public.products;
  v_unit text; v_kg numeric; v_cnt numeric; v_price numeric; pos int := 0; v_status text := 'imported'; v_problem text := p_problem;
begin
  select * into ex from public.email_inbox where gmail_id = p_gmail_id;
  if found then return jsonb_build_object('status', ex.status, 'order_id', ex.order_id, 'duplicate', true); end if;

  -- Orders for days that have already passed (e.g. older emails on the first run) are logged, not imported.
  if p_parsed is not null and (p_parsed ->> 'delivery_date')::date < (now() at time zone 'Asia/Jerusalem')::date then
    insert into public.email_inbox (gmail_id, received_at, subject, status, problem, order_id)
    values (p_gmail_id, p_received, p_subject, 'ignored', 'תאריך ההזמנה כבר עבר', null);
    return jsonb_build_object('status', 'ignored');
  end if;

  if v_problem is null and p_parsed is not null then
    begin
      select * into o from public.orders where kind = 'private' and number = p_parsed ->> 'number';
      if found and (o.status <> 'new' or o.deleted_at is not null
                    or exists (select 1 from public.order_items where order_id = o.id and confirmed and removed_at is null)) then
        v_problem := 'הגיע עדכון להזמנה ' || o.number || ' שכבר התחילו לארוז או שנמחקה. בדקו ידנית.';
      elsif not coalesce((p_parsed ->> 'pickup')::boolean, false)
            and extract(isodow from (p_parsed ->> 'delivery_date')::date) not between 1 and 5 then
        v_problem := 'משלוח ליום שאין בו משלוחים (' || (p_parsed ->> 'delivery_date') || ')';
      else
        if found then
          v_status := 'updated'; v_order := o.id;
          update public.orders set delivery_date = (p_parsed ->> 'delivery_date')::date, time_window = p_parsed ->> 'time_window',
            pickup = (p_parsed ->> 'pickup')::boolean, customer_name = p_parsed ->> 'customer_name', phone = p_parsed ->> 'phone',
            address = coalesce(p_parsed -> 'address', '{}'::jsonb), delivery_fee = coalesce((p_parsed ->> 'delivery_fee')::numeric, 0)
          where id = o.id;
          delete from public.order_items where order_id = o.id;
        else
          insert into public.orders (kind, number, delivery_date, time_window, pickup, customer_name, phone, address, delivery_fee, source, source_ref)
          values ('private', p_parsed ->> 'number', (p_parsed ->> 'delivery_date')::date, p_parsed ->> 'time_window',
                  (p_parsed ->> 'pickup')::boolean, p_parsed ->> 'customer_name', p_parsed ->> 'phone',
                  coalesce(p_parsed -> 'address', '{}'::jsonb), coalesce((p_parsed ->> 'delivery_fee')::numeric, 0), 'email', p_gmail_id)
          returning id into v_order;
        end if;
        for i in select * from jsonb_array_elements(p_parsed -> 'items') loop
          v_kg := (i ->> 'kg')::numeric; v_cnt := (i ->> 'count')::numeric; v_price := (i ->> 'price')::numeric;
          v_unit := case when v_kg is not null and v_kg > 0 then 'kg' else 'unit' end;
          -- the catalog builds itself from the products customers actually order
          select * into pr from public.products where name = i ->> 'name' and catalog = 'private';
          if not found then
            insert into public.products (name, unit, site_price)
            values (i ->> 'name', v_unit, round(v_price / nullif(case when v_unit = 'kg' then v_kg else v_cnt end, 0), 2))
            returning * into pr;
          -- the product's own unit decides when the email has that amount (the site lists both a weight and a count)
          elsif pr.unit = 'unit' and v_cnt > 0 then v_unit := 'unit';
          elsif pr.unit = 'kg' and v_kg > 0 then v_unit := 'kg';
          end if;
          pos := pos + 1;
          insert into public.order_items (order_id, product_id, name, unit, ordered_count, ordered_kg, line_price, option, note, position)
          values (v_order, pr.id, i ->> 'name', v_unit, v_cnt, case when v_unit = 'kg' then v_kg end, v_price,
                  coalesce(i ->> 'option', ''), coalesce(i ->> 'note', ''), pos);
        end loop;
        insert into public.activity_log (actor, action, order_id, order_number, details)
        values ('system', case when v_status = 'updated' then 'email_updated' else 'email_imported' end, v_order, p_parsed ->> 'number', '{}'::jsonb);
      end if;
    exception when others then
      v_problem := 'שגיאה בקליטה: ' || sqlerrm; v_order := null; v_status := 'imported';
    end;
  end if;

  insert into public.email_inbox (gmail_id, received_at, subject, status, problem, parsed, html, order_id)
  values (p_gmail_id, p_received, p_subject, case when v_problem is null then v_status else 'review' end, v_problem, p_parsed,
          case when v_problem is null then null else p_html end, v_order);
  return jsonb_build_object('status', case when v_problem is null then v_status else 'review' end, 'order_id', v_order, 'problem', v_problem);
end $$;

create or replace function public.product_unit_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if new.unit is distinct from old.unit then
    for r in
      update public.order_items i set unit = new.unit, ordered_kg = case when new.unit = 'unit' then null else i.ordered_kg end
      from public.orders o
      where i.product_id = new.id and o.id = i.order_id and not i.confirmed and i.removed_at is null
        and o.deleted_at is null and o.status <> 'fired' and o.delivery_date >= (now() at time zone 'Asia/Jerusalem')::date
        and i.unit is distinct from new.unit and (new.unit = 'kg' or coalesce(i.ordered_count, 0) > 0)
      returning o.id, o.number
    loop
      insert into public.activity_log (actor, action, order_id, order_number, details)
      values (case when auth.uid() is null then 'system' else public.current_actor() end, 'unit_changed', r.id, r.number, jsonb_build_object('product', new.name, 'unit', new.unit));
    end loop;
  end if;
  return new;
end $$;
revoke all on function public.product_unit_changed() from public, anon, authenticated;
create trigger products_unit_changed after update of unit on public.products
  for each row execute function public.product_unit_changed();

-- 3. the four fish sold by the piece on the website
with fix as (
  update public.order_items i set unit = 'unit', ordered_kg = null
  from public.products p
  where p.id = i.product_id and p.catalog = 'private' and i.unit = 'kg' and coalesce(i.ordered_count, 0) > 0
    and p.name in ('דניס שלם טרי', 'לברק שלם טרי', 'פילה דניס טרי', 'פילה לברק טרי')
  returning i.order_id, p.name
)
insert into public.activity_log (actor, action, order_id, order_number, details)
select distinct 'system', 'unit_changed', f.order_id, o.number, jsonb_build_object('product', f.name, 'unit', 'unit')
from fix f join public.orders o on o.id = f.order_id;
update public.products set unit = 'unit'
where catalog = 'private' and name in ('דניס שלם טרי', 'לברק שלם טרי', 'פילה דניס טרי', 'פילה לברק טרי');

-- 4. business (morning) versions of the same fish go back to kg (they were set to units on 26/11; owner, 02/12/2026):
--    דניס 004, לברק 003, פילה לברק 045, פילה דניס 046. Upcoming unpacked items follow through the trigger above.
update public.products set unit = 'kg' where catalog = 'business' and sku in ('003', '004', '045', '046');
