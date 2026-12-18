/**
 * Talep (shipment) girdisi: doğrulama, normalleştirme ve SOP'nin 6 bilgisine göre eksik kontrolü.
 * Yan etkisiz; API ve arayüz ("@shared") ortak kullanır.
 */

export const SERVICE_TYPES = ['af', 'af_dob', 'warehouse', 'import_dob', 'courier'] as const
export const DELIVERY_MODES = ['airport', 'vessel'] as const
export const CARGO_TYPES = ['general', 'dg', 'unknown'] as const
export const FLIGHT_PREFS = ['cheapest', 'fastest', 'direct'] as const
export const PARTY_ROLES = ['customer', 'supplier', 'forwarder', 'courier', 'customs_broker',
  'destination_agent', 'boat_agent', 'warehouse'] as const
export const STAGES = ['talep', 'maliyet', 'teklif', 'onay', 'rezervasyon', 'toplama', 'ambar_gumruk',
  'yolda', 'varis_gumruk', 'teslim', 'pod', 'kapandi', 'iptal'] as const

export type ServiceType = typeof SERVICE_TYPES[number]
export type DeliveryMode = typeof DELIVERY_MODES[number]
export type CargoType = typeof CARGO_TYPES[number]
export type Stage = typeof STAGES[number]
export type PartyRole = typeof PARTY_ROLES[number]

export type PickupInput = {
  company: string | null
  address: string | null
  city: string | null
  country: string | null
  contact_name: string | null
  contact_phone: string | null
  ready_now: boolean
  ready_date: string | null
  city_limits_only: boolean
}

export type PackageRow = {
  quantity: number
  length_cm: number | null
  width_cm: number | null
  height_cm: number | null
  weight_kg: number | null
  packaging: string | null
  stackable: boolean
  dims_assumed: boolean
  pickup_index: number | null
}

export type ItemInput = {
  po_number: string | null
  description: string
  quantity: number | null
  unit: string | null
  origin_country: string | null
}

export type ShipmentInput = {
  reference: string | null
  customer_party_id: string | null
  customer_ref: string | null
  vessel_name: string | null
  vessel_imo: string | null
  service_type: ServiceType
  delivery_mode: DeliveryMode
  origin_country: string | null
  dest_country: string | null
  dest_port: string | null
  dest_airport: string | null
  vessel_eta: string | null
  deadline: string | null
  cargo_type: CargoType
  stackable: boolean | null
  consignee_block: string | null
  billing_address: string | null
  flight_preference: typeof FLIGHT_PREFS[number] | null
  notes: string | null
  source: 'form' | 'mail' | 'manual'
  raw_request: string | null
}

export type ShipmentPayload = {
  shipment: ShipmentInput
  pickups: PickupInput[]
  packages: PackageRow[]
  items: ItemInput[]
}

// Her iki dalda da `errors` ve `value` bulunur: portal tsconfig'i strict değil, bu yüzden
// ayrık birleşim daraltması orada çalışmaz; alanların iki dalda da olması iki derleyici ayarında da güvenli.
export type ValidationResult<T> = { ok: true; value: T; errors: string[] } | { ok: false; value: null; errors: string[] }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_TEXT = 4000

function str(v: unknown, max = 500): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t.length === 0 ? null : t.slice(0, max)
}

function bool(v: unknown, dflt = false): boolean {
  return typeof v === 'boolean' ? v : dflt
}

function isValidDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[]): T | null {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : null
}

function obj(v: unknown): Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

/** Pozitif sayı veya null; geçersizse hata ekler. */
function posNum(v: unknown, label: string, errors: string[], max: number): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : NaN
  if (!Number.isFinite(n) || n <= 0) { errors.push(`${label}: pozitif bir sayı olmalı`); return null }
  if (n > max) { errors.push(`${label}: en fazla ${max} olabilir`); return null }
  return n
}

/** Sıfır veya pozitif sayı, ya da null. */
function posNumOrZero(v: unknown, label: string, errors: string[], max: number): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.')) : NaN
  if (!Number.isFinite(n) || n < 0 || n > max) { errors.push(`${label}: 0 ile ${max} arasında bir sayı olmalı`); return null }
  return n
}

