-- Cash control (docs/phase-10-plan.md, part 3). No existing row changes but the roles' permissions.
ALTER TABLE "payment_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payment_checks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "payment_checks"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "payment_checks" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "payment_checks" TO tably_app;--> statement-breakpoint
CREATE TRIGGER payment_checks_immutable BEFORE UPDATE OR DELETE ON "payment_checks"
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- Only a payment that waits for it is checked, of the same bill and place, and a confirmed one never again.
CREATE FUNCTION payment_checks_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM payments p
    WHERE p.id = NEW.payment_id AND p.org_id = NEW.org_id AND p.to_check AND p.kind = 'payment'
      AND p.order_id = NEW.order_id AND p.location_id = NEW.location_id AND p.business_id = NEW.business_id
  ) THEN
    RAISE EXCEPTION 'this payment does not wait to be checked' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM payment_checks c WHERE c.payment_id = NEW.payment_id AND c.outcome = 'confirmed'
  ) THEN
    RAISE EXCEPTION 'this payment was confirmed already' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER payment_checks_rules BEFORE INSERT ON "payment_checks"
  FOR EACH ROW EXECUTE FUNCTION payment_checks_rules();--> statement-breakpoint

ALTER TABLE "hq_shift_closes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "hq_shift_closes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "hq_shift_closes"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "hq_shift_closes" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "hq_shift_closes" TO tably_app;--> statement-breakpoint
GRANT UPDATE (status, detail, handed_at, ended_at) ON "hq_shift_closes" TO tably_app;--> statement-breakpoint

-- What was asked never changes; how it ended is said once. One the Relay answered after HQ gave up on it still ends as it did.
CREATE FUNCTION hq_shift_closes_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'hq_shift_closes rows are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - ARRAY['status', 'detail', 'handed_at', 'ended_at'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'detail', 'handed_at', 'ended_at']) THEN
      RAISE EXCEPTION 'what was asked does not change' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status IN ('done', 'refused')
        OR (OLD.status = 'expired' AND NEW.status NOT IN ('expired', 'done', 'refused')) THEN
      RAISE EXCEPTION 'this closing ended already' USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  IF NEW.status = 'done' AND NOT EXISTS (
    SELECT 1 FROM shifts s WHERE s.id = NEW.shift_id AND s.org_id = NEW.org_id AND s.status = 'closed'
  ) THEN
    RAISE EXCEPTION 'the drawer is still open' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER hq_shift_closes_rules BEFORE INSERT OR UPDATE OR DELETE ON "hq_shift_closes"
  FOR EACH ROW EXECUTE FUNCTION hq_shift_closes_rules();--> statement-breakpoint

UPDATE roles SET permissions = array_append(permissions, 'shifts:cashier')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('shifts:cashier' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'payments:confirm')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('payments:confirm' = ANY (permissions));--> statement-breakpoint
-- A business's own roles: whoever may hire staff and void items could hire a manager, and still can.
UPDATE roles SET permissions = array_append(permissions, 'shifts:cashier')
  WHERE NOT is_system AND permissions @> ARRAY['pos:use', 'staff:manage', 'orders:void']
    AND NOT ('shifts:cashier' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'payments:confirm')
  WHERE NOT is_system AND permissions @> ARRAY['pos:use', 'staff:manage', 'orders:void']
    AND NOT ('payments:confirm' = ANY (permissions));
