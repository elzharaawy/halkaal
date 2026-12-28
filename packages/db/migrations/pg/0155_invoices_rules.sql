-- Invoices (docs/phase-9-plan.md §7). No existing row changes but the roles' permissions; one account and one settings row
-- are added per business.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoices', 'invoice_lines', 'invoice_bills', 'credit_notes', 'credit_note_lines',
    'invoice_mails', 'invoice_settings', 'invoice_settings_changes']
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
GRANT UPDATE ON "invoices", "invoice_settings" TO tably_app;--> statement-breakpoint
GRANT DELETE ON "invoice_lines", "invoice_bills" TO tably_app;--> statement-breakpoint
GRANT UPDATE ("live") ON "invoice_bills" TO tably_app;--> statement-breakpoint
GRANT UPDATE ("status", "to_address") ON "invoice_mails" TO tably_app;--> statement-breakpoint
CREATE TRIGGER invoice_settings_changes_immutable BEFORE UPDATE OR DELETE ON "invoice_settings_changes"
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint
CREATE TRIGGER credit_notes_immutable BEFORE UPDATE OR DELETE ON "credit_notes"
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint
CREATE TRIGGER credit_note_lines_immutable BEFORE UPDATE OR DELETE ON "credit_note_lines"
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint

-- Numbers go up one by one, from a first number nobody changes once it was used.
CREATE FUNCTION invoice_settings_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'invoice settings are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.last_invoice_no IS NOT NULL OR NEW.last_credit_no IS NOT NULL THEN
        RAISE EXCEPTION 'invoice numbers go up one by one' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.business_id <> OLD.business_id OR NEW.org_id <> OLD.org_id THEN
      RAISE EXCEPTION 'invoice settings never move to another business' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.last_invoice_no IS NOT NULL AND NEW.first_number <> OLD.first_number THEN
      RAISE EXCEPTION 'the first number is fixed once an invoice was issued' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.last_invoice_no IS DISTINCT FROM OLD.last_invoice_no
        AND NEW.last_invoice_no IS DISTINCT FROM coalesce(OLD.last_invoice_no + 1, NEW.first_number))
       OR (NEW.last_credit_no IS DISTINCT FROM OLD.last_credit_no
        AND NEW.last_credit_no IS DISTINCT FROM coalesce(OLD.last_credit_no + 1, 1)) THEN
      RAISE EXCEPTION 'invoice numbers go up one by one' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER invoice_settings_guard BEFORE INSERT OR UPDATE OR DELETE ON "invoice_settings"
  FOR EACH ROW EXECUTE FUNCTION invoice_settings_guard();--> statement-breakpoint

-- A number taken is on an invoice or a credit note at commit: so there are no gaps.
CREATE FUNCTION invoice_numbers_used() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF (NEW.last_invoice_no IS DISTINCT FROM OLD.last_invoice_no AND NOT EXISTS (
          SELECT 1 FROM invoices WHERE business_id = NEW.business_id AND number = NEW.last_invoice_no))
       OR (NEW.last_credit_no IS DISTINCT FROM OLD.last_credit_no AND NOT EXISTS (
          SELECT 1 FROM credit_notes WHERE business_id = NEW.business_id AND number = NEW.last_credit_no)) THEN
      RAISE EXCEPTION 'an invoice number was taken and not used' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
  END
  $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoice_numbers_used AFTER UPDATE ON "invoice_settings"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_numbers_used();--> statement-breakpoint

-- A draft can change, be issued or be thrown away. After that a row never changes, but an invoice for bills can be
-- withdrawn, and a deleted customer's words go from a draft thrown away.
CREATE FUNCTION invoices_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_fixed text[] := ARRAY['id', 'org_id', 'business_id', 'kind', 'form_hash', 'created_by_user_id', 'created_by_name', 'created_at'];
    v_close text[] := ARRAY['status', 'closed_by_name', 'closed_at', 'closed_reason', 'updated_at'];
    v_words text[] := ARRAY['note', 'their_order_no', 'updated_at'];
    k text;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status <> 'draft' THEN
        RAISE EXCEPTION 'an invoice starts as a draft: only while it is one can it change' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
      IF OLD.status = 'draft' THEN
        FOREACH k IN ARRAY v_fixed LOOP
          IF to_jsonb(NEW) -> k IS DISTINCT FROM to_jsonb(OLD) -> k THEN
            RAISE EXCEPTION 'the % of an invoice never changes', k USING ERRCODE = 'restrict_violation';
          END IF;
        END LOOP;
        IF NEW.status = 'issued' AND NOT EXISTS (
          SELECT 1 FROM invoice_settings WHERE business_id = NEW.business_id AND last_invoice_no = NEW.number) THEN
          RAISE EXCEPTION 'invoice numbers go up one by one' USING ERRCODE = 'restrict_violation';
        END IF;
        RETURN NEW;
      END IF;
      IF OLD.status = 'issued' AND NEW.status = 'withdrawn' AND OLD.kind = 'bills'
         AND (to_jsonb(NEW) - v_close) = (to_jsonb(OLD) - v_close) THEN
        RETURN NEW;
      END IF;
      IF OLD.status = 'discarded' AND NEW.note IS NULL AND NEW.their_order_no IS NULL
         AND (to_jsonb(NEW) - v_words) = (to_jsonb(OLD) - v_words) THEN
        RETURN NEW;
      END IF;
    END IF;
    RAISE EXCEPTION 'an invoice never changes once it is issued, and is never deleted: a credit note corrects it'
      USING ERRCODE = 'restrict_violation';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER invoices_guard BEFORE INSERT OR UPDATE OR DELETE ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION invoices_guard();--> statement-breakpoint

