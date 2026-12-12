-- 0019: the audit trail (step 16).
--
-- One row per write tool call, and per refused call (a rate limit, a role
-- refusal, a refused confirmation), written by the tool wrapper in server.ts.
-- It answers a client's auditor: who did what, for which company, when, and
-- what happened.
--
-- What is NOT here, on purpose: tool arguments, results, names, emails and
-- tokens. Only ids, the tool's name, a fixed outcome word and the time.
--
-- The same forced row-level security as every other business table, so a
-- company sees only its own trail. app_rw may only add and read rows: no
-- UPDATE, no DELETE, and nobody may TRUNCATE. So the server itself can't
-- rewrite history.

CREATE TABLE public.audit_log (
  org_id      text NOT NULL CHECK (length(org_id) BETWEEN 1 AND 64),
  id          bigint GENERATED ALWAYS AS IDENTITY,
  user_id     text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 64),
  request_id  text CHECK (request_id IS NULL OR length(request_id) <= 100),
  tool        text NOT NULL CHECK (tool ~ '^[a-z_]{1,64}$'),
  outcome     text NOT NULL CHECK (outcome IN ('ok', 'error', 'failed', 'forbidden', 'rate_limited', 'confirmation_asked', 'confirmation_refused', 'cancelled')),
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (org_id, id)
);

-- "What did this company do recently?" and "what did this person do?"
CREATE INDEX audit_log_at_idx ON public.audit_log (org_id, at DESC);
CREATE INDEX audit_log_user_idx ON public.audit_log (org_id, user_id, at DESC);

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.audit_log FOR ALL TO app_rw
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE ALL ON public.audit_log FROM PUBLIC;
REVOKE TRUNCATE ON public.audit_log FROM CURRENT_USER;
GRANT SELECT, INSERT ON public.audit_log TO app_rw;
