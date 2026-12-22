import { useEffect, useState } from 'react'
import { Send } from 'lucide-react'
import { ApiError, mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Button, Card, ErrorState, SectionTitle } from '@/design/ui'

/**
 * Müşteri onayından sonra seçilen forwarder'a rezervasyon talebi. Metin işten ve seçilen maliyetten hazır gelir;
 * "Gönder"e basılınca forwarder'ın fiyat mailine yanıt olarak gider.
 */
export default function BookingRequestCard({ shipmentId, onSent }: { shipmentId: string; onSent: () => void }) {
  const d = useAsync(() => mailApi.bookingPreview(shipmentId), [shipmentId])
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  useEffect(() => { if (d.data?.body) { setSubject(d.data.subject ?? ''); setBody(d.data.body) } }, [d.data])
  if (d.status === 'loading' && !d.data) return null
  if (!d.data) return <ErrorState message={d.error?.message ?? 'Rezervasyon talebi hazırlanamadı'} onRetry={d.reload} />
  const p = d.data
  // Koşullar oluşmadıysa (müşteri onayı yok, seçili maliyet yok) kart hiç görünmez; kutu bağlı değilse nedeni yazar.
  if (!p.can_send && !p.body) return null
  const when = p.already_sent_at ? new Date(p.already_sent_at).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null

  async function send() {
    const to = p.contacts.map((c) => c.email).join(', ')
    if (!window.confirm(`Rezervasyon talebi ${p.party?.name ?? 'forwarder'} (${to}) adresine gönderilecek. Bu mail forwarder'a "rezervasyonu yapın" der; geri alınamaz. Devam edilsin mi?`)) return
    setBusy(true); setError(null)
    try { const r = await mailApi.sendBooking({ shipment_id: shipmentId, subject, body, again: !!p.already_sent_at }); setSentTo(r.to); d.reload(); onSent() }
    catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Gönderilemedi')) } finally { setBusy(false) }
  }

  return (
    <Card className={!p.already_sent_at ? 'border-warn-line' : ''}>
      <div className="flex flex-col gap-3">
        <SectionTitle>Forwarder'a rezervasyon talebi{p.party ? ` · ${p.party.name}` : ''}</SectionTitle>
        {sentTo && <p role="status" className="m-0 rounded-lg border border-ok bg-ok-bg px-3 py-2 text-sm text-ok">Rezervasyon talebi gönderildi: {sentTo}</p>}
        {when && !sentTo && <span role="status" className="text-sm text-ink-2">Bu iş için rezervasyon talebi {when} tarihinde gönderildi. Yeniden gönderirseniz ikinci bir mail gider.</span>}
        {error && <ErrorState message={error.message} details={error.details} />}
        {p.reason && <span className="text-sm text-warn">{p.reason}</span>}
        <span className="text-[13px] text-ink-2">Kime: <strong className="break-all text-ink">{p.contacts.map((c) => (c.name ? `${c.name} · ${c.email}` : c.email)).join(', ') || '—'}</strong>{p.in_thread ? ' · forwarder\'ın fiyat mailine yanıt olarak' : ''}</span>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="bk-subject" className="label">Konu</label>
          <input id="bk-subject" className="field" value={subject} maxLength={250} onChange={(e) => setSubject(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="bk-body" className="label">Metin</label>
          <textarea id="bk-body" className="field min-h-[340px] font-sans leading-relaxed" value={body} maxLength={5000} onChange={(e) => setBody(e.target.value)} />
          <span className="hint">Seçilen maliyetteki havayolu, rota ve fiyat aynen yazıldı; gemi adı yazılmaz. Fiyat mailinde açık kalan noktalar (ağırlık kademesi, rota) teyit satırı olarak eklendi.</span>
        </div>
        <div><Button onClick={send} disabled={busy || !p.can_send || body.trim().length < 10}><Send size={15} aria-hidden /> {busy ? 'Gönderiliyor…' : p.already_sent_at ? 'Yeniden gönder' : 'Rezervasyon talebini gönder'}</Button></div>
      </div>
    </Card>
  )
}
