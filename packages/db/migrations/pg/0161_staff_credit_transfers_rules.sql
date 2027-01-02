-- Staff credit and credit transfers (docs/phase-9-plan.md §9). No existing bill, payment, balance or entry changes: the
-- roles' permissions do, and every business gets the empty account 1060.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['credit_transfers', 'staff_credit_changes']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON %I FROM tably_app', t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO tably_app', t);
  END LOOP;
END
$$;--> statement-breakpoint
GRANT UPDATE ("status", "decided_by_user_id", "decided_by_membership_id", "decided_by_name", "decided_at", "decision_note",
    "entry_date", "due_on", "undone_at", "undone_by_membership_id", "undone_by_name", "undone_reason")
  ON "credit_transfers" TO tably_app;--> statement-breakpoint
CREATE TRIGGER staff_credit_changes_immutable BEFORE UPDATE OR DELETE ON "staff_credit_changes"
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- Whose debt it is, compared by person: somebody may work at two venues of the business.
CREATE FUNCTION is_own_staff_account(p_customer_id uuid, p_user_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM customers c JOIN memberships m ON m.id = c.membership_id
      WHERE c.id = p_customer_id AND m.user_id = p_user_id
    )
  $$;--> statement-breakpoint

-- A staff account stays the person's it was opened for, and a customer never becomes one.
CREATE FUNCTION customers_staff_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF NEW.membership_id IS DISTINCT FROM OLD.membership_id THEN
      RAISE EXCEPTION 'a staff account belongs to one person and never changes hands' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER customers_staff_guard BEFORE UPDATE ON "customers"
  FOR EACH ROW EXECUTE FUNCTION customers_staff_guard();--> statement-breakpoint

-- The account is called what the person is called.
CREATE FUNCTION staff_accounts_follow_name() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  BEGIN
    UPDATE customers c SET name = NEW.display_name
      FROM memberships m WHERE m.id = c.membership_id AND m.user_id = NEW.id AND c.name <> NEW.display_name;
    RETURN NULL;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER staff_accounts_follow_name AFTER UPDATE OF display_name ON "users"
  FOR EACH ROW WHEN (NEW.display_name IS DISTINCT FROM OLD.display_name)
  EXECUTE FUNCTION staff_accounts_follow_name();--> statement-breakpoint

-- A transfer: between two customers or two staff of one business, asked and agreed by two people who are neither. What
-- was asked never changes; it is answered once, and an agreed one is undone once.
CREATE FUNCTION credit_transfers_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_answer text[] := ARRAY['status', 'decided_by_user_id', 'decided_by_membership_id', 'decided_by_name', 'decided_at',
      'decision_note', 'entry_date', 'due_on'];
    v_undo text[] := ARRAY['undone_at', 'undone_by_membership_id', 'undone_by_name', 'undone_reason'];
    v_kinds integer;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      SELECT count(DISTINCT c.membership_id IS NULL) + 10 * (2 - count(*)) INTO v_kinds FROM customers c
        WHERE c.id IN (NEW.from_customer_id, NEW.to_customer_id) AND c.business_id = NEW.business_id;
      IF v_kinds <> 1 THEN
        RAISE EXCEPTION 'a debt moves between two customers, or between two staff, of one business'
          USING ERRCODE = 'check_violation';
      END IF;
      IF NEW.status <> 'waiting' OR NEW.undone_at IS NOT NULL THEN
        RAISE EXCEPTION 'a transfer starts waiting' USING ERRCODE = 'insufficient_privilege';
      END IF;
      IF is_own_staff_account(NEW.from_customer_id, NEW.asked_by_user_id)
         OR is_own_staff_account(NEW.to_customer_id, NEW.asked_by_user_id) THEN
        RAISE EXCEPTION 'nobody moves their own debt' USING ERRCODE = 'insufficient_privilege';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'waiting' AND NEW.status <> 'waiting' AND NEW.undone_at IS NULL
       AND (to_jsonb(NEW) - v_answer) = (to_jsonb(OLD) - v_answer) THEN
      IF NEW.status = 'approved' AND (is_own_staff_account(NEW.from_customer_id, NEW.decided_by_user_id)
         OR is_own_staff_account(NEW.to_customer_id, NEW.decided_by_user_id)) THEN
        RAISE EXCEPTION 'nobody agrees to move their own debt' USING ERRCODE = 'insufficient_privilege';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'approved' AND OLD.undone_at IS NULL AND NEW.undone_at IS NOT NULL
       AND (to_jsonb(NEW) - v_undo) = (to_jsonb(OLD) - v_undo) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a transfer is answered once, undone once and never deleted' USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER credit_transfers_guard BEFORE INSERT OR UPDATE OR DELETE ON "credit_transfers"
  FOR EACH ROW EXECUTE FUNCTION credit_transfers_guard();--> statement-breakpoint

-- Nobody asks for, or agrees to, giving up what they owe themselves.
CREATE FUNCTION write_off_requests_own_debt() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF is_own_staff_account(NEW.customer_id, CASE WHEN NEW.status = 'approved' THEN NEW.decided_by_user_id ELSE NEW.asked_by_user_id END) THEN
      RAISE EXCEPTION 'nobody writes off their own debt' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER write_off_requests_own_debt BEFORE INSERT OR UPDATE ON "write_off_requests"
  FOR EACH ROW EXECUTE FUNCTION write_off_requests_own_debt();--> statement-breakpoint

-- An account only Tably posts to. A code a business already uses for something else is left as it is: staff credit cannot
-- be turned on there.
INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency", "is_system")
SELECT a."org_id", a."business_id", '1060', 'Owed by staff', 'asset', a."currency", true
FROM "accounts" a WHERE a."code" = '1000'
ON CONFLICT ("business_id", "code") DO NOTHING;--> statement-breakpoint

UPDATE roles SET permissions = permissions || ARRAY['staff_credit:manage', 'credit:transfer']
  WHERE is_system AND key = 'owner' AND NOT ('staff_credit:manage' = ANY (permissions));--> statement-breakpoint
-- And whoever may hire a bookkeeper has the reports to give.
UPDATE roles SET permissions = permissions || ARRAY['reports:staff_credit', 'reports:credit_transfers']
  WHERE (is_system AND key IN ('owner', 'bookkeeper') OR NOT is_system AND permissions @> ARRAY['staff:manage', 'finance:manage'])
    AND NOT ('reports:staff_credit' = ANY (permissions));
