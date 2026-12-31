-- Kitchen and waiter (docs/phase-10-plan.md, part 4), like 0172 in the cloud: items on open bills whose ticket was bumped before
-- items had a state count as ready and served at that moment. An order's lines are in its JSON, so nothing else changes here.
UPDATE live_orders SET data = json_set(data, '$.lines', (
  SELECT json_group_array(json(line)) FROM (
    SELECT CASE WHEN t.id IS NULL THEN l.value
      ELSE json_set(l.value, '$.kitchen', json_object(
        'preparingAt', NULL,
        'readyAt', strftime('%Y-%m-%dT%H:%M:%fZ', t.done_at / 1000.0, 'unixepoch'),
        'servedAt', strftime('%Y-%m-%dT%H:%M:%fZ', t.done_at / 1000.0, 'unixepoch'),
        'servedByName', NULL,
        'ask', NULL)) END AS line
    FROM json_each(live_orders.data, '$.lines') l
    LEFT JOIN live_tickets t ON t.id = json_extract(l.value, '$.ticketId')
      AND t.status = 'done' AND t.done_at IS NOT NULL
      AND json_extract(l.value, '$.status') = 'sent' AND json_extract(l.value, '$.kitchen') IS NULL
    ORDER BY l.key
  )
))
WHERE status = 'open' AND EXISTS (
  SELECT 1 FROM live_tickets t WHERE t.order_id = live_orders.id AND t.status = 'done' AND t.done_at IS NOT NULL
);
