/**
 * Lojistik hesaplayıcı — deterministik, yan etkisiz.
 *
 * Bu dosya hem API'de (portal/api) hem lojistik arayüzünde (logistics/, "@shared" takma adıyla) kullanılır.
 * Bu yüzden Node'a veya tarayıcıya özgü hiçbir şey içermez.
 *
 * İlke (plan dokümanı): ağırlık ve teklif toplamları LLM'e bırakılmaz, kodla hesaplanır.
 */

/** IATA hacimsel bölen: cm³ / 6000 = kg. */
export const VOLUMETRIC_DIVISOR = 6000

export type PackageInput = {
  quantity: number
  length_cm?: number | null
  width_cm?: number | null
  height_cm?: number | null
  /** Adet başı beyan ağırlığı (kg). */
  weight_kg?: number | null
  /** Adet başı ambar tartısı (kg); varsa beyanın yerine geçer. */
  actual_weight_kg?: number | null
}

export type WeightResult = {
  pieces: number
  /** Toplam brüt ağırlık (kg), 2 ondalık. */
  gross_kg: number
  /** Toplam hacimsel ağırlık (kg), 2 ondalık. */
  volumetric_kg: number
  /** Ücrete esas ağırlık: max(brüt, hacimsel), 0,5 kg'a yukarı yuvarlanır. */
  chargeable_kg: number
  /** Hangisi belirleyici oldu. */
  basis: 'gross' | 'volumetric'
  /** Ölçüsü veya ağırlığı eksik satır var mı (sonuç eksik veriye dayanıyor olabilir). */
  incomplete: boolean
}

function isPos(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100
}

/** 0,5 kg'a yukarı yuvarlar (52,01 → 52,5; 52,0 → 52). Kayan nokta gürültüsüne karşı toleranslı. */
export function ceilToHalf(n: number): number {
  const r = Math.ceil(n * 2 - 1e-9) / 2
  return r === 0 ? 0 : r // -0 üretme
}

/** Tek satırın hacimsel ağırlığı (kg). Ölçü eksikse 0. */
export function volumetricKg(p: PackageInput, divisor = VOLUMETRIC_DIVISOR): number {
  if (!isPos(p.length_cm) || !isPos(p.width_cm) || !isPos(p.height_cm) || !isPos(p.quantity)) return 0
  return (p.length_cm * p.width_cm * p.height_cm * p.quantity) / divisor
}

/** Ücrete esas ağırlık. Ambar tartısı varsa beyan ağırlığının yerine kullanılır. */
export function chargeableWeight(packages: PackageInput[], divisor = VOLUMETRIC_DIVISOR): WeightResult {
  let pieces = 0
  let gross = 0
  let vol = 0
  let incomplete = false
  for (const p of packages) {
    const qty = isPos(p.quantity) ? Math.floor(p.quantity) : 0
    if (qty === 0) { incomplete = true; continue }
    pieces += qty
    const w = isPos(p.actual_weight_kg) ? p.actual_weight_kg : isPos(p.weight_kg) ? p.weight_kg : 0
    if (w === 0) incomplete = true
    gross += w * qty
    const v = volumetricKg({ ...p, quantity: qty }, divisor)
    if (v === 0) incomplete = true
    vol += v
  }
  const gross_kg = round2(gross)
  const volumetric_kg = round2(vol)
  const basis = volumetric_kg > gross_kg ? 'volumetric' : 'gross'
  return {
    pieces,
    gross_kg,
    volumetric_kg,
    chargeable_kg: ceilToHalf(Math.max(gross_kg, volumetric_kg)),
    basis,
    incomplete: incomplete || packages.length === 0,
  }
}

export type AssumedDims = { length_cm: number; width_cm: number; height_cm: number; label: string }

/**
 * Ölçü verilmediğinde SOP'deki varsayılan ölçüler.
 * SOP: "50-60 kg gönderilere kadar 30x40x50 cm; 200 kg – 1 ton arası euro palet 80x100x120 cm".
 * 60–200 kg arası SOP'de tanımlı değil → null döner (kullanıcı ölçü girmeli veya müşteriye sorulmalı).
 */
