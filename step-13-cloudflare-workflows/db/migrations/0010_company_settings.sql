-- 0010: each company's own settings (book lesson 19.11, TENANCY.md).
--
-- One row per company, in that company's own business database (the shared
-- one or its dedicated one), under the same forced row-level security as the
-- sales tables. Rules are DATA, not code: there is no default in the server.
-- A company with no row is told an admin must set them first.
--
--  - currency: what the company reports in (ISO 4217 code)
--  - fiscal_year_start_month: 1 = January ... 7 = July (Pakistan's fiscal year)
--  - sales_threshold: orders at or above this amount count as large sales
--  - updated_by: the user id of the admin who last changed them (from the token)

CREATE TABLE public.company_settings (
  org_id                  text PRIMARY KEY CHECK (length(org_id) BETWEEN 1 AND 64),
  currency                text NOT NULL CHECK (currency IN ('PKR', 'USD', 'AED', 'SAR', 'GBP', 'EUR')),
  fiscal_year_start_month smallint NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14, 2) NOT NULL CHECK (sales_threshold >= 0 AND sales_threshold <= 1000000000000),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  updated_by              text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 64)
);

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may read its company's row, create it once, and change only
-- the setting columns (never org_id). No DELETE, and no TRUNCATE for anyone:
-- TRUNCATE skips row-level security.
REVOKE ALL ON public.company_settings FROM PUBLIC;
REVOKE TRUNCATE ON public.company_settings FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.company_settings TO app_rw;
GRANT UPDATE (currency, fiscal_year_start_month, sales_threshold, updated_at, updated_by) ON public.company_settings TO app_rw;
