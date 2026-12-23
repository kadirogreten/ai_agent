/**
 * Operasyon takibi (onaydan POD'a): kilometre taşları, rezervasyon, belge listesi ve bildirim metinleri.
 * Yan etkisiz; API ve arayüz ("@shared") ortak kullanır.
 */
import type { Stage, ValidationResult } from './shipment.js'

export const MILESTONE_KINDS = ['booked', 'pickup_planned', 'picked_up', 'warehouse_in', 'export_cleared', 'departed', 'arrived',
  'import_cleared', 'out_for_delivery', 'delivered', 'pod_received', 'problem', 'problem_resolved', 'note'] as const
export type MilestoneKind = typeof MILESTONE_KINDS[number]

type Flow = { stage: Stage; waiting_on: 'you' | 'external' | 'none'; next_step: string }
/** Sıralı operasyon adımları. Her adım işi bir aşamaya taşır ve sıradaki işi söyler. */
export const MILESTONE_FLOW: { kind: MilestoneKind; label: string; flow: Flow; vesselOnly?: boolean }[] = [
  { kind: 'booked', label: 'Rezervasyon alındı', flow: { stage: 'toplama', waiting_on: 'you', next_step: 'Toplamayı planlayın; araç ve şoför bilgisini müşteriye bildirin' } },
  { kind: 'pickup_planned', label: 'Toplama planlandı', flow: { stage: 'toplama', waiting_on: 'external', next_step: 'Toplamanın yapılması bekleniyor' } },
  { kind: 'picked_up', label: 'Toplandı', flow: { stage: 'ambar_gumruk', waiting_on: 'external', next_step: 'Ambar girişi ve tartı bekleniyor' } },
  { kind: 'warehouse_in', label: 'Ambar girişi ve tartı', flow: { stage: 'ambar_gumruk', waiting_on: 'you', next_step: 'Tartıyı girin; fark varsa teklifi revize edin. İhracat gümrüğünü takip edin' } },
  { kind: 'export_cleared', label: 'İhracat gümrüğü tamamlandı', flow: { stage: 'ambar_gumruk', waiting_on: 'external', next_step: 'Kalkış bekleniyor' } },
  { kind: 'departed', label: 'Kalkış', flow: { stage: 'yolda', waiting_on: 'you', next_step: 'Pre-alert\'i varış acentasına gönderin' } },
  { kind: 'arrived', label: 'Varış havalimanına ulaştı', flow: { stage: 'varis_gumruk', waiting_on: 'external', next_step: 'Varış gümrüğü bekleniyor' } },
  { kind: 'import_cleared', label: 'Varış gümrüğü tamamlandı', flow: { stage: 'teslim', waiting_on: 'external', next_step: 'Gemiye teslim bekleniyor' }, vesselOnly: true },
  { kind: 'out_for_delivery', label: 'Araç teslimata çıktı', flow: { stage: 'teslim', waiting_on: 'external', next_step: 'Teslim bekleniyor' }, vesselOnly: true },
  { kind: 'delivered', label: 'Teslim edildi', flow: { stage: 'pod', waiting_on: 'you', next_step: 'POD (kaşeli teslim belgesi) isteyin ve müşteriye iletin' } },
  { kind: 'pod_received', label: 'POD alındı', flow: { stage: 'kapandi', waiting_on: 'none', next_step: 'İş tamamlandı' } },
]
export const MILESTONE_LABEL: Record<MilestoneKind, string> = {
  ...(Object.fromEntries(MILESTONE_FLOW.map((m) => [m.kind, m.label])) as Record<MilestoneKind, string>),
  problem: 'Sorun', problem_resolved: 'Sorun giderildi', note: 'Not',
}
const ORDER = new Map(MILESTONE_FLOW.map((m, i) => [m.kind, i]))
const START: Flow = { stage: 'rezervasyon', waiting_on: 'you', next_step: 'Rezervasyon yapın' }

export type MilestoneRow = { kind: MilestoneKind; occurred_at: string }

/**
 * İşin durumu kilometre taşlarından türetilir: en ileri adım aşamayı belirler; son "Sorun" kaydı
 * daha sonra "Sorun giderildi" ile kapatılmadıysa iş "Sorun var" olur. Bir adım silinirse durum geri gelir.
 */
