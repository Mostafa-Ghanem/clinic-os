CREATE TABLE public.users (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL,
  email_verified boolean NOT NULL DEFAULT false,
  image text,
  locale text NOT NULL DEFAULT 'ar',
  phone text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_email_key UNIQUE (email),
  CONSTRAINT users_email_ck CHECK (
    email = lower(btrim(email))
    AND char_length(email) BETWEEN 3 AND 254
  ),
  CONSTRAINT users_locale_ck CHECK (locale IN ('ar', 'en')),
  CONSTRAINT users_phone_ck CHECK (phone ~ '^[+]20(10|11|12|15)[0-9]{8}$')
);
--> statement-breakpoint
REVOKE ALL ON TABLE public.users FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.users TO clinic_auth;
--> statement-breakpoint
CREATE TABLE public.memberships (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  user_id uuid NOT NULL REFERENCES public.users(id),
  role text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  CONSTRAINT memberships_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT memberships_clinic_id_user_id_key UNIQUE (clinic_id, user_id),
  CONSTRAINT memberships_role_ck CHECK (
    role IN ('owner', 'doctor', 'secretary', 'nurse', 'accountant', 'branch_manager')
  )
);
--> statement-breakpoint
CREATE INDEX memberships_user_id_idx ON public.memberships (user_id);
--> statement-breakpoint
CREATE INDEX memberships_user_discovery_idx
  ON public.memberships (user_id, clinic_id)
  WHERE active AND deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.memberships
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY membership_discovery ON public.memberships
  AS PERMISSIVE FOR SELECT TO clinic_app
  USING (
    nullif(current_setting('app.clinic_id', true), '') IS NULL
    AND user_id = nullif(current_setting('app.user_id', true), '')::uuid
    AND active
    AND deleted_at IS NULL
  );
--> statement-breakpoint
REVOKE ALL ON TABLE public.memberships FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.memberships TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.providers (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  user_id uuid NOT NULL,
  display_name text NOT NULL,
  specialty_code text,
  license_no text,
  photo_url text,
  bio text,
  CONSTRAINT providers_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT providers_clinic_id_user_id_key UNIQUE (clinic_id, user_id),
  CONSTRAINT providers_clinic_id_user_id_fkey FOREIGN KEY (clinic_id, user_id)
    REFERENCES public.memberships(clinic_id, user_id)
);
--> statement-breakpoint
ALTER TABLE public.providers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.providers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.providers
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.providers FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.providers TO clinic_app;
