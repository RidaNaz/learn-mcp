-- 0018: business events through a transactional outbox (step 15).
--
-- create_order and submit_draft write their events (order.created, and
-- sales.threshold_reached when the month's sales cross the company's target)
-- into event_outbox IN THE SAME TRANSACTION as the order. So:
--  - a rolled-back order leaves no event behind;
--  - a committed order always has its event, even if sending it to the queue
--    fails straight after the commit: the cron relay finds every row that is
--    still unpublished and sends it again.
--
-- seq orders a company's events. Every event is written inside createOrder,
-- which holds the company's order lock (pg_advisory_xact_lock) until commit,
-- so within one company a higher seq always commits after a lower one. That
-- makes "events after seq N" a cursor that never skips or repeats an event,
-- unlike a timestamp rounded to the millisecond.
--
-- Same forced row-level security as every other business table. The connector
-- (app_rw) may read and add events, and set only published_at; it can't delete
-- or rewrite an event, and nobody may TRUNCATE.

-- The monthly sales target behind sales.threshold_reached. NULL (the default)
-- means the company has none, so that event is never sent. A company admin
-- sets it with update_company_settings.
ALTER TABLE public.company_settings
  ADD COLUMN monthly_sales_target numeric(14, 2)
  CHECK (monthly_sales_target IS NULL OR (monthly_sales_target > 0 AND monthly_sales_target <= 1000000000000));
GRANT UPDATE (monthly_sales_target) ON public.company_settings TO app_rw;

CREATE TABLE public.event_outbox (
  org_id       text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  seq          bigint GENERATED ALWAYS AS IDENTITY,
  -- The event's ID in every delivery (poll, webhook, list_recent_events), so a
  -- client that receives it twice can drop the copy.
  event_id     uuid NOT NULL DEFAULT gen_random_uuid(),
  name         text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  -- The payload, already checked against the event's schema (src/events.ts).
  -- Small by design: IDs and totals, never a full record.
  data         jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object' AND octet_length(data::text) <= 4096),
  -- For events that may happen only once per period: 'month:2026-12' for the
  -- threshold. The unique index below makes the database itself refuse a second one.
  dedupe_key   text CHECK (dedupe_key IS NULL OR length(dedupe_key) BETWEEN 1 AND 80),
  -- Who caused it (from the token) and the request, for the logs. Never sent to subscribers.
  caused_by    text NOT NULL CHECK (length(caused_by) BETWEEN 1 AND 64),
  request_id   text CHECK (request_id IS NULL OR length(request_id) <= 100),
  -- clock_timestamp(), not now(): the moment of the insert, full precision.
  created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Set when the event was handed to the delivery queue's consumer. NULL rows
  -- older than a minute are re-sent by the cron relay.
  published_at timestamptz,
  PRIMARY KEY (org_id, seq),
  UNIQUE (event_id)
);

-- At most one sales.threshold_reached per company per month, whatever happens.
CREATE UNIQUE INDEX event_outbox_once_idx ON public.event_outbox (org_id, name, dedupe_key) WHERE dedupe_key IS NOT NULL;
-- The relay's question: which of this company's events are still unpublished?
CREATE INDEX event_outbox_unpublished_idx ON public.event_outbox (org_id, created_at) WHERE published_at IS NULL;
-- events/poll and list_recent_events: one event name, after a position.
CREATE INDEX event_outbox_name_idx ON public.event_outbox (org_id, name, seq);

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.event_outbox FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.event_outbox FROM PUBLIC;
REVOKE TRUNCATE ON public.event_outbox FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.event_outbox TO app_rw;
GRANT UPDATE (published_at) ON public.event_outbox TO app_rw;
