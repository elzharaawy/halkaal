-- 0016 wrote an order's lines back with a newer SQLite (Node 24) as one piece of text instead of a list. Those are made a list
-- again; every other order stays exactly as it is. Both run in the same update, before any order is read.
UPDATE live_orders SET data = json_set(data, '$.lines', json(json_extract(data, '$.lines')))
WHERE json_type(data, '$.lines') = 'text' AND json_valid(json_extract(data, '$.lines'));