function date(v: unknown, label: string, errors: string[]): string | null {
  const s = str(v, 10)
  if (s == null) return null
  if (!isValidDate(s)) { errors.push(`${label}: geçerli bir tarih olmalı (YYYY-AA-GG)`); return null }
  return s
}

/** İstek gövdesini doğrular ve normalleştirir. Bilinmeyen alanlar atılır. */
export function parseShipmentPayload(body: unknown): ValidationResult<ShipmentPayload> {
  const errors: string[] = []
  const b = obj(body)
  const s = obj(b.shipment)

  const customer_party_id = str(s.customer_party_id, 36)
  if (customer_party_id != null && !UUID_RE.test(customer_party_id)) errors.push('Müşteri: geçersiz kimlik')

  const reference = str(s.reference, 32)
  if (reference != null && !/^[A-Za-z0-9._\-/]{3,32}$/.test(reference)) errors.push('Referans: yalnız harf, rakam ve . _ - / içerebilir')

  if (s.service_type != null && oneOf(s.service_type, SERVICE_TYPES) == null) errors.push('Hizmet türü geçersiz')
  if (s.delivery_mode != null && oneOf(s.delivery_mode, DELIVERY_MODES) == null) errors.push('Teslim şekli geçersiz')
  if (s.cargo_type != null && oneOf(s.cargo_type, CARGO_TYPES) == null) errors.push('Kargo türü geçersiz')
  if (s.flight_preference != null && s.flight_preference !== '' && oneOf(s.flight_preference, FLIGHT_PREFS) == null) errors.push('Uçuş tercihi geçersiz')

  const delivery_mode = oneOf(s.delivery_mode, DELIVERY_MODES) ?? 'airport'
  const service_type = oneOf(s.service_type, SERVICE_TYPES) ?? (delivery_mode === 'vessel' ? 'af_dob' : 'af')

  const shipment: ShipmentInput = {
    reference: reference ? reference.toUpperCase() : null,
    customer_party_id,
    customer_ref: str(s.customer_ref, 120),
    vessel_name: str(s.vessel_name, 120),
    vessel_imo: str(s.vessel_imo, 20),
    service_type,
    delivery_mode,
    origin_country: str(s.origin_country, 80),
    dest_country: str(s.dest_country, 80),
    dest_port: str(s.dest_port, 120),
    dest_airport: str(s.dest_airport, 60),
    vessel_eta: date(s.vessel_eta, 'Gemi ETA', errors),
    deadline: date(s.deadline, 'Deadline', errors),
    cargo_type: oneOf(s.cargo_type, CARGO_TYPES) ?? 'unknown',
    stackable: typeof s.stackable === 'boolean' ? s.stackable : null,
    consignee_block: str(s.consignee_block, MAX_TEXT),
    billing_address: str(s.billing_address, MAX_TEXT),
    flight_preference: oneOf(s.flight_preference, FLIGHT_PREFS),
    notes: str(s.notes, MAX_TEXT),
    source: oneOf(s.source, ['form', 'mail', 'manual'] as const) ?? 'form',
    raw_request: str(s.raw_request, 60000),
  }

  const rawPickups = arr(b.pickups)
  if (rawPickups.length > 10) errors.push('En fazla 10 toplama adresi girilebilir')
  const pickups: PickupInput[] = rawPickups.slice(0, 10).map((p, i) => {
    const o = obj(p)
    return {
      company: str(o.company, 160),
      address: str(o.address, 600),
      city: str(o.city, 80),
      country: str(o.country, 80),
      contact_name: str(o.contact_name, 120),
      contact_phone: str(o.contact_phone, 40),
      ready_now: bool(o.ready_now),
      ready_date: date(o.ready_date, `Toplama ${i + 1} hazır tarihi`, errors),
      city_limits_only: bool(o.city_limits_only),
    }
  })

  const rawPackages = arr(b.packages)
  if (rawPackages.length > 200) errors.push('En fazla 200 paket satırı girilebilir')
  const packages: PackageRow[] = rawPackages.slice(0, 200).map((p, i) => {
    const o = obj(p)
    const n = i + 1
    const qRaw = o.quantity == null || o.quantity === '' ? 1 : Number(o.quantity)
    let quantity = 1
    if (!Number.isInteger(qRaw) || qRaw <= 0 || qRaw > 10000) errors.push(`Paket ${n} adet: 1–10000 arası tam sayı olmalı`)
    else quantity = qRaw
    let pickup_index: number | null = null
    if (o.pickup_index != null && o.pickup_index !== '') {
      const pi = Number(o.pickup_index)
      if (!Number.isInteger(pi) || pi < 0 || pi >= pickups.length) errors.push(`Paket ${n}: toplama adresi bulunamadı`)
      else pickup_index = pi
    }
    return {
      quantity,
      length_cm: posNum(o.length_cm, `Paket ${n} boy`, errors, 2000),
      width_cm: posNum(o.width_cm, `Paket ${n} en`, errors, 2000),
      height_cm: posNum(o.height_cm, `Paket ${n} yükseklik`, errors, 2000),
      weight_kg: posNum(o.weight_kg, `Paket ${n} ağırlık`, errors, 100000),
      packaging: str(o.packaging, 80),
      stackable: bool(o.stackable, true),
      dims_assumed: bool(o.dims_assumed),
      pickup_index,
    }
  })

  const rawItems = arr(b.items)
  if (rawItems.length > 500) errors.push('En fazla 500 kalem girilebilir')
  const items: ItemInput[] = []
  rawItems.slice(0, 500).forEach((it, i) => {
    const o = obj(it)
    const description = str(o.description, 400)
    if (description == null) { errors.push(`Kalem ${i + 1}: tanım zorunlu`); return }
    items.push({
      po_number: str(o.po_number, 80),
      description,
      quantity: posNum(o.quantity, `Kalem ${i + 1} adet`, errors, 1e9),
      unit: str(o.unit, 30),
      origin_country: str(o.origin_country, 80),
    })
  })

  return errors.length > 0
    ? { ok: false, value: null, errors }
    : { ok: true, value: { shipment, pickups, packages, items }, errors: [] }
}

