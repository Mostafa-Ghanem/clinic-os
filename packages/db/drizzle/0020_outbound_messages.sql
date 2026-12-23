CREATE TABLE public.outbound_messages (
  id uuid PRIMARY KEY,
  clinic_id uuid NOT NULL REFERENCES public.clinics(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  appointment_id uuid,
  phone_challenge_id uuid,
  template_id uuid,
  kind text NOT NULL,
  channel text NOT NULL,
  to_e164 text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  provider_msg_id text,
  reply_text text,
  idempotency_key text NOT NULL,
  scheduled_at timestamptz NOT NULL,
  sent_at timestamptz,
  failed_at timestamptz,
  failure_code text,
  CONSTRAINT outbound_messages_clinic_id_id_key UNIQUE (clinic_id,id),
  CONSTRAINT outbound_messages_clinic_id_channel_idempotency_key_key UNIQUE (clinic_id,channel,idempotency_key),
  CONSTRAINT outbound_messages_appointment_fkey FOREIGN KEY (clinic_id,appointment_id) REFERENCES public.appointments(clinic_id,id),
  CONSTRAINT outbound_messages_challenge_fkey FOREIGN KEY (clinic_id,phone_challenge_id) REFERENCES public.booking_phone_challenges(clinic_id,id),
  CONSTRAINT outbound_messages_template_fkey FOREIGN KEY (clinic_id,template_id) REFERENCES public.message_templates(clinic_id,id),
  CONSTRAINT outbound_messages_kind_ck CHECK (kind IN ('phone_otp','booking_confirmation','reminder_24h','reminder_2h','follow_up')),
  CONSTRAINT outbound_messages_channel_ck CHECK (channel IN ('chat','sms')),
  CONSTRAINT outbound_messages_phone_ck CHECK (to_e164 ~ '^[+]20(10|11|12|15)[0-9]{8}$'),
  CONSTRAINT outbound_messages_status_ck CHECK (status IN ('pending','sent','delivered','read','failed')),
  CONSTRAINT outbound_messages_shape_ck CHECK (
    (kind = 'phone_otp' AND phone_challenge_id IS NOT NULL AND appointment_id IS NULL AND template_id IS NULL)
    OR (kind <> 'phone_otp' AND appointment_id IS NOT NULL AND phone_challenge_id IS NULL)
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX outbound_messages_provider_uq ON public.outbound_messages (clinic_id,channel,provider_msg_id) WHERE provider_msg_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX outbound_messages_pending_idx ON public.outbound_messages (clinic_id,status,scheduled_at) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX outbound_messages_appointment_fk_idx ON public.outbound_messages (clinic_id,appointment_id);
--> statement-breakpoint
CREATE INDEX outbound_messages_challenge_fk_idx ON public.outbound_messages (clinic_id,phone_challenge_id);
--> statement-breakpoint
CREATE INDEX outbound_messages_template_fk_idx ON public.outbound_messages (clinic_id,template_id);
--> statement-breakpoint
ALTER TABLE public.outbound_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.outbound_messages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON public.outbound_messages FOR ALL TO clinic_app
  USING (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid)
  WITH CHECK (clinic_id = nullif(current_setting('app.clinic_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE public.outbound_messages FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE public.outbound_messages TO clinic_app;
