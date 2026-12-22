-- 0022: Forwarder'ın rezervasyon teyidi. Mail işaretlenir; okunan uçuş/MAWB bilgisi saklanır ve rezervasyon kaydındaki boş alanlara yazılır.
ALTER TABLE lg_mail_messages
  ADD COLUMN booking_reply   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN booking_confirm JSONB,
  ADD COLUMN booking_read_at TIMESTAMPTZ,
  ADD COLUMN booking_applied TEXT[] NOT NULL DEFAULT '{}';
CREATE INDEX idx_lg_mail_messages_booking ON lg_mail_messages (shipment_id) WHERE booking_reply;
