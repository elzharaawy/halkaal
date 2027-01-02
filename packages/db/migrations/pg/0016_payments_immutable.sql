-- Payments are records of money received: never changed or deleted (refunds will be their own rows).
-- Default privileges grant UPDATE/DELETE on new tables, so take them back, and guard with a trigger
-- that also stops the owner role.
REVOKE UPDATE, DELETE ON "payments" FROM tably_app;--> statement-breakpoint
CREATE FUNCTION payments_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payments are immutable: record a refund instead'
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER payments_immutable
  BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION payments_forbid_mutation();
