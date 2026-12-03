-- Keep Supabase's Data API out of the hub's tables.
--
-- On Supabase, tables created in `public` are granted to the `anon` and
-- `authenticated` roles by default, and the Data API (PostgREST) serves them
-- to anyone holding the project's publishable key, which is not a secret.
-- Without this migration every project's messages, memory, sessions and token
-- hashes would be readable and writable that way, around all of the hub's
-- access control. The hub itself connects as the tables' owner and is not
-- affected.

-- 1. Take back what those roles were granted, now and for tables, sequences
--    and functions created by later migrations. Only where the roles exist
--    (Supabase); a no-op on plain Postgres.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END $$;

-- 2. Row level security on every table, with no policies: any role other than
--    the owner (and superusers) sees no rows even if it is granted access
--    again later, e.g. from the Supabase dashboard. The owner, which is what
--    the hub connects as, bypasses RLS, so this changes nothing for the hub.
--    Later migrations that add tables should enable RLS on them too.
DO $$
DECLARE
  t regclass;
BEGIN
  FOR t IN SELECT c.oid::regclass FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
