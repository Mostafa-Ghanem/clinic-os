CREATE TABLE public.drugs (
  id uuid PRIMARY KEY,
  trade_name_ar text NOT NULL,
  trade_name_en text,
  form text NOT NULL,
  strength text NOT NULL,
  manufacturer text,
  price_piastres integer,
  eda_reg_no text NOT NULL,
  search_text text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT drugs_eda_reg_no_key UNIQUE (eda_reg_no),
  CONSTRAINT drugs_price_piastres_ck CHECK (
    price_piastres IS NULL OR price_piastres >= 0
  )
);
--> statement-breakpoint
CREATE INDEX drugs_search_text_idx
  ON public.drugs (search_text text_pattern_ops)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
REVOKE ALL ON TABLE public.drugs FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON TABLE public.drugs TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.drug_ingredients (
  drug_id uuid NOT NULL REFERENCES public.drugs(id),
  ingredient_code text NOT NULL,
  amount text NOT NULL,
  CONSTRAINT drug_ingredients_pkey PRIMARY KEY (drug_id, ingredient_code)
);
--> statement-breakpoint
CREATE INDEX drug_ingredients_ingredient_code_idx
  ON public.drug_ingredients (ingredient_code, drug_id);
--> statement-breakpoint
REVOKE ALL ON TABLE public.drug_ingredients FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON TABLE public.drug_ingredients TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.drug_interactions (
  ingredient_a text NOT NULL,
  ingredient_b text NOT NULL,
  severity text NOT NULL,
  note text NOT NULL,
  CONSTRAINT drug_interactions_pkey PRIMARY KEY (ingredient_a, ingredient_b),
  CONSTRAINT drug_interactions_severity_ck CHECK (
    severity IN ('mild', 'moderate', 'severe')
  ),
  CONSTRAINT drug_interactions_pair_order_ck CHECK (
    ingredient_a COLLATE "C" < ingredient_b COLLATE "C"
  )
);
--> statement-breakpoint
REVOKE ALL ON TABLE public.drug_interactions FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON TABLE public.drug_interactions TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.prescriptions (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  visit_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  advice text,
  next_visit_date date,
  printed_at timestamptz,
  CONSTRAINT prescriptions_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT prescriptions_clinic_id_visit_id_key UNIQUE (clinic_id, visit_id),
  CONSTRAINT prescriptions_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT prescriptions_clinic_id_patient_id_visit_id_fkey FOREIGN KEY (
    clinic_id,
    patient_id,
    visit_id
  ) REFERENCES public.visits(clinic_id, patient_id, id)
);
--> statement-breakpoint
CREATE INDEX prescriptions_clinic_id_patient_id_visit_id_idx
  ON public.prescriptions (clinic_id, patient_id, visit_id);
--> statement-breakpoint
ALTER TABLE public.prescriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.prescriptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.prescriptions
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.prescriptions FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.prescriptions TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.prescription_items (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  prescription_id uuid NOT NULL,
  drug_id uuid REFERENCES public.drugs(id),
  free_text text,
  dose text NOT NULL,
  frequency text NOT NULL,
  duration text NOT NULL,
  route text,
  position smallint NOT NULL,
  CONSTRAINT prescription_items_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT prescription_items_clinic_id_prescription_id_fkey FOREIGN KEY (
    clinic_id,
    prescription_id
  ) REFERENCES public.prescriptions(clinic_id, id),
  CONSTRAINT prescription_items_drug_source_ck CHECK (
    (drug_id IS NOT NULL AND free_text IS NULL)
    OR (drug_id IS NULL AND free_text IS NOT NULL)
  ),
  CONSTRAINT prescription_items_position_ck CHECK (position >= 1)
);
--> statement-breakpoint
CREATE INDEX prescription_items_clinic_id_prescription_id_idx
  ON public.prescription_items (clinic_id, prescription_id);
--> statement-breakpoint
CREATE INDEX prescription_items_drug_id_idx
  ON public.prescription_items (drug_id);
--> statement-breakpoint
CREATE UNIQUE INDEX prescription_items_position_uq
  ON public.prescription_items (clinic_id, prescription_id, position)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.prescription_items ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.prescription_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.prescription_items
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.prescription_items FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.prescription_items TO clinic_app;
