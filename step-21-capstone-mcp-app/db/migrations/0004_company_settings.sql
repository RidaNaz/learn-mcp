-- 0004: each company's own settings (book lesson 19.11, TENANCY.md).
--
-- One row per company, in that company's own business database (the shared one
-- or its dedicated one), under the same forced row-level security as the other
-- tables. Rules are DATA, not code: there is no default in the server. A
-- company with no row is told a manager must set them first.
--
--  - currency: what the company reports in (ISO 4217 code)
--  - approval_limit: a purchase order whose total is at or above this amount
--    needs a manager to approve it; below it, the staff member who raised it may
--    approve it themselves. 0 means a manager approves every order.
--  - updated_by: the user id of the manager who last changed them (from the token)

CREATE TABLE public.company_settings (
  org_id          text PRIMARY KEY CHECK (length(org_id) BETWEEN 1 AND 64),
  currency        text NOT NULL CHECK (currency IN ('PKR', 'USD', 'AED', 'SAR', 'GBP', 'EUR')),
  approval_limit  numeric(14, 2) NOT NULL DEFAULT 0 CHECK (approval_limit >= 0 AND approval_limit <= 1000000000000),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 64)
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may read its company's row, create it once, and change only
-- the setting columns (never org_id). No DELETE, and no TRUNCATE for anyone.
REVOKE ALL ON public.company_settings FROM PUBLIC;
REVOKE TRUNCATE ON public.company_settings FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.company_settings TO app_rw;
GRANT UPDATE (currency, approval_limit, updated_at, updated_by) ON public.company_settings TO app_rw;