// ── SOP: talepte istenen 6 bilgi ─────────────────────────────────────────────

export type InfoKey = 'pickup' | 'packages' | 'cargo_type' | 'ready' | 'destination' | 'deadline'

export type InfoCheck = { key: InfoKey; label: string; ok: boolean; detail: string | null }

/**
 * SOP Adım 1'deki altı bilginin durumunu döner.
 * 1 toplama ülkesi ve adresi · 2 paket ölçü/adet/ağırlık · 3 kargo statüsü · 4 hazır bilgisi ·
 * 5 varış (havalimanı mı gemi mi) · 6 varış ETA veya deadline.
 */
export function infoChecklist(p: Pick<ShipmentPayload, 'shipment' | 'pickups' | 'packages'>): InfoCheck[] {
  const { shipment: s, pickups, packages } = p

  const hasCountry = s.origin_country != null || pickups.some((x) => x.country != null)
  const hasAddress = pickups.some((x) => x.address != null || x.city_limits_only)
  const pickupDetail = !hasCountry ? 'Toplama ülkesi eksik'
    : !hasAddress ? 'Toplama adresi eksik (açık adres yoksa "şehir sınırları" işaretlenebilir)' : null

  const pkOk = packages.length > 0 && packages.every((x) => x.weight_kg != null && x.length_cm != null && x.width_cm != null && x.height_cm != null)
  const pkDetail = packages.length === 0 ? 'Paket bilgisi yok'
    : !pkOk ? 'Bazı paketlerde ölçü veya ağırlık eksik' : null

  const readyOk = pickups.length > 0 && pickups.every((x) => x.ready_now || x.ready_date != null)

  const destOk = s.delivery_mode === 'airport'
    ? s.dest_airport != null
    : s.dest_port != null && s.vessel_name != null
  const destDetail = destOk ? null
    : s.delivery_mode === 'airport' ? 'Varış havalimanı eksik'
      : s.dest_port == null ? 'Geminin yanaşacağı liman eksik' : 'Gemi adı eksik'

  const deadlineOk = s.deadline != null || s.vessel_eta != null

  return [
    { key: 'pickup', label: 'Toplama ülkesi ve adresi', ok: pickupDetail == null, detail: pickupDetail },
    { key: 'packages', label: 'Paket ölçü / adet / ağırlık', ok: pkDetail == null, detail: pkDetail },
    { key: 'cargo_type', label: 'Kargo türü', ok: s.cargo_type !== 'unknown', detail: s.cargo_type === 'unknown' ? 'Genel kargo mu, tehlikeli madde mi belli değil' : null },
    { key: 'ready', label: 'Hazır olma', ok: readyOk, detail: readyOk ? null : 'Kargonun hazır olma bilgisi eksik' },
    { key: 'destination', label: 'Varış ve teslim şekli', ok: destOk, detail: destDetail },
    { key: 'deadline', label: 'ETA / deadline', ok: deadlineOk, detail: deadlineOk ? null : 'Varış ETA veya deadline eksik' },
  ]
}

