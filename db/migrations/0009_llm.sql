-- 0009: LLM bağlantısı (mailden iş taslağı çıkarma). Anahtar şifreli saklanır, hiçbir yanıtta dönmez.
CREATE TABLE lg_llm_settings (
  org_id      UUID        PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  provider    TEXT        NOT NULL DEFAULT 'openai' CHECK (provider IN ('openai')),
  api_key_enc TEXT        NOT NULL,
  model       TEXT        NOT NULL CHECK (length(btrim(model)) > 0),
  updated_by  UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_lg_llm_settings_touch BEFORE UPDATE ON lg_llm_settings
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Hangi mailin içeriği dış servise gönderildi: kim, ne zaman (denetim için).
ALTER TABLE lg_mail_messages
  ADD COLUMN extracted_at TIMESTAMPTZ,
  ADD COLUMN extracted_by UUID REFERENCES users(id) ON DELETE SET NULL;
