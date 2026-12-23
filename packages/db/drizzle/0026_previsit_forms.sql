CREATE TABLE public.previsit_forms (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  appointment_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  token_digest bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  created_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'issued',
  answers jsonb,
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid,
  CONSTRAINT previsit_forms_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT previsit_forms_clinic_id_token_digest_key UNIQUE (clinic_id, token_digest),
  CONSTRAINT previsit_forms_appointment_fkey FOREIGN KEY (clinic_id, patient_id, appointment_id)
    REFERENCES public.appointments(clinic_id, patient_id, id),
  CONSTRAINT previsit_forms_created_by_fkey FOREIGN KEY (clinic_id, created_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT previsit_forms_reviewed_by_fkey FOREIGN KEY (clinic_id, reviewed_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT previsit_forms_digest_ck CHECK (octet_length(token_digest) = 32),
  CONSTRAINT previsit_forms_expiry_ck CHECK (expires_at > created_at),
  CONSTRAINT previsit_forms_status_ck CHECK (status IN ('issued', 'submitted', 'accepted', 'rejected', 'revoked')),
  CONSTRAINT previsit_forms_answers_ck CHECK (
    (status IN ('issued', 'revoked') AND answers IS NULL AND submitted_at IS NULL)
    OR (status IN ('submitted', 'accepted', 'rejected') AND answers IS NOT NULL AND jsonb_typeof(answers) = 'object' AND submitted_at IS NOT NULL)
  ),
  CONSTRAINT previsit_forms_review_ck CHECK (
    (status IN ('accepted', 'rejected') AND reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL)
    OR (status NOT IN ('accepted', 'rejected') AND reviewed_at IS NULL AND reviewed_by IS NULL)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX previsit_forms_open_uq ON public.previsit_forms (clinic_id, appointment_id)
  WHERE status IN ('issued', 'submitted');
--> statement-breakpoint
CREATE INDEX previsit_forms_appointment_fk_idx ON public.previsit_forms (clinic_id, patient_id, appointment_id);
--> statement-breakpoint
CREATE INDEX previsit_forms_pending_idx ON public.previsit_forms (clinic_id, submitted_at)
  WHERE status = 'submitted';
--> statement-breakpoint
ALTER TABLE public.previsit_forms ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.previsit_forms FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.previsit_forms FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.previsit_forms FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.previsit_forms TO clinic_app;
