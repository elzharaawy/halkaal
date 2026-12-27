-- Read-only: deliveries that may have been received twice (same order, goods, prices and invoice number within a day).
-- It changes nothing (a read-only transaction, rolled back). Run it as a role that sees every organisation, for example
--   psql "$DATABASE_OWNER_URL" -f <this file>
-- Rows seconds apart are probably doubled; for the rest, check the delivery notes.
-- One sent three times shows as three rows.
-- Never delete or edit a doubled record: it is posted. Correct it with new records.

begin transaction read only;
-- must say "t"; with "f" the list below can be empty by mistake
select rolsuper or rolbypassrls as sees_everything from pg_roles where rolname = current_user;

select l.name as location, s.name as supplier,
       'PO-' || lpad(o.number::text, 4, '0') as purchase_order,
       r2.invoice_number, round(r2.total_minor / 100.0, 2) as amount,
       (select string_agg(i.name || ' x ' || trim_scale(g.received_milli / 1000.0), ', ' order by i.name)
          from goods_receipt_lines g join stock_items i on i.id = g.stock_item_id
         where g.receipt_id = r2.id) as goods,
       r1.received_at as first_received, r2.received_at as received_again, r2.by_name,
       'JE-' || lpad(e.entry_no::text, 6, '0') as second_entry
from goods_receipts r1
join goods_receipts r2 on r2.order_id = r1.order_id
 and r2.extra_minor = r1.extra_minor
 and coalesce(r2.invoice_number, '') = coalesce(r1.invoice_number, '')
 and coalesce(r2.note, '') = coalesce(r1.note, '')
 and (r2.received_at, r2.id) > (r1.received_at, r1.id)
 and r2.received_at < r1.received_at + interval '1 day'
 and (select array_agg((g.order_line_id, g.received_milli, g.unit_price_minor)::text order by g.order_line_id)
        from goods_receipt_lines g where g.receipt_id = r1.id)
   = (select array_agg((g.order_line_id, g.received_milli, g.unit_price_minor)::text order by g.order_line_id)
        from goods_receipt_lines g where g.receipt_id = r2.id)
join purchase_orders o on o.id = r2.order_id
join suppliers s on s.id = r2.supplier_id
join locations l on l.id = r2.location_id
left join journal_entries e on e.source_type = 'goods_receipt'
 and e.source_id = r2.id::text and e.reverses_entry_id is null
order by r2.received_at - r1.received_at;
rollback;
