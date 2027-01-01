-- Who a delivery goes to is kept as long as an online guest's details (GUEST_DATA_RETENTION_DAYS) and then emptied. The
-- retention job asks here which organisations still have some: on an order, or on a Relay's event that was set aside.
-- Ids only, like online_guest_retention_targets(), which stays as it is.
CREATE FUNCTION delivery_guest_retention_targets(p_before timestamptz)
  RETURNS TABLE (org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT o.org_id FROM orders o
    WHERE o.delivery IS NOT NULL AND o.opened_at < p_before
    UNION
    SELECT q.org_id FROM sync_quarantine q
    CROSS JOIN LATERAL (VALUES (q.payload->'order'), (q.payload->'other')) x(o)
    WHERE jsonb_typeof(x.o->'delivery') = 'object'
      AND (x.o->>'openedAt') COLLATE "C"
        < to_char(p_before AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') COLLATE "C"
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION delivery_guest_retention_targets(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION delivery_guest_retention_targets(timestamptz) TO tably_app;
