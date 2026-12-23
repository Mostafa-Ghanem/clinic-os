ALTER TABLE public.clinics
  ADD COLUMN reminders_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN reminder_channel text NOT NULL DEFAULT 'chat',
  ADD COLUMN sms_fallback boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT clinics_reminder_channel_ck CHECK (reminder_channel IN ('chat','sms'));
