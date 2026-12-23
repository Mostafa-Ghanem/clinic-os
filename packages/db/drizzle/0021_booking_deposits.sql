CREATE TABLE public.booking_deposits (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  appointment_id uuid NOT NULL,
  payment_id uuid,
  provider text NOT NULL,
  provider_reference text,
  idempotency_key text NOT NULL,
  amount_piastres integer NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  processed_at timestamptz,
  CONSTRAINT booking_deposits_clinic_id_id_key UNIQUE (clinic_id,id),
  CONSTRAINT booking_deposits_payment_id_key UNIQUE (payment_id),
  CONSTRAINT booking_deposits_clinic_id_idempotency_key_key UNIQUE (clinic_id,idempotency_key),
  CONSTRAINT booking_deposits_appointment_fkey FOREIGN KEY (clinic_id,appointment_id) REFERENCES public.appointments(clinic_id,id),
  CONSTRAINT booking_deposits_payment_fkey FOREIGN KEY (clinic_id,payment_id) REFERENCES public.payments(clinic_id,id),
  CONSTRAINT booking_deposits_provider_ck CHECK (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  CONSTRAINT booking_deposits_amount_ck CHECK (amount_piastres > 0),
  CONSTRAINT booking_deposits_status_ck CHECK (status IN ('pending','paid','failed','cancelled')),
  CONSTRAINT booking_deposits_paid_ck CHECK ((status = 'paid' AND payment_id IS NOT NULL AND processed_at IS NOT NULL) OR (status <> 'paid' AND payment_id IS NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX booking_deposits_provider_reference_uq ON public.booking_deposits (clinic_id,provider,provider_reference) WHERE provider_reference IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX booking_deposits_active_appointment_uq ON public.booking_deposits (clinic_id,appointment_id) WHERE deleted_at IS NULL AND status IN ('pending','paid');
--> statement-breakpoint
CREATE INDEX booking_deposits_appointment_fk_idx ON public.booking_deposits (clinic_id,appointment_id);
--> statement-breakpoint
CREATE INDEX booking_deposits_payment_fk_idx ON public.booking_deposits (clinic_id,payment_id);
--> statement-breakpoint
ALTER TABLE public.booking_deposits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.booking_deposits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.booking_deposits FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.booking_deposits FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.booking_deposits TO clinic_app;
