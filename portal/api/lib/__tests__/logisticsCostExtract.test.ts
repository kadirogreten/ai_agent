import { describe, expect, it } from 'vitest'
import { COST_SCHEMA, buildCostRequest, costFromExtraction, matchQuoteSender } from '../logistics/costExtract'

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

describe('buildCostRequest', () => {
  it('katı şema, düşük akıl yürütme, kısa gövde', () => {
    const r = buildCostRequest('m', { subject: 's', from_email: 'a@b.c', body_text: 'x'.repeat(9000) })
    expect(r).toMatchObject({ reasoning_effort: 'low', max_completion_tokens: 2000 })
    expect(r.messages[1].content.length).toBeLessThan(4200)
    expect([...COST_SCHEMA.required].sort()).toEqual(Object.keys(COST_SCHEMA.properties).sort())
    expect(buildCostRequest('m', { subject: null, from_email: null, body_text: null }, { reasoningEffort: false })).not.toHaveProperty('reasoning_effort')
  })
})

describe('costFromExtraction', () => {
  const base = { has_price: true, declined: false, currency: 'USD', total_amount: 1290, rate_per_kg: 4.85, chargeable_kg: 266, carrier: 'Turkish Airlines', routing: 'ICN-IST-CMN', transit_time: '3-4 days', valid_until: '2027-01-10', notes: null, uncertain: [] }
  it('yazan toplamı alır, hesaplamaz', () => {
    const c = costFromExtraction(base, 266)
    expect(c).toMatchObject({ amount: 1290, amount_computed: false, currency: 'USD', rate_per_kg: 4.85, chargeable_kg: 266, valid_until: '2027-01-10', has_price: true })
    expect(c.uncertain).toEqual([])
  })
  it('toplam yoksa kodda hesaplar ve işaretler', () => {
    const c = costFromExtraction({ ...base, total_amount: null, chargeable_kg: null }, 266)
    expect(c.amount).toBe(1290.1); expect(c.amount_computed).toBe(true)
    expect(c.uncertain[0]).toMatch(/hesaplandı.*bizim/)
  })
  it('ağırlık farkını ve bilinmeyen para birimini bildirir', () => {
    const c = costFromExtraction({ ...base, chargeable_kg: 280, currency: 'KRW' }, 266)
    expect(c.currency).toBeNull()
    expect(c.uncertain.join(' ')).toMatch(/Para birimi/); expect(c.uncertain.join(' ')).toMatch(/280 kg/)
  })
  it('bozuk ve boş yanıt', () => {
    expect(costFromExtraction({ ...base, total_amount: -5, rate_per_kg: 'x', valid_until: '10.01.2027' }, null)).toMatchObject({ amount: null, has_price: false, valid_until: null })
    expect(costFromExtraction(null, 100)).toMatchObject({ amount: null, has_price: false, declined: false })
    expect(costFromExtraction({ declined: true }, 100).declined).toBe(true)
    expect(costFromExtraction({ declined: true, total_amount: 50 }, 100).declined).toBe(false)
  })
})
