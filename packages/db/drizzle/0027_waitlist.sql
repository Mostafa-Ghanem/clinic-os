CREATE TABLE public.waitlist_entries (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  patient_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  service_id uuid NOT NULL,
  date_from date NOT NULL,
  date_to date NOT NULL,
  status text NOT NULL DEFAULT 'waiting',
  created_by uuid NOT NULL,
  CONSTRAINT waitlist_entries_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT waitlist_entries_patient_fkey FOREIGN KEY (clinic_id, patient_id) REFERENCES public.patients(clinic_id, id),
  CONSTRAINT waitlist_entries_provider_fkey FOREIGN KEY (clinic_id, provider_id) REFERENCES public.providers(clinic_id, id),
  CONSTRAINT waitlist_entries_branch_fkey FOREIGN KEY (clinic_id, branch_id) REFERENCES public.branches(clinic_id, id),
  CONSTRAINT waitlist_entries_service_fkey FOREIGN KEY (clinic_id, service_id) REFERENCES public.services(clinic_id, id),
  CONSTRAINT waitlist_entries_created_by_fkey FOREIGN KEY (clinic_id, created_by) REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT waitlist_entries_range_ck CHECK (date_to >= date_from),
  CONSTRAINT waitlist_entries_status_ck CHECK (status IN ('waiting', 'offered', 'booked', 'cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX waitlist_entries_live_uq ON public.waitlist_entries (clinic_id, patient_id, provider_id, branch_id)
  WHERE status IN ('waiting', 'offered');
--> statement-breakpoint
CREATE INDEX waitlist_entries_queue_idx ON public.waitlist_entries (clinic_id, provider_id, branch_id, created_at)
  WHERE status = 'waiting';
--> statement-breakpoint
CREATE TABLE public.waitlist_offers (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  entry_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  appointment_id uuid,
  send_status text NOT NULL DEFAULT 'pending',
  send_attempts smallint NOT NULL DEFAULT 0,
  next_send_at timestamptz NOT NULL,
  provider_msg_id text,
  CONSTRAINT waitlist_offers_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT waitlist_offers_entry_fkey FOREIGN KEY (clinic_id, entry_id) REFERENCES public.waitlist_entries(clinic_id, id),
  CONSTRAINT waitlist_offers_provider_fkey FOREIGN KEY (clinic_id, provider_id) REFERENCES public.providers(clinic_id, id),
  CONSTRAINT waitlist_offers_branch_fkey FOREIGN KEY (clinic_id, branch_id) REFERENCES public.branches(clinic_id, id),
  CONSTRAINT waitlist_offers_appointment_fkey FOREIGN KEY (clinic_id, appointment_id) REFERENCES public.appointments(clinic_id, id),
  CONSTRAINT waitlist_offers_expiry_ck CHECK (expires_at > created_at AND expires_at <= starts_at),
  CONSTRAINT waitlist_offers_status_ck CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'unavailable', 'withdrawn')),
  CONSTRAINT waitlist_offers_accepted_ck CHECK ((status = 'accepted') = (appointment_id IS NOT NULL)),
  CONSTRAINT waitlist_offers_send_status_ck CHECK (send_status IN ('pending', 'sent', 'failed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX waitlist_offers_entry_pending_uq ON public.waitlist_offers (clinic_id, entry_id)
  WHERE status = 'pending';
--> statement-breakpoint
CREATE UNIQUE INDEX waitlist_offers_slot_pending_uq ON public.waitlist_offers (clinic_id, provider_id, starts_at)
  WHERE status = 'pending';
--> statement-breakpoint
CREATE INDEX waitlist_offers_entry_idx ON public.waitlist_offers (clinic_id, entry_id, created_at);
--> statement-breakpoint
CREATE INDEX waitlist_offers_due_idx ON public.waitlist_offers (clinic_id, expires_at)
  WHERE status = 'pending';
--> statement-breakpoint
ALTER TABLE public.waitlist_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.waitlist_entries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.waitlist_entries FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.waitlist_entries FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.waitlist_entries TO clinic_app;
--> statement-breakpoint
ALTER TABLE public.waitlist_offers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.waitlist_offers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.waitlist_offers FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.waitlist_offers FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.waitlist_offers TO clinic_app;
