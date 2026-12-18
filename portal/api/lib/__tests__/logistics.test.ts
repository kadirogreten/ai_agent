import { describe, expect, it } from 'vitest'
import {
  assumedDimsFor, ceilToHalf, chargeableWeight, findReference, formatMoney, formatReference,
  offerTotals, parseReference, volumetricKg,
} from '../logistics/calc.js'
import { infoChecklist, initialState, parsePartyInput, parseShipmentPayload } from '../logistics/shipment.js'

describe('chargeableWeight', () => {
  it('SOP örneği: 54×51×35 cm, 52 kg → brüt belirleyici', () => {
    const r = chargeableWeight([{ quantity: 1, length_cm: 54, width_cm: 51, height_cm: 35, weight_kg: 52 }])
    expect(r.gross_kg).toBe(52)
    expect(r.volumetric_kg).toBe(16.07)
    expect(r.chargeable_kg).toBe(52)
    expect(r.basis).toBe('gross')
    expect(r.incomplete).toBe(false)
  })

  it('PML262118: 8 koli toplam 235 kg (forwarder 235 KG/CW ile aynı)', () => {
    const boxes = [
      [50, 40, 40, 15], [50, 40, 40, 15], [60, 40, 40, 45], [60, 40, 40, 45],
      [60, 40, 40, 45], [80, 50, 50, 29], [60, 60, 40, 21], [60, 40, 40, 20],
    ].map(([l, w, h, kg]) => ({ quantity: 1, length_cm: l, width_cm: w, height_cm: h, weight_kg: kg }))
    const r = chargeableWeight(boxes)
    expect(r.pieces).toBe(8)
    expect(r.gross_kg).toBe(235)
    expect(r.volumetric_kg).toBe(148)
    expect(r.chargeable_kg).toBe(235)
  })

  it('hacimli hafif yük: hacimsel belirleyici ve 0,5 kg yukarı yuvarlanır', () => {
    const r = chargeableWeight([{ quantity: 2, length_cm: 100, width_cm: 61, height_cm: 50, weight_kg: 10 }])
    expect(r.gross_kg).toBe(20)
    expect(r.volumetric_kg).toBe(101.67)
    expect(r.chargeable_kg).toBe(102)
    expect(r.basis).toBe('volumetric')
  })

  it('ambar tartısı varsa beyanın yerine geçer', () => {
    const r = chargeableWeight([{ quantity: 6, length_cm: 40, width_cm: 30, height_cm: 30, weight_kg: 27.5, actual_weight_kg: 24.34 }])
    expect(r.gross_kg).toBe(146.04)
    expect(r.chargeable_kg).toBe(146.5)
  })

  it('eksik ölçü veya ağırlık incomplete işaretler, hata fırlatmaz', () => {
    expect(chargeableWeight([{ quantity: 1, weight_kg: 10 }]).incomplete).toBe(true)
    expect(chargeableWeight([{ quantity: 1, length_cm: 10, width_cm: 10, height_cm: 10 }]).incomplete).toBe(true)
    expect(chargeableWeight([]).incomplete).toBe(true)
    expect(chargeableWeight([]).chargeable_kg).toBe(0)
  })

  it('ceilToHalf kayan nokta gürültüsüne dayanıklı', () => {
    expect(ceilToHalf(52)).toBe(52)
    expect(ceilToHalf(52.01)).toBe(52.5)
    expect(ceilToHalf(52.5)).toBe(52.5)
    expect(ceilToHalf(0.1 + 0.2)).toBe(0.5)
  })

  it('volumetricKg ölçü eksikse 0', () => {
    expect(volumetricKg({ quantity: 1, length_cm: 10, width_cm: null, height_cm: 10 })).toBe(0)
  })
})

describe('assumedDimsFor (SOP varsayımları)', () => {
  it('60 kg ve altı koli', () => {
    expect(assumedDimsFor(52)).toMatchObject({ length_cm: 30, width_cm: 40, height_cm: 50 })
    expect(assumedDimsFor(60)).toMatchObject({ length_cm: 30 })
  })
  it('200 kg – 1 ton euro palet', () => {
    expect(assumedDimsFor(200)).toMatchObject({ length_cm: 80, width_cm: 100, height_cm: 120 })
    expect(assumedDimsFor(1000)).toMatchObject({ length_cm: 80 })
  })
  it('SOP\'de tanımsız aralıklar null', () => {
    expect(assumedDimsFor(120)).toBeNull()
    expect(assumedDimsFor(1200)).toBeNull()
    expect(assumedDimsFor(0)).toBeNull()
  })
})

