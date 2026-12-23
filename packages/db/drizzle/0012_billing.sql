CREATE TABLE public.charges (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  patient_id uuid NOT NULL,
  appointment_id uuid,
  service_id uuid NOT NULL,
  amount_piastres integer NOT NULL,
  discount_piastres integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  request_key uuid NOT NULL,
  CONSTRAINT charges_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT charges_clinic_id_patient_id_id_key UNIQUE (clinic_id, patient_id, id),
  CONSTRAINT charges_clinic_id_created_by_request_key_key UNIQUE (
    clinic_id,
    created_by,
    request_key
  ),
  CONSTRAINT charges_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT charges_clinic_id_patient_id_appointment_id_fkey FOREIGN KEY (
    clinic_id,
    patient_id,
    appointment_id
  ) REFERENCES public.appointments(clinic_id, patient_id, id),
  CONSTRAINT charges_clinic_id_service_id_fkey FOREIGN KEY (clinic_id, service_id)
    REFERENCES public.services(clinic_id, id),
  CONSTRAINT charges_clinic_id_created_by_fkey FOREIGN KEY (clinic_id, created_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT charges_discount_ck CHECK (
    amount_piastres >= 0
    AND discount_piastres >= 0
    AND discount_piastres <= amount_piastres
  )
);
--> statement-breakpoint
CREATE INDEX charges_clinic_id_patient_id_appointment_id_idx
  ON public.charges (clinic_id, patient_id, appointment_id);
--> statement-breakpoint
CREATE INDEX charges_clinic_id_service_id_idx
  ON public.charges (clinic_id, service_id);
--> statement-breakpoint
CREATE INDEX charges_appointment_service_idx
  ON public.charges (clinic_id, appointment_id, service_id)
  WHERE appointment_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX charges_patient_history_idx
  ON public.charges (clinic_id, patient_id, created_at DESC);
--> statement-breakpoint
ALTER TABLE public.charges ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.charges FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.charges
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.charges FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.charges TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.cashbox_sessions (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  branch_id uuid NOT NULL,
  user_id uuid NOT NULL,
  opened_at timestamptz NOT NULL,
  closed_at timestamptz,
  opening_piastres integer NOT NULL DEFAULT 0,
  expected_piastres bigint,
  counted_piastres integer,
  closed_by uuid,
  CONSTRAINT cashbox_sessions_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT cashbox_sessions_clinic_id_branch_id_id_key UNIQUE (
    clinic_id,
    branch_id,
    id
  ),
  CONSTRAINT cashbox_sessions_clinic_id_branch_id_fkey FOREIGN KEY (clinic_id, branch_id)
    REFERENCES public.branches(clinic_id, id),
  CONSTRAINT cashbox_sessions_clinic_id_user_id_fkey FOREIGN KEY (clinic_id, user_id)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT cashbox_sessions_clinic_id_closed_by_fkey FOREIGN KEY (clinic_id, closed_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT cashbox_sessions_opening_piastres_ck CHECK (opening_piastres >= 0),
  CONSTRAINT cashbox_sessions_counted_piastres_ck CHECK (
    counted_piastres IS NULL OR counted_piastres >= 0
  ),
  CONSTRAINT cashbox_sessions_state_ck CHECK (
    (
      closed_at IS NULL
      AND expected_piastres IS NULL
      AND counted_piastres IS NULL
      AND closed_by IS NULL
    )
    OR (
      closed_at IS NOT NULL
      AND closed_at >= opened_at
      AND expected_piastres IS NOT NULL
      AND counted_piastres IS NOT NULL
      AND closed_by IS NOT NULL
    )
  )
);
--> statement-breakpoint
CREATE INDEX cashbox_sessions_clinic_id_user_id_idx
  ON public.cashbox_sessions (clinic_id, user_id);
--> statement-breakpoint
CREATE INDEX cashbox_sessions_clinic_id_closed_by_idx
  ON public.cashbox_sessions (clinic_id, closed_by);
--> statement-breakpoint
CREATE UNIQUE INDEX cashbox_sessions_open_drawer_uq
  ON public.cashbox_sessions (clinic_id, branch_id, user_id)
  WHERE deleted_at IS NULL AND closed_at IS NULL;
--> statement-breakpoint
CREATE INDEX cashbox_sessions_branch_history_idx
  ON public.cashbox_sessions (clinic_id, branch_id, opened_at DESC)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.cashbox_sessions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.cashbox_sessions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.cashbox_sessions
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.cashbox_sessions FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.cashbox_sessions TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.payments (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  patient_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  charge_id uuid,
  cashbox_session_id uuid,
  amount_piastres integer NOT NULL,
  method text NOT NULL,
  reference text,
  received_by uuid,
  receipt_no text NOT NULL,
  request_key uuid,
  CONSTRAINT payments_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT payments_clinic_id_receipt_no_key UNIQUE (clinic_id, receipt_no),
  CONSTRAINT payments_clinic_id_patient_id_id_key UNIQUE (clinic_id, patient_id, id),
  CONSTRAINT payments_clinic_id_received_by_request_key_key UNIQUE (
    clinic_id,
    received_by,
    request_key
  ),
  CONSTRAINT payments_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT payments_clinic_id_branch_id_fkey FOREIGN KEY (clinic_id, branch_id)
    REFERENCES public.branches(clinic_id, id),
  CONSTRAINT payments_clinic_id_branch_id_cashbox_session_id_fkey FOREIGN KEY (
    clinic_id,
    branch_id,
    cashbox_session_id
  ) REFERENCES public.cashbox_sessions(clinic_id, branch_id, id),
  CONSTRAINT payments_clinic_id_patient_id_charge_id_fkey FOREIGN KEY (
    clinic_id,
    patient_id,
    charge_id
  ) REFERENCES public.charges(clinic_id, patient_id, id),
  CONSTRAINT payments_clinic_id_received_by_fkey FOREIGN KEY (clinic_id, received_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT payments_amount_piastres_ck CHECK (amount_piastres > 0),
  CONSTRAINT payments_method_ck CHECK (
    method IN ('cash', 'card', 'transfer', 'wallet', 'instapay')
  ),
  CONSTRAINT payments_method_cashbox_ck CHECK (
    (method = 'cash' AND cashbox_session_id IS NOT NULL AND received_by IS NOT NULL)
    OR (method <> 'cash' AND cashbox_session_id IS NULL)
  ),
  CONSTRAINT payments_request_key_actor_ck CHECK (
    request_key IS NULL OR received_by IS NOT NULL
  )
);
--> statement-breakpoint
CREATE INDEX payments_clinic_id_branch_id_cashbox_session_id_idx
  ON public.payments (clinic_id, branch_id, cashbox_session_id);
--> statement-breakpoint
CREATE INDEX payments_clinic_id_patient_id_charge_id_idx
  ON public.payments (clinic_id, patient_id, charge_id);
--> statement-breakpoint
CREATE INDEX payments_patient_history_idx
  ON public.payments (clinic_id, patient_id, created_at DESC);
--> statement-breakpoint
CREATE INDEX payments_branch_history_idx
  ON public.payments (clinic_id, branch_id, created_at);
--> statement-breakpoint
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.payments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.payments
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.payments FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.payments TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.expenses (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  cashbox_session_id uuid NOT NULL,
  category text NOT NULL,
  amount_piastres integer NOT NULL,
  note text,
  created_by uuid NOT NULL,
  request_key uuid NOT NULL,
  CONSTRAINT expenses_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT expenses_clinic_id_created_by_request_key_key UNIQUE (
    clinic_id,
    created_by,
    request_key
  ),
  CONSTRAINT expenses_clinic_id_cashbox_session_id_fkey FOREIGN KEY (
    clinic_id,
    cashbox_session_id
  ) REFERENCES public.cashbox_sessions(clinic_id, id),
  CONSTRAINT expenses_clinic_id_created_by_fkey FOREIGN KEY (clinic_id, created_by)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT expenses_amount_piastres_ck CHECK (amount_piastres > 0)
);
--> statement-breakpoint
CREATE INDEX expenses_cashbox_history_idx
  ON public.expenses (clinic_id, cashbox_session_id, created_at);
--> statement-breakpoint
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.expenses FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.expenses
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.expenses FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.expenses TO clinic_app;
