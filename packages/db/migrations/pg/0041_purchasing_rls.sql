-- Row-level security for the purchasing tables (same policy as every tenant table), then who may change what.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'purchase_orders', 'purchase_order_lines', 'goods_receipts', 'goods_receipt_lines',
    'supplier_bills', 'supplier_payments'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = app_current_org_id()) WITH CHECK (org_id = app_current_org_id())',
      t
    );
    EXECUTE format('REVOKE ALL ON %I FROM tably_app', t);
  END LOOP;
END
$$;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON "purchase_orders" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "purchase_order_lines" TO tably_app;--> statement-breakpoint
-- What arrived, what is owed and what was paid are history: insert-only. A mistake is a new row.
GRANT SELECT, INSERT ON "goods_receipts" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "goods_receipt_lines" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "supplier_bills" TO tably_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "supplier_payments" TO tably_app;--> statement-breakpoint
CREATE FUNCTION purchasing_forbid_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows cannot be changed or deleted: add a new row instead', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END
$$;--> statement-breakpoint
CREATE TRIGGER goods_receipts_immutable BEFORE UPDATE OR DELETE ON goods_receipts
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint
CREATE TRIGGER goods_receipt_lines_immutable BEFORE UPDATE OR DELETE ON goods_receipt_lines
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint
CREATE TRIGGER supplier_bills_immutable BEFORE UPDATE OR DELETE ON supplier_bills
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint
CREATE TRIGGER supplier_payments_immutable BEFORE UPDATE OR DELETE ON supplier_payments
  FOR EACH ROW EXECUTE FUNCTION purchasing_forbid_mutation();--> statement-breakpoint
-- The lines of an order are editable while it is a draft; once it is sent they are what was ordered.
CREATE FUNCTION purchase_order_lines_forbid_sent_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  order_status text;
BEGIN
  SELECT status INTO order_status FROM purchase_orders
    WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.order_id ELSE OLD.order_id END;
  IF order_status <> 'draft' THEN
    RAISE EXCEPTION 'the lines of a purchase order that has been sent cannot be changed'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER purchase_order_lines_sent_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON purchase_order_lines
  FOR EACH ROW EXECUTE FUNCTION purchase_order_lines_forbid_sent_change();
