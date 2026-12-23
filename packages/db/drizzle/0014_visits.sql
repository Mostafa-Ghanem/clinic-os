CREATE TABLE public.visits (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  patient_id uuid NOT NULL,
  appointment_id uuid,
  provider_id uuid NOT NULL,
  complaint text,
  history text,
  exam text,
  plan text,
  next_visit_date date,
  custom_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  CONSTRAINT visits_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT visits_clinic_id_patient_id_id_key UNIQUE (clinic_id, patient_id, id),
  CONSTRAINT visits_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT visits_clinic_id_patient_id_appointment_id_fkey FOREIGN KEY (
    clinic_id,
    patient_id,
    appointment_id
  ) REFERENCES public.appointments(clinic_id, patient_id, id),
  CONSTRAINT visits_clinic_id_provider_id_fkey FOREIGN KEY (clinic_id, provider_id)
    REFERENCES public.providers(clinic_id, id),
  CONSTRAINT visits_custom_json_ck CHECK (jsonb_typeof(custom_json) = 'object'),
  CONSTRAINT visits_version_ck CHECK (version >= 1)
);
--> statement-breakpoint
CREATE INDEX visits_clinic_id_patient_id_appointment_id_idx
  ON public.visits (clinic_id, patient_id, appointment_id);
--> statement-breakpoint
CREATE INDEX visits_clinic_id_provider_id_idx
  ON public.visits (clinic_id, provider_id);
--> statement-breakpoint
CREATE UNIQUE INDEX visits_appointment_uq
  ON public.visits (clinic_id, appointment_id)
  WHERE deleted_at IS NULL AND appointment_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX visits_patient_history_idx
  ON public.visits (clinic_id, patient_id, created_at DESC)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.visits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.visits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.visits
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.visits FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.visits TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.vitals (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  visit_id uuid NOT NULL,
  bp_sys smallint,
  bp_dia smallint,
  pulse smallint,
  temp_c numeric(4,1),
  spo2 smallint,
  weight_kg numeric(6,2),
  height_cm numeric(4,1),
  CONSTRAINT vitals_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT vitals_clinic_id_visit_id_key UNIQUE (clinic_id, visit_id),
  CONSTRAINT vitals_clinic_id_visit_id_fkey FOREIGN KEY (clinic_id, visit_id)
    REFERENCES public.visits(clinic_id, id),
  CONSTRAINT vitals_bp_sys_ck CHECK (bp_sys IS NULL OR bp_sys BETWEEN 30 AND 300),
  CONSTRAINT vitals_bp_dia_ck CHECK (bp_dia IS NULL OR bp_dia BETWEEN 15 AND 200),
  CONSTRAINT vitals_bp_order_ck CHECK (
    bp_sys IS NULL OR bp_dia IS NULL OR bp_sys >= bp_dia
  ),
  CONSTRAINT vitals_pulse_ck CHECK (pulse IS NULL OR pulse BETWEEN 10 AND 300),
  CONSTRAINT vitals_temp_c_ck CHECK (temp_c IS NULL OR temp_c BETWEEN 20 AND 50),
  CONSTRAINT vitals_spo2_ck CHECK (spo2 IS NULL OR spo2 BETWEEN 0 AND 100),
  CONSTRAINT vitals_weight_kg_ck CHECK (
    weight_kg IS NULL OR weight_kg BETWEEN 0.10 AND 700
  ),
  CONSTRAINT vitals_height_cm_ck CHECK (
    height_cm IS NULL OR height_cm BETWEEN 10 AND 300
  )
);
--> statement-breakpoint
ALTER TABLE public.vitals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.vitals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.vitals
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.vitals FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.vitals TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.visit_diagnoses (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  visit_id uuid NOT NULL,
  icd10_code text REFERENCES public.icd10_codes(code),
  text text NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  CONSTRAINT visit_diagnoses_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT visit_diagnoses_clinic_id_visit_id_fkey FOREIGN KEY (clinic_id, visit_id)
    REFERENCES public.visits(clinic_id, id),
  CONSTRAINT visit_diagnoses_text_ck CHECK (char_length(btrim(text)) >= 1)
);
--> statement-breakpoint
CREATE INDEX visit_diagnoses_clinic_id_visit_id_idx
  ON public.visit_diagnoses (clinic_id, visit_id);
--> statement-breakpoint
CREATE INDEX visit_diagnoses_icd10_code_idx
  ON public.visit_diagnoses (icd10_code);
--> statement-breakpoint
CREATE UNIQUE INDEX visit_diagnoses_primary_uq
  ON public.visit_diagnoses (clinic_id, visit_id)
  WHERE deleted_at IS NULL AND is_primary;
--> statement-breakpoint
ALTER TABLE public.visit_diagnoses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.visit_diagnoses FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.visit_diagnoses
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.visit_diagnoses FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.visit_diagnoses TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.visit_revisions (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  visit_id uuid NOT NULL,
  version integer NOT NULL,
  snapshot_json jsonb NOT NULL,
  actor_id uuid NOT NULL,
  CONSTRAINT visit_revisions_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT visit_revisions_clinic_id_visit_id_version_key UNIQUE (
    clinic_id,
    visit_id,
    version
  ),
  CONSTRAINT visit_revisions_clinic_id_visit_id_fkey FOREIGN KEY (clinic_id, visit_id)
    REFERENCES public.visits(clinic_id, id),
  CONSTRAINT visit_revisions_clinic_id_actor_id_fkey FOREIGN KEY (clinic_id, actor_id)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT visit_revisions_version_ck CHECK (version >= 1),
  CONSTRAINT visit_revisions_snapshot_json_ck CHECK (
    jsonb_typeof(snapshot_json) = 'object'
  )
);
--> statement-breakpoint
CREATE INDEX visit_revisions_clinic_id_actor_id_idx
  ON public.visit_revisions (clinic_id, actor_id);
--> statement-breakpoint
ALTER TABLE public.visit_revisions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.visit_revisions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.visit_revisions
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.visit_revisions FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.visit_revisions TO clinic_app;
--> statement-breakpoint
ALTER TABLE public.attachments
  ADD CONSTRAINT attachments_clinic_id_patient_id_visit_id_fkey
  FOREIGN KEY (clinic_id, patient_id, visit_id)
  REFERENCES public.visits(clinic_id, patient_id, id);
--> statement-breakpoint
CREATE INDEX attachments_clinic_id_patient_id_visit_id_idx
  ON public.attachments (clinic_id, patient_id, visit_id);
