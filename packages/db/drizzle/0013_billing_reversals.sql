CREATE TABLE public.payment_refunds (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  patient_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  cashbox_session_id uuid,
  amount_piastres integer NOT NULL,
  reason text NOT NULL,
  created_by uuid NOT NULL,
  request_key uuid NOT NULL,
  CONSTRAINT payment_refunds_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT payment_refunds_clinic_id_created_by_request_key_key UNIQUE (
    clinic_id,
    created_by,
    request_key
  ),
  CONSTRAINT payment_refunds_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT payment_refunds_clinic_id_patient_id_payment_id_fkey FOREIGN KEY (
    clinic_id,
    patient_id,
    payment_id
  ) REFERENCES public.payments(clinic_id, patient_id, id),
  CONSTRAINT payment_refunds_clinic_id_cashbox_session_id_fkey FOREIGN KEY (
    clinic_id,
    cashbox_session_id
  ) REFERENCES public.cashbox_sessions(clinic_id, id),
  CONSTRAINT payment_refunds_clinic_id_created_by_fkey FOREIGN KEY (clinic_id, created_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT payment_refunds_amount_piastres_ck CHECK (amount_piastres > 0),
  CONSTRAINT payment_refunds_reason_ck CHECK (
    reason = btrim(reason) AND char_length(reason) BETWEEN 1 AND 300
  )
);
--> statement-breakpoint
CREATE INDEX payment_refunds_clinic_id_patient_id_payment_id_idx
  ON public.payment_refunds (clinic_id, patient_id, payment_id);
--> statement-breakpoint
CREATE INDEX payment_refunds_clinic_id_cashbox_session_id_idx
  ON public.payment_refunds (clinic_id, cashbox_session_id);
--> statement-breakpoint
CREATE INDEX payment_refunds_patient_history_idx
  ON public.payment_refunds (clinic_id, patient_id, created_at DESC);
--> statement-breakpoint
ALTER TABLE public.payment_refunds ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.payment_refunds FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.payment_refunds
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.payment_refunds FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.payment_refunds TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.charge_voids (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  patient_id uuid NOT NULL,
  charge_id uuid NOT NULL,
  amount_piastres integer NOT NULL,
  reason text NOT NULL,
  created_by uuid NOT NULL,
  request_key uuid NOT NULL,
  CONSTRAINT charge_voids_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT charge_voids_clinic_id_charge_id_key UNIQUE (clinic_id, charge_id),
  CONSTRAINT charge_voids_clinic_id_created_by_request_key_key UNIQUE (
    clinic_id,
    created_by,
    request_key
  ),
  CONSTRAINT charge_voids_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT charge_voids_clinic_id_patient_id_charge_id_fkey FOREIGN KEY (
    clinic_id,
    patient_id,
    charge_id
  ) REFERENCES public.charges(clinic_id, patient_id, id),
  CONSTRAINT charge_voids_clinic_id_created_by_fkey FOREIGN KEY (clinic_id, created_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT charge_voids_amount_piastres_ck CHECK (amount_piastres >= 0),
  CONSTRAINT charge_voids_reason_ck CHECK (
    reason = btrim(reason) AND char_length(reason) BETWEEN 1 AND 300
  )
);
--> statement-breakpoint
CREATE INDEX charge_voids_clinic_id_patient_id_charge_id_idx
  ON public.charge_voids (clinic_id, patient_id, charge_id);
--> statement-breakpoint
CREATE INDEX charge_voids_patient_history_idx
  ON public.charge_voids (clinic_id, patient_id, created_at DESC);
--> statement-breakpoint
ALTER TABLE public.charge_voids ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.charge_voids FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.charge_voids
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.charge_voids FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.charge_voids TO clinic_app;
