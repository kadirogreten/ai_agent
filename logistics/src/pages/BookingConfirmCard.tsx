import { useState } from 'react'
import { ApiError, mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { fmtDate } from '@/lib/format'
import { Button, Card, ErrorState, SectionTitle, StatusPill } from '@/design/ui'
import { ReplyComposer } from './Mail'

/**
 * Operasyon · Forwarder'ın rezervasyon teyidi: mail geldi mi, ne yazıyor, rezervasyon kaydına ne işlendi.
 * Okunan bilgi kayıttaki boş alanlara yazılır; müşteriye uçuş bilgisi buradan tek adımda gönderilir.
 */
export default function BookingConfirmCard({ shipmentId, onChanged }: { shipmentId: string; onChanged: () => void }) {
  const d = useAsync(() => mailApi.bookingConfirm(shipmentId), [shipmentId])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [informing, setInforming] = useState(false)
  if (!d.data || (!d.data.reply && !d.data.requested_at)) return null
  const { reply, requested_at, customer_mail_id } = d.data
  const c = reply?.confirm ?? null
  async function read() {
    if (!reply) return
    setBusy(true); setError(null)
    try { await mailApi.readBooking(reply.message_id); d.reload(); onChanged() } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Teyit okunamadı')) } finally { setBusy(false) }
  }
  const tri = (v: string) => (v === 'yes' ? 'Evet' : v === 'no' ? 'Hayır' : 'Yanıtlamadı')
  const rows: [string, string | null][] = c ? [['MAWB', c.mawb], ['HAWB', c.hawb], ['Havayolu', c.carrier], ['Uçuş', c.flight_no], ['Uçuş tarihi', c.flight_date ? fmtDate(c.flight_date) : null], ['ETD', c.etd], ['ETA', c.eta],
    ['Rota', c.routing], ['Toplama tarihi', c.pickup_date ? fmtDate(c.pickup_date) : null], ['Fiyat bu ağırlık için geçerli mi', tri(c.rate_confirmed)], ['Rota varışa kadar mı', tri(c.routing_confirmed)]] : []

  return (
    <Card className={reply && !reply.read ? 'border-warn-line' : ''}>
      <div className="flex flex-col gap-3">
        <SectionTitle right={!reply ? <StatusPill kind="agent">Yanıt bekleniyor</StatusPill> : c?.declined ? <StatusPill kind="you">Yapılamadı</StatusPill> : c?.confirmed ? <StatusPill kind="done">Teyit edildi</StatusPill> : <StatusPill kind="you">Yanıt geldi</StatusPill>}>Forwarder rezervasyon teyidi</SectionTitle>
        {error && <ErrorState message={error.message} details={error.details} />}
        {!reply ? <span className="text-sm text-ink-2">Rezervasyon talebi {requested_at ? fmtDate(requested_at) : ''} tarihinde gönderildi. Forwarder'ın yanıtı klasöre düşünce burada görünür ve rezervasyon kaydına işlenir.</span> : (<>
          <span className="text-[13px] text-ink-2">{reply.from_email}{reply.received_at ? ` · ${fmtDate(reply.received_at)}` : ''}</span>
          {!reply.read ? (<>
            {reply.preview && <span className="line-clamp-3 text-sm text-ink-2">{reply.preview}</span>}
            <div><Button onClick={read} disabled={busy}>{busy ? 'Okunuyor…' : 'Teyidi oku ve kayda işle'}</Button></div>
          </>) : c && (<>
            <dl className="m-0 grid grid-cols-[190px_1fr] gap-x-3 gap-y-1.5 text-sm">
              {rows.filter(([, v]) => v).map(([k, v]) => (<span key={k} className="contents"><dt className="text-ink-2">{k}</dt><dd className={`m-0 font-medium ${v === 'Hayır' ? 'text-bad' : ''}`}>{v}</dd></span>))}
            </dl>
            {c.notes && <span className="text-sm text-ink-2">{c.notes}</span>}
            {c.uncertain.map((u) => <span key={u} className="text-sm text-warn">{u}</span>)}
            <span className="rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink-2">{reply.applied.length > 0 ? `Rezervasyon kaydına işlendi: ${reply.applied.join(', ')}. Elle girilmiş alanların üzerine yazılmadı.` : 'Rezervasyon kaydında değişiklik yapılmadı (alanlar zaten dolu ya da mailde bilgi yok).'}</span>
            {customer_mail_id && (informing
              ? <ReplyComposer mailId={customer_mail_id} kind="flight_info" onSent={onChanged} onClose={() => setInforming(false)} />
              : <div className="flex flex-wrap gap-2"><Button onClick={() => setInforming(true)} disabled={!c.flight_no && !c.flight_date}>Müşteriye uçuş bilgisini gönder</Button><Button variant="secondary" onClick={read} disabled={busy}>{busy ? 'Okunuyor…' : 'Yeniden oku'}</Button></div>)}
          </>)}
        </>)}
      </div>
    </Card>
  )
}