export function flowFromMilestones(ms: MilestoneRow[]): Flow & { blocked: boolean; done: MilestoneKind[] } {
  let best = -1
  for (const m of ms) { const i = ORDER.get(m.kind); if (i != null && i > best) best = i }
  const issues = ms.filter((m) => m.kind === 'problem' || m.kind === 'problem_resolved').sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
  const blocked = issues.length > 0 && issues[issues.length - 1].kind === 'problem'
  const done = [...new Set(ms.map((m) => m.kind))].filter((k) => ORDER.has(k))
  const f = best < 0 ? START : MILESTONE_FLOW[best].flow
  return { ...f, blocked: blocked && f.stage !== 'kapandi', done }
}

/** Sıradaki önerilen adım (henüz girilmemiş ilk adım; havalimanı teslimde gemi adımları atlanır). */
export function nextMilestone(done: MilestoneKind[], vessel: boolean): MilestoneKind | null {
  let last = -1
  for (const k of done) { const i = ORDER.get(k); if (i != null && i > last) last = i }
  for (let i = last + 1; i < MILESTONE_FLOW.length; i++) if (vessel || !MILESTONE_FLOW[i].vesselOnly) return MILESTONE_FLOW[i].kind
  return null
}

// ── Belgeler ────────────────────────────────────────────────────────────────
export const DOC_KINDS = ['invoice', 'packing_list', 'instruction', 'liability_letter', 'msds', 'export_declaration', 'draft_awb', 'final_awb', 'pre_alert', 'pod'] as const
export const DOC_STATUSES = ['missing', 'received', 'sent', 'not_needed'] as const
export type DocKind = typeof DOC_KINDS[number]
export type DocStatus = typeof DOC_STATUSES[number]
export const DOC_LABEL: Record<DocKind, string> = {
  invoice: 'Ticari fatura', packing_list: 'Çeki listesi', instruction: 'Sevk talimatı', liability_letter: 'Sorumluluk yazısı', msds: 'MSDS (tehlikeli madde)',
  export_declaration: 'İhracat beyannamesi', draft_awb: 'Taslak AWB', final_awb: 'Final AWB', pre_alert: 'Pre-alert', pod: 'POD (kaşeli teslim belgesi)',
}
export const DOC_STATUS_LABEL: Record<DocStatus, string> = { missing: 'Eksik', received: 'Alındı', sent: 'Gönderildi', not_needed: 'Gerekmiyor' }

/** Bu iş için hangi belgeler beklenir: MSDS yalnız tehlikeli maddede, pre-alert yalnız gemi teslimde. */
export function expectedDocs(s: { cargo_type: string; delivery_mode: string }): DocKind[] {
  return DOC_KINDS.filter((k) => (k !== 'msds' || s.cargo_type === 'dg') && (k !== 'pre_alert' || s.delivery_mode === 'vessel'))
}