describe('offerTotals', () => {
  it('PML262104 v2: $2.135 + $1.200 = $3.335 + at cost', () => {
    const t = offerTotals([
      { title: 'STEP 1', lines: [{ label: 'Airfreight TK', amount: 1840 }, { label: 'EXW', amount: 295 }, { label: 'Magnetic', at_cost: true }] },
      { title: 'STEP 2', lines: [{ label: 'Customs + AWB', amount: 750 }, { label: 'DOB', amount: 450 }, { label: 'Storage', at_cost: true }] },
    ])
    expect(t.steps[0].label).toBe('$2.135 + at cost (if needed)')
    expect(t.steps[1].label).toBe('$1.200 + at cost (if needed)')
    expect(t.total).toBe(3335)
    expect(t.label).toBe('$3.335 + at cost (if needed)')
  })

  it('SOP şablonundaki hatalı toplamı tekrarlamaz: 785 + 45 = 830', () => {
    const t = offerTotals([{ title: 'STEP 1', lines: [{ label: 'Airfreight', amount: 785 }, { label: 'EXW', amount: 45 }] }])
    expect(t.total).toBe(830)
    expect(t.label).toBe('$830')
  })

  it('kuruşlu tutarlarda kayan nokta hatası yok', () => {
    const t = offerTotals([{ title: 'S', lines: [{ label: 'a', amount: 0.1 }, { label: 'b', amount: 0.2 }, { label: 'c', amount: 121.44 }] }], '€')
    expect(t.total).toBe(121.74)
    expect(t.label).toBe('€121,74')
  })

  it('geçersiz tutar hata fırlatır', () => {
    expect(() => offerTotals([{ title: 'S', lines: [{ label: 'x', amount: -5 }] }])).toThrow(/Geçersiz tutar/)
    expect(() => offerTotals([{ title: 'S', lines: [{ label: 'x' }] }])).toThrow(/Geçersiz tutar/)
    expect(() => offerTotals([{ title: 'S', lines: [{ label: 'x', amount: NaN }] }])).toThrow()
  })

  it('formatMoney binlik ayırıcı', () => {
    expect(formatMoney(1205)).toBe('$1.205')
    expect(formatMoney(1234567.5)).toBe('$1.234.567,50')
    expect(formatMoney(0)).toBe('$0')
  })
})

describe('referans', () => {
  it('parse / format', () => {
    expect(parseReference('PML262104')).toEqual({ year: 2026, seq: 2104 })
    expect(formatReference(2026, 7)).toBe('PML260007')
    expect(parseReference('OPR-026-0000791')).toBeNull()
  })
  it('konu satırından bulur', () => {
    expect(findReference('RE: 30608 // PML262118 // OTTOMAN INTEGRITY // A/F COST // IST TO SIN // BARSAN // 618-55851541')).toBe('PML262118')
    expect(findReference('OTTOMAN INTEGRITY // IST OFIS TO SINGAPORE')).toBeNull()
  })
})

