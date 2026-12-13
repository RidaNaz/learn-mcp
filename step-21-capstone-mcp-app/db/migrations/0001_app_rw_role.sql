-- 0001: the role the Worker connects as: app_rw.
--
-- Least privilege: it gets only the grants each table's migration gives it
-- (SELECT, INSERT and a few UPDATE columns), and:
--  - NOLOGIN here: a password must never be committed. `npm run db:app-url`
--    gives it a random password and builds the Worker's connection string
--    (scripts/app-url.ts);
--  - NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION: it can't change the
--    server, the schema or other roles;
--  - NOBYPASSRLS: the row-level security policies (0003) always apply to it.
-- Migrations and seeding use the Neon owner role, whose connection string
-- never reaches the Worker.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
    CREATE ROLE app_rw NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO app_rw;
