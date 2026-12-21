-- 0010: LLM harcama kaydı. Her OpenAI çağrısı bir satır; tutar, çağrı anındaki birim fiyatla hesaplanıp saklanır
-- (fiyat sonradan değişse de geçmiş tutarlar değişmez).
ALTER TABLE lg_llm_settings
  ADD COLUMN price_in     NUMERIC(10,4) CHECK (price_in     >= 0),  -- USD / 1M giriş token
  ADD COLUMN price_cached NUMERIC(10,4) CHECK (price_cached >= 0),  -- USD / 1M önbellekten okunan giriş token
  ADD COLUMN price_out    NUMERIC(10,4) CHECK (price_out    >= 0);  -- USD / 1M çıkış token (akıl yürütme dahil)

UPDATE lg_llm_settings SET price_in = 8, price_cached = 0.40, price_out = 40 WHERE model = 'gpt-6.3-astra' AND price_in IS NULL;

CREATE TABLE lg_llm_usage (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id          UUID        REFERENCES users(id) ON DELETE SET NULL,
  mail_message_id  UUID        REFERENCES lg_mail_messages(id) ON DELETE SET NULL,
  purpose          TEXT        NOT NULL DEFAULT 'mail_extract',
  model            TEXT        NOT NULL,
  input_tokens     INTEGER     NOT NULL CHECK (input_tokens >= 0),
  cached_tokens    INTEGER     NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
  output_tokens    INTEGER     NOT NULL CHECK (output_tokens >= 0),
  reasoning_tokens INTEGER     NOT NULL DEFAULT 0 CHECK (reasoning_tokens >= 0),
  cost_usd         NUMERIC(12,6),          -- fiyat girilmemişse NULL
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_lg_llm_usage_org_time ON lg_llm_usage (org_id, created_at DESC);
