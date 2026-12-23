DO $$
DECLARE
  target_role text;
  existing_role record;
BEGIN
  FOREACH target_role IN ARRAY ARRAY['clinic_app', 'clinic_auth', 'clinic_public']
  LOOP
    SELECT
      rolcanlogin,
      rolinherit,
      rolsuper,
      rolcreaterole,
      rolcreatedb,
      rolreplication,
      rolbypassrls
    INTO existing_role
    FROM pg_roles
    WHERE rolname = target_role;

    IF NOT FOUND THEN
      EXECUTE format(
        'CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS',
        target_role
      );
    ELSIF existing_role.rolcanlogin
       OR existing_role.rolinherit
       OR existing_role.rolsuper
       OR existing_role.rolcreaterole
       OR existing_role.rolcreatedb
       OR existing_role.rolreplication
       OR existing_role.rolbypassrls THEN
      RAISE EXCEPTION 'Existing role % has incompatible privilege flags', target_role;
    END IF;
  END LOOP;
END
$$;
--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON SCHEMA public FROM clinic_app, clinic_auth, clinic_public;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO clinic_app, clinic_auth, clinic_public;