export function assumedDimsFor(weightKg: number): AssumedDims | null {
  if (!isPos(weightKg)) return null
  if (weightKg <= 60) return { length_cm: 30, width_cm: 40, height_cm: 50, label: 'Koli 30×40×50 cm (SOP varsayımı)' }
  if (weightKg >= 200 && weightKg <= 1000) return { length_cm: 80, width_cm: 100, height_cm: 120, label: 'Euro palet 80×100×120 cm (SOP varsayımı)' }
  return null
}

// ── Teklif toplamı ───────────────────────────────────────────────────────────

export type OfferLine = {
  label: string
  /** Sabit tutar (ana para birimi, ör. USD). at_cost satırında verilmez. */
  amount?: number | null
  /** "At cost – if any" satırı: toplama girmez, toplam etiketine "+ at cost" ekler. */
  at_cost?: boolean
}

export type OfferStep = { title: string; lines: OfferLine[] }

export type OfferTotals = {
  steps: { title: string; total: number; has_at_cost: boolean; label: string }[]
  total: number
  has_at_cost: boolean
  label: string
}

/** Tutarı kuruşa çevirir; kayan nokta toplama hatalarını önler. */
function toCents(n: number): number {
  return Math.round((n + Number.EPSILON) * 100)
}

export function formatMoney(amount: number, symbol = '$'): string {
  const cents = toCents(amount)
  const whole = Math.trunc(cents / 100)
  const frac = Math.abs(cents % 100)
  const grouped = String(Math.abs(whole)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const sign = cents < 0 ? '-' : ''
  return frac === 0 ? `${sign}${symbol}${grouped}` : `${sign}${symbol}${grouped},${String(frac).padStart(2, '0')}`
}

function totalLabel(total: number, hasAtCost: boolean, symbol: string): string {
  return hasAtCost ? `${formatMoney(total, symbol)} + at cost (if needed)` : formatMoney(total, symbol)
}

/**
 * Step toplamlarını ve genel toplamı hesaplar.
 * Negatif veya sayı olmayan tutar hata fırlatır: yanlış toplam üretmektense durmak tercih edilir.
 */
export function offerTotals(steps: OfferStep[], symbol = '$'): OfferTotals {
  let grand = 0
  let anyAtCost = false
  const out = steps.map((s) => {
    let cents = 0
    let atCost = false
    for (const l of s.lines) {
      if (l.at_cost) { atCost = true; continue }
      if (typeof l.amount !== 'number' || !Number.isFinite(l.amount) || l.amount < 0) {
        throw new Error(`Geçersiz tutar: "${l.label}"`)
      }
      cents += toCents(l.amount)
    }
    grand += cents
    anyAtCost = anyAtCost || atCost
    const total = cents / 100
    return { title: s.title, total, has_at_cost: atCost, label: totalLabel(total, atCost, symbol) }
  })
  const total = grand / 100
  return { steps: out, total, has_at_cost: anyAtCost, label: totalLabel(total, anyAtCost, symbol) }
}

// ── Referans ─────────────────────────────────────────────────────────────────

/** PML{YY}{sıra}: PML262104 → { year: 2026, seq: 2104 }. */
export function parseReference(ref: string): { year: number; seq: number } | null {
  const m = /^PML(\d{2})(\d{4,})$/i.exec(ref.trim())
  if (!m) return null
  return { year: 2000 + Number(m[1]), seq: Number(m[2]) }
}

export function formatReference(year: number, seq: number): string {
  return `PML${String(year % 100).padStart(2, '0')}${String(seq).padStart(4, '0')}`
}

/** Konu satırından PML referansını bulur (yazışma eşleştirme, Faz 4). */
export function findReference(subject: string): string | null {
  const m = /\bPML\d{6,}\b/i.exec(subject)
  return m ? m[0].toUpperCase() : null
}