CREATE FUNCTION invoice_parts_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_status text;
  BEGIN
    SELECT status INTO v_status FROM invoices
      WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END;
    IF TG_OP = 'UPDATE' THEN
      -- Its bills are free for another invoice.
      IF TG_TABLE_NAME = 'invoice_bills' AND v_status = 'withdrawn'
         AND (to_jsonb(NEW) - 'live') = (to_jsonb(OLD) - 'live')
         AND to_jsonb(NEW) -> 'live' = 'false'::jsonb THEN
        RETURN NEW;
      END IF;
    ELSIF v_status = 'draft' THEN
      RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    END IF;
    RAISE EXCEPTION 'what an invoice lists can change only while it is a draft' USING ERRCODE = 'restrict_violation';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER invoice_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION invoice_parts_guard();--> statement-breakpoint
CREATE TRIGGER invoice_bills_guard BEFORE INSERT OR UPDATE OR DELETE ON "invoice_bills"
  FOR EACH ROW EXECUTE FUNCTION invoice_parts_guard();--> statement-breakpoint

-- At commit an invoice lists as much as it says, and adds up to it; lines sell to revenue accounts of its business.
CREATE FUNCTION invoice_assert_parts(p_invoice uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  i record;
  n integer;
  net bigint;
  tax bigint;
  strays integer;
BEGIN
  SELECT business_id, kind, status, line_count, net_minor, tax_minor INTO i FROM invoices WHERE id = p_invoice;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), coalesce(sum(l.net_minor), 0), coalesce(sum(l.tax_minor), 0),
      count(*) FILTER (WHERE i.kind <> 'sale' OR a.business_id <> i.business_id OR a.type <> 'revenue')
    INTO n, net, tax, strays
    FROM invoice_lines l JOIN accounts a ON a.id = l.account_id WHERE l.invoice_id = p_invoice;
  IF i.kind = 'bills' THEN
    IF n > 0 THEN
      RAISE EXCEPTION 'invoice % is for bills and has typed lines', p_invoice USING ERRCODE = 'check_violation';
    END IF;
    SELECT count(*), coalesce(sum(b.net_minor), 0), coalesce(sum(b.tax_minor), 0),
        count(*) FILTER (WHERE o.business_id <> i.business_id OR b.live <> (i.status = 'issued'))
      INTO n, net, tax, strays
      FROM invoice_bills b JOIN orders o ON o.id = b.order_id WHERE b.invoice_id = p_invoice;
  ELSIF EXISTS (SELECT 1 FROM invoice_bills WHERE invoice_id = p_invoice) THEN
    strays := 1;
  END IF;
  IF n <> i.line_count OR net <> i.net_minor OR tax <> i.tax_minor OR strays > 0 THEN
    RAISE EXCEPTION 'invoice % does not add up: % parts of % and tax %, not % of % and %, % out of place',
      p_invoice, n, net, tax, i.line_count, i.net_minor, i.tax_minor, strays USING ERRCODE = 'check_violation';
  END IF;
