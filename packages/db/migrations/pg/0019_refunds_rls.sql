-- Row-level security for refund lines (same policy as every tenant table). Like payments they are
-- records of money given back: the app may only add them, and a trigger refuses changes.
ALTER TABLE "refund_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "refund_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "refund_lines"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT ON "refund_lines" TO tably_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON "refund_lines" FROM tably_app;--> statement-breakpoint
CREATE TRIGGER refund_lines_immutable
  BEFORE UPDATE OR DELETE ON refund_lines
  FOR EACH ROW EXECUTE FUNCTION payments_forbid_mutation();
