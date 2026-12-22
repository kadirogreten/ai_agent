-- 0020: Müşterinin teklife yanıtı. Mail, yanıtladığı teklife bağlanır; yapay zekânın okuduğu karar "öneri" olarak saklanır
-- (teklifin durumu ancak kullanıcı işaretleyince değişir).
ALTER TABLE lg_mail_messages
  ADD COLUMN offer_id            UUID REFERENCES lg_offers(id) ON DELETE SET NULL,
  ADD COLUMN offer_reply         JSONB,
  ADD COLUMN offer_reply_read_at TIMESTAMPTZ;
CREATE INDEX idx_lg_mail_messages_offer ON lg_mail_messages (offer_id) WHERE offer_id IS NOT NULL;
