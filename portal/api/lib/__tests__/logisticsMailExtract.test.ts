import { describe, expect, it } from 'vitest'
import { EXTRACT_SCHEMA, buildExtractRequest, trimMailBody, usageFrom, costUsd, parsePrice, KNOWN_PRICES, worstCaseCostUsd, budgetAllows, draftFromExtraction, looksLikeOpenAIKey, validModelName } from '../logistics/mailExtract'

const mail = { subject: 'MV TEST - SPARES', from_name: 'A', from_email: 'a@example.com', received_at: '2026-12-20T10:00:00Z', body_text: 'x'.repeat(20_000) }

describe('buildExtractRequest', () => {
  const r = buildExtractRequest('m-1', mail)
  it('katı şema ister, araç tanımlamaz', () => {
    expect(r.response_format.json_schema.strict).toBe(true)
    expect(r).not.toHaveProperty('tools')
    expect(r.model).toBe('m-1')
  })
  it('mail gövdesini sınırlar ve sistem iletisinden ayrı tutar', () => {
    expect(r.messages[1].content.length).toBeLessThan(6_200)
    expect(r.messages[0].content).toMatch(/untrusted/)
    expect(r.messages[0].content).not.toContain('MV TEST')
  })
  it('şemadaki her alan zorunlu ve ek alan kapalı (strict kuralı)', () => {
    expect([...EXTRACT_SCHEMA.required].sort()).toEqual(Object.keys(EXTRACT_SCHEMA.properties).sort())
    expect(EXTRACT_SCHEMA.additionalProperties).toBe(false)
  })
})

describe('draftFromExtraction', () => {
  const full = {
    is_request: true, customer_name: '  Deniz  Shipping ', customer_ref: 'PO-1', vessel_name: 'BOZBURUN M', origin_country: 'South Korea', delivery_mode: 'vessel',
    dest_port: 'Casablanca', dest_airport: 'cmn', vessel_eta: '2027-01-05', deadline: null, cargo_type: 'general',
    pickups: [{ company: 'Maker', address: '1 St', city: 'Busan', country: 'South Korea', contact_name: null, contact_phone: null, ready: 'date', ready_date: '2026-12-28' }],
    packages: [{ quantity: 2, length_cm: 120, width_cm: 80, height_cm: 80, weight_kg: 75.555, packaging: 'pallet' }], notes: 'Acil', uncertain: ['ETA tahmini'],
  }
  it('geçerli yanıtı sadeleştirir', () => {
    const d = draftFromExtraction(full)
    expect(d.customer_name).toBe('Deniz Shipping')
    expect(d.dest_airport).toBe('CMN')
    expect(d.packages[0]).toMatchObject({ quantity: 2, weight_kg: 75.56 })
    expect(d.pickups[0].ready).toBe('date')
  })
  it('bozuk değerleri atar', () => {
    const d = draftFromExtraction({ ...full, dest_airport: 'CASA', vessel_eta: '05.01.2027', deadline: '2027-02-31', delivery_mode: 'x', cargo_type: 'explosive',
      packages: [{ quantity: -3, length_cm: 'a', width_cm: null, height_cm: 99999, weight_kg: -1, packaging: null }, { quantity: 0, length_cm: null, width_cm: null, height_cm: null, weight_kg: 10, packaging: 5 }],
      pickups: [{ ready: 'date', ready_date: 'yarın', company: null, address: null, city: null, country: null }, 'x', null], uncertain: 'x' })
    expect(d.dest_airport).toBeNull(); expect(d.vessel_eta).toBeNull(); expect(d.deadline).toBeNull()
    expect(d.delivery_mode).toBeNull(); expect(d.cargo_type).toBe('unknown')
    expect(d.packages).toEqual([{ quantity: 1, length_cm: null, width_cm: null, height_cm: null, weight_kg: 10, packaging: null }])
    expect(d.pickups).toEqual([]); expect(d.uncertain).toEqual([])
  })
  it('nesne olmayan yanıtta boş taslak döner', () => {
    for (const v of [null, 'x', [], 5]) expect(draftFromExtraction(v)).toMatchObject({ is_request: false, customer_name: null, packages: [], pickups: [] })
  })
  it('uzun metni ve liste boyunu sınırlar', () => {
    const d = draftFromExtraction({ ...full, notes: 'n'.repeat(5000), packages: Array(200).fill(full.packages[0]), uncertain: Array(40).fill('u') })
    expect(d.notes!.length).toBe(600); expect(d.packages.length).toBe(50); expect(d.uncertain.length).toBe(5)
  })
})

