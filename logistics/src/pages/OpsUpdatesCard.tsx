import { useState } from 'react'
import { MILESTONE_LABEL, type MilestoneKind } from '@shared/ops'
import { ApiError, mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Button, Card, SectionTitle } from '@/design/ui'

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')
const FIELD: Record<string, string> = { mawb: 'MAWB', hawb: 'HAWB', weighed_pieces: 'tartılan kap', weighed_gross_kg: 'tartılan brüt', weighed_chargeable_kg: 'tartılan ücrete esas ağırlık' }
const label = (k: string) => (MILESTONE_LABEL as Record<string, string>)[k as MilestoneKind] ?? FIELD[k] ?? k

/**
 * Rezervasyon kesinleştikten sonra forwarder / varış acentasından gelen durum mailleri.
 * Okunan mailde "oldu" denen adımlar zaman çizelgesine kendiliğinden işlenir; burada neyin işlendiği görünür.
 */
export default function OpsUpdatesCard({ shipmentId, onChanged }: { shipmentId: string; onChanged: () => void }) {
  const u = useAsync(() => mailApi.opsUpdates(shipmentId), [shipmentId])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const rows = u.data?.updates ?? []
  if (rows.length === 0) return null
  async function read(id: string) {
    setBusy(id); setError(null)
    try { await mailApi.readOps(id); u.reload(); onChanged() } catch (e) { setError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'Okunamadı') } finally { setBusy(null) }
  }
  return (
    <Card>
      <div className="flex flex-col gap-3">
        <SectionTitle>Forwarder / acenta durum mailleri</SectionTitle>
        {error && <span role="alert" className="text-sm text-bad">{error}</span>}
        <ul className="m-0 flex list-none flex-col p-0">
          {rows.map((r) => (
            <li key={r.message_id} className="flex flex-col gap-1 border-t border-line py-3 text-sm first:border-t-0 first:pt-0">
              <span className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-semibold">{r.from_name ?? r.from_email ?? 'Gönderen bilinmiyor'}{r.has_attachments ? <span className="ml-2 rounded-full bg-neutral-bg px-2 py-0.5 text-[11.5px] font-medium text-ink-2">Ekli</span> : null}</span>
                <span className="text-[13px] text-ink-2">{when(r.received_at)}</span>
              </span>
              {r.read && r.update ? (
                <>
                  <span className="text-ink-2">{r.update.summary ?? r.preview ?? r.subject}</span>
                  {r.applied.length > 0 ? <span className="text-[13px] text-ok">İşlendi: {r.applied.map(label).join(', ')}</span>
                    : r.update.events.length > 0 ? <span className="text-[13px] text-ink-3">Mailde geçen adımlar zaten kayıtlı: {r.update.events.map((e) => label(e.kind)).join(', ')}</span>
                    : <span className="text-[13px] text-ink-3">Mailde gerçekleşmiş bir adım yazmıyor; kayıt eklenmedi.</span>}
                  {r.update.question && <span className="text-[13px] text-warn">Sizden istenen: {r.update.question}</span>}
                </>
              ) : (
                <>
                  <span className="line-clamp-2 text-ink-2">{r.preview ?? r.subject}</span>
                  <span><Button variant="secondary" disabled={busy === r.message_id} onClick={() => read(r.message_id)}>{busy === r.message_id ? 'Okunuyor…' : 'Oku ve işle'}</Button></span>
                </>
              )}
            </li>
          ))}
        </ul>
        <span className="hint">Okunan mailde "toplandı, uçtu, teslim edildi" gibi gerçekleşmiş adımlar zaman çizelgesine "Mailden okundu" notuyla eklenir; yanlışsa aşağıdan silin. Müşteriye bildirim kendiliğinden gitmez: ilgili adımın yanındaki "Müşteriye bildir" ile gönderirsiniz.</span>
      </div>
    </Card>
  )
}
