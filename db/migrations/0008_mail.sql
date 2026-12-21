-- 0008: e-posta bağlantısı (Microsoft Graph, kullanıcının kendi onayıyla) ve okunan mailler.

-- ── lg_mail_accounts: organizasyon başına tek bağlı kutu ────────────────────
-- client_secret_enc ve refresh_token_enc AES-256-GCM ile şifreli saklanır (anahtar sunucu ortamından türetilir);
-- hiçbir API yanıtında dönmez.
CREATE TABLE lg_mail_accounts (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            UUID        NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  provider          TEXT        NOT NULL DEFAULT 'microsoft' CHECK (provider IN ('microsoft')),
  client_id         TEXT        NOT NULL,
  client_secret_enc TEXT        NOT NULL,
  folder_name       TEXT        NOT NULL CHECK (length(btrim(folder_name)) > 0),
  folder_id         TEXT,
  email             TEXT,
  refresh_token_enc TEXT,
  connected_at      TIMESTAMPTZ,
  connected_by      UUID        REFERENCES users(id) ON DELETE SET NULL,
  last_sync_at      TIMESTAMPTZ,
  last_error        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_lg_mail_accounts_touch BEFORE UPDATE ON lg_mail_accounts
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ── lg_mail_messages: yalnız seçilen klasörden okunan mailler ───────────────
-- İçerik güvenilmeyen dış veridir: düz metin olarak saklanır ve gösterilir, hiçbir zaman komut sayılmaz.
CREATE TABLE lg_mail_messages (
  id                  UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  account_id          UUID        NOT NULL REFERENCES lg_mail_accounts(id) ON DELETE CASCADE,
  provider_message_id TEXT        NOT NULL,
  internet_message_id TEXT,
  conversation_id     TEXT,
  subject             TEXT,
  from_name           TEXT,
  from_email          TEXT,
  to_emails           TEXT[]      NOT NULL DEFAULT '{}',
  received_at         TIMESTAMPTZ,
  body_preview        TEXT,
  body_text           TEXT,
  has_attachments     BOOLEAN     NOT NULL DEFAULT false,
  shipment_id         UUID        REFERENCES lg_shipments(id) ON DELETE SET NULL,
  -- auto: PML numarası veya yanıt zinciriyle kendiliğinden bağlandı; manual: kullanıcı bağladı; none: eşleşmedi
  match_kind          TEXT        NOT NULL DEFAULT 'none' CHECK (match_kind IN ('auto','manual','none')),
  match_reason        TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, provider_message_id)
);
CREATE INDEX idx_lg_mail_messages_org_received ON lg_mail_messages (org_id, received_at DESC);
CREATE INDEX idx_lg_mail_messages_shipment ON lg_mail_messages (shipment_id, received_at);
CREATE INDEX idx_lg_mail_messages_conversation ON lg_mail_messages (account_id, conversation_id);
