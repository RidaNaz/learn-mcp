-- 0008: the role the Worker connects as from step 6: app_rw.
--
-- Least privilege, now with one write:
--  - it can READ the business tables (and the raw spreadsheet for compare_designs);
--  - it can INSERT orders and their lines (create_order), and nothing else:
--    no UPDATE, no DELETE, no new customers or products, no schema changes;
--  - NOBYPASSRLS: the row-level security policies in 0009 always apply to it;
--  - no TRUNCATE for anyone (row-level security doesn't apply to TRUNCATE, so
--    a role that could truncate could wipe every company at once).
--
-- Created WITHOUT a login, because a password must never be committed.
-- `npm run db:app-url` gives it a random password (scripts/app-url.ts).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    CREATE ROLE app_rw NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public, staging TO app_rw;
GRANT SELECT ON public.categories, public.customers, public.products, public.orders, public.order_items TO app_rw;
GRANT SELECT ON staging.flat_sales TO app_rw;
GRANT INSERT ON public.orders, public.order_items TO app_rw;
-- New orders take their order_id from the identity column's sequence.
DO $$
BEGIN
  EXECUTE format('GRANT USAGE ON SEQUENCE %s TO app_rw', pg_get_serial_sequence('public.orders', 'order_id'));
END
$$;
-- Never granted: UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, CREATE on a
-- schema, EXECUTE on copy_demo_company, or anything on schema_migrations.

-- TRUNCATE skips row-level security, so no role keeps it: not the connector,
-- not PUBLIC, and not the owner either (it can grant it back to itself for a
-- deliberate, reviewed migration). Tables created later start without it too.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC, app_rw, CURRENT_USER;
ALTER DEFAULT PRIVILEGES REVOKE TRUNCATE ON TABLES FROM PUBLIC, CURRENT_USER;

-- Step 5's read-only app_reader is replaced by app_rw on THIS branch only.
-- (Neon roles belong to a branch: the live step-05 branch keeps its own.)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_reader') THEN
    -- (Not DROP OWNED BY: on Neon the owner isn't a member of app_reader, so
    -- it may not. app_reader owns nothing; revoking its grants is enough.)
    REVOKE ALL ON ALL TABLES IN SCHEMA public, staging FROM app_reader;
    REVOKE ALL ON SCHEMA public, staging FROM app_reader;
    DROP ROLE app_reader;
  END IF;
END
$$;
