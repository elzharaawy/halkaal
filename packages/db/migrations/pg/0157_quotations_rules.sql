-- Quotations (docs/phase-9-plan.md §7.12). No existing row changes but the roles' permissions.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['quotations', 'quotation_versions', 'quotation_lines', 'quotation_answers', 'quotation_mails']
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
GRANT UPDATE ON "quotations", "quotation_versions" TO tably_app;--> statement-breakpoint
GRANT DELETE ON "quotation_versions", "quotation_lines" TO tably_app;--> statement-breakpoint
GRANT UPDATE ("name", "reason") ON "quotation_answers" TO tably_app;--> statement-breakpoint
GRANT UPDATE ("status", "to_address") ON "quotation_mails" TO tably_app;--> statement-breakpoint

-- Quotations are numbered like invoices, one by one.
ALTER TABLE "invoice_settings" ADD CONSTRAINT "invoice_settings_quotation_check" CHECK (coalesce("last_quotation_no", 1) >= 1);--> statement-breakpoint
CREATE OR REPLACE FUNCTION invoice_settings_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'invoice settings are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF TG_OP = 'INSERT' THEN
      IF NEW.last_invoice_no IS NOT NULL OR NEW.last_credit_no IS NOT NULL OR NEW.last_quotation_no IS NOT NULL THEN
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
        AND NEW.last_credit_no IS DISTINCT FROM coalesce(OLD.last_credit_no + 1, 1))
       OR (NEW.last_quotation_no IS DISTINCT FROM OLD.last_quotation_no
        AND NEW.last_quotation_no IS DISTINCT FROM coalesce(OLD.last_quotation_no + 1, 1)) THEN
      RAISE EXCEPTION 'invoice numbers go up one by one' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION invoice_numbers_used() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF (NEW.last_invoice_no IS DISTINCT FROM OLD.last_invoice_no AND NOT EXISTS (
          SELECT 1 FROM invoices WHERE business_id = NEW.business_id AND number = NEW.last_invoice_no))
       OR (NEW.last_credit_no IS DISTINCT FROM OLD.last_credit_no AND NOT EXISTS (
          SELECT 1 FROM credit_notes WHERE business_id = NEW.business_id AND number = NEW.last_credit_no))
       OR (NEW.last_quotation_no IS DISTINCT FROM OLD.last_quotation_no AND NOT EXISTS (
          SELECT 1 FROM quotations WHERE business_id = NEW.business_id AND number = NEW.last_quotation_no)) THEN
      RAISE EXCEPTION 'an invoice number was taken and not used' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
  END
  $$;--> statement-breakpoint

-- Which quotation an invoice comes from never changes.
CREATE FUNCTION invoice_quotation_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    RAISE EXCEPTION 'the quotation of an invoice never changes' USING ERRCODE = 'restrict_violation';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER invoice_quotation_guard BEFORE UPDATE ON "invoices"
  FOR EACH ROW WHEN (NEW.quotation_id IS DISTINCT FROM OLD.quotation_id)
  EXECUTE FUNCTION invoice_quotation_guard();--> statement-breakpoint

-- A draft can be sent or thrown away, a sent one withdrawn; then it stays. Once it has a number, for whom and where are fixed.
CREATE FUNCTION quotations_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_fixed text[] := ARRAY['id', 'org_id', 'business_id', 'form_hash', 'created_by_user_id', 'created_by_name', 'created_at'];
    k text;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status <> 'draft' THEN
        RAISE EXCEPTION 'a quotation starts as a draft' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' OR OLD.status IN ('withdrawn', 'discarded') OR (OLD.status = 'sent' AND NEW.status IN ('draft', 'discarded')) THEN
      RAISE EXCEPTION 'a quotation that was sent or closed stays on record' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.number IS NOT NULL THEN
      v_fixed := v_fixed || ARRAY['number', 'customer_id', 'location_id'];
    ELSIF NEW.number IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM invoice_settings WHERE business_id = NEW.business_id AND last_quotation_no = NEW.number) THEN
      RAISE EXCEPTION 'quotation numbers go up one by one' USING ERRCODE = 'restrict_violation';
    END IF;
    FOREACH k IN ARRAY v_fixed LOOP
      IF to_jsonb(NEW) -> k IS DISTINCT FROM to_jsonb(OLD) -> k THEN
        RAISE EXCEPTION 'the % of this quotation never changes', k USING ERRCODE = 'restrict_violation';
      END IF;
    END LOOP;
    RETURN NEW;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER quotations_guard BEFORE INSERT OR UPDATE OR DELETE ON "quotations"
  FOR EACH ROW EXECUTE FUNCTION quotations_guard();--> statement-breakpoint

-- A version changes only until it is sent. After that only a deleted customer's words go.
CREATE FUNCTION quotation_versions_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  DECLARE
    v_words text[] := ARRAY['note', 'printed', 'exempt_reason', 'exempt_certificate'];
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.sent_at IS NOT NULL OR NOT EXISTS (
        SELECT 1 FROM quotations WHERE id = NEW.quotation_id AND status IN ('draft', 'sent')) THEN
        RAISE EXCEPTION 'a version starts unsent, on an open quotation' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.sent_at IS NULL THEN
      IF TG_OP = 'DELETE' THEN
        RETURN OLD;
      END IF;
      IF NEW.quotation_id = OLD.quotation_id AND NEW.version_no = OLD.version_no AND NEW.org_id = OLD.org_id THEN
        RETURN NEW;
      END IF;
    ELSIF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - v_words) = (to_jsonb(OLD) - v_words)
      AND NEW.note IS NULL AND NEW.printed IS NULL AND NEW.exempt_reason IS NULL AND NEW.exempt_certificate IS NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'what was sent never changes: make a new version' USING ERRCODE = 'restrict_violation';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER quotation_versions_guard BEFORE INSERT OR UPDATE OR DELETE ON "quotation_versions"
  FOR EACH ROW EXECUTE FUNCTION quotation_versions_guard();--> statement-breakpoint

