CREATE POLICY public_clinic_lookup ON public.clinics
  AS PERMISSIVE FOR SELECT TO clinic_public
  USING (
    slug = nullif(current_setting('app.clinic_slug', true), '')
    AND published
    AND deleted_at IS NULL
  );
--> statement-breakpoint
GRANT SELECT (id, slug, name, logo_url, public_bio, published, deleted_at)
  ON TABLE public.clinics TO clinic_public;
