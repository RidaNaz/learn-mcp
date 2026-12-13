-- Each company's reorder rules, the data behind the company-playbook skill.
-- One row per company, under the same forced row-level security as every
-- other business table. Managers replace the whole list; version goes up
-- so the skill's digest changes.

CREATE TABLE public.company_playbook (
  org_id         text PRIMARY KEY CHECK (length(org_id) BETWEEN 1 AND 64),
  reorder_rules  text[] NOT NULL CHECK (cardinality(reorder_rules) BETWEEN 1 AND 6),
  version        integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 64),
  CHECK (length(array_to_string(reorder_rules, '')) <= 6 * 160)
);

ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_playbook FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.company_playbook FROM PUBLIC;
REVOKE TRUNCATE ON public.company_playbook FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.company_playbook TO app_rw;
GRANT UPDATE (reorder_rules, version, updated_at, updated_by) ON public.company_playbook TO app_rw;
