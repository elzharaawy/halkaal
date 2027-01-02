-- Bank and clearing (phase 5 slice 7): tenant isolation, records that never change, the card fees account, and the
-- takings of drawers closed before this release.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_deposits', 'card_settlements', 'tax_payments', 'tip_payouts', 'bank_statements', 'bank_statement_lines']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
  END LOOP;
END
$$;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "bank_deposits", "card_settlements", "tax_payments", "tip_payouts" TO tably_app;--> statement-breakpoint
REVOKE DELETE ON "bank_deposits", "card_settlements", "tax_payments", "tip_payouts" FROM tably_app;--> statement-breakpoint
-- Matching a statement posts nothing: the newest one can be taken back and matched again.
GRANT SELECT, INSERT, DELETE ON "bank_statements", "bank_statement_lines" TO tably_app;--> statement-breakpoint
REVOKE UPDATE ON "bank_statements", "bank_statement_lines" FROM tably_app;--> statement-breakpoint

-- The one change a recorded payout, deposit or payment allows: being undone, once, with who and why.
CREATE FUNCTION bank_records_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_undo text[] := ARRAY['undone_at', 'undone_by_name', 'undone_reason'];
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.undone_at IS NULL AND NEW.undone_at IS NOT NULL
       AND NEW.undone_by_name IS NOT NULL AND NEW.undone_reason IS NOT NULL
       AND (to_jsonb(NEW) - v_undo) = (to_jsonb(OLD) - v_undo) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '% rows are immutable: undo the record instead', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER bank_deposits_guard BEFORE UPDATE OR DELETE ON "bank_deposits"
  FOR EACH ROW EXECUTE FUNCTION bank_records_guard();--> statement-breakpoint
CREATE TRIGGER card_settlements_guard BEFORE UPDATE OR DELETE ON "card_settlements"
  FOR EACH ROW EXECUTE FUNCTION bank_records_guard();--> statement-breakpoint
CREATE TRIGGER tax_payments_guard BEFORE UPDATE OR DELETE ON "tax_payments"
  FOR EACH ROW EXECUTE FUNCTION bank_records_guard();--> statement-breakpoint
CREATE TRIGGER tip_payouts_guard BEFORE UPDATE OR DELETE ON "tip_payouts"
  FOR EACH ROW EXECUTE FUNCTION bank_records_guard();--> statement-breakpoint

INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency")
SELECT a."org_id", a."business_id", '6400', 'Card processing fees', 'expense'::account_type, a."currency"
FROM "accounts" a
WHERE a."code" = '1000'
ON CONFLICT ("business_id", "code") DO NOTHING;--> statement-breakpoint

-- From now on closing a drawer moves its takings (count less float) from cash on hand to cash in transit, where a
-- deposit takes them from. Drawers already closed get the same entry, dated the trading day they closed.
WITH closed AS (
  SELECT s."id", s."org_id", s."business_id", s."location_id", s."drawer_name", b."currency",
    s."counted_minor" - s."opening_float_minor" AS takings,
    ((s."closed_at" AT TIME ZONE l."timezone") - make_interval(hours => l."day_rollover_hour"))::date AS day
  FROM "shifts" s
  JOIN "locations" l ON l."id" = s."location_id"
  JOIN "businesses" b ON b."id" = s."business_id"
  WHERE s."status" = 'closed' AND s."counted_minor" <> s."opening_float_minor"
), entries AS (
  INSERT INTO "journal_entries"
    ("org_id", "business_id", "location_id", "entry_date", "description", "currency", "source_type", "source_id")
  SELECT "org_id", "business_id", "location_id", day, "drawer_name" || ' takings at close', "currency", 'shift_takings', "id"::text
  FROM closed
  ORDER BY day, "id"
  RETURNING "id", "org_id", "business_id", "source_id"
)
INSERT INTO "journal_lines" ("org_id", "entry_id", "line_no", "account_id", "debit_minor", "credit_minor")
SELECT e."org_id", e."id", side.no,
  (SELECT a."id" FROM "accounts" a WHERE a."business_id" = e."business_id"
     AND a."code" = CASE WHEN (side.no = 1) = (c.takings > 0) THEN '1020' ELSE '1000' END),
  CASE WHEN side.no = 1 THEN abs(c.takings) ELSE 0 END,
  CASE WHEN side.no = 2 THEN abs(c.takings) ELSE 0 END
FROM entries e
JOIN closed c ON c."id"::text = e."source_id"
CROSS JOIN (VALUES (1), (2)) AS side(no);--> statement-breakpoint
-- Check and number those entries now, so a later migration in the same run may alter the table.
SET CONSTRAINTS ALL IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS ALL DEFERRED;
