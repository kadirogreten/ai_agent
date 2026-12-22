/**
 * Maliyet sorgusu ve teklif: doğrulama + SOP biçiminde metin üretimi.
 * Yan etkisiz; API ve arayüz ("@shared") ortak kullanır. Tutar toplamları calc.offerTotals ile hesaplanır.
 */
import { formatMoney, offerTotals, type OfferTotals } from './calc.js'
import type { ValidationResult } from './shipment.js'

export const QUOTE_KINDS = ['airfreight', 'dob', 'customs', 'pickup', 'courier', 'other'] as const
export const QUOTE_STATUSES = ['requested', 'received', 'declined'] as const
export const CURRENCIES = ['USD', 'EUR', 'TRY', 'GBP', 'MAD', 'KRW', 'SGD', 'AED', 'CNY', 'JPY', 'CHF'] as const
export const OFFER_STATUSES = ['draft', 'pending_approval', 'approved', 'sent', 'accepted', 'rejected', 'superseded'] as const
export const OFFER_ACTIONS = ['submit', 'approve', 'return', 'mark_sent', 'customer_accept', 'customer_reject'] as const

export type QuoteKind = typeof QUOTE_KINDS[number]
export type QuoteStatus = typeof QUOTE_STATUSES[number]
export type Currency = typeof CURRENCIES[number]
export type OfferStatus = typeof OFFER_STATUSES[number]
export type OfferAction = typeof OFFER_ACTIONS[number]

export const CURRENCY_SYMBOL: Record<Currency, string> = { USD: '$', EUR: '€', TRY: '₺', GBP: '£', MAD: 'MAD ', KRW: '₩', SGD: 'S$', AED: 'AED ', CNY: 'CN¥', JPY: '¥', CHF: 'CHF ' }
export const QUOTE_KIND_LABEL: Record<QuoteKind, string> = {
  airfreight: 'Havayolu', dob: 'DOB (gemiye teslim)', customs: 'Gümrük', pickup: 'Toplama / iç nakliye', courier: 'Kurye', other: 'Diğer',
}
export const OFFER_STATUS_LABEL: Record<OfferStatus, string> = {
  draft: 'Taslak', pending_approval: 'Onay bekliyor', approved: 'Onaylandı — gönderilecek', sent: 'Müşteriye gönderildi',
  accepted: 'Müşteri onayladı', rejected: 'Müşteri reddetti', superseded: 'Eski sürüm',
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const str = (v: unknown, max = 500): string | null => {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t.length === 0 ? null : t.slice(0, max)
}
const obj = (v: unknown): Record<string, unknown> => (v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | null =>
  (typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : null)
function num(v: unknown, label: string, errors: string[], max: number, allowZero = true): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim().replace(',', '.')) : NaN
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) { errors.push(`${label}: geçerli bir sayı olmalı`); return null }
  if (n > max) { errors.push(`${label}: en fazla ${max} olabilir`); return null }
  return n
}
function date(v: unknown, label: string, errors: string[]): string | null {
  const s = str(v, 10)
  if (s == null) return null
  const d = new Date(`${s}T00:00:00Z`)
  if (!DATE_RE.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) { errors.push(`${label}: geçerli bir tarih olmalı`); return null }
  return s
}

// ── Maliyet kaydı ───────────────────────────────────────────────────────────
export type QuoteInput = {
  party_id: string
  kind: QuoteKind
  status: QuoteStatus
  selected: boolean
  currency: Currency
  amount: number | null
  rate_per_kg: number | null
  chargeable_kg: number | null
  carrier: string | null
  routing: string | null
  transit_time: string | null
  valid_until: string | null
  notes: string | null
}

export function parseQuoteInput(body: unknown): ValidationResult<QuoteInput> {
  const errors: string[] = []
  const o = obj(body)
  const party_id = str(o.party_id, 40)
  if (party_id == null || !UUID_RE.test(party_id)) errors.push('Taraf seçin')
  const kind = oneOf(o.kind, QUOTE_KINDS)
  if (kind == null) errors.push('Maliyet türü seçin')
  if (o.currency != null && oneOf(o.currency, CURRENCIES) == null) errors.push('Para birimi geçersiz')
  if (o.status != null && oneOf(o.status, QUOTE_STATUSES) == null) errors.push('Durum geçersiz')
  const amount = num(o.amount, 'Tutar', errors, 10_000_000)
  const rate_per_kg = num(o.rate_per_kg, 'Kg fiyatı', errors, 100_000)
  const chargeable_kg = num(o.chargeable_kg, 'Ücrete esas ağırlık', errors, 1_000_000, false)
  // Durum verilmediyse: tutar girilmişse "alındı", değilse "istendi".
  const status = oneOf(o.status, QUOTE_STATUSES) ?? (amount != null ? 'received' : 'requested')
  if (status === 'received' && amount == null) errors.push('Alınan maliyet için tutar girin')
  const selected = o.selected === true
  if (selected && status !== 'received') errors.push('Yalnız alınmış bir maliyet seçilebilir')
  const valid_until = date(o.valid_until, 'Geçerlilik', errors)
  if (errors.length > 0 || party_id == null || kind == null) return { ok: false, value: null, errors }
  return {
    ok: true, errors: [],
    value: {
      party_id, kind, status, selected, currency: oneOf(o.currency, CURRENCIES) ?? 'USD', amount, rate_per_kg, chargeable_kg,
      carrier: str(o.carrier, 120), routing: str(o.routing, 200), transit_time: str(o.transit_time, 120), valid_until, notes: str(o.notes, 4000),
    },
  }
}

