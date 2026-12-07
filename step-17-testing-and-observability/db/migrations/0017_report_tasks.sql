-- 0017: sales reports as MCP tasks (step 14).
--
-- generate_sales_report covers any run of months (up to 24), not only a
-- calendar year, so a report now records its first and last month. A report
-- longer than 12 months first counts its orders and waits for the user who
-- started it to confirm (the task's input_required state); the user, a
-- company admin, or a removal can also cancel a report.
--
-- Additive only: the live step 13 Worker shares this database and keeps
-- inserting year reports without the new columns, so they stay NULLable and
-- a NULL period means "the calendar year in `year`".

ALTER TABLE public.sales_reports
  -- The first day of the first and of the last month covered.
  ADD COLUMN from_month  date CHECK (from_month IS NULL OR extract(day FROM from_month) = 1),
  ADD COLUMN to_month    date CHECK (to_month IS NULL OR extract(day FROM to_month) = 1),
  -- How many orders the period has, counted before asking for confirmation.
  ADD COLUMN order_count integer CHECK (order_count IS NULL OR order_count >= 0),
  ADD CONSTRAINT sales_reports_period_check CHECK (
    (from_month IS NULL) = (to_month IS NULL)
    AND (from_month IS NULL OR (to_month >= from_month AND to_month < from_month + interval '24 months'))
  );

-- Two new states. awaiting_confirmation: a long report waits for its starter
-- to say yes. cancelled: the starter said no, cancelled the task, an admin
-- cancelled it, or the starter was removed from the company while it waited.
ALTER TABLE public.sales_reports DROP CONSTRAINT sales_reports_status_check;
ALTER TABLE public.sales_reports ADD CONSTRAINT sales_reports_status_check
  CHECK (status IN ('running', 'awaiting_confirmation', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

-- The connector may set the order count; everything else keeps 0016's grants
-- (it may insert the period, but never delete a report).
GRANT UPDATE (order_count) ON public.sales_reports TO app_rw;
