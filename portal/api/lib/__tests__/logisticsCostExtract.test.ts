import { describe, expect, it } from 'vitest'
import { COST_SCHEMA, buildCostRequest, costFromExtraction, feeBasis, matchQuoteSender, stripQuotedThread, unitKey } from '../logistics/costExtract'

describe('matchQuoteSender', () => {
  const pending = [{ quote_id: 'q1', emails: ['ops@seoulfwd.co.kr'] }, { quote_id: 'q2', emails: ['kim@gmail.com'] }]
  it('tam adres ve şirket alan adıyla eşler', () => {
    expect(matchQuoteSender('OPS@seoulfwd.co.kr', pending)).toBe('q1')
    expect(matchQuoteSender('sales@seoulfwd.co.kr', pending)).toBe('q1')
    expect(matchQuoteSender('kim@gmail.com', pending)).toBe('q2')
  })
  it('genel sağlayıcıda alan adıyla eşlemez; belirsizse eşlemez', () => {
    expect(matchQuoteSender('lee@gmail.com', pending)).toBeNull()
    expect(matchQuoteSender('x@other.com', pending)).toBeNull()
    expect(matchQuoteSender('a@dup.com', [{ quote_id: 'a', emails: ['x@dup.com'] }, { quote_id: 'b', emails: ['y@dup.com'] }])).toBeNull()
    expect(matchQuoteSender(null, pending)).toBeNull(); expect(matchQuoteSender('bozuk', pending)).toBeNull()
  })
})

describe('istek', () => {
  it('katı şema, düşük akıl yürütme; alıntılanan eski yazışma gönderilmez', () => {
    const body = 'Dear All\n\nRates as below.\nTK 6.33\n\nSaygılarımla.\n________________________________\nGönderen: biz <a@b.c>\nGönderildi: Monday\nKonu: x\n\nDear Sir/Madam,\nPick up address: GİZLİ ADRES'
    const r = buildCostRequest('m', { subject: 's', from_email: 'a@b.c', body_text: body })
    expect(r).toMatchObject({ reasoning_effort: 'low', max_completion_tokens: 3500 })
    expect(r.messages[1].content).toContain('TK 6.33')
    expect(r.messages[1].content).not.toContain('GİZLİ ADRES')
    expect([...COST_SCHEMA.required].sort()).toEqual(Object.keys(COST_SCHEMA.properties).sort())
    expect(buildCostRequest('m', { subject: null, from_email: null, body_text: null }, { reasoningEffort: false })).not.toHaveProperty('reasoning_effort')
  })
  it('alıntı işaretleri', () => {
    expect(stripQuotedThread('Our rate is 5 USD/kg, valid a week.\n\nOn Mon, 21 Dec 2026 at 20:21, kadir <a@b.c> wrote:\n> eski')).not.toContain('eski')
    expect(stripQuotedThread('Rate 5 USD/kg for this lane.\n-----Original Message-----\nFrom: x')).not.toContain('From: x')
    expect(stripQuotedThread('kısa\n\nmetin')).toBe('kısa\n\nmetin')
  })
})

describe('feeBasis', () => {
  it('yerleşik kurallar', () => {
    expect(feeBasis('/ KG')).toBe('per_kg')
    for (const u of ['/ M', '/ MH', '/ MAWB', '/ HAWB', '/ MAWB or HAWB', null, '']) expect(feeBasis(u)).toBe('per_shipment')
    expect(feeBasis('/ Local Supplier')).toBe('per_supplier')
    expect(feeBasis('/ CBM')).toBe('unknown')
  })
  it('öğretilen kural yerleşik kuralın önüne geçer', () => {
    expect(feeBasis('/ CBM', { cbm: 'excluded' })).toBe('excluded')
    expect(feeBasis('/ M', { m: 'per_kg' })).toBe('per_kg')
    expect(unitKey(' / Local  Supplier ')).toBe('local supplier')
  })
})

