import { useState } from 'react'
import { ApiError, api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { dueLabel, fmtDate, routeLabel } from '@/lib/format'
import { Button, Card, EmptyState, ErrorState, LinkButton, Loading, PageHeader } from '@/design/ui'
import { money } from './JobCosts'

/** Onay bekleyen teklifler. Müşteriye hiçbir teklif onaysız gitmez. */
export default function Approvals() {
  const list = useAsync(() => api.approvals(), [])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const rows = list.data?.approvals ?? []

  async function approve(id: string, label: string) {
    if (!window.confirm(`${label} onaylansın mı?`)) return
    setBusy(id); setError(null)
    try { await api.offerTransition(id, 'approve'); list.reload() } catch (e) { setError(e instanceof ApiError ? e.message : 'Onaylanamadı') } finally { setBusy(null) }
  }

  return (
    <>
      <PageHeader title="Onaylar" desc="Müşteriye gitmeden önce onayınızı bekleyen teklifler. Son tarihi en yakın olan üstte." />
      {error && <p role="alert" className="m-0 text-sm text-bad">{error}</p>}
      {list.status === 'error' && <ErrorState message={list.error.message} onRetry={list.reload} />}
      {list.status === 'loading' && !list.data ? <Loading />
        : rows.length === 0 && list.status !== 'error' ? <EmptyState title="Onay bekleyen teklif yok" desc="Bir teklif onaya gönderildiğinde burada görünür." />
        : (
          <div className="flex flex-col gap-3">
            {rows.map((a) => (
              <Card key={a.id} className="border-warn-line">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1">
                    <span className="text-base font-semibold">{a.shipment.reference}{a.shipment.vessel_name ? ` · ${a.shipment.vessel_name}` : ''} · Teklif v{a.version}</span>
                    <span className="text-sm text-ink-2">{a.shipment.customer ?? 'Müşteri belirtilmedi'} · {routeLabel(a.shipment)} · {dueLabel(a.shipment)}</span>
                    <span className="text-[13px] text-ink-3">Hazırlayan: {a.created_by_name ?? '—'} · Onaya gönderildi: {fmtDate(a.submitted_at)}{a.revision_reason ? ` · Revizyon: ${a.revision_reason}` : ''}</span>
                  </div>
                  <span className="text-xl font-bold">{money(a.total, a.currency)}{a.has_at_cost ? ' + at cost' : ''}</span>
                  <div className="flex flex-wrap gap-2">
                    <LinkButton to={`/isler/${a.shipment.id}?sekme=teklif`} variant="secondary">Teklifi incele</LinkButton>
                    {list.data?.can_approve && <Button disabled={busy === a.id} onClick={() => approve(a.id, `${a.shipment.reference} teklif v${a.version}`)}>Onayla</Button>}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )}
    </>
  )
}
