-- Fixed assets (docs/phase-9-plan.md §10). No existing balance, entry, bill or expense changes: the roles' permissions do,
-- and every business gets four accounts, empty but for an account 1500 it had already.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fixed_assets', 'depreciation_runs', 'asset_depreciation', 'asset_disposals', 'asset_changes']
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
  FOREACH t IN ARRAY ARRAY['depreciation_runs', 'asset_depreciation', 'asset_changes']
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation()',
      t || '_immutable', t
    );
  END LOOP;
END
$$;--> statement-breakpoint
GRANT UPDATE ("name", "kind", "note", "undone_at", "undone_on", "undone_by_name", "undone_by_membership_id", "undone_reason")
  ON "fixed_assets" TO tably_app;--> statement-breakpoint
GRANT UPDATE ("undone_at", "undone_on", "undone_by_name", "undone_by_membership_id", "undone_reason")
  ON "asset_disposals" TO tably_app;--> statement-breakpoint

-- An asset's money, days and venue never change. Undone once, and not while it is sold; then nothing changes any more.
CREATE FUNCTION fixed_assets_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_words text[] := ARRAY['name', 'kind', 'note'];
    v_undo text[] := ARRAY['undone_at', 'undone_on', 'undone_by_name', 'undone_by_membership_id', 'undone_reason'];
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.undone_at IS NOT NULL THEN
        RAISE EXCEPTION 'an asset starts in use' USING ERRCODE = 'insufficient_privilege';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.undone_at IS NULL THEN
      IF (to_jsonb(NEW) - v_words) = (to_jsonb(OLD) - v_words) THEN
        RETURN NEW;
      END IF;
      IF NEW.undone_at IS NOT NULL AND (to_jsonb(NEW) - v_undo) = (to_jsonb(OLD) - v_undo) THEN
        IF EXISTS (SELECT 1 FROM asset_disposals d WHERE d.asset_id = NEW.id AND d.undone_at IS NULL) THEN
          RAISE EXCEPTION 'an asset that was sold is not undone' USING ERRCODE = 'insufficient_privilege';
        END IF;
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'an asset is undone once and never deleted, and its money never changes'
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER fixed_assets_guard BEFORE INSERT OR UPDATE OR DELETE ON "fixed_assets"
  FOR EACH ROW EXECUTE FUNCTION fixed_assets_guard();--> statement-breakpoint

CREATE FUNCTION asset_disposals_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_undo text[] := ARRAY['undone_at', 'undone_on', 'undone_by_name', 'undone_by_membership_id', 'undone_reason'];
    v_asset fixed_assets%ROWTYPE;
    v_lost bigint;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      SELECT * INTO v_asset FROM fixed_assets f WHERE f.id = NEW.asset_id;
      SELECT coalesce(sum(m.amount_minor), 0) INTO v_lost FROM asset_depreciation m WHERE m.asset_id = NEW.asset_id;
      IF NEW.undone_at IS NOT NULL OR v_asset.undone_at IS NOT NULL OR v_asset.business_id <> NEW.business_id
         OR NEW.cost_minor <> v_asset.cost_minor OR NEW.lost_minor <> v_asset.lost_before_minor + v_lost THEN
        RAISE EXCEPTION 'an asset in use is sold with what it cost and what it has lost'
          USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.undone_at IS NULL AND NEW.undone_at IS NOT NULL
       AND (to_jsonb(NEW) - v_undo) = (to_jsonb(OLD) - v_undo) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'a sale is undone once and never deleted' USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER asset_disposals_guard BEFORE INSERT OR UPDATE OR DELETE ON "asset_disposals"
  FOR EACH ROW EXECUTE FUNCTION asset_disposals_guard();--> statement-breakpoint

-- A month of an asset: in order, only while it is in use, and never more than there is to lose.
CREATE FUNCTION asset_depreciation_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_asset fixed_assets%ROWTYPE;
    v_run depreciation_runs%ROWTYPE;
    v_count integer;
    v_lost bigint;
  BEGIN
    SELECT * INTO v_asset FROM fixed_assets f WHERE f.id = NEW.asset_id;
    SELECT * INTO v_run FROM depreciation_runs r WHERE r.id = NEW.run_id;
    SELECT count(*), coalesce(sum(m.amount_minor), 0) INTO v_count, v_lost
      FROM asset_depreciation m WHERE m.asset_id = NEW.asset_id;
    IF v_asset.undone_at IS NOT NULL
       OR EXISTS (SELECT 1 FROM asset_disposals d WHERE d.asset_id = NEW.asset_id AND d.undone_at IS NULL) THEN
      RAISE EXCEPTION 'an asset loses value only while it is in use' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.n <> v_count + 1 OR NEW.n > v_asset.months
       OR NEW.month <> to_char(to_date(v_asset.first_month, 'YYYY-MM') + make_interval(months => NEW.n - 1), 'YYYY-MM')
       OR v_run.month <> NEW.month OR v_run.location_id <> v_asset.location_id
       OR v_run.business_id <> NEW.business_id OR v_asset.business_id <> NEW.business_id THEN
      RAISE EXCEPTION 'the months of an asset follow each other, each once' USING ERRCODE = 'check_violation';
    END IF;
    IF v_lost + NEW.amount_minor > v_asset.cost_minor - v_asset.lost_before_minor - v_asset.end_value_minor
       OR (NEW.n = v_asset.months
           AND v_lost + NEW.amount_minor <> v_asset.cost_minor - v_asset.lost_before_minor - v_asset.end_value_minor) THEN
      RAISE EXCEPTION 'an asset ends at its value at the end' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER asset_depreciation_guard BEFORE INSERT ON "asset_depreciation"
  FOR EACH ROW EXECUTE FUNCTION asset_depreciation_guard();--> statement-breakpoint

