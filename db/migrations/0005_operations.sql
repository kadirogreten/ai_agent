-- 0005: Faz 3 — operasyon takibi: rezervasyon, toplama aracı, kilometre taşları, belge kontrol listesi.

-- ── lg_bookings: iş başına tek rezervasyon kaydı ────────────────────────────
CREATE TABLE lg_bookings (
  id                    UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id           UUID          NOT NULL UNIQUE REFERENCES lg_shipments(id) ON DELETE CASCADE,
  mode                  TEXT          NOT NULL DEFAULT 'air' CHECK (mode IN ('air','courier')),
  forwarder_party_id    UUID          REFERENCES lg_parties(id) ON DELETE SET NULL,
  dest_agent_party_id   UUID          REFERENCES lg_parties(id) ON DELETE SET NULL,
  mawb                  TEXT,
  hawb                  TEXT,
  carrier               TEXT,
  flight_no             TEXT,
  flight_date           DATE,
  routing               TEXT,
  warehouse             TEXT,
  cutoff_at             TIMESTAMPTZ,
  tracking_no           TEXT,
  delivery_place        TEXT,
  -- Rezervasyondaki beyan ve ambar tartısı; fark varsa teklif revize edilir.
  booked_pieces         INT           CHECK (booked_pieces IS NULL OR booked_pieces > 0),
  booked_weight_kg      NUMERIC(10,2) CHECK (booked_weight_kg IS NULL OR booked_weight_kg > 0),
  weighed_pieces        INT           CHECK (weighed_pieces IS NULL OR weighed_pieces > 0),
  weighed_gross_kg      NUMERIC(10,2) CHECK (weighed_gross_kg IS NULL OR weighed_gross_kg > 0),
  weighed_chargeable_kg NUMERIC(10,2) CHECK (weighed_chargeable_kg IS NULL OR weighed_chargeable_kg > 0),
  notes                 TEXT,
  created_by            UUID          REFERENCES users(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_lg_bookings_touch BEFORE UPDATE ON lg_bookings
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ── Toplama: araç ve şoför ──────────────────────────────────────────────────
ALTER TABLE lg_pickups
  ADD COLUMN pickup_at     TIMESTAMPTZ,
  ADD COLUMN vehicle_plate TEXT,
  ADD COLUMN driver_name   TEXT,
  ADD COLUMN driver_phone  TEXT;

-- ── lg_milestones: zaman çizelgesi ──────────────────────────────────────────
-- İşin aşaması kilometre taşlarından türetilir (API: en ileri taşın aşaması).
CREATE TABLE lg_milestones (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id UUID        NOT NULL REFERENCES lg_shipments(id) ON DELETE CASCADE,
  kind        TEXT        NOT NULL CHECK (kind IN ('booked','pickup_planned','picked_up','warehouse_in','export_cleared','departed',
                                                   'arrived','import_cleared','out_for_delivery','delivered','pod_received',
                                                   'problem','problem_resolved','note')),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  note        TEXT,
  created_by  UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_lg_milestones_shipment ON lg_milestones (shipment_id, occurred_at);

-- ── lg_documents: belge kontrol listesi (dosya saklanmaz; durum ve nerede olduğu tutulur) ──
CREATE TABLE lg_documents (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id UUID        NOT NULL REFERENCES lg_shipments(id) ON DELETE CASCADE,
  kind        TEXT        NOT NULL CHECK (kind IN ('invoice','packing_list','instruction','liability_letter','msds',
                                                   'export_declaration','draft_awb','final_awb','pre_alert','pod')),
  status      TEXT        NOT NULL DEFAULT 'missing' CHECK (status IN ('missing','received','sent','not_needed')),
  reference   TEXT,
  note        TEXT,
  updated_by  UUID        REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, kind)
);
CREATE TRIGGER trg_lg_documents_touch BEFORE UPDATE ON lg_documents
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- ── lg_update_shipment: talep düzenlenince toplama aracı bilgisi kaybolmasın ─
-- Toplama satırları baştan yazılır; araç/şoför/saat bilgisi sıra numarasına göre geri konur.
CREATE OR REPLACE FUNCTION lg_update_shipment(p_org UUID, p_id UUID, p_payload JSONB)
RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE
  s          JSONB := COALESCE(p_payload->'shipment', '{}'::jsonb);
  v_customer UUID  := NULLIF(s->>'customer_party_id', '')::uuid;
  v_pickups  UUID[] := '{}';
  v_keep     JSONB;
  v_pid      UUID;
  e          JSONB;
  k          JSONB;
  i          INT := 0;
  v_idx      INT;
BEGIN
  PERFORM 1 FROM lg_shipments WHERE id = p_id AND org_id = p_org FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'İş bulunamadı' USING ERRCODE = 'P0001'; END IF;

  IF v_customer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM lg_parties WHERE id = v_customer AND org_id = p_org) THEN
    RAISE EXCEPTION 'Müşteri bulunamadı' USING ERRCODE = 'P0002';
  END IF;

  UPDATE lg_shipments SET
    customer_party_id = v_customer,
    customer_ref      = NULLIF(s->>'customer_ref',''),
    vessel_name       = NULLIF(s->>'vessel_name',''),
    vessel_imo        = NULLIF(s->>'vessel_imo',''),
    service_type      = COALESCE(NULLIF(s->>'service_type',''), service_type),
    delivery_mode     = COALESCE(NULLIF(s->>'delivery_mode',''), delivery_mode),
    origin_country    = NULLIF(s->>'origin_country',''),
    dest_country      = NULLIF(s->>'dest_country',''),
    dest_port         = NULLIF(s->>'dest_port',''),
    dest_airport      = NULLIF(s->>'dest_airport',''),
    vessel_eta        = NULLIF(s->>'vessel_eta','')::date,
    deadline          = NULLIF(s->>'deadline','')::date,
    cargo_type        = COALESCE(NULLIF(s->>'cargo_type',''), cargo_type),
    stackable         = NULLIF(s->>'stackable','')::boolean,
    consignee_block   = NULLIF(s->>'consignee_block',''),
    billing_address   = NULLIF(s->>'billing_address',''),
    flight_preference = NULLIF(s->>'flight_preference',''),
    notes             = NULLIF(s->>'notes',''),
    stage             = COALESCE(NULLIF(s->>'stage',''), stage),
    waiting_on        = COALESCE(NULLIF(s->>'waiting_on',''), waiting_on),
    next_step         = CASE WHEN s ? 'next_step' THEN NULLIF(s->>'next_step','') ELSE next_step END
  WHERE id = p_id AND org_id = p_org;

  SELECT COALESCE(jsonb_object_agg(seq::text, jsonb_build_object('pickup_at', pickup_at, 'vehicle_plate', vehicle_plate,
                                                                 'driver_name', driver_name, 'driver_phone', driver_phone)), '{}'::jsonb)
    INTO v_keep FROM lg_pickups WHERE shipment_id = p_id;

  DELETE FROM lg_packages WHERE shipment_id = p_id;
  DELETE FROM lg_pickups  WHERE shipment_id = p_id;

  FOR e IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'pickups', '[]'::jsonb)) LOOP
    i := i + 1;
    k := COALESCE(v_keep->(i::text), '{}'::jsonb);
    INSERT INTO lg_pickups (shipment_id, seq, company, address, city, country, contact_name, contact_phone,
                            ready_now, ready_date, city_limits_only, pickup_at, vehicle_plate, driver_name, driver_phone)
    VALUES (p_id, i, NULLIF(e->>'company',''), NULLIF(e->>'address',''), NULLIF(e->>'city',''), NULLIF(e->>'country',''),
            NULLIF(e->>'contact_name',''), NULLIF(e->>'contact_phone',''),
            COALESCE((e->>'ready_now')::boolean, false), NULLIF(e->>'ready_date','')::date,
            COALESCE((e->>'city_limits_only')::boolean, false),
            (k->>'pickup_at')::timestamptz, k->>'vehicle_plate', k->>'driver_name', k->>'driver_phone')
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
    VALUES (p_id, v_pid, i, COALESCE(NULLIF(e->>'quantity','')::int, 1),
            NULLIF(e->>'length_cm','')::numeric, NULLIF(e->>'width_cm','')::numeric, NULLIF(e->>'height_cm','')::numeric,
            NULLIF(e->>'weight_kg','')::numeric, NULLIF(e->>'packaging',''),
            COALESCE((e->>'stackable')::boolean, true), COALESCE((e->>'dims_assumed')::boolean, false));
  END LOOP;

  RETURN p_id;
END $$;
