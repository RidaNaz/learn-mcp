-- 0007: the role the Worker connects as: app_reader, read-only.
--
-- Least privilege: every tool in this step only reads, so the Worker's
-- database user can only read. Even a bug (or a prompt-injected model) can't
-- change or delete a row through it. Migrations and seeding use the owner
-- role, whose connection string never reaches the Worker.
--
-- The role is created WITHOUT a login here, because a password must never be
-- committed. `npm run db:app-url` gives it a random password and builds the
-- Worker's DATABASE_URL (see scripts/app-url.ts).
--
-- Not yet tenant-enforced by the database: each query filters by org_id in
-- fixed SQL. Step 6 adds row-level security so Postgres enforces it too.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_reader') THEN
    CREATE ROLE app_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public, staging TO app_reader;
GRANT SELECT ON public.categories, public.customers, public.products, public.orders, public.order_items TO app_reader;
GRANT SELECT ON staging.flat_sales TO app_reader;
-- Never: INSERT, UPDATE, DELETE, TRUNCATE, or EXECUTE on copy_demo_company.
-- schema_migrations (the runner's bookkeeping) isn't granted either.