// ── Teklif ──────────────────────────────────────────────────────────────────
export type OfferLineInput = { label: string; amount: number | null; at_cost: boolean }
export type OfferStepInput = { key: 'af' | 'dob'; title: string; transit: string | null; lines: OfferLineInput[] }
export type OfferInput = {
  currency: Currency
  language: 'tr' | 'en'
  addressee: string | null
  intro: string | null
  steps: OfferStepInput[]
  valid_until: string | null
  revision_reason: string | null
}

export const STEP_TITLE = { af: 'STEP 1: Airfreight Charges', dob: 'STEP 2: Destination (DOB) Charges' } as const
export const STEP_TOTAL_LABEL = { af: 'Total A/F Charges', dob: 'Total DOB Charges' } as const

/** SOP'deki teklif kalıbının boş satırları. Yalnız havalimanı teslimde Step 2 yoktur. */
export function defaultOfferSteps(withDob: boolean, airfreightLabel = 'Airfreight', dg = false): OfferStepInput[] {
  const af: OfferStepInput = {
    key: 'af', title: STEP_TITLE.af, transit: null,
    lines: [
      { label: airfreightLabel, amount: null, at_cost: false },
      { label: 'EXW Charges (Pick-up, handling, documentation etc.)', amount: null, at_cost: false },
      // Tehlikeli madde: karşı acentanın bildirdiği özel paketleme / taşıma bedeli
      ...(dg ? [{ label: 'DG Handling & Special Packing', amount: null, at_cost: false }] : []),
      { label: 'Magnetic Inspection', amount: null, at_cost: true },
      { label: 'Miscellaneous Charges', amount: null, at_cost: true },
    ],
  }
  if (!withDob) return [af]
  return [af, {
    key: 'dob', title: STEP_TITLE.dob, transit: null,
    lines: [
      { label: 'Customs Clearance+AWB', amount: null, at_cost: false },
      { label: 'DOB Charges', amount: null, at_cost: false },
      { label: 'Airport Storage', amount: null, at_cost: true },
      { label: 'Forklift and Crane Charges', amount: null, at_cost: true },
      { label: 'Miscellaneous', amount: null, at_cost: true },
    ],
  }]
}

export function parseOfferInput(body: unknown): ValidationResult<OfferInput> {
  const errors: string[] = []
  const o = obj(body)
  if (o.currency != null && oneOf(o.currency, CURRENCIES) == null) errors.push('Para birimi geçersiz')
  const rawSteps = Array.isArray(o.steps) ? o.steps.slice(0, 2) : []
  const steps: OfferStepInput[] = []
  for (const rs of rawSteps) {
    const s = obj(rs)
    const key = oneOf(s.key, ['af', 'dob'] as const)
    if (key == null) { errors.push('Adım türü geçersiz'); continue }
    if (steps.some((x) => x.key === key)) { errors.push('Aynı adım iki kez verilemez'); continue }
    const lines: OfferLineInput[] = []
    for (const rl of (Array.isArray(s.lines) ? s.lines.slice(0, 20) : [])) {
      const l = obj(rl)
      const label = str(l.label, 160)
      const at_cost = l.at_cost === true
      const amount = at_cost ? null : num(l.amount, label ?? 'Tutar', errors, 10_000_000)
      if (label == null) { if (amount != null) errors.push('Tutar girilen satırın adı boş olamaz'); continue }
      if (!at_cost && amount == null) { errors.push(`${label}: tutar girin veya "at cost" işaretleyin`); continue }
      lines.push({ label, amount, at_cost })
    }
    if (!lines.some((l) => !l.at_cost)) errors.push(`${STEP_TITLE[key]}: en az bir tutarlı satır olmalı`)
    steps.push({ key, title: STEP_TITLE[key], transit: str(s.transit, 120), lines })
  }
  if (!steps.some((s) => s.key === 'af')) errors.push('Teklifte havayolu adımı (Step 1) olmalı')
  steps.sort((a, b) => (a.key === b.key ? 0 : a.key === 'af' ? -1 : 1))
  const valid_until = date(o.valid_until, 'Geçerlilik', errors)
  if (errors.length > 0) return { ok: false, value: null, errors }
  return {
    ok: true, errors: [],
    value: {
      currency: oneOf(o.currency, CURRENCIES) ?? 'USD', language: oneOf(o.language, ['tr', 'en'] as const) ?? 'tr',
      addressee: str(o.addressee, 120), intro: str(o.intro, 2000), steps, valid_until, revision_reason: str(o.revision_reason, 1000),
    },
  }
}