END
$$;--> statement-breakpoint
CREATE FUNCTION invoice_check() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM invoice_assert_parts(NEW.id);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION invoice_part_check() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM invoice_assert_parts(CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoices_add_up AFTER INSERT OR UPDATE ON "invoices"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_check();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoice_lines_add_up AFTER INSERT OR DELETE ON "invoice_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_part_check();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoice_bills_add_up AFTER INSERT OR UPDATE OR DELETE ON "invoice_bills"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION invoice_part_check();--> statement-breakpoint

-- At commit a credit note adds up, is on an issued typed invoice, and all of them together give back no more than each line.
CREATE FUNCTION credit_note_assert(p_note uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  c record;
  n integer;
  net bigint;
  tax bigint;
  strays integer;
BEGIN
  SELECT cn.*, i.kind, i.status, i.business_id AS invoice_business, i.entry_date AS invoice_day INTO c
    FROM credit_notes cn JOIN invoices i ON i.id = cn.invoice_id WHERE cn.id = p_note;
  SELECT count(*), coalesce(sum(x.net_minor), 0), coalesce(sum(x.tax_minor), 0), count(*) FILTER (WHERE l.invoice_id <> c.invoice_id)
    INTO n, net, tax, strays
    FROM credit_note_lines x JOIN invoice_lines l ON l.id = x.invoice_line_id WHERE x.credit_note_id = p_note;
  IF c.kind <> 'sale' OR c.status <> 'issued' OR c.invoice_business <> c.business_id OR c.entry_date < c.invoice_day OR strays > 0 THEN
    RAISE EXCEPTION 'credit note % is not for an issued invoice of its own lines', p_note USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM invoice_lines l JOIN credit_note_lines x ON x.invoice_line_id = l.id
    WHERE l.invoice_id = c.invoice_id
    GROUP BY l.id
    HAVING sum(x.qty_milli) > l.qty_milli OR sum(x.net_minor) > l.net_minor OR sum(x.tax_minor) > l.tax_minor) THEN
    RAISE EXCEPTION 'credit notes give back more than the invoice' USING ERRCODE = 'check_violation';
  END IF;
  IF n <> c.line_count OR net <> c.net_minor OR tax <> c.tax_minor THEN
    RAISE EXCEPTION 'credit note % does not add up', p_note USING ERRCODE = 'check_violation';
  END IF;
END
$$;--> statement-breakpoint
CREATE FUNCTION credit_note_check() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM credit_note_assert(NEW.id);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION credit_note_line_check() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM credit_note_assert(NEW.credit_note_id);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER credit_notes_add_up AFTER INSERT ON "credit_notes"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION credit_note_check();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER credit_note_lines_add_up AFTER INSERT ON "credit_note_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION credit_note_line_check();--> statement-breakpoint

-- To whom something was sent stays, but for the address of somebody who asked to be deleted. One that failed may be tried again.
CREATE FUNCTION invoice_mails_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_may text[] := ARRAY['status', 'to_address'];
  BEGIN
    IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - v_may) = (to_jsonb(OLD) - v_may)
       AND (NEW.to_address IS NULL OR NEW.to_address IS NOT DISTINCT FROM OLD.to_address)
       AND (NEW.status = OLD.status OR OLD.status = 'sending' OR (OLD.status = 'failed' AND NEW.status = 'sending')) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'who an invoice was sent to never changes' USING ERRCODE = 'restrict_violation';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER invoice_mails_guard BEFORE UPDATE OR DELETE ON "invoice_mails"
  FOR EACH ROW EXECUTE FUNCTION invoice_mails_guard();--> statement-breakpoint

-- The rollup job counts invoices and credit notes too. The rest is as in 0056.
CREATE OR REPLACE FUNCTION sales_rollup_targets(p_since date)
  RETURNS TABLE (org_id uuid, location_id uuid, day date)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT e.org_id, e.location_id, e.day
    FROM (
      SELECT je.org_id, je.location_id, je.entry_date AS day, count(*)::int AS n
      FROM journal_entries je
      WHERE je.source_type IN ('order', 'refund', 'invoice', 'credit_note')
        AND je.location_id IS NOT NULL AND je.entry_date >= p_since
      GROUP BY 1, 2, 3
    ) e
    LEFT JOIN daily_sales_rollups r ON r.location_id = e.location_id AND r.day = e.day
    WHERE r.entries IS DISTINCT FROM e.n
    ORDER BY 1, 2, 3
  $$;--> statement-breakpoint
-- The hourly check runs for a business with invoices too, stock or not. Ids only, as before (0137).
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
    ORDER BY 1, 2
  $$;--> statement-breakpoint

-- What typed invoices sell. A 4020 a business already uses for something else is left as it is, and then not proposed.
WITH added AS (
  INSERT INTO "accounts" ("org_id", "business_id", "code", "name", "type", "currency")
  SELECT a."org_id", a."business_id", '4020', 'Catering and invoices', 'revenue'::account_type, a."currency"
  FROM "accounts" a WHERE a."code" = '4000'
  ON CONFLICT ("business_id", "code") DO NOTHING
  RETURNING "id", "business_id"
)
INSERT INTO "invoice_settings" ("business_id", "org_id", "account_id")
SELECT b."id", b."org_id", added."id" FROM "businesses" b LEFT JOIN added ON added."business_id" = b."id";--> statement-breakpoint

-- Owners do it all, managers make invoices, bookkeepers read them (the seed writes system roles again).
UPDATE roles SET permissions = array_append(permissions, 'invoices:view')
  WHERE is_system AND key IN ('owner', 'manager', 'bookkeeper') AND NOT ('invoices:view' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'invoices:manage')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('invoices:manage' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'invoices:credit')
  WHERE is_system AND key = 'owner' AND NOT ('invoices:credit' = ANY (permissions));--> statement-breakpoint
-- Roles of the business's own: who looks after customers makes invoices, who agrees to write-offs makes credit notes, and
-- who may hire a bookkeeper has what a bookkeeper has.
UPDATE roles SET permissions = array_append(permissions, 'invoices:manage')
  WHERE NOT is_system AND 'customers:manage' = ANY (permissions) AND NOT ('invoices:manage' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'invoices:credit')
  WHERE NOT is_system AND 'customers:write_off' = ANY (permissions) AND NOT ('invoices:credit' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'invoices:view')
  WHERE NOT is_system AND (permissions && ARRAY['invoices:manage', 'invoices:credit'] OR permissions @> ARRAY['staff:manage', 'finance:manage'])
    AND NOT ('invoices:view' = ANY (permissions));
