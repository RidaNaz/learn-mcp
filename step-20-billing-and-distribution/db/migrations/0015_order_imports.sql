-- 0015: background order imports (step 12).
--
-- bulk_import_orders records one row in `imports`, then puts the CSV's rows on
-- a Cloudflare Queue in messages of 50. The Worker's queue consumer writes each
-- message's orders in ONE transaction, and records every row's outcome in
-- `import_rows` in that same transaction. get_import_status reads both tables.
--
-- Delivery is at least once, so a message can arrive twice:
--  - the consumer skips rows already in import_rows (it reads them under the
--    company's order lock, so two copies of one message can't both pass);
--  - and, as a backstop, orders(org_id, import_id, import_row) is unique, so a
--    second copy of a row can never become a second order.
--
-- Both new tables carry org_id and get the same forced row-level security as
-- every other business table. The connector (app_rw) may read and add rows,
-- and may change only an import's status and reason (to mark it refused or
-- failed). It can't delete anything here, and nobody may TRUNCATE.

CREATE TABLE public.imports (
  org_id         text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  import_id      uuid NOT NULL,
  -- The user who started it (from the token). The consumer re-checks that this
  -- user is still an admin of the company before every message it writes.
  started_by     text NOT NULL CHECK (length(started_by) BETWEEN 1 AND 64),
  total_rows     integer NOT NULL CHECK (total_rows BETWEEN 1 AND 2000),
  -- running: rows are being processed; finished is worked out from import_rows.
  -- refused: the starter lost the right to import mid-way; the rest is skipped.
  -- failed: the rows could not be queued at all.
  status         text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'refused', 'failed')),
  status_reason  text CHECK (length(status_reason) <= 300),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE public.import_rows (
  org_id     text NOT NULL,
  import_id  uuid NOT NULL,
  -- 1 = the first row after the header.
  row_no     integer NOT NULL CHECK (row_no BETWEEN 1 AND 2000),
  outcome    text NOT NULL CHECK (outcome IN ('imported', 'failed')),
  reason     text CHECK (length(reason) <= 300),
  order_ref  text,
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, import_id),
  CHECK ((outcome = 'imported') = (order_ref IS NOT NULL))
);

-- Which import row an order came from, so a repeat delivery can't record it twice.
ALTER TABLE public.orders ADD COLUMN import_id uuid, ADD COLUMN import_row integer;
ALTER TABLE public.orders ADD CONSTRAINT orders_import_row_pair CHECK ((import_id IS NULL) = (import_row IS NULL));
CREATE UNIQUE INDEX orders_import_row_unique ON public.orders (org_id, import_id, import_row) WHERE import_id IS NOT NULL;

ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.imports FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.import_rows FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.imports, public.import_rows FROM PUBLIC;
REVOKE TRUNCATE ON public.imports, public.import_rows FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.imports, public.import_rows TO app_rw;
GRANT UPDATE (status, status_reason) ON public.imports TO app_rw;
