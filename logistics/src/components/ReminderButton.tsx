import { useState } from 'react'
import { ApiError, mailApi } from '@/lib/api'

/** Hatırlatma: önce sunucudan alıcı ve metin alınır, kullanıcı görüp onaylayınca gönderilir. */
export default function ReminderButton({ quoteId, offerId, onSent, className }: { quoteId?: string; offerId?: string; onSent?: () => void; className?: string }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  async function run() {
    setBusy(true); setMsg(null)
    try {
      const p = quoteId ? { quote_id: quoteId } : { offer_id: offerId }
      const d = await mailApi.reminder({ ...p, dry: true })
      const again = d.last_sent_at ? `\n\nDİKKAT: Aynı hatırlatma ${new Date(d.last_sent_at).toLocaleString('tr-TR')} tarihinde gönderilmişti.` : ''
      if (!window.confirm(`Hatırlatma gönderilecek.\n\nAlıcı: ${d.to.join(', ')}\nKonu: ${d.subject}\n\n${d.body}${again}\n\nGönderilsin mi?`)) return
      const r = await mailApi.reminder(p)
      setMsg({ ok: true, text: `Hatırlatma gönderildi: ${r.to.join(', ')}` }); onSent?.()
    } catch (e) { setMsg({ ok: false, text: e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'Gönderilemedi' }) } finally { setBusy(false) }
  }
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button type="button" disabled={busy} onClick={run} className={className ?? 'cursor-pointer rounded-md border border-line bg-surface px-2 py-1 text-[12px] font-semibold text-brand disabled:opacity-40'}>{busy ? 'Hazırlanıyor…' : 'Hatırlat'}</button>
      {msg && <span role="status" className={`text-[12.5px] ${msg.ok ? 'text-ok' : 'text-bad'}`}>{msg.text}</span>}
    </span>
  )
}
