CREATE TABLE public.booking_manage_tokens (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  appointment_id uuid NOT NULL,
  token_digest bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  CONSTRAINT booking_manage_tokens_clinic_id_id_key UNIQUE (clinic_id,id),
  CONSTRAINT booking_manage_tokens_clinic_id_token_digest_key UNIQUE (clinic_id,token_digest),
  CONSTRAINT booking_manage_tokens_clinic_id_appointment_id_fkey FOREIGN KEY (clinic_id,appointment_id) REFERENCES public.appointments(clinic_id,id),
  CONSTRAINT booking_manage_tokens_digest_ck CHECK (octet_length(token_digest) = 32),
  CONSTRAINT booking_manage_tokens_expiry_ck CHECK (expires_at > created_at),
  CONSTRAINT booking_manage_tokens_used_ck CHECK (used_at IS NULL OR used_at >= created_at)
);
--> statement-breakpoint
CREATE INDEX booking_manage_tokens_appointment_idx ON public.booking_manage_tokens (clinic_id,appointment_id,expires_at DESC) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX booking_manage_tokens_appointment_fk_idx ON public.booking_manage_tokens (clinic_id,appointment_id);
--> statement-breakpoint
ALTER TABLE public.booking_manage_tokens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.booking_manage_tokens FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.booking_manage_tokens FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.booking_manage_tokens FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.booking_manage_tokens TO clinic_app;
