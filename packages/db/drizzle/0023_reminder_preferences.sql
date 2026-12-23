CREATE TABLE public.reminder_preferences (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  phone_e164 text NOT NULL,
  opted_in boolean NOT NULL DEFAULT false,
  stopped_at timestamptz,
  CONSTRAINT reminder_preferences_clinic_id_id_key UNIQUE (clinic_id,id),
  CONSTRAINT reminder_preferences_clinic_id_phone_e164_key UNIQUE (clinic_id,phone_e164),
  CONSTRAINT reminder_preferences_phone_ck CHECK (phone_e164 ~ '^[+]20(10|11|12|15)[0-9]{8}$'),
  CONSTRAINT reminder_preferences_stopped_ck CHECK (NOT opted_in OR stopped_at IS NULL)
);
--> statement-breakpoint
ALTER TABLE public.reminder_preferences ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.reminder_preferences FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.reminder_preferences FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.reminder_preferences FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.reminder_preferences TO clinic_app;
