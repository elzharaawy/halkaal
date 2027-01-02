-- Orders from the table by QR (docs/phase-8-plan.md §10). Pickup and table orders are off for every storefront there is; nothing else changes.
ALTER TABLE "storefront_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "storefront_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "storefront_changes"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "storefront_changes" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "storefront_changes" TO tably_app;--> statement-breakpoint
ALTER TABLE "table_codes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "table_codes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "table_codes"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "table_codes" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "table_codes" TO tably_app;--> statement-breakpoint
ALTER TABLE "table_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "table_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "table_requests"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "table_requests" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "table_requests" TO tably_app;--> statement-breakpoint
CREATE TRIGGER storefront_changes_immutable BEFORE UPDATE OR DELETE ON storefront_changes
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- A code is replaced once and never deleted; which table it is for never changes.
CREATE FUNCTION table_codes_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.replaced_at IS NOT NULL OR NEW.replaced_at IS NULL
    OR (NEW.id, NEW.org_id, NEW.location_id, NEW.table_id, NEW.code, NEW.made_by_name, NEW.created_at)
      IS DISTINCT FROM (OLD.id, OLD.org_id, OLD.location_id, OLD.table_id, OLD.code, OLD.made_by_name, OLD.created_at) THEN
    RAISE EXCEPTION 'a table code is only replaced, once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER table_codes_guard BEFORE UPDATE OR DELETE ON table_codes
  FOR EACH ROW EXECUTE FUNCTION table_codes_guard();--> statement-breakpoint

-- What a guest asked for never changes. It is answered once; after that only the bill of an accepted one is filled in, once, when
-- the Relay's change arrives.
CREATE FUNCTION table_requests_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'orders from the table are never deleted' USING ERRCODE = 'restrict_violation';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'order_id', 'relay_claim_id', 'decided_at', 'decided_by_membership_id', 'decided_by_name', 'reject_reason'])
    IS DISTINCT FROM
     (to_jsonb(OLD) - ARRAY['status', 'order_id', 'relay_claim_id', 'decided_at', 'decided_by_membership_id', 'decided_by_name', 'reject_reason']) THEN
    RAISE EXCEPTION 'what a guest asked for cannot change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.status <> 'pending' AND NOT (OLD.status = 'accepted' AND OLD.order_id IS NULL AND NEW.order_id IS NOT NULL
    AND (to_jsonb(NEW) - 'order_id') = (to_jsonb(OLD) - 'order_id')) THEN
    RAISE EXCEPTION 'an order from the table is answered only once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER table_requests_guard BEFORE UPDATE OR DELETE ON table_requests
  FOR EACH ROW EXECUTE FUNCTION table_requests_guard();--> statement-breakpoint

-- Whoever uses the tablets answers; owners and managers see who did.
UPDATE roles SET permissions = array_append(permissions, 'tables:answer')
  WHERE is_system AND key IN ('owner', 'manager', 'staff') AND NOT ('tables:answer' = ANY (permissions));--> statement-breakpoint
-- Nobody gives a role that may do more than they may: roles of the business's own that hire people on the tablets keep giving Staff.
UPDATE roles SET permissions = array_append(permissions, 'tables:answer')
  WHERE NOT is_system AND 'staff:manage' = ANY (permissions) AND 'pos:use' = ANY (permissions) AND NOT ('tables:answer' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'reports:table_orders')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('reports:table_orders' = ANY (permissions));
