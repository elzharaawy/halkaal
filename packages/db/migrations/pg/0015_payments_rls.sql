-- Row-level security for payments (same policy as every tenant table). The app may only add
-- payments: a payment is a record of money received and is never changed or deleted.
ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "payments"
  USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id());--> statement-breakpoint
GRANT SELECT, INSERT ON "payments" TO tably_app;
