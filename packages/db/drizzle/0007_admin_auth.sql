ALTER TABLE public.staff_invitations
  ADD COLUMN managed boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE public.users
  ADD COLUMN managed_clinic_id uuid REFERENCES public.clinics(id);
--> statement-breakpoint
CREATE INDEX users_managed_clinic_id_idx
  ON public.users (managed_clinic_id)
  WHERE managed_clinic_id IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION public.users_enforce_immutable_managed_clinic()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NEW.managed_clinic_id IS DISTINCT FROM OLD.managed_clinic_id THEN
    RAISE EXCEPTION 'managed_clinic_id is immutable'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.users_enforce_immutable_managed_clinic() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER users_immutable_managed_clinic_trg
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.users_enforce_immutable_managed_clinic();
--> statement-breakpoint
CREATE FUNCTION public.memberships_enforce_managed_clinic_custody()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  bound_clinic_id uuid;
BEGIN
  SELECT u.managed_clinic_id
    INTO bound_clinic_id
    FROM public.users AS u
   WHERE u.id = NEW.user_id;

  IF bound_clinic_id IS NOT NULL AND bound_clinic_id IS DISTINCT FROM NEW.clinic_id THEN
    RAISE EXCEPTION 'managed identity cannot belong to another clinic'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.memberships_enforce_managed_clinic_custody() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER memberships_managed_clinic_custody_trg
  BEFORE INSERT OR UPDATE ON public.memberships
  FOR EACH ROW
  EXECUTE FUNCTION public.memberships_enforce_managed_clinic_custody();
--> statement-breakpoint
CREATE TABLE public.staff_password_resets (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL,
  user_id uuid NOT NULL,
  issued_by uuid NOT NULL,
  token_digest bytea NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  CONSTRAINT staff_password_resets_token_digest_key UNIQUE (token_digest),
  CONSTRAINT staff_password_resets_clinic_id_user_id_fkey FOREIGN KEY (clinic_id, user_id)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT staff_password_resets_clinic_id_issued_by_fkey FOREIGN KEY (clinic_id, issued_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT staff_password_resets_token_digest_ck CHECK (
    octet_length(token_digest) = 32
  ),
  CONSTRAINT staff_password_resets_expires_at_ck CHECK (expires_at > created_at),
  CONSTRAINT staff_password_resets_consumed_revoked_ck CHECK (
    (consumed_at IS NULL OR revoked_at IS NULL)
    AND (consumed_at IS NULL OR consumed_at >= created_at)
    AND (revoked_at IS NULL OR revoked_at >= created_at)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX staff_password_resets_active_user_uq
  ON public.staff_password_resets (user_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;
--> statement-breakpoint
CREATE INDEX staff_password_resets_clinic_id_user_id_idx
  ON public.staff_password_resets (clinic_id, user_id);
--> statement-breakpoint
CREATE INDEX staff_password_resets_clinic_id_issued_by_idx
  ON public.staff_password_resets (clinic_id, issued_by);
--> statement-breakpoint
REVOKE ALL ON TABLE public.staff_password_resets FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.staff_password_resets TO clinic_auth;
--> statement-breakpoint
CREATE TABLE public.sign_in_limits (
  scope text NOT NULL,
  subject_digest bytea NOT NULL,
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT sign_in_limits_pkey PRIMARY KEY (scope, subject_digest),
  CONSTRAINT sign_in_limits_scope_ck CHECK (scope IN ('client', 'pair')),
  CONSTRAINT sign_in_limits_subject_digest_ck CHECK (
    octet_length(subject_digest) = 32
  ),
  CONSTRAINT sign_in_limits_attempts_ck CHECK (attempts >= 0),
  CONSTRAINT sign_in_limits_expires_at_ck CHECK (expires_at > window_start)
);
--> statement-breakpoint
CREATE INDEX sign_in_limits_expires_at_idx
  ON public.sign_in_limits (expires_at);
--> statement-breakpoint
REVOKE ALL ON TABLE public.sign_in_limits FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sign_in_limits TO clinic_auth;
