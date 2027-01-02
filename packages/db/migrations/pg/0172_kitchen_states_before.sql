-- Kitchen and waiter (docs/phase-10-plan.md, part 4). Items on open bills whose ticket was bumped before items had a state count
-- as ready and served at that moment: nobody could say so then. Closed bills are not touched, and nothing about money is.
UPDATE order_lines l
SET kitchen = jsonb_build_object(
  'preparingAt', NULL,
  'readyAt', to_char(t.done_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'servedAt', to_char(t.done_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'servedByName', NULL,
  'ask', NULL)
FROM kitchen_tickets t, orders o
WHERE t.id = l.ticket_id AND o.id = l.order_id
  AND o.status = 'open' AND l.status = 'sent' AND l.kitchen IS NULL
  AND t.status = 'done' AND t.done_at IS NOT NULL;
