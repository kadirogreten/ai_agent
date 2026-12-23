-- 0024: mail ekleri, forwarder/acenta güncelleme mailleri, teslim hatası işareti, kur tablosu, hatırlatma türü.

-- ── Mail ekleri: işe bağlı maillerin dosyaları indirilir ve Belgeler sekmesinde görünür ──
CREATE TABLE lg_mail_attachments (
  id                     UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id                 UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  message_id             UUID        NOT NULL REFERENCES lg_mail_messages(id) ON DELETE CASCADE,
  provider_attachment_id TEXT        NOT NULL,
  name                   TEXT        NOT NULL,
  content_type           TEXT,
  size_bytes             INTEGER     NOT NULL CHECK (size_bytes >= 0),
  -- Boyut sınırını aşan dosyanın içeriği saklanmaz; neden atlandığı yazılır.
  content                BYTEA,
  skipped_reason         TEXT,
  -- Kullanıcının işaretlediği belge türü (fatura, AWB, POD...).
  doc_kind               TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (message_id, provider_attachment_id)
);
COMMENT ON TABLE lg_mail_attachments IS 'İşe bağlı gelen maillerin ekleri. İçerik veritabanında saklanır (yedekle birlikte taşınır).';
CREATE INDEX idx_lg_mail_attachments_message ON lg_mail_attachments (message_id);

ALTER TABLE lg_mail_messages
  ADD COLUMN attachments_fetched_at TIMESTAMPTZ,
  -- Teslim edilemedi bildirimi işe uyarı olarak işlendi mi.
  ADD COLUMN bounce_noted_at TIMESTAMPTZ,
  -- Rezervasyon kesinleştikten sonra forwarder / varış acentasından gelen durum maili.
  ADD COLUMN ops_update BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN ops_read JSONB,
  ADD COLUMN ops_read_at TIMESTAMPTZ,
  ADD COLUMN ops_applied TEXT[] NOT NULL DEFAULT '{}';
CREATE INDEX idx_lg_mail_messages_ops ON lg_mail_messages (org_id, shipment_id) WHERE ops_update;

-- ── Kur tablosu: kuruluşun elle girdiği kurlar (1 USD = per_usd birim) ──
CREATE TABLE lg_fx_rates (
  org_id     UUID           NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  currency   TEXT           NOT NULL CHECK (currency ~ '^[A-Z]{3}$' AND currency <> 'USD'),
  per_usd    NUMERIC(18,6)  NOT NULL CHECK (per_usd > 0),
  updated_by UUID           REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ    NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, currency)
);
COMMENT ON TABLE lg_fx_rates IS 'Elle girilen kurlar: 1 USD kaç birim eder. Çeviri yalnız öneridir; tekliflere yazılan tutarı kullanıcı onaylar.';

ALTER TABLE lg_mail_outbox DROP CONSTRAINT lg_mail_outbox_kind_check;
ALTER TABLE lg_mail_outbox ADD CONSTRAINT lg_mail_outbox_kind_check CHECK (kind IN (
  'missing_info','job_created','cost_request','offer','offer_ack','booking_request','schedule_confirm','flight_info',
  'dob_request','pre_alert','status_update','pod_request','reminder','other'));
