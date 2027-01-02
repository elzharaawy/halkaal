-- Phase 5 slice 4: system accounts and account guards.
--
-- System accounts (decision 5) are fed only by Tably's own flows: card clearing 1010, cash in transit 1020,
-- inventory 1200-1220 and tips payable 2200. Manual entries cannot touch them; HQ cannot rename or archive them.
UPDATE "accounts" SET "is_system" = true
WHERE "code" IN ('1010', '1020', '1200', '1210', '1220', '2200');--> statement-breakpoint

-- Accounts are never deleted (entries point at them): archive instead.
REVOKE DELETE ON "accounts" FROM tably_app;--> statement-breakpoint

-- A posted line keeps its meaning: an account's code and type never change, and a system account keeps its
-- name, stays active and stays a system account.
CREATE FUNCTION accounts_guard() RETURNS trigger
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
    RETURN NEW;
  END
  $$;--> statement-breakpoint

CREATE TRIGGER accounts_guard
  BEFORE UPDATE ON "accounts"
  FOR EACH ROW EXECUTE FUNCTION accounts_guard();
