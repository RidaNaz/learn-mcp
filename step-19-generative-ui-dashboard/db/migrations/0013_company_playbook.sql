-- 0013: each company's playbook (step 10), the data behind its own
-- company-playbook skill.
--
-- One row per company, in that company's own business database, under the
-- same forced row-level security as every other business table. An admin
-- writes it with update_company_playbook; the server renders it into the
-- company-playbook skill as QUOTED DATA, never as instructions (src/playbook.ts).
--
--  - sales_targets, product_terms, sign_off_steps: up to 6 short lines each
--    (each line at most 160 characters, checked by the tool's Zod schema;
--    the total is checked here too, so no path can store a huge playbook)
--  - version: goes up by one on every save, and is shown in the skill, so the
--    skill's digest changes and a client asks for approval again
--  - updated_by: the user id of the admin who last changed it (from the token)

CREATE TABLE public.company_playbook (
  org_id         text PRIMARY KEY CHECK (length(org_id) BETWEEN 1 AND 64),
  sales_targets  text[] NOT NULL CHECK (cardinality(sales_targets) <= 6),
  product_terms  text[] NOT NULL CHECK (cardinality(product_terms) <= 6),
  sign_off_steps text[] NOT NULL CHECK (cardinality(sign_off_steps) <= 6),
  version        integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 64),
  CHECK (length(array_to_string(sales_targets || product_terms || sign_off_steps, '')) <= 18 * 160)
);

ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_playbook FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector may read its company's playbook, create it once, and change
-- only the playbook columns (never org_id). No DELETE, and no TRUNCATE for
-- anyone: TRUNCATE skips row-level security.
REVOKE ALL ON public.company_playbook FROM PUBLIC;
REVOKE TRUNCATE ON public.company_playbook FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.company_playbook TO app_rw;
GRANT UPDATE (sales_targets, product_terms, sign_off_steps, version, updated_at, updated_by) ON public.company_playbook TO app_rw;
