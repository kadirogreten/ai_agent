import { useEffect, useState } from 'react'
import { Send } from 'lucide-react'
import { ApiError, mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { fmtDate } from '@/lib/format'
import { Button, Card, ErrorState, SectionTitle, StatusPill } from '@/design/ui'
import { ReplyComposer } from './Mail'

/**
 * Operasyon · Forwarder'ın rezervasyon teyidi: mail geldi mi, ne yazıyor, rezervasyon kaydına ne işlendi.
 * Okunan bilgi kayıttaki boş alanlara yazılır; müşteriye uçuş bilgisi buradan tek adımda gönderilir.
 */
/** Forwarder'ın önerdiği uçuş programını onaylayan ve consignee bilgisini veren yanıt; forwarder'ın mailine yanıt olarak sistemden gider. */
function ScheduleReply({ shipmentId, onSent }: { shipmentId: string; onSent: () => void }) {
  const d = useAsync(() => mailApi.schedulePreview(shipmentId), [shipmentId])
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  useEffect(() => { if (d.data?.body) { setSubject(d.data.subject ?? ''); setBody(d.data.body) } }, [d.data])
  if (!d.data?.body) return d.data?.reason ? <span className="text-sm text-warn">{d.data.reason}</span> : null
  const p = d.data
  async function send() {
    if (!window.confirm(`Uçuş programı onayı ${p.to ?? 'forwarder'} adresine gönderilecek. Bu mail forwarder'a "devam edin" der; geri alınamaz.${p.has_consignee ? '' : ' Consignee bilgisi eklenmedi.'} Devam edilsin mi?`)) return
    setBusy(true); setError(null)
    try { const r = await mailApi.sendSchedule({ shipment_id: shipmentId, subject, body, again: !!p.already_sent_at }); setSentTo(r.to ?? 'forwarder'); d.reload(); onSent() }
    catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Gönderilemedi')) } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-line bg-subtle p-4">
      <span className="text-sm font-semibold">Forwarder'a yanıt: program uygun, devam edin</span>
      {sentTo && <p role="status" className="m-0 rounded-lg border border-ok bg-ok-bg px-3 py-2 text-sm text-ok">Onay gönderildi: {sentTo}</p>}
      {p.already_sent_at && !sentTo && <span role="status" className="text-[13px] text-ink-2">Program onayı {fmtDate(p.already_sent_at)} tarihinde gönderildi. Yeniden gönderirseniz ikinci bir mail gider.</span>}
      {error && <ErrorState message={error.message} details={error.details} />}
      {!p.has_consignee && <span role="status" className="text-[13px] text-warn">Consignee bilgisi yok: bu iş için varış acentası seçilmemiş ya da acentanın consignee bilgisi girilmemiş. Metinde "will follow shortly" yazıyor; bilgiyi biliyorsanız metne elle ekleyin ya da önce Rezervasyon'da varış acentasını seçin.</span>}
      <span className="text-[13px] text-ink-2">Kime: <strong className="break-all text-ink">{p.to ?? '—'}</strong> · forwarder'ın mailine yanıt olarak</span>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="sc-subject" className="label">Konu</label>
        <input id="sc-subject" className="field" value={subject} maxLength={250} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="sc-body" className="label">Metin</label>
        <textarea id="sc-body" className="field min-h-[300px] font-sans leading-relaxed" value={body} maxLength={5000} onChange={(e) => setBody(e.target.value)} />
      </div>
      <div><Button onClick={send} disabled={busy || !p.can_send || body.trim().length < 10}><Send size={15} aria-hidden /> {busy ? 'Gönderiliyor…' : p.already_sent_at ? 'Yeniden gönder' : 'Programı onayla ve gönder'}</Button></div>
    </div>
  )
}

export default function BookingConfirmCard({ shipmentId, onChanged }: { shipmentId: string; onChanged: () => void }) {
  const d = useAsync(() => mailApi.bookingConfirm(shipmentId), [shipmentId])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [informing, setInforming] = useState(false)
  if (!d.data || (!d.data.reply && !d.data.requested_at)) return null
  const { reply, requested_at, customer_mail_id, schedule_confirmed_at, flight_info_sent_at, flight_info_to } = d.data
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
            {!c.confirmed && !c.declined && <ScheduleReply shipmentId={shipmentId} onSent={() => { d.reload(); onChanged() }} />}
            {/* Müşteriye uçuş bilgisi yalnız program kesinleşince: forwarder teyit ettiyse ya da programı biz onayladıysak. */}
            {customer_mail_id && (informing
              ? <ReplyComposer mailId={customer_mail_id} kind="flight_info" onSent={() => { d.reload(); onChanged() }} onClose={() => setInforming(false)} />
              : (<div className="flex flex-col gap-1.5">
                  {flight_info_sent_at && <span role="status" className="rounded-lg border border-ok bg-ok-bg px-3 py-2 text-sm text-ok">Uçuş bilgisi müşteriye gönderildi · {new Date(flight_info_sent_at).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}{flight_info_to ? ` · ${flight_info_to}` : ''}</span>}
                  <div className="flex flex-wrap gap-2"><Button variant={!flight_info_sent_at && (c.confirmed || schedule_confirmed_at) ? 'primary' : 'secondary'} onClick={() => setInforming(true)} disabled={(!c.flight_no && !c.flight_date) || !(c.confirmed || schedule_confirmed_at)}>{flight_info_sent_at ? 'Uçuş bilgisini yeniden gönder' : 'Müşteriye uçuş bilgisini gönder'}</Button><Button variant="secondary" onClick={read} disabled={busy}>{busy ? 'Okunuyor…' : 'Yeniden oku'}</Button></div>
                  {!(c.confirmed || schedule_confirmed_at) && <span className="hint">Uçuş henüz kesin değil. Önce forwarder'a programı onaylayın; ardından müşteriye uçuş bilgisi gönderilebilir.</span>}
                </div>))}
          </>)}
        </>)}
      </div>
    </Card>
  )
}
