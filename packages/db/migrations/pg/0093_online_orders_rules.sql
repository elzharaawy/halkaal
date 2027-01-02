-- Online orders, pay at pickup (phase 7 slice 6, docs/phase-7-plan.md §0). A tenant table like every other.
ALTER TABLE "online_orders" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "online_orders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "online_orders"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
-- Never deleted: the row is the record of what the guest asked for and who decided.
GRANT SELECT, INSERT, UPDATE ON "online_orders" TO tably_app;--> statement-breakpoint

-- What the guest ordered and was quoted never changes; the status moves forward from pending once, and the decision
-- fields are written with it.
CREATE FUNCTION online_orders_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id OR NEW.org_id IS DISTINCT FROM OLD.org_id
      OR NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.location_id IS DISTINCT FROM OLD.location_id
      OR NEW.storefront_id IS DISTINCT FROM OLD.storefront_id
      OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
      OR NEW.status_token_hash IS DISTINCT FROM OLD.status_token_hash
      OR NEW.guest_name IS DISTINCT FROM OLD.guest_name OR NEW.guest_phone IS DISTINCT FROM OLD.guest_phone
      OR NEW.note IS DISTINCT FROM OLD.note OR NEW.pickup_at IS DISTINCT FROM OLD.pickup_at
      OR NEW.lines IS DISTINCT FROM OLD.lines OR NEW.subtotal_minor IS DISTINCT FROM OLD.subtotal_minor
      OR NEW.tax_minor IS DISTINCT FROM OLD.tax_minor OR NEW.total_minor IS DISTINCT FROM OLD.total_minor
      OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
      OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'An online order''s contents cannot change' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION 'An online order is decided only once' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END $$;--> statement-breakpoint
CREATE TRIGGER online_orders_guard BEFORE UPDATE ON "online_orders"
  FOR EACH ROW EXECUTE FUNCTION online_orders_guard();--> statement-breakpoint
CREATE FUNCTION online_orders_no_delete() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    RAISE EXCEPTION 'Online orders are never deleted' USING ERRCODE = 'check_violation';
  END $$;--> statement-breakpoint
CREATE TRIGGER online_orders_no_delete BEFORE DELETE ON "online_orders"
  FOR EACH ROW EXECUTE FUNCTION online_orders_no_delete();--> statement-breakpoint

-- The guest's status page: the order's ids from the hash of its token, before the tenant is known. Nothing else is
-- read here; everything after runs inside withTenant.
CREATE FUNCTION public_online_order_by_token(p_token_hash text)
  RETURNS TABLE (org_id uuid, location_id uuid, online_order_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT o.org_id, o.location_id, o.id FROM online_orders o WHERE o.status_token_hash = p_token_hash
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public_online_order_by_token(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public_online_order_by_token(text) TO tably_app;--> statement-breakpoint

-- The expiry job: organisations with a pending online order past its time at p_now (ids only).
CREATE FUNCTION online_order_expiry_targets(p_now timestamptz)
  RETURNS TABLE (org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT o.org_id FROM online_orders o WHERE o.status = 'pending' AND o.expires_at <= p_now
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION online_order_expiry_targets(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION online_order_expiry_targets(timestamptz) TO tably_app;
