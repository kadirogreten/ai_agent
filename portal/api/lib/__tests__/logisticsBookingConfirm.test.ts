import { describe, expect, it } from 'vitest'
import { BOOKING_SCHEMA, bookingFromExtraction, bookingPatch, buildBookingConfirmRequest } from '../logistics/bookingConfirm'

const raw = { confirmed: true, declined: false, mawb: '180 4613 7276', hawb: 'SEL123456', carrier: 'Korean Air', flight_no: 'ke 9575', flight_date: '2026-12-26', etd: '26 Dec 23:10', eta: '27 Dec 05:40',
  routing: 'ICN-IST', pickup_date: '2026-12-24', rate_confirmed: 'yes', routing_confirmed: 'no', notes: null, uncertain: [] }

describe('buildBookingConfirmRequest', () => {
  it('katı şema ve kısa gövde', () => {
    const r = buildBookingConfirmRequest('m', { subject: 's', from_email: 'a@b.c', received_at: '2026-12-23T08:00:00Z', body_text: 'x'.repeat(9000) })
    expect(r.messages[1].content).toContain('Email date: 2026-12-23')
    expect(r.messages[1].content.length).toBeLessThan(3700)
    expect([...BOOKING_SCHEMA.required].sort()).toEqual(Object.keys(BOOKING_SCHEMA.properties).sort())
  })
})

describe('bookingFromExtraction', () => {
  it('biçimleri düzeltir', () => {
    const c = bookingFromExtraction(raw)
    expect(c).toMatchObject({ confirmed: true, mawb: '180-46137276', flight_no: 'KE9575', flight_date: '2026-12-26', pickup_date: '2026-12-24', rate_confirmed: 'yes', routing_confirmed: 'no' })
    expect(c.uncertain.join(' ')).toMatch(/varış havalimanına kadar OLMADIĞINI/)
  })
  it('bozuk MAWB kayda girmez ve bildirilir; bozuk tarih/uçuş atılır', () => {
    const c = bookingFromExtraction({ ...raw, mawb: '180-4613', flight_no: 'ilk uçuş', flight_date: '26.12.2026', rate_confirmed: 'no' })
    expect(c.mawb).toBeNull(); expect(c.flight_no).toBeNull(); expect(c.flight_date).toBeNull()
    expect(c.uncertain.join(' ')).toMatch(/11 haneli biçime uymuyor/); expect(c.uncertain.join(' ')).toMatch(/geçerli OLMADIĞINI/)
  })
  it('boş yanıt', () => {
    expect(bookingFromExtraction(null)).toMatchObject({ confirmed: false, declined: false, mawb: null, rate_confirmed: 'not_addressed' })
    expect(bookingFromExtraction({ declined: true }).declined).toBe(true)
  })
})

describe('bookingPatch', () => {
  const c = bookingFromExtraction(raw)
  it('boş kayda hepsini yazar', () => {
    const p = bookingPatch(c, null)
    expect(p.values).toMatchObject({ mawb: '180-46137276', hawb: 'SEL123456', carrier: 'Korean Air', flight_no: 'KE9575', flight_date: '2026-12-26', routing: 'ICN-IST' })
    expect(p.values.notes).toBe('Forwarder teyidi — Toplama: 24.12.2026 · ETD: 26 Dec 23:10 · ETA: 27 Dec 05:40')
    expect(p.filled.length).toBe(7)
  })
  it('elle girilmiş değerin üzerine yazmaz; aynı notu ikinci kez eklemez', () => {
    const first = bookingPatch(c, { carrier: 'KE (elle)', notes: 'Elle not' })
    expect(first.values.carrier).toBe('KE (elle)'); expect(first.filled).not.toContain('Havayolu')
    expect(first.values.notes).toBe('Elle not\nForwarder teyidi — Toplama: 24.12.2026 · ETD: 26 Dec 23:10 · ETA: 27 Dec 05:40')
    const second = bookingPatch(c, first.values)
    expect(second.filled).toEqual([]); expect(second.values).toEqual(first.values)
  })
})
