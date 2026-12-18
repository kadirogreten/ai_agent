import { Link } from 'react-router-dom'
import { AlertCircle } from 'lucide-react'
import { Card, LinkButton, StageBar, StatusPill } from '@/design/ui'
import { dueLabel, fmtDate, routeLabel, serviceLabel, stageIndex, statusOf } from '@/lib/format'
import type { ShipmentListRow } from '@/lib/types'

/** Ana sayfadaki "Sizi bekleyenler" kartı: tek cümle beklenti + tek ana buton. */
export function WaitingCard({ s }: { s: ShipmentListRow }) {
  return (
    <Card>
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs font-medium text-ink-3">{s.reference} · {serviceLabel(s.service_type)}</span>
            <span className="text-base font-semibold">{s.vessel_name ? `${s.vessel_name} · ` : ''}{routeLabel(s)}</span>
            <span className="text-[13px] text-ink-2">{s.customer?.name ?? 'Müşteri belirtilmedi'} · {dueLabel(s)}</span>
          </div>
          <StatusPill kind={statusOf(s)} />
        </div>
        <StageBar current={stageIndex(s.stage)} />
        <div className="flex items-start gap-2.5 rounded-lg border border-line bg-subtle px-3 py-2.5">
          <AlertCircle size={16} aria-hidden className="mt-0.5 flex-none text-ink-3" />
          <span className="text-sm"><strong>Sizden beklenen:</strong> {s.next_step ?? 'Sıradaki adımı belirleyin'}</span>
        </div>
        <div><LinkButton to={`/isler/${s.id}`}>İşi aç</LinkButton></div>
      </div>
    </Card>
  )
}

export function ShipmentTable({ rows }: { rows: ShipmentListRow[] }) {
  const th = 'px-4 py-2.5 text-left text-xs font-semibold text-ink-3 whitespace-nowrap'
  const td = 'px-4 py-3.5 align-top text-sm'
  return (
    <Card pad="p-0" className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] border-collapse">
          <thead>
            <tr>
              <th scope="col" className={th}>Referans · gemi</th>
              <th scope="col" className={th}>Müşteri</th>
              <th scope="col" className={th}>Rota · hizmet</th>
              <th scope="col" className={th}>Aşama</th>
              <th scope="col" className={th}>Durum</th>
              <th scope="col" className={th}>Sıradaki adım</th>
              <th scope="col" className={th}>Son tarih</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="border-t border-line">
                <td className={td}>
                  <Link to={`/isler/${s.id}`} className="font-semibold text-ink no-underline hover:text-brand">{s.reference}</Link>
                  <div className="text-[13px] text-ink-2">{s.vessel_name ?? '—'}</div>
                </td>
                <td className={td}>{s.customer?.name ?? '—'}</td>
                <td className={td}>{routeLabel(s)}<div className="text-[13px] text-ink-2">{serviceLabel(s.service_type)}</div></td>
                <td className={td}><StageBar compact current={stageIndex(s.stage)} /></td>
                <td className={td}><StatusPill kind={statusOf(s)} /></td>
                <td className={`${td} text-ink-2`}>{s.next_step ?? '—'}</td>
                <td className={`${td} whitespace-nowrap`}>{dueLabel(s, true)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
