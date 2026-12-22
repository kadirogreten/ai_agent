-- 0018: Acenta yanıtlarını "öğretme" ve ek para birimleri.
-- cost_raw: modelin mailden taşıdığı ham sayılar. Kural değişince toplam bundan yeniden hesaplanır (yeniden okuma, yani token gerekmez).
ALTER TABLE lg_mail_messages ADD COLUMN cost_raw JSONB;

-- Bir ücretin birim metni ("local supplier", "cbm"…) neye göre çarpılır: kullanıcının öğrettiği, kuruluşa özel kurallar.
CREATE TABLE lg_fee_rules (
  org_id     UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  unit_key   TEXT        NOT NULL CHECK (length(unit_key) <= 40),
  basis      TEXT        NOT NULL CHECK (basis IN ('per_kg','per_shipment','per_supplier','excluded')),
  updated_by UUID        REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, unit_key)
);

-- Varış acentaları yerel para biriminde fiyat verir (ör. Fas: MAD).
ALTER TABLE lg_cost_quotes DROP CONSTRAINT lg_cost_quotes_currency_check;
ALTER TABLE lg_cost_quotes ADD CONSTRAINT lg_cost_quotes_currency_check CHECK (currency IN ('USD','EUR','TRY','GBP','MAD','KRW','SGD','AED','CNY','JPY','CHF'));
ALTER TABLE lg_offers DROP CONSTRAINT lg_offers_currency_check;
ALTER TABLE lg_offers ADD CONSTRAINT lg_offers_currency_check CHECK (currency IN ('USD','EUR','TRY','GBP','MAD','KRW','SGD','AED','CNY','JPY','CHF'));
