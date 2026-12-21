-- 0012: Posta kutusundaki klasörden silinen/taşınan mailler burada "silinenler"e düşer (kayıt silinmez; işe bağlı yazışma geçmişi korunur).
ALTER TABLE lg_mail_messages ADD COLUMN removed_at TIMESTAMPTZ;
CREATE INDEX idx_lg_mail_messages_active ON lg_mail_messages (org_id, received_at DESC) WHERE removed_at IS NULL;
