-- 0003: row-level security, so Postgres itself keeps each company's rows apart
-- (book lessons 19.8 and 19.9).
--
--  - each tool call runs in ONE transaction that first runs
--      SELECT set_config('app.tenant_id', $1, true)
--    with the company from the verified token (src/db.ts, forTenant). The
--    `true` means "for this transaction only", so a pooled connection never
--    carries one company's setting into the next call;
--  - USING decides which rows a query may see (and update); WITH CHECK decides
--    which rows it may write;
--  - current_setting('app.tenant_id', true) is NULL when no company is set, and
--    `org_id = NULL` is never true, so a query outside forTenant sees nothing
--    and can write nothing: it fails CLOSED;
--  - FORCE applies the policies to the table's owner too. (Neon's owner role
--    has BYPASSRLS, on purpose: it runs migrations and seeding, never the Worker.)
--
-- The tool SQL still says `org_id = $1` as well: two locks, so one bug in
-- either the code or a policy doesn't leak a row by itself.
--
-- Grants: the connector can read, add and change only what a tool needs.
--  - supplier and product: read only (the catalog is loaded by an owner script or import);
--  - stock_movement: read and add only, never change: the ledger is append-only;
--  - purchase_order: read, add, and change only the status and its dates and notes;
--  - purchase_order_line: read, add, and change only the received quantity.
-- No DELETE for anyone. No TRUNCATE for anyone: it skips row-level security, so a
-- role that could truncate could wipe every company at once.

ALTER TABLE public.supplier ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.supplier FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.product ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.product FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.purchase_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.purchase_order FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.purchase_order_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_line FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.purchase_order_line FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.stock_movement ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movement FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.stock_movement FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.supplier, public.product, public.purchase_order, public.purchase_order_line, public.stock_movement, public.stock_level FROM PUBLIC;
GRANT SELECT ON public.supplier, public.product, public.stock_level TO app_rw;
GRANT SELECT, INSERT ON public.stock_movement TO app_rw;
GRANT SELECT, INSERT ON public.purchase_order, public.purchase_order_line TO app_rw;
GRANT UPDATE (status, notes, approved_by, submitted_at, approved_at, received_at, cancelled_at) ON public.purchase_order TO app_rw;
GRANT UPDATE (received_quantity) ON public.purchase_order_line TO app_rw;
-- New rows take their id from each identity column's sequence.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_movement', 'purchase_order', 'purchase_order_line'] LOOP
    EXECUTE format('GRANT USAGE ON SEQUENCE %s TO app_rw', pg_get_serial_sequence('public.' || t, 'id'));
  END LOOP;
END
$$;

-- TRUNCATE skips row-level security, so no role keeps it: not the connector, not
-- PUBLIC, and not the owner either (it can grant it back to itself for a
-- deliberate, reviewed migration). Tables created later start without it too.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM PUBLIC, app_rw, CURRENT_USER;
ALTER DEFAULT PRIVILEGES REVOKE TRUNCATE ON TABLES FROM PUBLIC, CURRENT_USER;
