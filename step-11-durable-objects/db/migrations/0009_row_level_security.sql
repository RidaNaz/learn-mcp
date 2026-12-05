-- 0009: row-level security, so Postgres itself keeps each company's rows apart
-- (book lessons 19.8 and 19.9).
--
-- How it works:
--  - each tool call runs in ONE transaction that first runs
--      SELECT set_config('app.tenant_id', $1, true)
--    with the company from the verified token (src/db.ts, forTenant). The
--    `true` means "for this transaction only", so a pooled connection never
--    carries one company's setting into the next call;
--  - USING decides which rows a query may see (and update or delete);
--    WITH CHECK decides which rows it may write;
--  - current_setting('app.tenant_id', true) is NULL when no company is set,
--    and `org_id = NULL` is never true, so a query outside forTenant sees
--    nothing and can write nothing: it fails CLOSED;
--  - FORCE applies the policies to the table's owner too, so no role we
--    connect as skips them by accident. (Neon's owner role has BYPASSRLS, on
--    purpose: it runs migrations and seeding, never the Worker.)
--
-- The tool SQL still says `org_id = $1` as well: two locks, so one bug in
-- either the code or a policy doesn't leak a row by itself.

-- ── Business tables: forced, with a policy for the connector role ──────────

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.categories FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.customers FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.products FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.orders FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.order_items FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staging.flat_sales FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- ── Step 5's intermediate normal-form tables ────────────────────────────────
-- The server never reads these (app_rw has no grant on them). Forced with NO
-- policy, which means "no rows for anyone but a BYPASSRLS role", so a grant
-- added by mistake later still exposes nothing.

ALTER TABLE staging.sales_1nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.sales_1nf FORCE ROW LEVEL SECURITY;
ALTER TABLE staging.orders_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.orders_2nf FORCE ROW LEVEL SECURITY;
ALTER TABLE staging.products_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.products_2nf FORCE ROW LEVEL SECURITY;
ALTER TABLE staging.order_lines_2nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.order_lines_2nf FORCE ROW LEVEL SECURITY;
