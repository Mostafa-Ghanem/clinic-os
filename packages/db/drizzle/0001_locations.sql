CREATE TABLE public.clinics (
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  name text NOT NULL,
  slug text NOT NULL,
  specialty_codes text[] NOT NULL DEFAULT '{}'::text[],
  currency text NOT NULL DEFAULT 'EGP',
  country_code text NOT NULL DEFAULT 'EG',
  logo_url text,
  public_bio text,
  published boolean NOT NULL DEFAULT false,
  booking_mode text NOT NULL DEFAULT 'instant',
  deposit_piastres integer NOT NULL DEFAULT 0,
  CONSTRAINT clinics_slug_key UNIQUE (slug),
  CONSTRAINT clinics_slug_ck CHECK (
    slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    AND char_length(slug) BETWEEN 3 AND 63
  ),
  CONSTRAINT clinics_currency_ck CHECK (currency = 'EGP'),
  CONSTRAINT clinics_country_code_ck CHECK (country_code = 'EG'),
  CONSTRAINT clinics_name_ck CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  CONSTRAINT clinics_specialty_codes_ck CHECK (
    array_position(specialty_codes, NULL) IS NULL
  ),
  CONSTRAINT clinics_booking_mode_ck CHECK (
    booking_mode IN ('instant', 'approval')
  ),
  CONSTRAINT clinics_deposit_piastres_ck CHECK (deposit_piastres >= 0)
);
--> statement-breakpoint
ALTER TABLE public.clinics ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.clinics FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.clinics
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.clinics FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.clinics TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.branches (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  name text NOT NULL,
  address text,
  phone text,
  latitude numeric(9,6),
  longitude numeric(9,6),
  CONSTRAINT branches_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT branches_clinic_id_name_key UNIQUE (clinic_id, name),
  CONSTRAINT branches_phone_ck CHECK (phone ~ '^[+]20(10|11|12|15)[0-9]{8}$'),
  CONSTRAINT branches_coordinates_ck CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (
      latitude IS NOT NULL
      AND longitude IS NOT NULL
      AND latitude BETWEEN -90 AND 90
      AND longitude BETWEEN -180 AND 180
    )
  )
);
--> statement-breakpoint
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.branches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.branches
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.branches FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.branches TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.rooms (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  branch_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL,
  CONSTRAINT rooms_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT rooms_clinic_id_branch_id_name_key UNIQUE (clinic_id, branch_id, name),
  CONSTRAINT rooms_clinic_id_branch_id_id_key UNIQUE (clinic_id, branch_id, id),
  CONSTRAINT rooms_clinic_id_branch_id_fkey FOREIGN KEY (clinic_id, branch_id)
    REFERENCES public.branches(clinic_id, id),
  CONSTRAINT rooms_kind_ck CHECK (kind IN ('consultation', 'procedure', 'other'))
);
--> statement-breakpoint
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.rooms FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.rooms
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.rooms FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.rooms TO clinic_app;