CREATE FUNCTION quotation_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' OR EXISTS (
      SELECT 1 FROM quotation_versions
      WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END AND sent_at IS NOT NULL) THEN
      RAISE EXCEPTION 'what was sent never changes: make a new version' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END
  $$;--> statement-breakpoint
CREATE TRIGGER quotation_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "quotation_lines"
  FOR EACH ROW EXECUTE FUNCTION quotation_lines_guard();--> statement-breakpoint

-- At commit a version's lines add up to it, and sell to revenue accounts of its business.
CREATE FUNCTION quotation_assert_lines(p_version uuid) RETURNS void
  LANGUAGE plpgsql AS $$
DECLARE
  v record;
  n integer;
  net bigint;
  tax bigint;
  strays integer;
BEGIN
  SELECT x.line_count, x.net_minor, x.tax_minor, q.business_id INTO v
    FROM quotation_versions x JOIN quotations q ON q.id = x.quotation_id WHERE x.id = p_version;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT count(*), coalesce(sum(l.net_minor), 0), coalesce(sum(l.tax_minor), 0),
      count(*) FILTER (WHERE a.business_id <> v.business_id OR a.type <> 'revenue')
    INTO n, net, tax, strays
    FROM quotation_lines l JOIN accounts a ON a.id = l.account_id WHERE l.version_id = p_version;
  IF n <> v.line_count OR net <> v.net_minor OR tax <> v.tax_minor OR strays > 0 THEN
    RAISE EXCEPTION 'quotation version % does not add up', p_version USING ERRCODE = 'check_violation';
  END IF;
END
$$;--> statement-breakpoint
CREATE FUNCTION quotation_version_check() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM quotation_assert_lines(NEW.id);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE FUNCTION quotation_line_check() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM quotation_assert_lines(CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END);
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER quotation_versions_add_up AFTER INSERT OR UPDATE ON "quotation_versions"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION quotation_version_check();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER quotation_lines_add_up AFTER INSERT OR DELETE ON "quotation_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION quotation_line_check();--> statement-breakpoint

-- An answer is to the last version sent of an open quotation, and stays. Only a deleted customer's words go.
CREATE FUNCTION quotation_answers_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NOT EXISTS (
        SELECT 1 FROM quotation_versions v JOIN quotations q ON q.id = v.quotation_id
        WHERE v.id = NEW.version_id AND q.id = NEW.quotation_id AND q.status = 'sent' AND v.sent_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM quotation_versions n WHERE n.quotation_id = q.id AND n.version_no > v.version_no)) THEN
        RAISE EXCEPTION 'an answer is to the last version sent' USING ERRCODE = 'restrict_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.name IS NULL AND NEW.reason IS NULL
       AND (to_jsonb(NEW) - ARRAY['name', 'reason']) = (to_jsonb(OLD) - ARRAY['name', 'reason']) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'an answer to a quotation never changes' USING ERRCODE = 'restrict_violation';
  END
  $$;--> statement-breakpoint
CREATE TRIGGER quotation_answers_guard BEFORE INSERT OR UPDATE OR DELETE ON "quotation_answers"
  FOR EACH ROW EXECUTE FUNCTION quotation_answers_guard();--> statement-breakpoint

-- At commit a yes has its draft invoice, and an invoice made from a quotation has its yes and the same customer's venue.
CREATE FUNCTION quotation_yes_check() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  q uuid := NEW.quotation_id;
BEGIN
  IF q IS NOT NULL AND (TG_TABLE_NAME = 'invoices' OR to_jsonb(NEW) ->> 'answer' = 'yes')
     AND NOT EXISTS (
       SELECT 1 FROM quotation_answers a JOIN invoices i ON i.quotation_id = a.quotation_id
       JOIN quotations x ON x.id = a.quotation_id
       WHERE a.quotation_id = q AND a.answer = 'yes' AND i.kind = 'sale' AND i.business_id = x.business_id) THEN
    RAISE EXCEPTION 'a yes to quotation % makes one draft invoice', q USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER quotation_answers_invoice AFTER INSERT ON "quotation_answers"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION quotation_yes_check();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER invoices_quotation AFTER INSERT ON "invoices"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION quotation_yes_check();--> statement-breakpoint

-- The customer's page: the ids behind a secret link, nothing else. A withdrawn quotation has none.
CREATE FUNCTION public_quotation_by_token(p_token_hash text)
  RETURNS TABLE (org_id uuid, quotation_id uuid, version_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
    SELECT v.org_id, v.quotation_id, v.id FROM quotation_versions v JOIN quotations q ON q.id = v.quotation_id
    WHERE v.token_hash = p_token_hash AND q.status = 'sent'
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public_quotation_by_token(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public_quotation_by_token(text) TO tably_app;--> statement-breakpoint

-- Who gets the page: owners and managers, and the business's own roles that change customers.
UPDATE roles SET permissions = array_append(permissions, 'quotations:manage')
  WHERE is_system AND key IN ('owner', 'manager') AND NOT ('quotations:manage' = ANY (permissions));--> statement-breakpoint
UPDATE roles SET permissions = array_append(permissions, 'quotations:manage')
  WHERE NOT is_system AND 'customers:manage' = ANY (permissions) AND NOT ('quotations:manage' = ANY (permissions));