/** Yeni talebin başlangıç aşaması ve "sıradaki adım" metni. */
/**
 * Yeni / düzenlenen talebin başlangıç durumu.
 * Tehlikeli madde (karar 18.12): önce müşteriden MSDS istenir; MSDS gelince tehlikeli madde olarak maliyet sorulur,
 * karşı acenta özel paketleme / taşıma koşullarını ve fiyatını bildirir.
 */
export function initialState(checks: InfoCheck[], cargoType: CargoType, msdsReceived = false): { stage: Stage; waiting_on: 'you' | 'external'; next_step: string } {
  const missing = checks.filter((c) => !c.ok)
  if (missing.length > 0) {
    return { stage: 'talep', waiting_on: 'you', next_step: `Eksik bilgi: ${missing.map((m) => m.label.toLowerCase()).join(', ')}` }
  }
  if (cargoType === 'dg') {
    return msdsReceived
      ? { stage: 'maliyet', waiting_on: 'you', next_step: 'MSDS ile tehlikeli madde olarak maliyet sorun; özel paketleme ve taşıma koşullarını isteyin' }
      : { stage: 'talep', waiting_on: 'you', next_step: 'Tehlikeli madde: müşteriden MSDS isteyin; gelince Belgeler sekmesinde işaretleyin' }
  }
  return { stage: 'maliyet', waiting_on: 'you', next_step: 'Acentalara maliyet sorgusu gönderin' }
}

// ── Taraf girdisi ────────────────────────────────────────────────────────────

export type PartyInput = {
  name: string
  roles: PartyRole[]
  country: string | null
  city: string | null
  coverage: string | null
  language: 'tr' | 'en'
  contacts: { name: string | null; title: string | null; email: string | null; phone: string | null }[]
  consignee_block: string | null
  notes: string | null
  is_active: boolean
  /** Müşteri için varsayılan kâr marjı (%). */
  margin_pct: number | null
}

export function parsePartyInput(body: unknown): ValidationResult<PartyInput> {
  const errors: string[] = []
  const o = obj(body)
  const name = str(o.name, 160)
  if (name == null) errors.push('Ad zorunlu')
  const roles: PartyRole[] = []
  for (const r of arr(o.roles)) {
    const v = oneOf(r, PARTY_ROLES)
    if (v == null) errors.push(`Geçersiz rol: ${String(r).slice(0, 40)}`)
    else if (!roles.includes(v)) roles.push(v)
  }
  if (roles.length === 0) errors.push('En az bir rol seçin')
  const contacts = arr(o.contacts).slice(0, 30).map((c) => {
    const x = obj(c)
    return { name: str(x.name, 120), title: str(x.title, 120), email: str(x.email, 200), phone: str(x.phone, 40) }
  }).filter((c) => c.name != null || c.email != null || c.phone != null)
  for (const c of contacts) {
    if (c.email != null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)) errors.push(`Geçersiz e-posta: ${c.email}`)
  }
  const margin_pct = posNumOrZero(o.margin_pct, 'Kâr marjı', errors, 500)
  if (errors.length > 0 || name == null) return { ok: false, value: null, errors }
  return {
    ok: true,
    value: {
      name, roles, margin_pct,
      country: str(o.country, 80), city: str(o.city, 80), coverage: str(o.coverage, 200),
      language: oneOf(o.language, ['tr', 'en'] as const) ?? 'en',
      contacts,
      consignee_block: str(o.consignee_block, MAX_TEXT),
      notes: str(o.notes, MAX_TEXT),
      is_active: bool(o.is_active, true),
    },
    errors: [],
  }
}

export { UUID_RE }