// ── Girdi doğrulama ─────────────────────────────────────────────────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const obj = (v: unknown): Record<string, unknown> => (v != null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown, max = 200): string | null => {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t.length === 0 ? null : t.slice(0, max)
}
function pos(v: unknown, label: string, errors: string[], int = false): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.trim().replace(',', '.')) : NaN
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000 || (int && !Number.isInteger(n))) { errors.push(`${label}: ${int ? 'pozitif tam sayı' : 'pozitif sayı'} olmalı`); return null }
  return n
}
function day(v: unknown, label: string, errors: string[]): string | null {
  const s = str(v, 10)
  if (s == null) return null
  const d = new Date(`${s}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) { errors.push(`${label}: geçerli bir tarih olmalı`); return null }
  return s
}
/** Tarih-saat: tarayıcının ürettiği ISO metni (saat dilimiyle). 2000–2100 dışı reddedilir. */
function when(v: unknown, label: string, errors: string[]): string | null {
  const s = str(v, 40)
  if (s == null) return null
  const d = new Date(s)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) || Number.isNaN(d.getTime()) || d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2100) { errors.push(`${label}: geçerli bir tarih ve saat olmalı`); return null }
  return d.toISOString()
}
function party(v: unknown, label: string, errors: string[]): string | null {
  const s = str(v, 40)
  if (s == null) return null
  if (!UUID_RE.test(s)) { errors.push(`${label} geçersiz`); return null }
  return s
}

export type BookingInput = {
  mode: 'air' | 'courier'; forwarder_party_id: string | null; dest_agent_party_id: string | null
  mawb: string | null; hawb: string | null; carrier: string | null; flight_no: string | null; flight_date: string | null; routing: string | null
  warehouse: string | null; cutoff_at: string | null; tracking_no: string | null; delivery_place: string | null
  booked_pieces: number | null; booked_weight_kg: number | null; weighed_pieces: number | null; weighed_gross_kg: number | null; weighed_chargeable_kg: number | null
  notes: string | null
}
export const BOOKING_COLS = ['mode', 'forwarder_party_id', 'dest_agent_party_id', 'mawb', 'hawb', 'carrier', 'flight_no', 'flight_date', 'routing', 'warehouse',
  'cutoff_at', 'tracking_no', 'delivery_place', 'booked_pieces', 'booked_weight_kg', 'weighed_pieces', 'weighed_gross_kg', 'weighed_chargeable_kg', 'notes'] as const

export function parseBookingInput(body: unknown): ValidationResult<BookingInput> {
  const errors: string[] = []
  const o = obj(body)
  if (o.mode != null && o.mode !== 'air' && o.mode !== 'courier') errors.push('Taşıma türü geçersiz')
  const mawb = str(o.mawb, 20)
  // MAWB: 3 haneli havayolu öneki + 8 hane (ör. 235-46137276). Boşluk ve tire farkı hoş görülür.
  let mawbNorm = mawb
  if (mawb != null) {
    const digits = mawb.replace(/[\s-]/g, '')
    if (!/^\d{11}$/.test(digits)) errors.push('MAWB 11 haneli olmalı (ör. 235-46137276)')
    else mawbNorm = `${digits.slice(0, 3)}-${digits.slice(3)}`
  }
  const v: BookingInput = {
    mode: o.mode === 'courier' ? 'courier' : 'air',
    forwarder_party_id: party(o.forwarder_party_id, 'Forwarder', errors), dest_agent_party_id: party(o.dest_agent_party_id, 'Varış acentası', errors),
    mawb: mawbNorm, hawb: str(o.hawb, 40), carrier: str(o.carrier, 80), flight_no: str(o.flight_no, 20)?.toUpperCase() ?? null,
    flight_date: day(o.flight_date, 'Uçuş tarihi', errors), routing: str(o.routing, 200), warehouse: str(o.warehouse, 200),
    cutoff_at: when(o.cutoff_at, 'Cut-off', errors), tracking_no: str(o.tracking_no, 60), delivery_place: str(o.delivery_place, 200),
    booked_pieces: pos(o.booked_pieces, 'Beyan kap', errors, true), booked_weight_kg: pos(o.booked_weight_kg, 'Beyan ağırlık', errors),
    weighed_pieces: pos(o.weighed_pieces, 'Tartı kap', errors, true), weighed_gross_kg: pos(o.weighed_gross_kg, 'Tartı brüt', errors),
    weighed_chargeable_kg: pos(o.weighed_chargeable_kg, 'Tartı ücrete esas', errors), notes: str(o.notes, 2000),
  }
  return errors.length ? { ok: false, value: null, errors } : { ok: true, value: v, errors: [] }
}

export type MilestoneInput = { kind: MilestoneKind; occurred_at: string | null; note: string | null }
export function parseMilestoneInput(body: unknown, now = new Date()): ValidationResult<MilestoneInput> {
  const errors: string[] = []
  const o = obj(body)
  const kind = (MILESTONE_KINDS as readonly string[]).includes(o.kind as string) ? (o.kind as MilestoneKind) : null
  if (kind == null) errors.push('Adım türü seçin')
  const occurred_at = when(o.occurred_at, 'Tarih', errors)
  // Gerçekleşmiş olay kaydı: ileri tarihli olamaz (saat farkı için 1 saat pay).
  if (occurred_at != null && new Date(occurred_at).getTime() > now.getTime() + 3_600_000) errors.push('Tarih ileride olamaz; planları Not olarak yazın')
  const note = str(o.note, 1000)
  if ((kind === 'note' || kind === 'problem') && note == null) errors.push('Bu kayıt için açıklama yazın')
  if (errors.length > 0 || kind == null) return { ok: false, value: null, errors }
  return { ok: true, value: { kind, occurred_at, note }, errors: [] }
}

export type DispatchInput = { pickup_at: string | null; vehicle_plate: string | null; driver_name: string | null; driver_phone: string | null }
export function parseDispatchInput(body: unknown): ValidationResult<DispatchInput> {
  const errors: string[] = []
  const o = obj(body)
  const v = { pickup_at: when(o.pickup_at, 'Toplama zamanı', errors), vehicle_plate: str(o.vehicle_plate, 20)?.toUpperCase() ?? null,
    driver_name: str(o.driver_name, 120), driver_phone: str(o.driver_phone, 40) }
  return errors.length ? { ok: false, value: null, errors } : { ok: true, value: v, errors: [] }
}

export type DocInput = { status: DocStatus; reference: string | null; note: string | null }
export function parseDocInput(body: unknown): ValidationResult<DocInput> {
  const o = obj(body)
  if (!(DOC_STATUSES as readonly string[]).includes(o.status as string)) return { ok: false, value: null, errors: ['Belge durumu geçersiz'] }
  return { ok: true, value: { status: o.status as DocStatus, reference: str(o.reference, 300), note: str(o.note, 1000) }, errors: [] }
}

// ── Tartı farkı ─────────────────────────────────────────────────────────────
export type WeightDiff = { has_weighing: boolean; quoted_kg: number | null; weighed_kg: number | null; diff_kg: number | null; pieces_changed: boolean; needs_revision: boolean; summary: string }
/**
 * Teklifteki ücrete esas ağırlık ile ambar tartısını karşılaştırır. Tartı tekliften ağırsa veya kap sayısı
 * değiştiyse revizyon önerilir; tartı hafifse satış fiyatı değişmez (yazışmalardaki uygulama).
 */
export function weightDiff(quotedChargeableKg: number | null, quotedPieces: number | null, b: Pick<BookingInput, 'weighed_pieces' | 'weighed_gross_kg' | 'weighed_chargeable_kg'> | null): WeightDiff {
  const weighed = b?.weighed_chargeable_kg ?? b?.weighed_gross_kg ?? null
  if (weighed == null) return { has_weighing: false, quoted_kg: quotedChargeableKg, weighed_kg: null, diff_kg: null, pieces_changed: false, needs_revision: false, summary: 'Ambar tartısı henüz girilmedi.' }
  const diff = quotedChargeableKg != null ? Math.round((weighed - quotedChargeableKg) * 100) / 100 : null
  const piecesChanged = b?.weighed_pieces != null && quotedPieces != null && b.weighed_pieces !== quotedPieces
  const heavier = diff != null && diff > 0
  const parts: string[] = []
  if (diff != null) parts.push(diff === 0 ? 'Tartı teklifle aynı' : `Tartı tekliften ${Math.abs(diff).toLocaleString('tr-TR')} kg ${heavier ? 'fazla' : 'az'}`)
  if (piecesChanged) parts.push(`kap sayısı ${quotedPieces} → ${b!.weighed_pieces}`)
  const summary = `${parts.join('; ') || 'Tartı girildi'}. ${heavier || piecesChanged ? 'Teklifi revize edin.' : diff != null && diff < 0 ? 'Satış fiyatı değişmez.' : ''}`.trim()
  return { has_weighing: true, quoted_kg: quotedChargeableKg, weighed_kg: weighed, diff_kg: diff, pieces_changed: piecesChanged, needs_revision: heavier || piecesChanged, summary }
}

// ── Bildirim metinleri ──────────────────────────────────────────────────────
export type MsgContext = {
  reference: string; customer_ref: string | null; vessel_name: string | null; dest_port: string | null; dest_airport: string | null
  mawb: string | null; flight: string | null; flight_date: string | null; pieces: number | null; weight_kg: number | null; consignee_block: string | null
}
const dmy = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : null)
const fmtWhen = (iso: string | null) => {
  if (!iso) return null
  // Operasyon saatleri Türkiye saatiyle yazılır.
  return new Intl.DateTimeFormat('tr-TR', { timeZone: 'Europe/Istanbul', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
}
const subject = (c: MsgContext, what: string) => [c.reference, c.vessel_name, what].filter(Boolean).join(' // ')
const kargo = (c: MsgContext) => [c.pieces != null ? `${c.pieces} kap` : null, c.weight_kg != null ? `${c.weight_kg.toLocaleString('tr-TR')} kg` : null].filter(Boolean).join(', ')

const STATUS_TEXT: Partial<Record<MilestoneKind, (c: MsgContext) => string>> = {
  booked: (c) => `Rezervasyonunuz alınmıştır.${c.flight ? ` Uçuş: ${c.flight}${c.flight_date ? ` / ${dmy(c.flight_date)}` : ''}.` : ''}${c.mawb ? ` MAWB: ${c.mawb}.` : ''}`,
  picked_up: (c) => `Kargonuz toplanmıştır${kargo(c) ? ` (${kargo(c)})` : ''}. Ambar girişi sonrası tartı bilgisini paylaşacağız.`,
  warehouse_in: (c) => `Kargonuz ambara giriş yapmıştır${kargo(c) ? `; tartı sonucu ${kargo(c)}` : ''}.`,
  export_cleared: () => 'İhracat gümrük işlemleri tamamlanmıştır.',
  departed: (c) => `Kargonuz ${c.flight ? `${c.flight} sefer sayılı uçuşla ` : ''}yola çıkmıştır.${c.mawb ? ` MAWB: ${c.mawb}.` : ''}`,
  arrived: (c) => `Kargonuz ${c.dest_airport ?? 'varış'} havalimanına ulaşmıştır.`,
  import_cleared: () => 'Varış gümrük işlemleri tamamlanmıştır; gemiye teslim planlanmaktadır.',
  out_for_delivery: (c) => `Kargonuz ${c.dest_port ? `${c.dest_port} limanına ` : ''}teslim için yola çıkmıştır.`,
  delivered: (c) => `Kargonuz ${c.vessel_name ? `${c.vessel_name} gemisine ` : ''}teslim edilmiştir. Kaşeli teslim belgesini (POD) ayrıca ileteceğiz.`,
  pod_received: () => 'Kaşeli teslim belgesi (POD) ektedir.',
}
export const hasStatusText = (k: MilestoneKind) => k in STATUS_TEXT

const fmtWhenEn = (iso: string | null) => (iso ? `${new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Istanbul', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))} (Istanbul time)` : null)
const cargoEn = (c: MsgContext) => [c.pieces != null ? `${c.pieces} pcs` : null, c.weight_kg != null ? `${c.weight_kg} kg` : null].filter(Boolean).join(', ')
const bare = (v: string | null) => (v ?? '').replace(/^\s*M[\/.]?[VT]\.?\s+/i, '')
const STATUS_TEXT_EN: Partial<Record<MilestoneKind, (c: MsgContext) => string>> = {
  booked: (c) => `Your booking has been made.${c.flight ? ` Flight: ${c.flight}${c.flight_date ? ` / ${dmy(c.flight_date)}` : ''}.` : ''}${c.mawb ? ` MAWB: ${c.mawb}.` : ''}`,
  picked_up: (c) => `Your cargo has been picked up${cargoEn(c) ? ` (${cargoEn(c)})` : ''}. We will share the weighing result once it is received at the warehouse.`,
  warehouse_in: (c) => `Your cargo has been received at the warehouse${cargoEn(c) ? `; weighing result ${cargoEn(c)}` : ''}.`,
  export_cleared: () => 'Export customs clearance has been completed.',
  departed: (c) => `Your cargo has departed${c.flight ? ` on flight ${c.flight}` : ''}.${c.mawb ? ` MAWB: ${c.mawb}.` : ''}`,
  arrived: (c) => `Your cargo has arrived at ${c.dest_airport ?? 'the destination'} airport.`,
  import_cleared: () => 'Destination customs clearance has been completed; delivery on board is being arranged.',
  out_for_delivery: (c) => `Your cargo is on its way${c.dest_port ? ` to ${c.dest_port} port` : ''} for delivery.`,
  delivered: (c) => `Your cargo has been delivered${c.vessel_name ? ` on board MV ${bare(c.vessel_name)}` : ''}. We will send the stamped proof of delivery (POD) separately.`,
  pod_received: () => 'Please find the stamped proof of delivery (POD) attached.',
}
const MILESTONE_LABEL_EN: Partial<Record<MilestoneKind, string>> = {
  booked: 'Booking confirmed', picked_up: 'Picked up', warehouse_in: 'Received at warehouse', export_cleared: 'Export cleared', departed: 'Departed', arrived: 'Arrived',
  import_cleared: 'Import cleared', out_for_delivery: 'Out for delivery', delivered: 'Delivered', pod_received: 'POD',
}
export type MsgLang = 'tr' | 'en'

/** Müşteriye durum bildirimi (Türkçe ya da İngilizce). POD bildiriminde belge ek olarak seçilir. */
export function renderStatusUpdate(kind: MilestoneKind, c: MsgContext, occurredAt: string | null, note: string | null, lang: MsgLang = 'tr'): { subject: string; body: string } | null {
  const f = (lang === 'en' ? STATUS_TEXT_EN : STATUS_TEXT)[kind]
  if (!f) return null
  if (lang === 'en') return {
    subject: subject(c, MILESTONE_LABEL_EN[kind] ?? MILESTONE_LABEL[kind]),
    body: ['Dear Sir/Madam,', '', `Please find below an update on shipment ${c.reference}${c.customer_ref ? ` (your ref: ${c.customer_ref})` : ''}:`, '',
      f(c), ...(occurredAt ? [`Date: ${fmtWhenEn(occurredAt)}`] : []), ...(note ? [`Note: ${note}`] : []), '', 'Best regards,'].join('\n'),
  }
  return {
    subject: subject(c, MILESTONE_LABEL[kind]),
    body: ['Merhaba,', '', `${c.reference}${c.customer_ref ? ` (referansınız: ${c.customer_ref})` : ''} numaralı sevkiyatınız hakkında bilgi:`, '',
      f(c), ...(occurredAt ? [`Tarih: ${fmtWhen(occurredAt)}`] : []), ...(note ? [`Not: ${note}`] : []), '', 'Saygılarımızla,'].join('\n'),
  }
}

export function renderPickupNotice(c: MsgContext, p: { company: string | null; city: string | null; pickup_at: string | null; vehicle_plate: string | null; driver_name: string | null; driver_phone: string | null }, lang: MsgLang = 'tr'): { subject: string; body: string } {
  if (lang === 'en') return {
    subject: subject(c, 'Pickup details'),
    body: ['Dear Sir/Madam,', '', `Please find below the vehicle details for the pickup of shipment ${c.reference}:`, '',
      `Pickup location: ${[p.company, p.city].filter(Boolean).join(', ') || '—'}`, `Date / time: ${fmtWhenEn(p.pickup_at) ?? '—'}`,
      `Vehicle plate: ${p.vehicle_plate ?? '—'}`, `Driver: ${p.driver_name ?? '—'}${p.driver_phone ? ` · ${p.driver_phone}` : ''}`, '',
      'Kindly have the cargo and documents ready.', '', 'Best regards,'].join('\n'),
  }
  return {
    subject: subject(c, 'Toplama bilgisi'),
    body: ['Merhaba,', '', `${c.reference} numaralı sevkiyatınızın toplaması için araç bilgisi aşağıdadır:`, '',
      `Toplama yeri: ${[p.company, p.city].filter(Boolean).join(', ') || '—'}`, `Tarih / saat: ${fmtWhen(p.pickup_at) ?? '—'}`,
      `Araç plakası: ${p.vehicle_plate ?? '—'}`, `Şoför: ${p.driver_name ?? '—'}${p.driver_phone ? ` · ${p.driver_phone}` : ''}`, '',
      'Kargonun ve evrakların hazır bulundurulmasını rica ederiz.', '', 'Saygılarımızla,'].join('\n'),
  }
}

/** Varış acentasına pre-alert (İngilizce). Belgeleri siz eklersiniz. */
export function renderPreAlert(c: MsgContext): { subject: string; body: string } {
  return {
    subject: subject(c, 'PRE-ALERT'),
    body: ['Dear Sir/Madam,', '', 'Please find below the pre-alert for the subject shipment.', '',
      `MAWB: ${c.mawb ?? '…'}`, `Flight: ${c.flight ?? '…'}${c.flight_date ? ` / ${dmy(c.flight_date)}` : ''}`, `Destination airport: ${c.dest_airport ?? '…'}`,
      `Pieces / weight: ${c.pieces ?? '…'} pcs / ${c.weight_kg ?? '…'} kg`, ...(c.vessel_name ? [`Vessel: ${c.vessel_name}`] : []), ...(c.dest_port ? [`Delivery port: ${c.dest_port}`] : []),
      ...(c.consignee_block ? ['', 'Consignee:', c.consignee_block] : []), '',
      'AWB and commercial documents are attached. Kindly confirm receipt and keep us posted on customs clearance and delivery on board.', '', 'Best regards,'].join('\n'),
  }
}

export function renderPodRequest(c: MsgContext): { subject: string; body: string } {
  return {
    subject: subject(c, 'POD REQUEST'),
    body: ['Dear Sir/Madam,', '', `Could you please confirm the delivery status of the subject shipment${c.vessel_name ? ` to MV ${c.vessel_name.replace(/^\s*M[\/.]?[VT]\.?\s+/i, '')}` : ''} and send us the stamped and signed POD?`,
      ...(c.mawb ? ['', `MAWB: ${c.mawb}`] : []), '', 'Best regards,'].join('\n'),
  }
}
