-- 0004: Faz 2 — maliyet kayıtları (acentalardan gelen alış fiyatları) ve müşteri teklifleri.

-- ── lg_cost_quotes: bir iş için bir taraftan istenen / alınan maliyet ───────
CREATE TABLE lg_cost_quotes (
  id            UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id   UUID          NOT NULL REFERENCES lg_shipments(id) ON DELETE CASCADE,
  -- RESTRICT: maliyet kaydı olan taraf silinemez (pasife alınır).
  party_id      UUID          NOT NULL REFERENCES lg_parties(id) ON DELETE RESTRICT,
  kind          TEXT          NOT NULL CHECK (kind IN ('airfreight','dob','customs','pickup','courier','other')),
  status        TEXT          NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','received','declined')),
  selected      BOOLEAN       NOT NULL DEFAULT false,
  currency      TEXT          NOT NULL DEFAULT 'USD' CHECK (currency IN ('USD','EUR','TRY','GBP')),
  amount        NUMERIC(12,2) CHECK (amount IS NULL OR amount >= 0),
  rate_per_kg   NUMERIC(10,4) CHECK (rate_per_kg IS NULL OR rate_per_kg >= 0),
  chargeable_kg NUMERIC(10,2) CHECK (chargeable_kg IS NULL OR chargeable_kg > 0),
  carrier       TEXT,
  routing       TEXT,
  transit_time  TEXT,
  valid_until   DATE,
  notes         TEXT,
  requested_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  received_at   TIMESTAMPTZ,
  created_by    UUID          REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  -- Alınmış bir maliyetin tutarı olmalı; yalnız alınmış maliyet seçilebilir.
  CHECK (status <> 'received' OR amount IS NOT NULL),
  CHECK (NOT selected OR status = 'received')
);
COMMENT ON TABLE lg_cost_quotes IS 'Alış tarafı: forwarder, DOB acentası, gümrük müşaviri vb. taraflardan istenen ve alınan maliyetler.';
CREATE INDEX idx_lg_cost_quotes_shipment ON lg_cost_quotes (shipment_id);
CREATE INDEX idx_lg_cost_quotes_party ON lg_cost_quotes (party_id, created_at DESC);
CREATE TRIGGER trg_lg_cost_quotes_touch BEFORE UPDATE ON lg_cost_quotes
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ── lg_offers: müşteriye giden teklif, sürümlü ──────────────────────────────
-- steps: [{ key:'af'|'dob', title, transit, lines:[{ label, amount, at_cost }] }]
-- total / has_at_cost / body_text API tarafından ortak hesap koduyla üretilir ve saklanır
-- (gönderilen metin sonradan değişmesin diye).
CREATE TABLE lg_offers (
  id              UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id     UUID          NOT NULL REFERENCES lg_shipments(id) ON DELETE CASCADE,
  version         INT           NOT NULL CHECK (version > 0),
  status          TEXT          NOT NULL DEFAULT 'draft'
                                CHECK (status IN ('draft','pending_approval','approved','sent','accepted','rejected','superseded')),
  currency        TEXT          NOT NULL DEFAULT 'USD' CHECK (currency IN ('USD','EUR','TRY','GBP')),
  language        TEXT          NOT NULL DEFAULT 'tr' CHECK (language IN ('tr','en')),
  addressee       TEXT,
  intro           TEXT,
  steps           JSONB         NOT NULL DEFAULT '[]'::jsonb,
  total           NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  has_at_cost     BOOLEAN       NOT NULL DEFAULT false,
  body_text       TEXT          NOT NULL DEFAULT '',
  valid_until     DATE,
  revision_reason TEXT,
  decision_note   TEXT,
  created_by      UUID          REFERENCES users(id) ON DELETE SET NULL,
  submitted_at    TIMESTAMPTZ,
  approved_by     UUID          REFERENCES users(id) ON DELETE SET NULL,
  approved_at     TIMESTAMPTZ,
  sent_at         TIMESTAMPTZ,
  decided_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ   NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, version)
);
COMMENT ON TABLE lg_offers IS 'Satış tarafı. Akış: draft → pending_approval → approved → sent → accepted | rejected. Yeni sürüm eskileri superseded yapar.';
CREATE INDEX idx_lg_offers_pending ON lg_offers (status) WHERE status = 'pending_approval';
CREATE TRIGGER trg_lg_offers_touch BEFORE UPDATE ON lg_offers
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
