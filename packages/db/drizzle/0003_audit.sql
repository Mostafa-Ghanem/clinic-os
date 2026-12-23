CREATE TABLE public.audit_log (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  actor_id uuid,
  entity text NOT NULL,
  entity_id uuid NOT NULL,
  action text NOT NULL,
  diff_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip inet,
  CONSTRAINT audit_log_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT audit_log_clinic_id_actor_id_fkey FOREIGN KEY (clinic_id, actor_id)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT audit_log_action_ck CHECK (
    action IN ('create', 'update', 'delete', 'status_change')
  ),
  CONSTRAINT audit_log_diff_json_ck CHECK (jsonb_typeof(diff_json) = 'object')
);
--> statement-breakpoint
CREATE INDEX audit_log_clinic_id_actor_id_idx
  ON public.audit_log (clinic_id, actor_id);
--> statement-breakpoint
CREATE INDEX audit_log_entity_history_idx
  ON public.audit_log (clinic_id, entity, entity_id, created_at DESC);
--> statement-breakpoint
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.audit_log
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.audit_log FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.audit_log TO clinic_app;
