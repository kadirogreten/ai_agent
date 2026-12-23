import { describe, expect, it } from 'vitest'
import { renderBookingRequest, renderScheduleConfirm, weightBreakAbove } from '../logistics/bookingRequest'

const base = { reference: 'PML262333', contact_name: 'Kadircan Oruk', carrier: 'KE', routing: 'ICN-IST', transit_time: 'Direct', rate_per_kg: 5, amount: 1321.05, currency: 'USD', chargeable_kg: 155,
  package_lines: ['1x 25x50x40cm 155kg'], pickup_lines: ['416, HWAGOK-RO, GANGSEO-GU, SEOUL'], ready_line: 'Ready', deadline: '2026-12-30', dest_airport: 'CMN', weight_break: '+300', sender_name: 'Kadir Öğreten', org_name: 'Patika' }

describe('renderBookingRequest', () => {
  const t = renderBookingRequest(base)
  it('seçilen seçeneği ve fiyatı aynen taşır', () => {
    expect(t).toContain('Dear Kadircan Oruk,')
    expect(t).toContain('Selected option: KE / ICN-IST (Direct)')
    expect(t).toContain('As per your offer: USD 5/kg, total USD 1,321.05')
    expect(t).toContain('Chargeable weight: 155 kg')
    expect(t).toContain('Deadline at destination: 30.12.2026')
    expect(t.endsWith('Kadir Öğreten\nPatika')).toBe(true)
  })
  it('açık kalan iki noktayı teyit ettirir: ağırlık kademesi ve rota', () => {
    expect(t).toContain('- That the quoted rate (+300 kg bracket) is valid for our chargeable weight of 155 kg')
    expect(t).toContain('- That the routing covers carriage up to CMN (your offer shows ICN-IST)')
  })
  it('gerekmiyorsa bu satırlar yok; gemi adı hiçbir zaman yok', () => {
    const u = renderBookingRequest({ ...base, weight_break: '+100', routing: 'ICN-IST-CMN', contact_name: null })
    expect(u).not.toMatch(/bracket|routing covers/)
    expect(u).toContain('Dear Sir/Madam,')
    expect(t).not.toMatch(/BOZBURUN|MV /)
  })
  it('weightBreakAbove', () => {
    expect(weightBreakAbove('+300', 155)).toBe(true); expect(weightBreakAbove('+100', 155)).toBe(false)
    expect(weightBreakAbove(null, 155)).toBe(false); expect(weightBreakAbove('min', 155)).toBe(false)
  })
})

describe('renderScheduleConfirm', () => {
  const s = { reference: 'PML262333', contact_name: 'Kadircan Oruk', carrier: 'KE', flight_no: 'KE955', flight_date: '2026-12-28', etd: '28 13:55', eta: '28.DEC.2026 / 20:05', routing: 'ICN-CMN', mawb: '180-66626464', pickup_date: '2026-12-24',
    consignee_block: 'ATLAS SHIPPING AGENCY\nPort de Casablanca\nTel +212 000', ask_rate: true, weight_break: '+300', chargeable_kg: 155, sender_name: 'Kadir Öğreten', org_name: 'Patika' }
  it('programı onaylar, consignee bilgisini ve açık fiyat sorusunu yazar', () => {
    const t = renderScheduleConfirm(s)
    expect(t).toContain('The schedule below is fine; please proceed')
    expect(t).toContain('MAWB: 180-66626464'); expect(t).toContain('Flight: KE955 / 28.12.2026 (ICN-CMN)'); expect(t).toContain('Pickup: 24.12.2026')
    expect(t).toContain('Consignee details:\nATLAS SHIPPING AGENCY\nPort de Casablanca\nTel +212 000')
    expect(t).toContain('quoted rate (+300 kg bracket) applies to our chargeable weight of 155 kg')
  })
  it('consignee yoksa uydurmaz; fiyat teyit edildiyse sormaz', () => {
    const t = renderScheduleConfirm({ ...s, consignee_block: null, ask_rate: false })
    expect(t).toContain('Consignee details will follow shortly.'); expect(t).not.toMatch(/bracket/)
  })
})
