CREATE TABLE public.appointment_events (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  appointment_id uuid NOT NULL,
  from_status text,
  to_status text NOT NULL,
  actor_id uuid,
  at timestamptz NOT NULL,
  CONSTRAINT appointment_events_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT appointment_events_clinic_id_appointment_id_fkey FOREIGN KEY (clinic_id, appointment_id)
    REFERENCES public.appointments(clinic_id, id),
  CONSTRAINT appointment_events_clinic_id_actor_id_fkey FOREIGN KEY (clinic_id, actor_id)
    REFERENCES public.memberships(clinic_id, user_id),
  CONSTRAINT appointment_events_from_status_ck CHECK (
    from_status IS NULL
    OR from_status IN ('booked', 'confirmed', 'arrived', 'in_room', 'done', 'no_show', 'cancelled')
  ),
  CONSTRAINT appointment_events_to_status_ck CHECK (
    to_status IN ('booked', 'confirmed', 'arrived', 'in_room', 'done', 'no_show', 'cancelled')
  ),
  CONSTRAINT appointment_events_status_transition_ck CHECK (
    from_status IS DISTINCT FROM to_status
  )
);
--> statement-breakpoint
CREATE INDEX appointment_events_clinic_id_actor_id_idx
  ON public.appointment_events (clinic_id, actor_id);
--> statement-breakpoint
CREATE INDEX appointment_events_history_idx
  ON public.appointment_events (clinic_id, appointment_id, at, id);
--> statement-breakpoint
ALTER TABLE public.appointment_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.appointment_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.appointment_events
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.appointment_events FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE public.appointment_events TO clinic_app;
--> statement-breakpoint
CREATE TABLE public.queue_entries (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  appointment_id uuid NOT NULL,
  position integer NOT NULL,
  called_at timestamptz,
  entered_at timestamptz,
  left_at timestamptz,
  CONSTRAINT queue_entries_clinic_id_id_key UNIQUE (clinic_id, id),
  CONSTRAINT queue_entries_clinic_id_appointment_id_key UNIQUE (clinic_id, appointment_id),
  CONSTRAINT queue_entries_clinic_id_appointment_id_fkey FOREIGN KEY (clinic_id, appointment_id)
    REFERENCES public.appointments(clinic_id, id),
  CONSTRAINT queue_entries_position_ck CHECK (position >= 1),
  CONSTRAINT queue_entries_timestamps_ck CHECK (
    (entered_at IS NULL OR (called_at IS NOT NULL AND entered_at >= called_at))
    AND (left_at IS NULL OR (entered_at IS NOT NULL AND left_at >= entered_at))
  )
);
--> statement-breakpoint
CREATE INDEX queue_entries_active_board_idx
  ON public.queue_entries (clinic_id, position, id)
  WHERE deleted_at IS NULL AND left_at IS NULL;
--> statement-breakpoint
ALTER TABLE public.queue_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.queue_entries FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.queue_entries
  AS PERMISSIVE FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.queue_entries FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.queue_entries TO clinic_app;
