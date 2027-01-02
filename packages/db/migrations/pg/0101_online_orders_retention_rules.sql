-- Guest data retention (phase 7, plan §12): after 90 days the retention job replaces an online order's guest name,
-- phone, note and line notes and drops the request hash (`anonymised_at`). The guard allows exactly that, once;
-- everything else is kept as before (0093, 0097, 0099).
CREATE OR REPLACE FUNCTION online_orders_guard() RETURNS trigger
  LANGUAGE plpgsql AS $$
  BEGIN
    -- The retention job (after 90 days): the guest's details go, nothing else changes.
    IF OLD.anonymised_at IS NULL AND NEW.anonymised_at IS NOT NULL THEN
      IF OLD.status = 'pending' OR NEW.guest_name <> 'Guest' OR NEW.guest_phone <> '' OR NEW.note IS NOT NULL
        OR NEW.id IS DISTINCT FROM OLD.id OR NEW.org_id IS DISTINCT FROM OLD.org_id
        OR NEW.business_id IS DISTINCT FROM OLD.business_id OR NEW.location_id IS DISTINCT FROM OLD.location_id
        OR NEW.storefront_id IS DISTINCT FROM OLD.storefront_id OR NEW.status IS DISTINCT FROM OLD.status
        OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
        OR NEW.status_token_hash IS DISTINCT FROM OLD.status_token_hash
        OR NEW.pickup_at IS DISTINCT FROM OLD.pickup_at
        OR NEW.subtotal_minor IS DISTINCT FROM OLD.subtotal_minor OR NEW.tax_minor IS DISTINCT FROM OLD.tax_minor
        OR NEW.total_minor IS DISTINCT FROM OLD.total_minor OR NEW.currency IS DISTINCT FROM OLD.currency
        OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR NEW.created_at IS DISTINCT FROM OLD.created_at
        OR NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.relay_order_id IS DISTINCT FROM OLD.relay_order_id
        OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
        OR NEW.decided_by_membership_id IS DISTINCT FROM OLD.decided_by_membership_id
        OR NEW.decided_by_name IS DISTINCT FROM OLD.decided_by_name
        OR NEW.reject_reason IS DISTINCT FROM OLD.reject_reason OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
        OR NEW.closed_by_name IS DISTINCT FROM OLD.closed_by_name
        OR NEW.closed_approved_by_name IS DISTINCT FROM OLD.closed_approved_by_name
        OR NEW.closed_reason IS DISTINCT FROM OLD.closed_reason
        OR jsonb_array_length(NEW.lines) <> jsonb_array_length(OLD.lines)
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.lines) l WHERE l->>'note' IS NOT NULL)
        OR (SELECT jsonb_agg(l - 'note' ORDER BY n) FROM jsonb_array_elements(NEW.lines) WITH ORDINALITY x(l, n))
          IS DISTINCT FROM
          (SELECT jsonb_agg(l - 'note' ORDER BY n) FROM jsonb_array_elements(OLD.lines) WITH ORDINALITY x(l, n))
      THEN
        RAISE EXCEPTION 'Anonymising an online order replaces the guest''s details only'
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.anonymised_at IS DISTINCT FROM OLD.anonymised_at THEN
      RAISE EXCEPTION 'An online order is anonymised once' USING ERRCODE = 'check_violation';
    END IF;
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
    IF OLD.status = 'pending' THEN
      IF NEW.status = 'not_collected' THEN
        RAISE EXCEPTION 'Only an accepted online order can be closed as not collected'
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.relay_order_id IS DISTINCT FROM OLD.relay_order_id THEN
      RAISE EXCEPTION 'The order a Relay claimed cannot change' USING ERRCODE = 'check_violation';
    END IF;
    -- The Relay's order reached the cloud: link it, nothing else.
    IF OLD.order_id IS NULL AND NEW.order_id IS NOT NULL AND NEW.order_id = OLD.relay_order_id
      AND NEW.status = OLD.status AND NEW.decided_at IS NOT DISTINCT FROM OLD.decided_at
      AND NEW.decided_by_membership_id IS NOT DISTINCT FROM OLD.decided_by_membership_id
      AND NEW.decided_by_name IS NOT DISTINCT FROM OLD.decided_by_name
      AND NEW.reject_reason IS NOT DISTINCT FROM OLD.reject_reason
      AND NEW.closed_at IS NOT DISTINCT FROM OLD.closed_at
      AND NEW.closed_by_name IS NOT DISTINCT FROM OLD.closed_by_name
      AND NEW.closed_approved_by_name IS NOT DISTINCT FROM OLD.closed_approved_by_name
      AND NEW.closed_reason IS NOT DISTINCT FROM OLD.closed_reason THEN
      RETURN NEW;
    END IF;
    IF OLD.status = 'accepted' AND NEW.status = 'not_collected'
      AND NEW.order_id IS NOT DISTINCT FROM OLD.order_id AND NEW.decided_at IS NOT DISTINCT FROM OLD.decided_at
      AND NEW.decided_by_membership_id IS NOT DISTINCT FROM OLD.decided_by_membership_id
      AND NEW.decided_by_name IS NOT DISTINCT FROM OLD.decided_by_name
      AND NEW.reject_reason IS NOT DISTINCT FROM OLD.reject_reason THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'An online order is decided only once' USING ERRCODE = 'check_violation';
  END $$;--> statement-breakpoint

-- The retention job: organisations with an online order older than p_before whose guest details are still there (ids only).
CREATE FUNCTION online_guest_retention_targets(p_before timestamptz)
  RETURNS TABLE (org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT o.org_id FROM online_orders o
    WHERE o.anonymised_at IS NULL AND o.status <> 'pending' AND o.created_at < p_before
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION online_guest_retention_targets(timestamptz) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION online_guest_retention_targets(timestamptz) TO tably_app;