export function computeOfferTotals(o: Pick<OfferInput, 'steps' | 'currency'>): OfferTotals {
  return offerTotals(o.steps.map((s) => ({ title: s.title, lines: s.lines.map((l) => ({ label: l.label, amount: l.amount, at_cost: l.at_cost })) })), CURRENCY_SYMBOL[o.currency])
}

export type OfferContext = {
  origin: string | null
  dest_port: string | null
  dest_airport: string | null
  delivery_mode: 'airport' | 'vessel'
  cargo_type: string
  stackable: boolean | null
  /** Örn. "1 × 120×80×80 cm 150 kg" satırları */
  package_lines: string[]
  chargeable_kg: number | null
}

const fmtNum = (n: number) => String(Math.round(n * 100) / 100).replace('.', ',')

export function packageLines(pk: { quantity: number; length_cm: number | null; width_cm: number | null; height_cm: number | null; weight_kg: number | null }[]): string[] {
  return pk.map((p) => {
    const dims = p.length_cm && p.width_cm && p.height_cm ? `${fmtNum(p.length_cm)}x${fmtNum(p.width_cm)}x${fmtNum(p.height_cm)}cm` : null
    return [`${p.quantity}x`, dims, p.weight_kg != null ? `${fmtNum(p.weight_kg)}kg` : null].filter(Boolean).join(' ')
  })
}

function shipmentTypeLine(c: Pick<OfferContext, 'cargo_type' | 'stackable'>): string {
  const stack = c.stackable === false ? 'Non-Stackable' : 'Stackable'
  const hz = c.cargo_type === 'dg' ? 'Hazardous Cargo (DG)' : c.cargo_type === 'general' ? 'Non-Hazardous Cargo' : 'Cargo status to be confirmed'
  return `${stack} & ${hz}`
}

/** Müşteriye gidecek teklif metni — SOP'deki "Havayolu + DOB teslim formatı". Düz metin; e-postaya yapıştırılır. */
export function renderOfferText(o: OfferInput, c: OfferContext): string {
  const t = computeOfferTotals(o)
  const sym = CURRENCY_SYMBOL[o.currency]
  const tr = o.language === 'tr'
  const from = c.origin ?? '…'
  const to = c.delivery_mode === 'vessel' ? (c.dest_port ?? '…') : (c.dest_airport ?? '…')
  const hello = tr ? (o.addressee ? `${o.addressee} merhaba,` : 'Merhaba,') : `Dear ${o.addressee ?? 'Sir/Madam'},`
  const intro = o.intro ?? (tr
    ? `Aşağıda belirtilen paket ölçülerine istinaden, ${from} toplama, ${to} ${c.delivery_mode === 'vessel' ? 'gemi teslim' : 'havalimanı teslim'} için teklifimiz aşağıdaki gibidir.\nTeklifimizi değerlendirmeniz sonrası, yorumlarınızı ve onayınızı rica ederiz.`
    : `Based on the package details below, please find our offer for pick-up from ${from} and ${c.delivery_mode === 'vessel' ? `delivery on board at ${to}` : `delivery to ${to} airport`}.\nWe look forward to your comments and confirmation.`)
  const out: string[] = [hello, '', intro, '', `Shipment Type: ${shipmentTypeLine(c)}`,
    `Package Details: ${c.package_lines.length ? c.package_lines.join(' + ') : '—'}`]
  if (c.chargeable_kg != null && c.chargeable_kg > 0) out.push(`Chargeable Weight: ${fmtNum(c.chargeable_kg)} kg`)
  o.steps.forEach((s, i) => {
    out.push('', `${s.title} — Amount (${o.currency})`)
    for (const l of s.lines) out.push(`- ${l.label}: ${l.at_cost ? '(At Cost-If any)' : formatMoney(l.amount ?? 0, sym)}`)
    if (s.transit) out.push(`- ${s.key === 'af' ? 'TT' : 'Delivery Transit Time'}: ${s.transit}`)
    out.push(`${STEP_TOTAL_LABEL[s.key]}: ${t.steps[i].label}`)
  })
  if (o.steps.length > 1) out.push('', `ALL-IN TOTAL A/F + DOB CHARGES: ${t.label}`)
  if (o.valid_until) {
    const [y, m, d] = o.valid_until.split('-')
    out.push('', tr ? `Teklif geçerlilik tarihi: ${d}.${m}.${y}` : `Offer valid until: ${d}.${m}.${y}`)
  }
  return out.join('\n')
}

