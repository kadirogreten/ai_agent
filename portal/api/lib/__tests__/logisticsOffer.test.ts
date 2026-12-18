import { describe, expect, it } from 'vitest'
import {
  OFFER_TRANSITIONS, computeOfferTotals, defaultOfferSteps, packageLines, parseOfferInput, parseQuoteInput, renderCostRequest, renderOfferText,
} from '../logistics/offer'

const PARTY = '11111111-1111-4111-8111-111111111111'
const ctx = { origin: 'İstanbul', dest_port: 'Dakar', dest_airport: 'DSS', delivery_mode: 'vessel' as const, cargo_type: 'general', stackable: true,
  package_lines: ['1x 120x80x80cm 150kg'], chargeable_kg: 150 }

function filled(withDob = true) {
  const steps = defaultOfferSteps(withDob, 'Airfreight (TK)')
  steps[0].lines[0].amount = 1840; steps[0].lines[1].amount = 295
  if (withDob) { steps[1].lines[0].amount = 750; steps[1].lines[1].amount = 450 }
  return steps
}

describe('maliyet kaydı doğrulama', () => {
  it('tutar girilince durum "alındı", girilmeyince "istendi" olur', () => {
    expect(parseQuoteInput({ party_id: PARTY, kind: 'airfreight', amount: '1509,50' }).value).toMatchObject({ status: 'received', amount: 1509.5, currency: 'USD' })
    expect(parseQuoteInput({ party_id: PARTY, kind: 'dob' }).value).toMatchObject({ status: 'requested', amount: null })
  })
  it('tutarsız "alındı" ve alınmamış kaydın seçilmesi reddedilir', () => {
    expect(parseQuoteInput({ party_id: PARTY, kind: 'dob', status: 'received' }).ok).toBe(false)
    expect(parseQuoteInput({ party_id: PARTY, kind: 'dob', selected: true }).ok).toBe(false)
    expect(parseQuoteInput({ party_id: 'x', kind: 'uzay' }).errors).toHaveLength(2)
    expect(parseQuoteInput({ party_id: PARTY, kind: 'dob', amount: -5 }).ok).toBe(false)
  })
})

describe('teklif', () => {
  it('PML262104 v2 toplamları: A/F 2.135, DOB 1.200, toplam 3.335 + at cost', () => {
    const p = parseOfferInput({ addressee: 'Doruk Bey', steps: filled() })
    expect(p.ok).toBe(true)
    const t = computeOfferTotals(p.value!)
    expect(t.steps.map((s) => s.total)).toEqual([2135, 1200])
    expect(t.total).toBe(3335)
    expect(t.has_at_cost).toBe(true)
  })
  it('metin SOP kalıbını izler; yalnız havayolunda Step 2 ve ALL-IN satırı yoktur', () => {
    const full = renderOfferText(parseOfferInput({ addressee: 'Doruk Bey', steps: filled(), valid_until: '2026-12-28' }).value!, ctx)
    expect(full).toContain('Doruk Bey merhaba,')
    expect(full).toContain('STEP 2: Destination (DOB) Charges')
    expect(full).toContain('ALL-IN TOTAL A/F + DOB CHARGES: $3.335 + at cost')
    expect(full).toContain('28.12.2026')
    const af = renderOfferText(parseOfferInput({ language: 'en', steps: filled(false) }).value!, { ...ctx, delivery_mode: 'airport' })
    expect(af).toContain('Dear Sir/Madam,')
    expect(af).not.toContain('STEP 2')
    expect(af).not.toContain('ALL-IN')
  })
  it('tutarsız satır, eksik Step 1 ve yinelenen adım reddedilir', () => {
    expect(parseOfferInput({ steps: defaultOfferSteps(false) }).ok).toBe(false)
    expect(parseOfferInput({ steps: [{ key: 'dob', lines: [{ label: 'x', amount: 1 }] }] }).ok).toBe(false)
    expect(parseOfferInput({ steps: [...filled(false), ...filled(false)] }).ok).toBe(false)
    expect(parseOfferInput({ steps: filled(), currency: 'XYZ' }).ok).toBe(false)
  })
  it('onay yalnız onay bekleyen tekliften, gönderildi yalnız onaylanmıştan geçer', () => {
    expect(OFFER_TRANSITIONS.approve).toMatchObject({ from: ['pending_approval'], adminOnly: true })
    expect(OFFER_TRANSITIONS.mark_sent.from).toEqual(['approved'])
    expect(OFFER_TRANSITIONS.customer_accept.from).toEqual(['sent'])
  })
})

describe('maliyet sorgusu metni', () => {
  const rc = { ...ctx, reference: 'PML262331', vessel_name: 'FETHIYE M', vessel_eta: '2026-12-28', deadline: null, pickup_lines: ['Tuzla, İstanbul'], ready_line: 'Ready' }
  it('gemi adı hiçbir sorguya yazılmaz', () => {
    for (const k of ['airfreight', 'dob'] as const) {
      const r = renderCostRequest(k, rc)
      expect(r.subject + r.body).not.toContain('FETHIYE')
      expect(r.subject).toContain('PML262331')
    }
    expect(renderCostRequest('dob', rc).body).toContain('-Chosen airport')
    expect(renderCostRequest('airfreight', rc).body).toContain('to DSS by air')
  })
  it('paket satırı ölçü ve ağırlığı birleştirir', () => {
    expect(packageLines([{ quantity: 2, length_cm: 60, width_cm: 40, height_cm: 40, weight_kg: 20.5 }, { quantity: 1, length_cm: null, width_cm: null, height_cm: null, weight_kg: 5 }]))
      .toEqual(['2x 60x40x40cm 20,5kg', '1x 5kg'])
  })
})
