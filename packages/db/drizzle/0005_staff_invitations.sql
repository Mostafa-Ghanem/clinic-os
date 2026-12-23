CREATE TABLE public.staff_invitations (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  invited_by uuid NOT NULL,
  email text NOT NULL,
  role text NOT NULL,
  token_digest bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT staff_invitations_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT staff_invitations_clinic_id_token_digest_key UNIQUE (clinic_id, token_digest),
  CONSTRAINT staff_invitations_clinic_id_invited_by_fkey FOREIGN KEY (clinic_id, invited_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT staff_invitations_email_ck CHECK (
    email = lower(btrim(email))
    AND char_length(email) BETWEEN 3 AND 254
  ),
  CONSTRAINT staff_invitations_role_ck CHECK (
    role IN ('doctor', 'secretary', 'nurse', 'accountant', 'branch_manager')
  ),
  CONSTRAINT staff_invitations_token_digest_ck CHECK (
    octet_length(token_digest) = 32
  ),
  CONSTRAINT staff_invitations_expires_at_ck CHECK (expires_at > created_at),
  CONSTRAINT staff_invitations_used_revoked_ck CHECK (
    (used_at IS NULL OR revoked_at IS NULL)
    AND (used_at IS NULL OR used_at >= created_at)
    AND (revoked_at IS NULL OR revoked_at >= created_at)
  )
);
--> statement-breakpoint
CREATE INDEX staff_invitations_clinic_id_invited_by_idx
  ON public.staff_invitations (clinic_id, invited_by);
--> statement-breakpoint
CREATE INDEX staff_invitations_email_lookup_idx
  ON public.staff_invitations (clinic_id, email, created_at DESC);
--> statement-breakpoint
ALTER TABLE public.staff_invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.staff_invitations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.staff_invitations
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.staff_invitations FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.staff_invitations TO clinic_app;
