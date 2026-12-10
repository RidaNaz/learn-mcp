-- 0021: keep Stripe's opaque IDs in a shared, tenant-scoped routing registry.
-- The registry is read only through a narrow SECURITY DEFINER lookup after a
-- webhook signature is verified. Plan changes and event idempotency stay in
-- the company's routed database.

CREATE ROLE stripe_billing_lookup
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

CREATE TABLE public.billing_checkout_sessions (
  stripe_session_id text PRIMARY KEY,
  org_id            text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  plan_key          text NOT NULL CHECK (plan_key IN ('pro', 'team')),
  created_at        timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.billing_checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_checkout_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.billing_checkout_sessions FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY stripe_lookup ON public.billing_checkout_sessions FOR SELECT TO stripe_billing_lookup
  USING (true);
REVOKE ALL ON public.billing_checkout_sessions FROM PUBLIC;
GRANT SELECT, INSERT ON public.billing_checkout_sessions TO app_rw;
GRANT SELECT ON public.billing_checkout_sessions TO stripe_billing_lookup;

CREATE TABLE public.billing_stripe_customers (
  stripe_customer_id text PRIMARY KEY,
  org_id             text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  created_at         timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.billing_stripe_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_stripe_customers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.billing_stripe_customers FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY stripe_lookup ON public.billing_stripe_customers FOR SELECT TO stripe_billing_lookup
  USING (true);
REVOKE ALL ON public.billing_stripe_customers FROM PUBLIC;
GRANT SELECT, INSERT ON public.billing_stripe_customers TO app_rw;
GRANT SELECT ON public.billing_stripe_customers TO stripe_billing_lookup;

CREATE TABLE public.billing_webhook_events (
  event_id      text PRIMARY KEY,
  org_id        text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  event_created bigint NOT NULL CHECK (event_created >= 0),
  event_type    text NOT NULL,
  processed_at  timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.billing_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.billing_webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.billing_webhook_events FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE ALL ON public.billing_webhook_events FROM PUBLIC;
GRANT SELECT, INSERT ON public.billing_webhook_events TO app_rw;

CREATE FUNCTION public.resolve_stripe_company(lookup_kind text, lookup_id text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT CASE lookup_kind
    WHEN 'checkout_session' THEN (
      SELECT org_id FROM public.billing_checkout_sessions WHERE stripe_session_id = lookup_id
    )
    WHEN 'customer' THEN (
      SELECT org_id FROM public.billing_stripe_customers WHERE stripe_customer_id = lookup_id
    )
    ELSE NULL
  END
$$;

GRANT stripe_billing_lookup TO CURRENT_USER;
GRANT CREATE ON SCHEMA public TO stripe_billing_lookup;
ALTER FUNCTION public.resolve_stripe_company(text, text) OWNER TO stripe_billing_lookup;
REVOKE CREATE ON SCHEMA public FROM stripe_billing_lookup;
REVOKE stripe_billing_lookup FROM CURRENT_USER;
REVOKE ALL ON FUNCTION public.resolve_stripe_company(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_stripe_company(text, text) TO app_rw;