describe('costFromExtraction: fiyat tablosu', () => {
  // Gerçek yanıt (21.12.2026): havayolu başına kg ücreti + yakıt + hat ücretleri, altında ortak ücretler.
  const sheet = {
    declined: false, currency: 'USD', stated_total: null, stated_weight_kg: 155, includes: [], weight_break: '+300', valid_until: null, notes: 'Yer durumuna göre fiyat artabilir.', uncertain: [],
    options: [
      { carrier: 'TK', rate_per_kg: 6.33, fsc_per_kg: 1.07, frequency: '4,5,7', transit_time: 'Direct', routing: 'ICN-IST',
        fees: [{ label: 'CG Fee', amount: 3.1, unit: '/ M' }, { label: 'AWC', amount: 17, unit: '/ M' }, { label: 'MVC', amount: 15, unit: '/ M' }] },
      { carrier: 'QR', rate_per_kg: 5.88, fsc_per_kg: 1.07, frequency: '3,5,6,7', transit_time: '3~5 days', routing: 'ICN-DOH-IST',
        fees: [{ label: 'CG Fee', amount: 4.4, unit: '/ MH' }, { label: 'AWC', amount: 17.7, unit: '/ M' }, { label: 'BFC', amount: 41, unit: '/ M' }] },
      { carrier: 'KE', rate_per_kg: 5.0, fsc_per_kg: 1.07, frequency: 'Daily', transit_time: 'Direct', routing: 'ICN-IST',
        fees: [{ label: 'CG Fee', amount: 3, unit: '/ M' }, { label: 'MWC', amount: 15, unit: '/ M' }] },
      { carrier: '7L', rate_per_kg: 5.08, fsc_per_kg: 0.91, frequency: '3,5,7', transit_time: '5~7 days', routing: 'ICN-GYD-IST', fees: [{ label: 'CG Fee', amount: 2.5, unit: '/ MAWB' }] },
    ],
    common_fees: [{ label: 'H/C', amount: 25, unit: '/ MAWB' }, { label: 'Customs', amount: 15, unit: '/ Local Supplier' }, { label: 'THC', amount: 0.04, unit: '/ KG' },
      { label: 'P/U', amount: 225, unit: null }, { label: 'Transfer to A/P', amount: 80, unit: null }, { label: 'EDI Fee', amount: 1, unit: '/ HAWB' }, { label: 'AWB Fee', amount: 10, unit: '/ MAWB or HAWB' }],
  }
  it('tek tedarikçide toplamlar (Customs 1 kez dahil)', () => {
    const c = costFromExtraction(sheet, { chargeableKg: 155, suppliers: 1 })
    // ortak: 25 + 15 + 6.20 + 225 + 80 + 1 + 10 = 362.20
    expect(c.options.map((o) => [o.carrier, o.total])).toEqual([['TK', 1544.3], ['QR', 1502.55], ['KE', 1321.05], ['7L', 1293.15]])
    expect(c.options[0].breakdown).toBe('155 kg × (6.33 + 1.07 yakıt) = 1147 + hat ücretleri 35.1 + diğer ücretler 362.2')
    expect(c).toMatchObject({ has_price: true, amount: 1293.15, amount_computed: true, carrier: '7L', currency: 'USD' })
  })
  it('tedarikçi başına ücret toplama adresi sayısıyla çarpılır', () => {
    const c = costFromExtraction(sheet, { chargeableKg: 155, suppliers: 3 })
    expect(c.options[0].total).toBe(1574.3) // +2 × 15
    expect(c.uncertain.join(' ')).toMatch(/3 toplama adresiyle çarpıldı/)
  })
  it('ağırlık kademesi kargodan büyükse uyarır', () => {
    expect(costFromExtraction(sheet, { chargeableKg: 155 }).uncertain.join(' ')).toMatch(/"\+300" kg kademesi.*155 kg/)
    expect(costFromExtraction({ ...sheet, stated_weight_kg: 320 }, { chargeableKg: 320 }).uncertain.join(' ')).not.toMatch(/kademesi/)
  })
  it('tanınmayan birim toplama katılmaz; öğretilince katılır', () => {
    const odd = { ...sheet, options: [sheet.options[2]], common_fees: [{ label: 'Storage', amount: 50, unit: '/ CBM' }] }
    const a = costFromExtraction(odd, { chargeableKg: 100 })
    expect(a.options[0].total).toBe(625) // 100 × 6.07 + 18
    expect(a.uncertain.join(' ')).toMatch(/Storage 50 \/ CBM/)
    const b = costFromExtraction(odd, { chargeableKg: 100, rules: { cbm: 'per_shipment' } })
    expect(b.options[0].total).toBe(675); expect(b.uncertain.join(' ')).not.toMatch(/Storage/)
  })
  it('ağırlık yoksa toplam vermez', () => {
    const c = costFromExtraction(sheet, { chargeableKg: null })
    expect(c.options[0].total).toBeNull(); expect(c.amount).toBeNull(); expect(c.has_price).toBe(true)
    expect(c.uncertain.join(' ')).toMatch(/ücrete esas ağırlık yok/)
  })
})

describe('costFromExtraction: all-in ve diğer durumlar', () => {
  const empty = { declined: false, currency: 'USD', stated_total: null, stated_weight_kg: null, includes: [], weight_break: null, options: [], common_fees: [], valid_until: null, notes: null, uncertain: [] }
  it('tek kalem all-in: yazan toplam, para birimi ve kapsam alınır; ağırlık farkı bildirilir', () => {
    // "cost for clearance and delivery of spares weighing 656 kgs is 12500 MAD including: …"
    const c = costFromExtraction({ ...empty, currency: 'mad', stated_total: 12500, stated_weight_kg: 656, includes: ['Airport charges', 'Customs visit both ways airport-port', 'Delivery charges', 'Sealed transportation'] }, { chargeableKg: 155 })
    expect(c).toMatchObject({ amount: 12500, amount_computed: false, has_price: true, currency: 'MAD', stated_weight_kg: 656, options: [] })
    expect(c.includes.length).toBe(4)
    expect(c.uncertain.join(' ')).toMatch(/656 kg üzerinden.*155 kg/)
  })
  it('bozuk ve boş yanıt', () => {
    expect(costFromExtraction({ ...empty, stated_total: -5, valid_until: '10.01.2027', currency: 'dolar', options: [{ carrier: 'X', rate_per_kg: 'a', fees: 'b' }] }, { chargeableKg: 100 }))
      .toMatchObject({ amount: null, has_price: false, valid_until: null, currency: null, options: [] })
    expect(costFromExtraction(null, { chargeableKg: 100 })).toMatchObject({ amount: null, has_price: false, declined: false, options: [], common_fees: [] })
    expect(costFromExtraction({ declined: true }, { chargeableKg: 100 }).declined).toBe(true)
    expect(costFromExtraction({ declined: true, stated_total: 50 }, { chargeableKg: 100 }).declined).toBe(false)
  })
})
