CREATE TABLE public.patients (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  full_name text NOT NULL,
  full_name_normalized text NOT NULL,
  sex text NOT NULL,
  birth_date date,
  phone_e164 text,
  national_id text,
  address text,
  blood_group text,
  emergency_contact jsonb,
  allergy_status text NOT NULL DEFAULT 'unknown',
  CONSTRAINT patients_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT patients_full_name_ck CHECK (
    char_length(btrim(full_name)) BETWEEN 1 AND 160
  ),
  CONSTRAINT patients_full_name_normalized_ck CHECK (
    char_length(btrim(full_name_normalized)) >= 1
  ),
  CONSTRAINT patients_sex_ck CHECK (sex IN ('female', 'male', 'unknown')),
  CONSTRAINT patients_phone_e164_ck CHECK (
    phone_e164 ~ '^[+]20(10|11|12|15)[0-9]{8}$'
  ),
  CONSTRAINT patients_national_id_ck CHECK (
    national_id IS NULL OR national_id ~ '^[0-9]{14}$'
  ),
  CONSTRAINT patients_blood_group_ck CHECK (
    blood_group IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')
  ),
  CONSTRAINT patients_emergency_contact_ck CHECK (
    emergency_contact IS NULL OR jsonb_typeof(emergency_contact) = 'object'
  ),
  CONSTRAINT patients_allergy_status_ck CHECK (
    allergy_status IN ('unknown', 'none_known', 'recorded')
  )
);
--> statement-breakpoint
CREATE INDEX patients_name_search_idx
  ON public.patients (clinic_id, full_name_normalized text_pattern_ops, id)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX patients_phone_idx
  ON public.patients (clinic_id, phone_e164)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX patients_national_id_uq
  ON public.patients (clinic_id, national_id)
  WHERE deleted_at IS NULL AND national_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE public.patients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.patients FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.patients
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.patients FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.patients TO clinic_app;
