-- HQ's notifications (docs/design/14 update design). Nothing that exists changes: two empty tables, one column with the day
-- they begin (now, for every organisation there is), and one index.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_events', 'notification_reads']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON %I FROM tably_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO tably_app', t);
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation()',
      t || '_immutable', t
    );
  END LOOP;
END
$$;--> statement-breakpoint

-- Stock that falls below par: noted by the change that made it fall, whatever that was, so not again by the next sale, and
-- again once it was back above par and falls anew. The level's row is locked while it changes: two sales cannot both see it.
CREATE FUNCTION stock_levels_note_low() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    INSERT INTO notification_events (org_id, business_id, location_id, kind, subject_id, subject, data, dedupe_key)
    SELECT NEW.org_id, NEW.business_id, NEW.location_id, 'low_stock', i.id, i.name,
      jsonb_build_object('qtyMilli', NEW.qty_milli, 'parMilli', i.par_milli, 'unit', i.base_unit), uuidv7()::text
    FROM stock_items i
    WHERE i.id = NEW.stock_item_id AND i.is_active AND i.par_milli > 0
      AND OLD.qty_milli >= i.par_milli AND NEW.qty_milli < i.par_milli;
    RETURN NULL;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER stock_levels_note_low AFTER UPDATE OF qty_milli ON "stock_levels"
  FOR EACH ROW WHEN (NEW.qty_milli < OLD.qty_milli) EXECUTE FUNCTION stock_levels_note_low();--> statement-breakpoint

-- The job that notes devices going silent and coming back: organisations with a device that is silent since p_silent_since
-- and not noted for it yet, or that was heard of after the last note said it was silent (ids only).
CREATE FUNCTION device_notice_targets(p_silent_since timestamptz)
  RETURNS TABLE (org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT d.org_id FROM devices d
    LEFT JOIN LATERAL (
      SELECT e.kind, e.at FROM notification_events e
      WHERE e.subject_id = d.id AND e.kind IN ('device_offline', 'device_online')
      ORDER BY e.at DESC, e.id DESC LIMIT 1
    ) last ON true
    WHERE d.revoked_at IS NULL AND CASE WHEN d.last_seen_at < p_silent_since
      THEN last.kind IS DISTINCT FROM 'device_offline'
        -- Silent before notifications began: no news. Behind a Relay a tablet talks to the Relay, not to the cloud.
        AND d.last_seen_at >= (SELECT o.notifications_from FROM organisations o WHERE o.id = d.org_id)
        AND (d.kind = 'relay' OR NOT EXISTS (SELECT 1 FROM devices r
          WHERE r.location_id = d.location_id AND r.kind = 'relay' AND r.revoked_at IS NULL))
      ELSE last.kind = 'device_offline' END
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION device_notice_targets(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION device_notice_targets(timestamptz) TO tably_app;
