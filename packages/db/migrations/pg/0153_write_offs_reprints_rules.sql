-- Write-off register and kitchen reprint audit (docs/phase-9-plan.md §6). No existing row changes but the roles' permissions.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['write_off_requests', 'kitchen_reprints']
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
GRANT UPDATE ("status", "decided_by_user_id", "decided_by_membership_id", "decided_by_name", "decided_at", "decision_note", "own_approval")
  ON "write_off_requests" TO tably_app;--> statement-breakpoint
CREATE TRIGGER kitchen_reprints_immutable BEFORE UPDATE OR DELETE ON "kitchen_reprints"
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- What was asked never changes; a waiting request is answered once.
CREATE FUNCTION write_off_requests_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_answer text[] := ARRAY['status', 'decided_by_user_id', 'decided_by_membership_id', 'decided_by_name',
      'decided_at', 'decision_note', 'own_approval'];
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status <> 'waiting' THEN
        RAISE EXCEPTION 'a write-off request starts waiting' USING ERRCODE = 'insufficient_privilege';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.status = 'waiting' AND NEW.status <> 'waiting'
       AND (to_jsonb(NEW) - v_answer) = (to_jsonb(OLD) - v_answer) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a write-off request is answered once and never changed or deleted'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER write_off_requests_guard BEFORE INSERT OR UPDATE OR DELETE ON "write_off_requests"
  FOR EACH ROW EXECUTE FUNCTION write_off_requests_guard();--> statement-breakpoint

-- Undoing a record may also say which membership did it. The rest is as in 0065.
CREATE OR REPLACE FUNCTION bank_records_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_undo text[] := ARRAY['undone_at', 'undone_by_name', 'undone_reason', 'undone_by_membership_id'];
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

UPDATE roles SET permissions = array_append(permissions, 'reports:write_offs')
  WHERE is_system AND key IN ('owner', 'bookkeeper') AND NOT ('reports:write_offs' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'reports:kitchen_reprints')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('reports:kitchen_reprints' = ANY (permissions));--> statement-breakpoint
-- Roles of the business's own: whoever may agree to a write-off sees the register, and whoever may hire a bookkeeper has it to give.
UPDATE roles SET permissions = array_append(permissions, 'reports:write_offs')
  WHERE NOT is_system AND ('customers:write_off' = ANY (permissions) OR permissions @> ARRAY['staff:manage', 'finance:manage'])
    AND NOT ('reports:write_offs' = ANY (permissions));--> statement-breakpoint
-- Whoever may hire a manager may void items too.
UPDATE roles SET permissions = array_append(permissions, 'reports:kitchen_reprints')
  WHERE NOT is_system AND 'orders:void' = ANY (permissions) AND NOT ('reports:kitchen_reprints' = ANY (permissions));
