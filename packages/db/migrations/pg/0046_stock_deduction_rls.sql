-- Row-level security for the sales that could not deduct (same policy as every tenant table). Insert-only.
ALTER TABLE "stock_deduction_issues" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_deduction_issues" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "stock_deduction_issues"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
REVOKE ALL ON "stock_deduction_issues" FROM tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "stock_deduction_issues" TO tably_app;--> statement-breakpoint
CREATE FUNCTION stock_deduction_issues_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock deduction issues are a record: they cannot be changed'
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER stock_deduction_issues_immutable
  BEFORE UPDATE OR DELETE ON stock_deduction_issues
  FOR EACH ROW EXECUTE FUNCTION stock_deduction_issues_forbid_mutation();
