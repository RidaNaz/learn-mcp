-- 0020: the company's current billing plan. No row means the published Free
-- plan; paid plan changes are applied only after a verified Stripe webhook.

CREATE TABLE public.billing_accounts (
  org_id                  text PRIMARY KEY CHECK (length(org_id) BETWEEN 1 AND 64),
  plan_key                text NOT NULL CHECK (plan_key IN ('free', 'pro', 'team')),
  stripe_customer_id      text UNIQUE,
  stripe_subscription_id  text UNIQUE,
  period_ends_at          timestamptz,
  last_event_created      bigint NOT NULL DEFAULT 0 CHECK (last_event_created >= 0),
  updated_at              timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.billing_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.billing_accounts FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.billing_accounts FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.billing_accounts TO app_rw;
