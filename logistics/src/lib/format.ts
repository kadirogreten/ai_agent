import type { Stage } from '@shared/shipment'
import type { ShipmentListRow } from './types'

/** Arayüzde gösterilen 9 aşama; veritabanındaki ara aşamalar en yakın olana eşlenir. */
export const STAGE_LABELS = ['Talep', 'Maliyet', 'Teklif', 'Onay', 'Rezervasyon', 'Toplama', 'Yolda', 'Teslim', 'POD'] as const

const STAGE_INDEX: Record<Stage, number> = {
  talep: 0, maliyet: 1, teklif: 2, onay: 3, rezervasyon: 4, toplama: 5,
  ambar_gumruk: 5, yolda: 6, varis_gumruk: 6, teslim: 7, pod: 8, kapandi: 9, iptal: 0,
}
export const stageIndex = (s: Stage) => STAGE_INDEX[s] ?? 0

export type StatusKind = 'you' | 'agent' | 'ext' | 'done' | 'bad'

export function statusOf(s: Pick<ShipmentListRow, 'stage' | 'waiting_on' | 'blocked'>): StatusKind {
  if (s.stage === 'kapandi') return 'done'
  if (s.blocked || s.stage === 'iptal') return 'bad'
  if (s.waiting_on === 'you') return 'you'
  if (s.waiting_on === 'external') return 'ext'
  return 'agent'
}

export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-')
  return `${d}.${m}.${y}`
}

export function fmtKg(n: number): string {
  return `${n.toLocaleString('tr-TR', { maximumFractionDigits: 2 })} kg`
}

const SERVICE: Record<string, string> = {
  af: 'A/F', af_dob: 'A/F + DOB', warehouse: 'Depodan sevk', import_dob: 'İthal + gemi teslim', courier: 'Kurye',
}
export const serviceLabel = (s: string) => SERVICE[s] ?? s

export function routeLabel(s: Pick<ShipmentListRow, 'origin_country' | 'dest_port' | 'dest_airport'>): string {
  const to = s.dest_port ?? s.dest_airport ?? '?'
  return `${s.origin_country ?? '?'} → ${to}`
}

/** Son tarih yoksa geminin ETA'sı gösterilir; hangisi olduğu etikette yazar. */
export function dueLabel(s: Pick<ShipmentListRow, 'deadline' | 'vessel_eta'>, short = false): string {
  if (s.deadline) return short ? fmtDate(s.deadline) : `Son tarih ${fmtDate(s.deadline)}`
  if (s.vessel_eta) return `${short ? 'ETA' : 'Gemi ETA'} ${fmtDate(s.vessel_eta)}`
  return short ? '—' : 'Son tarih belirtilmedi'
}
