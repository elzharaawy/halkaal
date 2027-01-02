-- Journal entry numbers: sequential and gapless per business (JE-000123).
--
-- A new entry gets its number when its transaction commits (a deferred trigger), from journal_counters. The counter
-- row is then locked only for the last instant of the posting, after every other lock the transaction takes, so
-- numbering adds no deadlock; a rolled-back entry never takes a number. Numbers follow commit order.

-- Existing entries, in the order they were posted. The immutability trigger is replaced below; until then it
-- is off for this one statement, inside the migration's transaction.
ALTER TABLE "journal_entries" DISABLE TRIGGER journal_entries_immutable;--> statement-breakpoint
UPDATE "journal_entries" e SET "entry_no" = n.no
FROM (
  SELECT "id", row_number() OVER (PARTITION BY "business_id" ORDER BY "posted_at", "id") AS no
  FROM "journal_entries"
) n
WHERE n."id" = e."id";--> statement-breakpoint
ALTER TABLE "journal_entries" ENABLE TRIGGER journal_entries_immutable;--> statement-breakpoint

INSERT INTO "journal_counters" ("business_id", "org_id", "last_no")
SELECT "business_id", "org_id", max("entry_no") FROM "journal_entries" GROUP BY "business_id", "org_id";--> statement-breakpoint

ALTER TABLE "journal_counters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "journal_counters" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "journal_counters"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
-- Only the numbering trigger (owner rights) writes counters.
REVOKE INSERT, UPDATE, DELETE ON "journal_counters" FROM tably_app;--> statement-breakpoint

-- Whatever an insert says, an entry starts without a number.
CREATE FUNCTION journal_entries_unnumbered() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    NEW.entry_no := NULL;
    RETURN NEW;
  END
  $$;--> statement-breakpoint

CREATE TRIGGER journal_entries_unnumbered
  BEFORE INSERT ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION journal_entries_unnumbered();--> statement-breakpoint

CREATE FUNCTION journal_entries_number() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $$
  DECLARE
    v_no integer;
  BEGIN
    -- The entry may have been rolled back to a savepoint, or numbered already.
    IF NOT EXISTS (SELECT 1 FROM journal_entries WHERE id = NEW.id AND entry_no IS NULL) THEN
      RETURN NULL;
    END IF;
    INSERT INTO journal_counters (business_id, org_id, last_no)
    VALUES (NEW.business_id, NEW.org_id, 1)
    ON CONFLICT (business_id) DO UPDATE SET last_no = journal_counters.last_no + 1
    RETURNING last_no INTO v_no;
    UPDATE journal_entries SET entry_no = v_no WHERE id = NEW.id;
    RETURN NULL;
  END
  $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION journal_entries_number() FROM PUBLIC;--> statement-breakpoint

-- Created after the balance triggers, so it fires after them at commit.
CREATE CONSTRAINT TRIGGER journal_entries_number
  AFTER INSERT ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entries_number();--> statement-breakpoint

-- Posted entries stay immutable; the one change allowed is the numbering trigger giving an entry its number.
CREATE FUNCTION journal_entries_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.entry_no IS NULL AND NEW.entry_no IS NOT NULL
       AND (to_jsonb(NEW) - 'entry_no') = (to_jsonb(OLD) - 'entry_no') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '% rows are immutable: post a reversing entry instead', TG_TABLE_NAME
      USING ERRCODE = 'insufficient_privilege';
  END
  $$;--> statement-breakpoint

DROP TRIGGER journal_entries_immutable ON "journal_entries";--> statement-breakpoint
CREATE TRIGGER journal_entries_immutable
  BEFORE UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION journal_entries_forbid_mutation();