-- At the end of the transaction a run is what its assets lost, and its entry is the run.
CREATE FUNCTION depreciation_runs_add_up() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_assets bigint;
    v_booked bigint;
  BEGIN
    SELECT coalesce(sum(m.amount_minor), 0) INTO v_assets FROM asset_depreciation m WHERE m.run_id = NEW.id;
    SELECT coalesce(sum(l.debit_minor), 0) INTO v_booked FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.business_id = NEW.business_id AND e.source_type = 'depreciation' AND e.source_id = NEW.id::text;
    IF v_assets <> NEW.total_minor OR v_booked <> NEW.total_minor THEN
      RAISE EXCEPTION 'depreciation of %: % for the assets, % in the books, not %', NEW.month, v_assets, v_booked, NEW.total_minor
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
  END
  $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER depreciation_runs_add_up AFTER INSERT ON "depreciation_runs"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION depreciation_runs_add_up();--> statement-breakpoint

-- What Tably uses an account for never changes, and such an account stays active.
CREATE OR REPLACE FUNCTION accounts_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF NEW.code <> OLD.code OR NEW.type <> OLD.type OR NEW.business_id <> OLD.business_id THEN
      RAISE EXCEPTION 'account % cannot change its code, type or business', OLD.code
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.is_system AND (NEW.name <> OLD.name OR NOT NEW.is_active OR NOT NEW.is_system) THEN
      RAISE EXCEPTION 'system account % cannot be renamed, archived or unmarked', OLD.code
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.purpose IS NOT NULL AND (NEW.purpose IS DISTINCT FROM OLD.purpose OR NOT NEW.is_active) THEN
      RAISE EXCEPTION 'account % is used for fixed assets: it stays as it is', OLD.code
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint

-- The four accounts of every business. Codes never change, so where one is taken Tably takes the next free number. A
-- business's own 1500 that is called equipment or furniture is used as it is: what is on it can be registered.
DO $$
DECLARE
  b record;
  a record;
  v_code text;
BEGIN
  UPDATE accounts SET purpose = 'asset_cost'
    WHERE code = '1500' AND type = 'asset' AND is_active AND purpose IS NULL
      AND name ~* '(equip|furni|fixed asset|machine|fixture)';
  FOR b IN SELECT org_id, business_id, currency FROM accounts WHERE code = '1000'
  LOOP
    FOR a IN SELECT * FROM (VALUES
      (1500, 'Equipment and furniture', 'asset', 'asset_cost', false, 'investing'),
      (1590, 'Accumulated depreciation', 'asset', 'asset_lost', true, 'investing'),
      (6700, 'Depreciation', 'expense', 'asset_expense', false, NULL),
      (6710, 'Gain or loss on assets sold', 'expense', 'asset_result', false, 'investing')
    ) AS v (code, name, type, purpose, is_system, cash_flow)
    LOOP
      CONTINUE WHEN EXISTS (SELECT 1 FROM accounts x WHERE x.business_id = b.business_id AND x.purpose = a.purpose);
      SELECT n::text INTO v_code FROM generate_series(a.code, a.code + 9) n
        WHERE NOT EXISTS (SELECT 1 FROM accounts x WHERE x.business_id = b.business_id AND x.code = n::text)
        ORDER BY n LIMIT 1;
      CONTINUE WHEN v_code IS NULL;
      INSERT INTO accounts (org_id, business_id, code, name, type, currency, is_system, purpose, cash_flow)
        VALUES (b.org_id, b.business_id, v_code, a.name, a.type::account_type, b.currency, a.is_system, a.purpose, a.cash_flow);
    END LOOP;
  END LOOP;
END
$$;--> statement-breakpoint

-- For the job: the businesses that have an asset with months to come (ids only).
CREATE FUNCTION fixed_asset_targets() RETURNS TABLE (org_id uuid, business_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT DISTINCT f.org_id, f.business_id FROM fixed_assets f
    WHERE f.undone_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM asset_disposals d WHERE d.asset_id = f.id AND d.undone_at IS NULL)
      AND f.months > (SELECT count(*) FROM asset_depreciation m WHERE m.asset_id = f.id)
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION fixed_asset_targets() FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION fixed_asset_targets() TO tably_app;--> statement-breakpoint

-- The hourly check looks at them too.
CREATE OR REPLACE FUNCTION stock_reconcile_targets()
  RETURNS TABLE (org_id uuid, business_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT l.org_id, l.business_id FROM stock_levels l
    UNION
    SELECT b.org_id, b.business_id FROM supplier_bills b
    UNION
    SELECT i.org_id, i.business_id FROM invoices i WHERE i.number IS NOT NULL
    UNION
    SELECT f.org_id, f.business_id FROM fixed_assets f
    ORDER BY 1, 2
  $$;--> statement-breakpoint

-- Whoever may hire a bookkeeper has these to give.
UPDATE roles SET permissions = permissions || ARRAY['assets:view', 'assets:manage']
  WHERE (is_system AND key IN ('owner', 'bookkeeper') OR NOT is_system AND permissions @> ARRAY['staff:manage', 'finance:manage'])
    AND NOT ('assets:view' = ANY (permissions));
