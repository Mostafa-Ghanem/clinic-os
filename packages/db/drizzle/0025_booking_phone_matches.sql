CREATE TABLE public.booking_phone_matches (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  appointment_id uuid NOT NULL,
  new_patient_id uuid NOT NULL,
  matched_patient_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  resolved_by uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT booking_phone_matches_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT booking_phone_matches_unique_match UNIQUE (clinic_id, appointment_id, matched_patient_id),
  CONSTRAINT booking_phone_matches_appointment_fkey FOREIGN KEY (clinic_id, appointment_id) REFERENCES public.appointments(clinic_id, id),
  CONSTRAINT booking_phone_matches_new_patient_fkey FOREIGN KEY (clinic_id, new_patient_id) REFERENCES public.patients(clinic_id, id),
  CONSTRAINT booking_phone_matches_matched_patient_fkey FOREIGN KEY (clinic_id, matched_patient_id) REFERENCES public.patients(clinic_id, id),
  CONSTRAINT booking_phone_matches_distinct_ck CHECK (new_patient_id <> matched_patient_id),
  CONSTRAINT booking_phone_matches_status_ck CHECK (status IN ('pending', 'linked', 'dismissed')),
  CONSTRAINT booking_phone_matches_resolved_ck CHECK (
    (status = 'pending' AND resolved_at IS NULL AND resolved_by IS NULL)
    OR (status <> 'pending' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE INDEX booking_phone_matches_pending_idx ON public.booking_phone_matches (clinic_id, status, created_at) WHERE status = 'pending';
--> statement-breakpoint
ALTER TABLE public.booking_phone_matches ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.booking_phone_matches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.booking_phone_matches FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.booking_phone_matches FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.booking_phone_matches TO clinic_app;
