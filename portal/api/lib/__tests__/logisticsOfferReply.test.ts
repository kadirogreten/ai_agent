import { describe, expect, it } from 'vitest'
import { OFFER_REPLY_SCHEMA, buildOfferReplyRequest, isOfferRecipient, offerReplyFromExtraction } from '../logistics/offerReply'

const offer = { total: 2220, currency: 'USD', has_at_cost: true }
const base = { decision: 'accepted', summary: 'Müşteri teklifi onaylıyor.', requested_changes: [], questions: [], counter_amount: null, counter_currency: null, conditions: [] }

describe('isOfferRecipient', () => {
  it('teklifin gittiği adreslerle tam eşleşme arar', () => {
    expect(isOfferRecipient('Kadircan_Oruk@hotmail.com', ['kadircan_oruk@hotmail.com, ops@x.com'])).toBe(true)
    expect(isOfferRecipient('ops@x.com', ['Ad Soyad <ops@x.com>'])).toBe(true)
    expect(isOfferRecipient('baska@hotmail.com', ['kadircan_oruk@hotmail.com'])).toBe(false)
    expect(isOfferRecipient(null, ['a@b.c'])).toBe(false); expect(isOfferRecipient('a@b.c', [null])).toBe(false)
  })
})

describe('buildOfferReplyRequest', () => {
  it('katı şema; teklif toplamı bağlam olarak gider; alıntılanan teklif gitmez', () => {
    const r = buildOfferReplyRequest('m', { subject: 'RE: teklif', from_email: 'a@b.c', body_text: 'Onaylıyoruz, lütfen devam edin.\n\n________________________________\nGönderen: biz\nGönderildi: dün\nSTEP 1: Airfreight $1.103' }, offer)
    expect(r.messages[1].content).toContain('Our quotation total: 2220 USD + at-cost items')
    expect(r.messages[1].content).toContain('Onaylıyoruz'); expect(r.messages[1].content).not.toContain('STEP 1')
    expect(r).toMatchObject({ reasoning_effort: 'low', max_completion_tokens: 1500 })
    expect([...OFFER_REPLY_SCHEMA.required].sort()).toEqual(Object.keys(OFFER_REPLY_SCHEMA.properties).sort())
  })
})

describe('offerReplyFromExtraction', () => {
  it('net onay', () => {
    expect(offerReplyFromExtraction(base, offer)).toMatchObject({ decision: 'accepted', counter_amount: null, counter_diff: null })
  })
  it('koşullu ya da pazarlıklı kabul onay sayılmaz', () => {
    expect(offerReplyFromExtraction({ ...base, conditions: ['30.12 öncesi teslim şartıyla'] }, offer).decision).toBe('revision')
    expect(offerReplyFromExtraction({ ...base, requested_changes: ['TK ile gönderilsin'] }, offer).decision).toBe('revision')
    expect(offerReplyFromExtraction({ ...base, counter_amount: 2000, counter_currency: 'usd' }, offer)).toMatchObject({ decision: 'revision', counter_amount: 2000, counter_currency: 'USD', counter_diff: -220 })
  })
  it('farklı para biriminde fark hesaplanmaz', () => {
    expect(offerReplyFromExtraction({ ...base, decision: 'revision', counter_amount: 1900, counter_currency: 'EUR' }, offer)).toMatchObject({ counter_amount: 1900, counter_diff: null })
  })
  it('bozuk yanıt belirsiz sayılır', () => {
    expect(offerReplyFromExtraction(null, offer)).toMatchObject({ decision: 'unclear', summary: null, requested_changes: [] })
    expect(offerReplyFromExtraction({ decision: 'approve!!', counter_amount: -5, requested_changes: 'x' }, offer)).toMatchObject({ decision: 'unclear', counter_amount: null })
  })
})
