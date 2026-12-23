CREATE TABLE public.booking_phone_challenges (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  phone_e164 text NOT NULL,
  secret_digest bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  generation smallint NOT NULL DEFAULT 1,
  attempts smallint NOT NULL DEFAULT 0,
  locked_until timestamptz,
  verified_at timestamptz,
  consumed_at timestamptz,
  CONSTRAINT booking_phone_challenges_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT booking_phone_challenges_clinic_id_phone_e164_key UNIQUE (clinic_id, phone_e164),
  CONSTRAINT booking_phone_challenges_phone_e164_ck CHECK (phone_e164 ~ '^[+]20(10|11|12|15)[0-9]{8}$'),
  CONSTRAINT booking_phone_challenges_secret_digest_ck CHECK (octet_length(secret_digest) = 32),
  CONSTRAINT booking_phone_challenges_expires_at_ck CHECK (expires_at > created_at),
  CONSTRAINT booking_phone_challenges_generation_ck CHECK (generation >= 1),
  CONSTRAINT booking_phone_challenges_attempts_ck CHECK (attempts BETWEEN 0 AND 5),
  CONSTRAINT booking_phone_challenges_lock_ck CHECK (locked_until IS NULL OR attempts = 5),
  CONSTRAINT booking_phone_challenges_consumption_ck CHECK (consumed_at IS NULL OR (verified_at IS NOT NULL AND verified_at <= consumed_at))
);
--> statement-breakpoint
CREATE INDEX booking_phone_challenges_clinic_id_expires_at_idx ON public.booking_phone_challenges (clinic_id, expires_at);
--> statement-breakpoint
ALTER TABLE public.booking_phone_challenges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.booking_phone_challenges FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.booking_phone_challenges AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.booking_phone_challenges FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.booking_phone_challenges TO clinic_app;