export type RequestContext = OfferContext & {
  reference: string
  vessel_name: string | null
  vessel_eta: string | null
  deadline: string | null
  pickup_lines: string[]
  ready_line: string | null
}

const dmy = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : null)

/** Acentaya gidecek maliyet sorgusu — SOP'deki İngilizce kalıplar. Gemi adı rekabet nedeniyle yazılmaz. */
export function renderCostRequest(kind: QuoteKind, c: RequestContext): { subject: string; body: string } {
  const pkg = c.package_lines.length ? c.package_lines.join(' + ') : 'XXXXXX'
  const type = shipmentTypeLine(c)
  if (kind === 'dob' || kind === 'customs') {
    return {
      subject: `${c.reference} // DOB inquiry // ${c.dest_port ?? c.dest_airport ?? ''}`.trim(),
      body: [
        'Dear Sir/Madam,', '',
        `Could you please provide your best offer for delivery on board at ${c.dest_port ?? '…'}?`,
        'Please confirm that there will be no additional charges from the agency or any other party.',
        'Could you at least estimate the possible airport charges?',
        'Could you specify the final cost as the "Total"?', '',
        'Kindly advise below details;', '-DOB Costs', '-Chosen airport', '-Time Needed For Customs Clearance',
        '-Deadline/Latest You Need These Goods', '-Cnee details for airfreight', '',
        `Package details: ${pkg}`, `Shipment type: ${type}`,
        ...(c.vessel_eta ? [`Vessel ETA: ${dmy(c.vessel_eta)}`] : []), '', 'Best regards,',
      ].join('\n'),
    }
  }
  return {
    subject: `${c.reference} // Airfreight inquiry // ${c.origin ?? ''} - ${c.dest_airport ?? ''}`.trim(),
    body: [
      'Dear Sir/Madam,', '',
      `Could you please provide me with the best airfreight cost for shipping the materials listed below to ${c.dest_airport ?? 'Destination Airport'} by air?`,
      'When is the earliest possible pickup from the given address?', 'When is the earliest available flight?', '',
      ...(c.cargo_type === 'dg' ? ['This is a DANGEROUS GOODS shipment; MSDS is attached.', 'Please advise the special packing / handling requirements, any restrictions on the flight, and all DG surcharges.', ''] : []),
      'Details;', `Packing details: ${pkg}`, `Shipment type: ${type}`,
      `Pick up address: ${c.pickup_lines.length ? c.pickup_lines.join(' / ') : '…'}`,
      ...(c.ready_line ? [`Cargo readiness: ${c.ready_line}`] : []),
      ...(c.deadline || c.vessel_eta ? [`Deadline: ${dmy(c.deadline ?? c.vessel_eta)}`] : []), '', 'Best regards,',
    ].join('\n'),
  }
}

/**
 * Satış önerisi (karar 18.12): maliyet × (1 + müşteri marjı), yukarı tam birime yuvarlanır.
 * Yalnız öneridir; kullanıcı özel durumlarda elle değiştirir.
 */
export function suggestSale(cost: number, marginPct: number): number {
  return Math.ceil(Math.round(cost * (100 + marginPct)) / 100 - 1e-9)
}

/** Seçili maliyet türü → teklif kalıbındaki satır (adım, satır sırası). */
export const QUOTE_TO_LINE: Partial<Record<QuoteKind, { step: 'af' | 'dob'; line: number }>> = {
  airfreight: { step: 'af', line: 0 }, pickup: { step: 'af', line: 1 }, customs: { step: 'dob', line: 0 }, dob: { step: 'dob', line: 1 },
}

/** Hangi durumdan hangi işlemle hangi duruma geçilir. Listede olmayan geçiş reddedilir. */
export const OFFER_TRANSITIONS: Record<OfferAction, { from: OfferStatus[]; to: OfferStatus; adminOnly?: boolean }> = {
  submit: { from: ['draft'], to: 'pending_approval' },
  approve: { from: ['pending_approval'], to: 'approved', adminOnly: true },
  return: { from: ['pending_approval', 'approved'], to: 'draft' },
  mark_sent: { from: ['approved'], to: 'sent' },
  customer_accept: { from: ['sent'], to: 'accepted' },
  customer_reject: { from: ['sent'], to: 'rejected' },
}
