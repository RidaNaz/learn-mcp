-- 0016: year-end sales reports, built by a Cloudflare Workflow (step 13).
--
-- start_sales_report records one row here, then starts a Workflow run whose
-- instance ID IS the report_id. Each step of the run updates this row: which
-- step it is on, then the finished summary, then the outcome of the approval.
-- get_report_status reads this row first, so a run ID from another company
-- finds nothing (row-level security) and is never looked up in the engine.
--
-- Every write the Workflow makes is safe to repeat (a step can be retried):
-- each UPDATE is keyed by (org_id, report_id), sets fixed values, and moves
-- the status only forward from the state it expects.
--
-- Same forced row-level security as every other business table. The connector
-- (app_rw) may read and add reports, and change only the columns below; it
-- can't delete a report, and nobody may TRUNCATE.

CREATE TABLE public.sales_reports (
  org_id         text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  report_id      uuid NOT NULL,
  -- The user who started it (from the token). Re-checked before publishing.
  started_by     text NOT NULL CHECK (length(started_by) BETWEEN 1 AND 64),
  year           integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  -- Orders up to this day are counted, fixed when the run starts, so a retried
  -- step reads exactly what the first attempt read.
  as_of          date NOT NULL,
  -- running: the steps are working. awaiting_approval: the report is saved and
  -- waits for an admin. published: approved and published. refused: the
  -- starter or the approver lost the right. expired: nobody approved in time.
  -- failed: a step kept failing after its retries.
  status         text NOT NULL DEFAULT 'running'
                 CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  current_step   text NOT NULL DEFAULT 'queued' CHECK (length(current_step) BETWEEN 1 AND 80),
  status_reason  text CHECK (length(status_reason) <= 400),
  -- The finished report: totals by month, top products and top customers.
  summary        jsonb CHECK (summary IS NULL OR jsonb_typeof(summary) = 'object'),
  approved_by    text CHECK (length(approved_by) BETWEEN 1 AND 64),
  published_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id),
  CHECK ((status = 'published') = (published_at IS NOT NULL)),
  CHECK (status <> 'published' OR approved_by IS NOT NULL),
  CHECK (status NOT IN ('awaiting_approval', 'published') OR summary IS NOT NULL)
);

-- get_report_status lists a user's latest reports.
CREATE INDEX sales_reports_starter_idx ON public.sales_reports (org_id, started_by, created_at DESC);

ALTER TABLE public.sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.sales_reports FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.sales_reports FROM PUBLIC;
REVOKE TRUNCATE ON public.sales_reports FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.sales_reports TO app_rw;
GRANT UPDATE (status, current_step, status_reason, summary, approved_by, published_at, updated_at) ON public.sales_reports TO app_rw;
