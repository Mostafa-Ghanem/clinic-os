CREATE TABLE public.message_templates (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  kind text NOT NULL,
  locale text NOT NULL,
  body text NOT NULL,
  variables text[] NOT NULL DEFAULT '{}'::text[],
  provider_template_name text,
  CONSTRAINT message_templates_clinic_id_id_key UNIQUE (clinic_id,id),
  CONSTRAINT message_templates_kind_ck CHECK (kind IN ('booking_confirmation','reminder_24h','reminder_2h','follow_up')),
  CONSTRAINT message_templates_locale_ck CHECK (locale IN ('ar','en')),
  CONSTRAINT message_templates_body_ck CHECK (char_length(btrim(body)) > 0),
  CONSTRAINT message_templates_variables_ck CHECK (array_position(variables,NULL) IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX message_templates_active_uq ON public.message_templates (clinic_id,kind,locale) WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.message_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.message_templates FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.message_templates FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.message_templates FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.message_templates TO clinic_app;
