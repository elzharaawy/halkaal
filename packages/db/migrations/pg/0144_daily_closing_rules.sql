-- Daily closing (docs/phase-8-plan.md §8). A cancelled count is history, like a posted one, and a closing keeps its day.
CREATE OR REPLACE FUNCTION stock_counts_forbid_posted_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('posted', 'cancelled') THEN
    RAISE EXCEPTION '% stock counts cannot be changed', OLD.status USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.closing_day IS DISTINCT FROM OLD.closing_day OR NEW.place_id IS DISTINCT FROM OLD.place_id THEN
    RAISE EXCEPTION 'a stock count keeps its day and its place' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION stock_count_lines_forbid_posted_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  parent_status text;
BEGIN
  SELECT status INTO parent_status FROM stock_counts
    WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.count_id ELSE OLD.count_id END;
  IF parent_status IN ('posted', 'cancelled') THEN
    RAISE EXCEPTION 'the lines of a % stock count cannot be changed', parent_status USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
-- Its own permission: owners, managers, and the roles owners made themselves that may already change stock items.
UPDATE roles SET permissions = array_append(permissions, 'inventory:closing')
  WHERE (is_system AND key IN ('owner', 'manager') OR NOT is_system AND 'inventory:manage' = ANY (permissions))
    AND 'inventory:count' = ANY (permissions)
    AND NOT ('inventory:closing' = ANY (permissions));
