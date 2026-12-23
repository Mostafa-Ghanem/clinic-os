CREATE TABLE public.sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token text NOT NULL,
  expires_at timestamptz NOT NULL,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sessions_token_key UNIQUE (token)
);
--> statement-breakpoint
CREATE INDEX sessions_user_id_idx ON public.sessions (user_id);
--> statement-breakpoint
CREATE INDEX sessions_expires_at_idx ON public.sessions (expires_at);
--> statement-breakpoint
REVOKE ALL ON TABLE public.sessions FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sessions TO clinic_auth;
--> statement-breakpoint
CREATE TABLE public.accounts (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  provider_id text NOT NULL,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  password text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT accounts_provider_id_account_id_key UNIQUE (provider_id, account_id)
);
--> statement-breakpoint
CREATE INDEX accounts_user_id_idx ON public.accounts (user_id);
--> statement-breakpoint
REVOKE ALL ON TABLE public.accounts FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.accounts TO clinic_auth;
--> statement-breakpoint
CREATE TABLE public.verifications (
  id uuid PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX verifications_identifier_idx ON public.verifications (identifier);
--> statement-breakpoint
CREATE INDEX verifications_expires_at_idx ON public.verifications (expires_at);
--> statement-breakpoint
REVOKE ALL ON TABLE public.verifications FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.verifications TO clinic_auth;