describe('parseShipmentPayload', () => {
  const base = {
    shipment: { delivery_mode: 'vessel', vessel_name: 'FETHIYE M', dest_port: 'Dakar', deadline: '2026-10-04', cargo_type: 'general', origin_country: 'Türkiye' },
    pickups: [{ address: 'Tuzla', ready_now: true }],
    packages: [{ quantity: 1, length_cm: 120, width_cm: 80, height_cm: 80, weight_kg: '150' }],
  }

  it('geçerli girdi: normalleştirir, gemi teslimde hizmet türünü af_dob seçer', () => {
    const r = parseShipmentPayload(base)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.value.shipment.service_type).toBe('af_dob')
    expect(r.value.packages[0].weight_kg).toBe(150)
    expect(r.value.items).toEqual([])
  })

  it('virgüllü ondalık kabul eder', () => {
    const r = parseShipmentPayload({ ...base, packages: [{ quantity: 1, weight_kg: '2,5' }] })
    expect(r.ok && r.value.packages[0].weight_kg).toBe(2.5)
  })

  it('geçersiz alanları Türkçe hata olarak döner', () => {
    const r = parseShipmentPayload({
      shipment: { delivery_mode: 'boat', deadline: '2026-02-30', customer_party_id: 'abc' },
      packages: [{ quantity: 0, weight_kg: -3 }, { quantity: 1, pickup_index: 4 }],
      items: [{ po_number: 'X' }],
    })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.errors.join(' | ')).toMatch(/Teslim şekli geçersiz/)
    expect(r.errors.join(' | ')).toMatch(/Deadline/)
    expect(r.errors.join(' | ')).toMatch(/Müşteri/)
    expect(r.errors.join(' | ')).toMatch(/Paket 1 adet/)
    expect(r.errors.join(' | ')).toMatch(/Paket 1 ağırlık/)
    expect(r.errors.join(' | ')).toMatch(/Paket 2: toplama adresi/)
    expect(r.errors.join(' | ')).toMatch(/Kalem 1: tanım zorunlu/)
  })

  it('boş gövde çökmez; varsayılanlarla geçerli döner', () => {
    const r = parseShipmentPayload(null)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.value.shipment.cargo_type).toBe('unknown')
  })
})

describe('infoChecklist + initialState', () => {
  it('tam talep → maliyet aşaması', () => {
    const r = parseShipmentPayload({
      shipment: { delivery_mode: 'airport', dest_airport: 'IST', deadline: '2026-11-17', cargo_type: 'general', origin_country: 'Güney Kore' },
      pickups: [{ address: 'Busan', ready_now: true }],
      packages: [{ quantity: 1, length_cm: 54, width_cm: 51, height_cm: 35, weight_kg: 52 }],
    })
    if (!r.ok) throw new Error('beklenmedik')
    const checks = infoChecklist(r.value)
    expect(checks.every((c) => c.ok)).toBe(true)
    expect(initialState(checks, r.value.shipment.cargo_type).stage).toBe('maliyet')
  })

  it('gemi teslimde gemi adı eksikse işaretler ve talep aşamasında kalır', () => {
    const r = parseShipmentPayload({
      shipment: { delivery_mode: 'vessel', dest_port: 'Skagen', deadline: '2026-11-27', cargo_type: 'general', origin_country: 'Türkiye' },
      pickups: [{ address: 'Tuzla', ready_now: true }],
      packages: [{ quantity: 1, length_cm: 250, width_cm: 50, height_cm: 50, weight_kg: 1200 }],
    })
    if (!r.ok) throw new Error('beklenmedik')
    const checks = infoChecklist(r.value)
    const dest = checks.find((c) => c.key === 'destination')
    expect(dest?.ok).toBe(false)
    expect(dest?.detail).toBe('Gemi adı eksik')
    const st = initialState(checks, 'general')
    expect(st.stage).toBe('talep')
    expect(st.next_step).toMatch(/varış ve teslim şekli/)
  })

  it('açık adres yoksa "şehir sınırları" yeterli; tehlikeli madde uzman onayına düşer', () => {
    const r = parseShipmentPayload({
      shipment: { delivery_mode: 'airport', dest_airport: 'AMS', vessel_eta: '2026-12-01', cargo_type: 'dg', origin_country: 'Çin' },
      pickups: [{ city_limits_only: true, ready_date: '2026-11-25' }],
      packages: [{ quantity: 1, length_cm: 30, width_cm: 40, height_cm: 50, weight_kg: 40 }],
    })
    if (!r.ok) throw new Error('beklenmedik')
    const checks = infoChecklist(r.value)
    expect(checks.every((c) => c.ok)).toBe(true)
    expect(initialState(checks, 'dg').next_step).toMatch(/MSDS/)
  })
})

describe('parsePartyInput', () => {
  it('geçerli taraf', () => {
    const r = parsePartyInput({ name: ' Senenergy ', roles: ['destination_agent', 'destination_agent'], contacts: [{ email: 'a@b.co' }, {}] })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.name).toBe('Senenergy')
      expect(r.value.roles).toEqual(['destination_agent'])
      expect(r.value.contacts).toHaveLength(1)
    }
  })
  it('ad, rol ve e-posta doğrulaması', () => {
    const r = parsePartyInput({ name: '', roles: ['x'], contacts: [{ email: 'bozuk' }] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors).toHaveLength(4)
  })
})
