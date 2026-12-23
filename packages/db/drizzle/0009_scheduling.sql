CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
CREATE TABLE public.schedules (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  provider_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  weekday smallint NOT NULL,
  start_time time NOT NULL,
  end_time time NOT NULL,
  slot_min smallint NOT NULL,
  CONSTRAINT schedules_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT schedules_clinic_id_provider_id_fkey FOREIGN KEY (clinic_id, provider_id)
    REFERENCES public.providers(clinic_id, id),
  CONSTRAINT schedules_clinic_id_branch_id_fkey FOREIGN KEY (clinic_id, branch_id)
    REFERENCES public.branches(clinic_id, id),
  CONSTRAINT schedules_weekday_ck CHECK (weekday BETWEEN 1 AND 7),
  CONSTRAINT schedules_window_ck CHECK (
    start_time < end_time
    AND EXTRACT(SECOND FROM start_time) = 0
    AND EXTRACT(SECOND FROM end_time) = 0
  ),
  CONSTRAINT schedules_slot_min_ck CHECK (
    slot_min BETWEEN 5 AND 240 AND slot_min % 5 = 0
  )
);
--> statement-breakpoint
CREATE INDEX schedules_clinic_id_provider_id_idx
  ON public.schedules (clinic_id, provider_id);
--> statement-breakpoint
CREATE INDEX schedules_clinic_id_branch_id_idx
  ON public.schedules (clinic_id, branch_id);
--> statement-breakpoint
CREATE UNIQUE INDEX schedules_slot_window_uq
  ON public.schedules (clinic_id, provider_id, branch_id, weekday, start_time)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.schedules ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.schedules FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.schedules
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.schedules FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.schedules TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.schedule_exceptions (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  provider_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  date date NOT NULL,
  kind text NOT NULL,
  start_time time,
  end_time time,
  reason text,
  CONSTRAINT schedule_exceptions_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT schedule_exceptions_clinic_id_provider_id_fkey FOREIGN KEY (clinic_id, provider_id)
    REFERENCES public.providers(clinic_id, id),
  CONSTRAINT schedule_exceptions_clinic_id_branch_id_fkey FOREIGN KEY (clinic_id, branch_id)
    REFERENCES public.branches(clinic_id, id),
  CONSTRAINT schedule_exceptions_kind_ck CHECK (kind IN ('off', 'extra')),
  CONSTRAINT schedule_exceptions_window_ck CHECK (
    (kind = 'off' AND start_time IS NULL AND end_time IS NULL)
    OR (
      kind = 'extra'
      AND start_time IS NOT NULL
      AND end_time IS NOT NULL
      AND start_time < end_time
      AND EXTRACT(SECOND FROM start_time) = 0
      AND EXTRACT(SECOND FROM end_time) = 0
    )
  )
);
--> statement-breakpoint
CREATE INDEX schedule_exceptions_clinic_id_provider_id_idx
  ON public.schedule_exceptions (clinic_id, provider_id);
--> statement-breakpoint
CREATE INDEX schedule_exceptions_clinic_id_branch_id_idx
  ON public.schedule_exceptions (clinic_id, branch_id);
--> statement-breakpoint
CREATE UNIQUE INDEX schedule_exceptions_off_uq
  ON public.schedule_exceptions (clinic_id, provider_id, branch_id, date)
  WHERE deleted_at IS NULL AND kind = 'off';
--> statement-breakpoint
CREATE UNIQUE INDEX schedule_exceptions_extra_uq
  ON public.schedule_exceptions (clinic_id, provider_id, branch_id, date, start_time)
  WHERE deleted_at IS NULL AND kind = 'extra';
--> statement-breakpoint
ALTER TABLE public.schedule_exceptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.schedule_exceptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.schedule_exceptions
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.schedule_exceptions FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.schedule_exceptions TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.appointments (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  patient_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  service_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  room_id uuid,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL,
  source text NOT NULL,
  booking_code text NOT NULL,
  notes text,
  CONSTRAINT appointments_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT appointments_clinic_id_booking_code_key UNIQUE (clinic_id, booking_code),
  CONSTRAINT appointments_clinic_id_patient_id_id_key UNIQUE (clinic_id, patient_id, id),
  CONSTRAINT appointments_clinic_id_patient_id_fkey FOREIGN KEY (clinic_id, patient_id)
    REFERENCES public.patients(clinic_id, id),
  CONSTRAINT appointments_clinic_id_provider_id_fkey FOREIGN KEY (clinic_id, provider_id)
    REFERENCES public.providers(clinic_id, id),
  CONSTRAINT appointments_clinic_id_service_id_fkey FOREIGN KEY (clinic_id, service_id)
    REFERENCES public.services(clinic_id, id),
  CONSTRAINT appointments_clinic_id_branch_id_fkey FOREIGN KEY (clinic_id, branch_id)
    REFERENCES public.branches(clinic_id, id),
  CONSTRAINT appointments_clinic_id_branch_id_room_id_fkey FOREIGN KEY (clinic_id, branch_id, room_id)
    REFERENCES public.rooms(clinic_id, branch_id, id),
  CONSTRAINT appointments_time_bounds_ck CHECK (ends_at > starts_at),
  CONSTRAINT appointments_status_ck CHECK (
    status IN ('booked', 'confirmed', 'arrived', 'in_room', 'done', 'no_show', 'cancelled')
  ),
  CONSTRAINT appointments_source_ck CHECK (
    source IN ('phone', 'walk_in', 'online')
  ),
  CONSTRAINT appointments_booking_code_ck CHECK (
    booking_code ~ '^[A-Z0-9]{12}$'
  ),
  CONSTRAINT appointments_provider_time_excl EXCLUDE USING gist (
    clinic_id WITH =,
    provider_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (deleted_at IS NULL AND status IN ('booked', 'confirmed', 'arrived', 'in_room')),
  CONSTRAINT appointments_room_time_excl EXCLUDE USING gist (
    clinic_id WITH =,
    room_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (deleted_at IS NULL AND room_id IS NOT NULL AND status IN ('booked', 'confirmed', 'arrived', 'in_room'))
);
--> statement-breakpoint
CREATE INDEX appointments_clinic_id_provider_id_idx
  ON public.appointments (clinic_id, provider_id);
--> statement-breakpoint
CREATE INDEX appointments_clinic_id_service_id_idx
  ON public.appointments (clinic_id, service_id);
--> statement-breakpoint
CREATE INDEX appointments_clinic_id_branch_id_room_id_idx
  ON public.appointments (clinic_id, branch_id, room_id);
--> statement-breakpoint
CREATE INDEX appointments_branch_schedule_idx
  ON public.appointments (clinic_id, branch_id, starts_at, id)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX appointments_patient_history_idx
  ON public.appointments (clinic_id, patient_id, starts_at DESC)
  WHERE deleted_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.appointments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.appointments
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.appointments FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.appointments TO clinic_app;