describe('token tasarrufu', () => {
  it('düşük akıl yürütme ve çıktı sınırı ister; istenirse akıl yürütme alanını çıkarır', () => {
    const r = buildExtractRequest('m', mail)
    expect(r).toMatchObject({ reasoning_effort: 'low', max_completion_tokens: 3000 })
    expect(buildExtractRequest('m', mail, { reasoningEffort: false })).not.toHaveProperty('reasoning_effort')
  })
  it('sabit kısım (sistem iletisi + şema) küçük kalır', () => {
    const r = buildExtractRequest('m', { ...mail, body_text: '' })
    expect(JSON.stringify(r.response_format).length + r.messages[0].content.length).toBeLessThan(3200)
  })
  it('alıntıyı, yasal uyarıyı ve boşlukları atar; iletilen gövdeyi korur', () => {
    const body = 'Dear team,\r\n\r\n\r\n\r\nPlease quote   2 pallets 120x80x80 cm 75 kg each.\n---------- Forwarded message ---------\nFrom: maker\nReady 28 Dec in Busan\n> old quoted line\n> another\n'
      + 'https://example.com/' + 'a'.repeat(100) + '\nRegards\n' + 'This e-mail and any attachments are confidential and intended solely for the addressee. ' + 'x'.repeat(500)
    const s = trimMailBody(body)
    expect(s).toContain('2 pallets 120x80x80 cm 75 kg each')
    expect(s).toContain('Ready 28 Dec in Busan')
    expect(s).not.toMatch(/old quoted|confidential|aaaa|\n\n\n/)
  })
  it('uyarı metni mailin başındaysa kesmez', () => {
    const s = trimMailBody('This message is confidential.\nPlease quote 1 box 10 kg from Hamburg to Izmir.\n' + 'detail '.repeat(30))
    expect(s).toContain('Please quote 1 box')
  })
  it('kullanım sayılarını okur', () => {
    expect(usageFrom({ prompt_tokens: 700, completion_tokens: 400, completion_tokens_details: { reasoning_tokens: 150 }, prompt_tokens_details: { cached_tokens: 0 } })).toEqual({ input: 700, output: 400, reasoning: 150, cached: 0 })
    expect(usageFrom(null)).toEqual({ input: 0, output: 0, reasoning: 0, cached: 0 })
  })
})

describe('anahtar ve model biçimi', () => {
  it('anahtar', () => {
    expect(looksLikeOpenAIKey('sk-proj-' + 'a'.repeat(40))).toBe(true)
    expect(looksLikeOpenAIKey('8af195c2-54d6-4842-8516-a2bc9e1b5767')).toBe(false)
    expect(looksLikeOpenAIKey('sk-short')).toBe(false)
  })
  it('model', () => {
    expect(validModelName('gpt-6.3-astra')).toBe(true)
    expect(validModelName('a b')).toBe(false); expect(validModelName('')).toBe(false)
  })
})

describe('maliyet', () => {
  const p = KNOWN_PRICES['gpt-6.3-astra']
  it('giriş, önbellek ve çıkışı ayrı fiyatlar', () => {
    // 1000 giriş (200 önbellek) + 500 çıkış: 800*8 + 200*0.4 + 500*40 = 26480 / 1M
    expect(costUsd({ input: 1000, cached: 200, output: 500, reasoning: 300 }, p)).toBe(0.02648)
    expect(costUsd({ input: 0, cached: 0, output: 0, reasoning: 0 }, p)).toBe(0)
  })
  it('önbellek fiyatı yoksa giriş fiyatını kullanır; önbellek girişten büyük olamaz', () => {
    expect(costUsd({ input: 1000, cached: 5000, output: 0, reasoning: 0 }, { in: 10, cached: null, out: 1 })).toBe(0.01)
  })
  it('fiyat eksikse tutar vermez', () => {
    expect(costUsd({ input: 10, cached: 0, output: 10, reasoning: 0 }, { in: null, cached: null, out: 40 })).toBeNull()
    expect(costUsd({ input: 10, cached: 0, output: 10, reasoning: 0 }, { in: 8, cached: null, out: null })).toBeNull()
  })
  it('fiyat girdisi', () => {
    expect(parsePrice('')).toBeNull(); expect(parsePrice(null)).toBeNull()
    expect(parsePrice('0,40')).toBe(0.4); expect(parsePrice(8)).toBe(8)
    expect(parsePrice('-1')).toBeUndefined(); expect(parsePrice('abc')).toBeUndefined(); expect(parsePrice(1e9)).toBeUndefined()
  })
})

describe('aylık bütçe', () => {
  const p = KNOWN_PRICES['gpt-6.3-astra']
  it('en kötü durum tutarı sınırlı: en uzun mailde bile 0,20 $ altında', () => {
    const w = worstCaseCostUsd({ subject: 's', body_text: 'kelime '.repeat(50_000) }, p)!
    expect(w).toBeGreaterThan(0.12); expect(w).toBeLessThan(0.2)
  })
  it('sınırı aşacak çağrıya izin vermez', () => {
    expect(budgetAllows(0, 0.15, 20)).toEqual({ ok: true })
    expect(budgetAllows(19.85, 0.15, 20)).toEqual({ ok: true })
    expect(budgetAllows(19.9, 0.15, 20)).toEqual({ ok: false, reason: 'over' })
    expect(budgetAllows(0, 0.15, 0)).toEqual({ ok: false, reason: 'over' })
  })
  it('fiyat yoksa izin vermez', () => {
    expect(budgetAllows(0, worstCaseCostUsd({ subject: '', body_text: '' }, { in: null, cached: null, out: null }), 20)).toEqual({ ok: false, reason: 'no_price' })
  })
})
