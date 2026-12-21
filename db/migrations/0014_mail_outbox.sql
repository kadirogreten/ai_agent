-- 0014: Sistemden gönderilen yanıtlar. Gönderim her zaman bir kullanıcının onayıyla olur; kim, ne zaman, ne gönderdi kaydı tutulur.
CREATE TABLE lg_mail_outbox (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  account_id      UUID        REFERENCES lg_mail_accounts(id) ON DELETE SET NULL,
  shipment_id     UUID        REFERENCES lg_shipments(id) ON DELETE SET NULL,
  reply_to_id     UUID        REFERENCES lg_mail_messages(id) ON DELETE SET NULL,
  kind            TEXT        NOT NULL CHECK (kind IN ('missing_info','job_created','other')),
  to_email        TEXT,
  subject         TEXT        NOT NULL,
  body_text       TEXT        NOT NULL,
  sent_by         UUID        REFERENCES users(id) ON DELETE SET NULL,
  sent_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_lg_mail_outbox_shipment ON lg_mail_outbox (shipment_id, sent_at DESC);
ALTER TABLE lg_mail_messages ADD COLUMN replied_at TIMESTAMPTZ;
