/**
 * Modaltrans "New Booking" formuna girilecek değerler (yan etkisiz). Modaltrans'a bağlanmaz; yalnız bizim işteki
 * bilgiyi o formun alan adları ve sırasıyla dizer ki kullanıcı kopyalayıp yapıştırsın. Ağırlık/hacim kodda hesaplanır.
 */
import { chargeableWeight, type PackageInput } from './calc.js'

export type MtField = { label: string; value: string; hint?: string }
export type MtLine = { quantity: string; package_type: string; length: string; width: string; height: string; gross_kg: string; volume_m3: string; stackable: string }
export type MtBooking = { general: MtField[]; lines: MtLine[]; cargo: MtField[]; warnings: string[] }

type Src = {
  shipment: { vessel_name: string | null; customer_ref: string | null; stackable: boolean | null; cargo_type: string; customer: { name: string } | null }
  packages: Array<PackageInput & { packaging?: string | null }>
  items: Array<{ description: string }>
}

const num = (n: number, d: number) => String(Math.round(n * 10 ** d) / 10 ** d)
const pos = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0

export function modaltransBooking(d: Src): MtBooking {
  const s = d.shipment
  const warnings: string[] = []
  const stack = s.stackable == null ? '' : s.stackable ? 'Yes' : 'No'
  let totalVol = 0
  let volIncomplete = false
  const lines = d.packages.map((p) => {
    const q = pos(p.quantity) ? Math.floor(p.quantity) : 0
    const w = pos(p.actual_weight_kg) ? p.actual_weight_kg : pos(p.weight_kg) ? p.weight_kg : 0
    const hasDims = pos(p.length_cm) && pos(p.width_cm) && pos(p.height_cm)
    const vol = hasDims ? (q * p.length_cm! * p.width_cm! * p.height_cm!) / 1_000_000 : 0
    if (!hasDims) volIncomplete = true
    totalVol += vol
    return { quantity: String(q), package_type: (p.packaging ?? '').trim(), length: pos(p.length_cm) ? num(p.length_cm, 1) : '', width: pos(p.width_cm) ? num(p.width_cm, 1) : '',
      height: pos(p.height_cm) ? num(p.height_cm, 1) : '', gross_kg: w ? num(w * q, 2) : '', volume_m3: hasDims ? num(vol, 3) : '', stackable: stack }
  })
  const w = chargeableWeight(d.packages)
  if (!d.packages.length) warnings.push('İşte paket satırı yok; kargo alanları boş.')
  if (w.incomplete || volIncomplete) warnings.push('Bazı satırlarda ölçü veya ağırlık eksik; toplamlar eksik veriye dayanıyor.')
  if (s.cargo_type === 'dg') warnings.push('Tehlikeli madde: Commodity Type alanını Modaltrans\'ta elle seçin.')
  const descs = [...new Set(d.items.map((i) => i.description.trim()).filter(Boolean))]
  const commodity = descs.length ? descs.join(', ').slice(0, 500) : s.vessel_name ? `SHIP SPARES IN TRANSIT - MV ${s.vessel_name.replace(/^\s*M[\/.]?[VT]\.?\s+/i, '')}` : 'SHIP SPARES IN TRANSIT'
  return {
    general: [
      { label: 'Customer', value: s.customer?.name ?? '', hint: 'Listeden seçilir' },
      { label: 'Customer Ref', value: s.customer_ref ?? '' },
      { label: 'Primary Mode', value: 'Air', hint: 'Listeden seçilir' },
    ],
    lines,
    cargo: [
      { label: 'Commodity', value: commodity, hint: descs.length ? undefined : 'Öneri; kalem girilmediği için gemi adından üretildi' },
      { label: 'Total Pack', value: String(w.pieces) },
      { label: 'Total Weight', value: num(w.gross_kg, 2), hint: 'kg' },
      { label: 'Total Volume', value: num(totalVol, 3), hint: 'm³' },
      { label: 'Chargeable Weight', value: num(w.chargeable_kg, 1), hint: 'kg' },
    ],
    warnings,
  }
}

/** Modaltrans'tan alınan PML numarası: PML + 2 hane yıl + 4 hane sıra. Geçerliyse büyük harfli biçimini döner. */
export function normalizePml(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, '') : ''
  return /^PML\d{6}$/.test(s) ? s : null
}
