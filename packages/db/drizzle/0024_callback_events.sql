CREATE TABLE public.callback_events (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  provider text NOT NULL,
  event_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT callback_events_clinic_id_provider_event_id_key UNIQUE (clinic_id, provider, event_id),
  CONSTRAINT callback_events_provider_ck CHECK (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  CONSTRAINT callback_events_event_id_ck CHECK (char_length(event_id) BETWEEN 1 AND 200)
);
--> statement-breakpoint
ALTER TABLE public.callback_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.callback_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.callback_events FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.callback_events FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.callback_events TO clinic_app;
