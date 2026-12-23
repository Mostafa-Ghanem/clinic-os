CREATE TABLE public.icd10_codes (
  code text PRIMARY KEY,
  label_en text NOT NULL,
  label_ar text,
  search_text text NOT NULL,
  CONSTRAINT icd10_codes_code_ck CHECK (
    code ~ '^[A-Z][0-9]{2}(\.[A-Z0-9]{1,4})?$'
  )
);
--> statement-breakpoint
CREATE INDEX icd10_codes_search_text_idx
  ON public.icd10_codes (search_text text_pattern_ops);
--> statement-breakpoint
REVOKE ALL ON TABLE public.icd10_codes FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON TABLE public.icd10_codes TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.allergies (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  patient_id uuid NOT NULL,
  substance_code text,
  substance_text text NOT NULL,
  reaction text,
  severity text NOT NULL,
  CONSTRAINT allergies_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT allergies_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT allergies_substance_text_ck CHECK (
    char_length(btrim(substance_text)) >= 1
  ),
  CONSTRAINT allergies_severity_ck CHECK (
    severity IN ('mild', 'moderate', 'severe', 'unknown')
  )
);
--> statement-breakpoint
CREATE INDEX allergies_clinic_id_patient_id_idx
  ON public.allergies (clinic_id, patient_id);
--> statement-breakpoint
CREATE INDEX allergies_patient_history_idx
  ON public.allergies (clinic_id, patient_id, created_at DESC)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.allergies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.allergies FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.allergies
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.allergies FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.allergies TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.conditions (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  patient_id uuid NOT NULL,
  icd10_code text REFERENCES public.icd10_codes(code),
  text text NOT NULL,
  onset_date date,
  status text NOT NULL,
  CONSTRAINT conditions_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT conditions_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT conditions_text_ck CHECK (char_length(btrim(text)) >= 1),
  CONSTRAINT conditions_status_ck CHECK (status IN ('active', 'resolved'))
);
--> statement-breakpoint
CREATE INDEX conditions_clinic_id_patient_id_idx
  ON public.conditions (clinic_id, patient_id);
--> statement-breakpoint
CREATE INDEX conditions_icd10_code_idx
  ON public.conditions (icd10_code);
--> statement-breakpoint
CREATE INDEX conditions_patient_status_idx
  ON public.conditions (clinic_id, patient_id, status)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.conditions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.conditions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.conditions
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.conditions FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.conditions TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.attachments (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  patient_id uuid NOT NULL,
  visit_id uuid,
  kind text NOT NULL,
  storage_key text NOT NULL,
  mime text NOT NULL,
  size integer NOT NULL,
  CONSTRAINT attachments_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT attachments_clinic_id_storage_key_key UNIQUE (clinic_id, storage_key),
  CONSTRAINT attachments_clinic_id_patient_id_id_key UNIQUE (clinic_id, patient_id, id),
  CONSTRAINT attachments_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT attachments_kind_ck CHECK (
    kind IN ('image', 'radiology', 'lab', 'consent', 'other')
  ),
  CONSTRAINT attachments_size_ck CHECK (size BETWEEN 1 AND 20971520)
);
--> statement-breakpoint
ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.attachments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.attachments
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.attachments FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.attachments TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.consents (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  patient_id uuid NOT NULL,
  version integer NOT NULL,
  items_json jsonb NOT NULL,
  signed_by text NOT NULL,
  guardian_name text,
  signed_at timestamptz NOT NULL,
  file_id uuid,
  CONSTRAINT consents_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT consents_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT consents_clinic_id_patient_id_file_id_fkey FOREIGN KEY (clinic_id, patient_id, file_id)
    REFERENCES public.attachments(clinic_id, patient_id, id),
  CONSTRAINT consents_version_ck CHECK (version >= 1),
  CONSTRAINT consents_items_json_ck CHECK (
    jsonb_typeof(items_json) = 'array' AND jsonb_array_length(items_json) = 5
  )
);
--> statement-breakpoint
CREATE INDEX consents_clinic_id_patient_id_file_id_idx
  ON public.consents (clinic_id, patient_id, file_id);
--> statement-breakpoint
CREATE INDEX consents_patient_history_idx
  ON public.consents (clinic_id, patient_id, signed_at DESC)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.consents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.consents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.consents
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.consents FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.consents TO clinic_app;
