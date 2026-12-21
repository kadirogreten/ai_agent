-- 0017: Forwarder yanıtları. Mail, yanıt beklenen maliyet kaydına bağlanır; yapay zekânın okuduğu fiyat "öneri" olarak saklanır
-- (maliyet kaydına ancak kullanıcı onayıyla yazılır).
ALTER TABLE lg_mail_messages
  ADD COLUMN quote_id        UUID REFERENCES lg_cost_quotes(id) ON DELETE SET NULL,
  ADD COLUMN cost_suggestion JSONB,
  ADD COLUMN cost_read_at    TIMESTAMPTZ;
CREATE INDEX idx_lg_mail_messages_quote ON lg_mail_messages (quote_id) WHERE quote_id IS NOT NULL;
-- Açıkken: forwarder yanıtı geldiğinde fiyat kendiliğinden okunur (aylık bütçe sınırı içinde). Kapalıyken kullanıcı düğmeyle okutur.
ALTER TABLE lg_llm_settings ADD COLUMN auto_read_costs BOOLEAN NOT NULL DEFAULT false;
