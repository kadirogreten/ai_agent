-- Lojistik (ship spares) — Faz 1 çekirdek şema. Düz PostgreSQL.
-- Plan: "AgentArmy Lojistik — Plan ve Checklist" (Veri modeli).
-- Faz 2–3 tabloları (cost_quotes, offers, bookings, milestones, documents, threads, messages) ayrı migration'da gelir.

-- ── lg_parties: tüm karşı taraflar, rol ile ──────────────────────────────────
CREATE TABLE lg_parties (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            TEXT        NOT NULL CHECK (length(btrim(name)) > 0),
  roles           TEXT[]      NOT NULL DEFAULT '{}'
                              CHECK (roles <@ ARRAY['customer','supplier','forwarder','courier',
                                                    'customs_broker','destination_agent','boat_agent','warehouse']::text[]),
  country         TEXT,
  city            TEXT,
  coverage        TEXT,
  language        TEXT        NOT NULL DEFAULT 'en' CHECK (language IN ('tr','en')),
  contacts        JSONB       NOT NULL DEFAULT '[]'::jsonb,
  consignee_block TEXT,
  notes           TEXT,
  is_active       BOOLEAN     NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE lg_parties IS
  'Müşteri, tedarikçi, forwarder, kurye, gümrük müşaviri, varış/alıcı acenta, bot acentası, depo. Bir taraf birden fazla rol taşıyabilir.';
CREATE UNIQUE INDEX uq_lg_parties_org_name ON lg_parties (org_id, lower(btrim(name)));
CREATE INDEX idx_lg_parties_roles ON lg_parties USING gin (roles);
CREATE TRIGGER trg_lg_parties_touch BEFORE UPDATE ON lg_parties
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ── lg_port_airports: liman → önerilen havalimanları ────────────────────────
-- org_id NULL = platform geneli başlangıç verisi; organizasyonun kendi satırı önceliklidir.
CREATE TABLE lg_port_airports (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     UUID        REFERENCES organizations(id) ON DELETE CASCADE,
  port_name  TEXT        NOT NULL CHECK (length(btrim(port_name)) > 0),
  country    TEXT,
  airports   TEXT[]      NOT NULL CHECK (cardinality(airports) > 0),
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_lg_port_airports
  ON lg_port_airports (COALESCE(org_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(port_name)));
CREATE TRIGGER trg_lg_port_airports_touch BEFORE UPDATE ON lg_port_airports
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Başlangıç verisi: yalnız SOP'de ve yazışmalarda açıkça geçen eşlemeler.
INSERT INTO lg_port_airports (org_id, port_name, country, airports, reason) VALUES
  (NULL, 'Rotterdam', 'Hollanda', ARRAY['AMS'], 'SOP: RTM uçuşu bulmak zor ve transit süresi uzun; AMS seçilir.'),
  (NULL, 'Dakar', 'Senegal', ARRAY['DSS'], 'PML262104: DOB acentası Blaise Diagne (DSS) havalimanını teyit etti.');

-- ── lg_shipments: talep / iş ─────────────────────────────────────────────────
CREATE TABLE lg_shipments (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            UUID        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  reference         TEXT        NOT NULL CHECK (length(btrim(reference)) > 0),
  customer_party_id UUID        REFERENCES lg_parties(id) ON DELETE SET NULL,
  customer_ref      TEXT,
  vessel_name       TEXT,
  vessel_imo        TEXT,
  service_type      TEXT        NOT NULL DEFAULT 'af'
                                CHECK (service_type IN ('af','af_dob','warehouse','import_dob','courier')),
  delivery_mode     TEXT        NOT NULL DEFAULT 'airport' CHECK (delivery_mode IN ('airport','vessel')),
  origin_country    TEXT,
  dest_country      TEXT,
  dest_port         TEXT,
  dest_airport      TEXT,
  vessel_eta        DATE,
  deadline          DATE,
  cargo_type        TEXT        NOT NULL DEFAULT 'unknown' CHECK (cargo_type IN ('general','dg','unknown')),
  stackable         BOOLEAN,
  consignee_block   TEXT,
  billing_address   TEXT,
  flight_preference TEXT        CHECK (flight_preference IS NULL OR flight_preference IN ('cheapest','fastest','direct')),
  notes             TEXT,
  stage             TEXT        NOT NULL DEFAULT 'talep'
                                CHECK (stage IN ('talep','maliyet','teklif','onay','rezervasyon','toplama',
                                                 'ambar_gumruk','yolda','varis_gumruk','teslim','pod','kapandi','iptal')),
  -- Kim bekleniyor: arayüzdeki beş durum etiketinin kaynağı.
  waiting_on        TEXT        NOT NULL DEFAULT 'you' CHECK (waiting_on IN ('you','agent','external','none')),
  blocked           BOOLEAN     NOT NULL DEFAULT false,
  next_step         TEXT,
  source            TEXT        NOT NULL DEFAULT 'form' CHECK (source IN ('form','mail','manual')),
  raw_request       TEXT,
  created_by        UUID        REFERENCES users(id) ON DELETE SET NULL,
  assignee_user_id  UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at         TIMESTAMPTZ,
  UNIQUE (org_id, reference)
);
COMMENT ON COLUMN lg_shipments.reference IS
  'PML{YY}{sıra}. lg_next_reference üretir; mevcut bir sistemden geliyorsa oluştururken elle verilebilir.';
CREATE INDEX idx_lg_shipments_org_stage ON lg_shipments (org_id, stage);
CREATE INDEX idx_lg_shipments_org_open ON lg_shipments (org_id, waiting_on) WHERE stage NOT IN ('kapandi','iptal');
CREATE INDEX idx_lg_shipments_customer ON lg_shipments (customer_party_id);
CREATE TRIGGER trg_lg_shipments_touch BEFORE UPDATE ON lg_shipments
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ── lg_pickups: toplama adresleri ────────────────────────────────────────────
CREATE TABLE lg_pickups (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id      UUID        NOT NULL REFERENCES lg_shipments(id) ON DELETE CASCADE,
  seq              INT         NOT NULL DEFAULT 1,
  company          TEXT,
  address          TEXT,
  city             TEXT,
  country          TEXT,
  contact_name     TEXT,
  contact_phone    TEXT,
  ready_now        BOOLEAN     NOT NULL DEFAULT false,
  ready_date       DATE,
  city_limits_only BOOLEAN     NOT NULL DEFAULT false,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_lg_pickups_shipment ON lg_pickups (shipment_id, seq);

-- ── lg_packages: kaplar ──────────────────────────────────────────────────────
CREATE TABLE lg_packages (
  id               UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id      UUID          NOT NULL REFERENCES lg_shipments(id) ON DELETE CASCADE,
  pickup_id        UUID          REFERENCES lg_pickups(id) ON DELETE SET NULL,
  seq              INT           NOT NULL DEFAULT 1,
  quantity         INT           NOT NULL DEFAULT 1 CHECK (quantity > 0),
  length_cm        NUMERIC(8,1)  CHECK (length_cm IS NULL OR length_cm > 0),
  width_cm         NUMERIC(8,1)  CHECK (width_cm  IS NULL OR width_cm  > 0),
  height_cm        NUMERIC(8,1)  CHECK (height_cm IS NULL OR height_cm > 0),
  weight_kg        NUMERIC(10,2) CHECK (weight_kg IS NULL OR weight_kg > 0),               -- beyan, adet başı
  actual_weight_kg NUMERIC(10,2) CHECK (actual_weight_kg IS NULL OR actual_weight_kg > 0), -- ambar tartısı, adet başı
  packaging        TEXT,
  stackable        BOOLEAN       NOT NULL DEFAULT true,
  dims_assumed     BOOLEAN       NOT NULL DEFAULT false,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_lg_packages_shipment ON lg_packages (shipment_id, seq);

-- ── lg_items: PO numaralı kalemler ───────────────────────────────────────────
CREATE TABLE lg_items (
  id             UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id    UUID          NOT NULL REFERENCES lg_shipments(id) ON DELETE CASCADE,
  seq            INT           NOT NULL DEFAULT 1,
  po_number      TEXT,
  description    TEXT          NOT NULL,
  quantity       NUMERIC(12,2),
  unit           TEXT,
  origin_country TEXT,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX idx_lg_items_shipment ON lg_items (shipment_id, seq);

-- ── PML referans sayacı ──────────────────────────────────────────────────────
CREATE TABLE lg_ref_counters (
  org_id   UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  year     INT  NOT NULL,
  last_seq INT  NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  PRIMARY KEY (org_id, year)
);
COMMENT ON TABLE lg_ref_counters IS
  'Mevcut numaralandırmadan devam etmek için last_seq elle ayarlanabilir (ör. 2330 → sonraki PML262331).';

CREATE FUNCTION lg_next_reference(p_org UUID)
RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
  v_year INT := EXTRACT(YEAR FROM (now() AT TIME ZONE 'Europe/Istanbul'))::INT;
  v_seq  INT;
BEGIN
  INSERT INTO lg_ref_counters (org_id, year, last_seq) VALUES (p_org, v_year, 1)
  ON CONFLICT (org_id, year) DO UPDATE SET last_seq = lg_ref_counters.last_seq + 1
  RETURNING last_seq INTO v_seq;
  RETURN 'PML' || to_char(v_year % 100, 'FM00') || lpad(v_seq::text, 4, '0');
END $$;

-- ── lg_create_shipment: talep + toplama + paket + kalem, tek transaction ────
-- p_payload: { shipment:{…}, pickups:[…], packages:[…], items:[…] }
-- packages[].pickup_index (0 tabanlı) verilirse ilgili toplama adresine bağlanır.
-- API girdiyi doğrulamış olarak gönderir; buradaki CHECK'ler son savunmadır.
CREATE FUNCTION lg_create_shipment(p_org UUID, p_user UUID, p_payload JSONB)
RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE
  s          JSONB := COALESCE(p_payload->'shipment', '{}'::jsonb);
  v_id       UUID;
  v_ref      TEXT  := NULLIF(btrim(COALESCE(s->>'reference', '')), '');
  v_customer UUID  := NULLIF(s->>'customer_party_id', '')::uuid;
  v_pickups  UUID[] := '{}';
  v_pid      UUID;
  e          JSONB;
  i          INT := 0;
  v_idx      INT;
BEGIN
  IF p_org IS NULL THEN RAISE EXCEPTION 'org zorunlu'; END IF;

  IF v_customer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM lg_parties WHERE id = v_customer AND org_id = p_org) THEN
    RAISE EXCEPTION 'Müşteri bulunamadı' USING ERRCODE = 'P0002';
  END IF;

  IF v_ref IS NULL THEN v_ref := lg_next_reference(p_org); END IF;

  INSERT INTO lg_shipments (
    org_id, reference, customer_party_id, customer_ref, vessel_name, vessel_imo,
    service_type, delivery_mode, origin_country, dest_country, dest_port, dest_airport,
    vessel_eta, deadline, cargo_type, stackable, consignee_block, billing_address,
    flight_preference, notes, stage, waiting_on, next_step, source, raw_request, created_by, assignee_user_id
  ) VALUES (
    p_org, v_ref, v_customer, NULLIF(s->>'customer_ref',''), NULLIF(s->>'vessel_name',''), NULLIF(s->>'vessel_imo',''),
    COALESCE(NULLIF(s->>'service_type',''), 'af'), COALESCE(NULLIF(s->>'delivery_mode',''), 'airport'),
    NULLIF(s->>'origin_country',''), NULLIF(s->>'dest_country',''), NULLIF(s->>'dest_port',''), NULLIF(s->>'dest_airport',''),
    NULLIF(s->>'vessel_eta','')::date, NULLIF(s->>'deadline','')::date,
    COALESCE(NULLIF(s->>'cargo_type',''), 'unknown'), NULLIF(s->>'stackable','')::boolean,
    NULLIF(s->>'consignee_block',''), NULLIF(s->>'billing_address',''),
    NULLIF(s->>'flight_preference',''), NULLIF(s->>'notes',''),
    COALESCE(NULLIF(s->>'stage',''), 'talep'), COALESCE(NULLIF(s->>'waiting_on',''), 'you'), NULLIF(s->>'next_step',''),
    COALESCE(NULLIF(s->>'source',''), 'form'), NULLIF(s->>'raw_request',''), p_user, p_user
  ) RETURNING id INTO v_id;

  i := 0;
  FOR e IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'pickups', '[]'::jsonb)) LOOP
    i := i + 1;
    INSERT INTO lg_pickups (shipment_id, seq, company, address, city, country, contact_name, contact_phone,
                            ready_now, ready_date, city_limits_only)
    VALUES (v_id, i, NULLIF(e->>'company',''), NULLIF(e->>'address',''), NULLIF(e->>'city',''), NULLIF(e->>'country',''),
            NULLIF(e->>'contact_name',''), NULLIF(e->>'contact_phone',''),
            COALESCE((e->>'ready_now')::boolean, false), NULLIF(e->>'ready_date','')::date,
            COALESCE((e->>'city_limits_only')::boolean, false))
    RETURNING id INTO v_pid;
    v_pickups := v_pickups || v_pid;
  END LOOP;

  i := 0;
  FOR e IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'packages', '[]'::jsonb)) LOOP
    i := i + 1;
    v_idx := NULLIF(e->>'pickup_index','')::int;
    v_pid := CASE WHEN v_idx IS NOT NULL AND v_idx >= 0 AND v_idx < cardinality(v_pickups) THEN v_pickups[v_idx + 1] ELSE NULL END;
    INSERT INTO lg_packages (shipment_id, pickup_id, seq, quantity, length_cm, width_cm, height_cm, weight_kg,
                             packaging, stackable, dims_assumed)
    VALUES (v_id, v_pid, i, COALESCE(NULLIF(e->>'quantity','')::int, 1),
            NULLIF(e->>'length_cm','')::numeric, NULLIF(e->>'width_cm','')::numeric, NULLIF(e->>'height_cm','')::numeric,
            NULLIF(e->>'weight_kg','')::numeric, NULLIF(e->>'packaging',''),
            COALESCE((e->>'stackable')::boolean, true), COALESCE((e->>'dims_assumed')::boolean, false));
  END LOOP;

  i := 0;
  FOR e IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'items', '[]'::jsonb)) LOOP
    i := i + 1;
    INSERT INTO lg_items (shipment_id, seq, po_number, description, quantity, unit, origin_country)
    VALUES (v_id, i, NULLIF(e->>'po_number',''), e->>'description', NULLIF(e->>'quantity','')::numeric,
            NULLIF(e->>'unit',''), NULLIF(e->>'origin_country',''));
  END LOOP;

  RETURN v_id;
END $$;
