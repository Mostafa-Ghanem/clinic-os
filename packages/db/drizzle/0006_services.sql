CREATE TABLE public.services (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  name_ar text NOT NULL,
  name_en text,
  kind text NOT NULL,
  duration_min smallint NOT NULL,
  price_piastres integer NOT NULL,
  online_visible boolean NOT NULL DEFAULT false,
  CONSTRAINT services_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT services_name_ar_ck CHECK (
    char_length(btrim(name_ar)) BETWEEN 1 AND 120
  ),
  CONSTRAINT services_name_en_ck CHECK (
    name_en IS NULL OR char_length(btrim(name_en)) BETWEEN 1 AND 120
  ),
  CONSTRAINT services_kind_ck CHECK (
    kind IN ('consultation', 'follow_up', 'procedure')
  ),
  CONSTRAINT services_duration_min_ck CHECK (
    duration_min BETWEEN 5 AND 240 AND duration_min % 5 = 0
  ),
  CONSTRAINT services_price_piastres_ck CHECK (price_piastres >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX services_name_uq
  ON public.services (clinic_id, name_ar)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX services_active_list_idx
  ON public.services (clinic_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.services FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.services
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.services FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.services TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.service_providers (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  service_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  CONSTRAINT service_providers_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT service_providers_clinic_id_service_id_provider_id_key UNIQUE (
    clinic_id,
    service_id,
    provider_id
  ),
  CONSTRAINT service_providers_clinic_id_service_id_fkey FOREIGN KEY (clinic_id, service_id)
    REFERENCES public.services(clinic_id, id),
  CONSTRAINT service_providers_clinic_id_provider_id_fkey FOREIGN KEY (clinic_id, provider_id)
    REFERENCES public.providers(clinic_id, id)
);
--> statement-breakpoint
CREATE INDEX service_providers_clinic_id_provider_id_idx
  ON public.service_providers (clinic_id, provider_id);
--> statement-breakpoint
CREATE INDEX service_providers_provider_lookup_idx
  ON public.service_providers (clinic_id, provider_id, service_id)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.service_providers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.service_providers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.service_providers
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.service_providers FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.service_providers TO clinic_app;
