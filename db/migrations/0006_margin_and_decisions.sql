-- 0006: 18.12 kararları.
-- 1) Fiyatlama: kâr marjı müşteri bazında tanımlanır; teklifte satış tutarı önerisi buradan hesaplanır, kullanıcı elle değiştirebilir.
ALTER TABLE lg_parties
  ADD COLUMN margin_pct NUMERIC(5,2) CHECK (margin_pct IS NULL OR (margin_pct >= 0 AND margin_pct <= 500));
COMMENT ON COLUMN lg_parties.margin_pct IS 'Müşteri için varsayılan kâr marjı (%). Yalnız müşteri rolündeki taraflarda anlamlıdır.';

-- 5) Kişisel veri: şoför bilgisi arşivlenmez (arşiv e-postadır). İş kapanınca API şoför adı, telefonu ve plakayı siler;
--    burada yalnız hâlihazırda kapanmış işlerdeki kayıtlar temizlenir.
UPDATE lg_pickups p SET driver_name = NULL, driver_phone = NULL, vehicle_plate = NULL
  FROM lg_shipments s
 WHERE s.id = p.shipment_id AND s.stage IN ('kapandi','iptal')
   AND (p.driver_name IS NOT NULL OR p.driver_phone IS NOT NULL OR p.vehicle_plate IS NOT NULL);
