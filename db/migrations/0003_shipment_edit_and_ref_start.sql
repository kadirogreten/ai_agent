-- 0003: referans sayacını mevcut numaralandırmadan başlat + talebi düzenleme fonksiyonu.

-- ── Referans sayacı ─────────────────────────────────────────────────────────
-- Patika'nın e-postalardaki son dosya numarası PML262330. Sistem 2026 için 2331'den devam eder.
-- Daha ileride olan bir sayaç geri alınmaz. Farklı bir başlangıç gerekirse:
--   UPDATE lg_ref_counters SET last_seq = <son numara> WHERE year = 2026;
INSERT INTO lg_ref_counters (org_id, year, last_seq)
SELECT id, 2026, 2330 FROM organizations
ON CONFLICT (org_id, year) DO UPDATE SET last_seq = GREATEST(lg_ref_counters.last_seq, EXCLUDED.last_seq);

-- ── lg_update_shipment: talep alanları + toplama + paketler, tek transaction ─
-- Referans, kaynak, oluşturan ve kalemler (lg_items) değişmez.
-- stage / waiting_on / next_step yalnız p_payload->'shipment' içinde verilmişse güncellenir (API karar verir).
-- Toplama ve paket satırları baştan yazılır.
CREATE FUNCTION lg_update_shipment(p_org UUID, p_id UUID, p_payload JSONB)
RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE
  s          JSONB := COALESCE(p_payload->'shipment', '{}'::jsonb);
  v_customer UUID  := NULLIF(s->>'customer_party_id', '')::uuid;
  v_pickups  UUID[] := '{}';
  v_pid      UUID;
  e          JSONB;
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

  DELETE FROM lg_packages WHERE shipment_id = p_id;
  DELETE FROM lg_pickups  WHERE shipment_id = p_id;

  FOR e IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload->'pickups', '[]'::jsonb)) LOOP
    i := i + 1;
    INSERT INTO lg_pickups (shipment_id, seq, company, address, city, country, contact_name, contact_phone,
                            ready_now, ready_date, city_limits_only)
    VALUES (p_id, i, NULLIF(e->>'company',''), NULLIF(e->>'address',''), NULLIF(e->>'city',''), NULLIF(e->>'country',''),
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
    VALUES (p_id, v_pid, i, COALESCE(NULLIF(e->>'quantity','')::int, 1),
            NULLIF(e->>'length_cm','')::numeric, NULLIF(e->>'width_cm','')::numeric, NULLIF(e->>'height_cm','')::numeric,
            NULLIF(e->>'weight_kg','')::numeric, NULLIF(e->>'packaging',''),
            COALESCE((e->>'stackable')::boolean, true), COALESCE((e->>'dims_assumed')::boolean, false));
  END LOOP;

  RETURN p_id;
END $$;
