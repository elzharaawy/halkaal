-- Read-only: supplier payments that may have been recorded twice (same bill, way, amount and reference within a day).
-- It changes nothing (a read-only transaction, rolled back). Run it as a role that sees every organisation, for example
--   psql "$DATABASE_OWNER_URL" -f <this file>
-- Rows seconds apart are probably doubled; for the rest, check the bank or the drawer.
-- One sent three times shows as three rows.
-- Never delete or edit a doubled record: it is posted. Correct it with new records.

begin transaction read only;
-- must say "t"; with "f" the list below can be empty by mistake
select rolsuper or rolbypassrls as sees_everything from pg_roles where rolname = current_user;

select l.name as location, s.name as supplier,
       coalesce(b.invoice_number, b.description, '') as bill,
       p2.method, round(p2.amount_minor / 100.0, 2) as amount, p2.reference,
       p1.paid_at as first_paid, p2.paid_at as paid_again, p2.by_name,
       'JE-' || lpad(e.entry_no::text, 6, '0') as second_entry
from supplier_payments p1
join supplier_payments p2 on p2.bill_id = p1.bill_id and p2.method = p1.method
 and p2.amount_minor = p1.amount_minor
 and coalesce(p2.reference, '') = coalesce(p1.reference, '')
 and (p2.paid_at, p2.id) > (p1.paid_at, p1.id)
 and p2.paid_at < p1.paid_at + interval '1 day'
join supplier_bills b on b.id = p1.bill_id
join suppliers s on s.id = b.supplier_id
join locations l on l.id = b.location_id
left join journal_entries e on e.source_type = 'supplier_payment'
 and e.source_id = p2.id::text and e.reverses_entry_id is null
order by p2.paid_at - p1.paid_at;
rollback;
