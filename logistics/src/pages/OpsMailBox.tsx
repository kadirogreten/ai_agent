import { useEffect, useState } from 'react'
import { Check, Copy, Send } from 'lucide-react'
import { ApiError, mailApi, type OpsMailKind, type OpsMailTarget } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Button, ErrorState } from '@/design/ui'

const TARGET_LABEL: Record<OpsMailTarget, string> = { customer: 'Müşteri', dest_agent: 'Varış acentası', forwarder: 'Forwarder' }
const when = (iso: string) => new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/**
 * Operasyon maili: hazır metni gösterir, düzeltmeye izin verir ve bağlı posta kutusundan gönderir.
 * Alıcıyı sunucu belirler (müşteri: talep zinciri; acenta/forwarder: son mailleri ya da kayıtlı adresleri). Gönderim yalnız düğmeye basılınca olur.
 */
export default function OpsMailBox({ shipmentId, target, kind, title, msg: msgTr, msgEn, attach = false, hint, onSent }: {
  shipmentId: string; target: OpsMailTarget; kind: OpsMailKind; title: string; msg: { subject: string; body: string }
  /** Verilirse dil seçici çıkar; varsayılan dil müşterinin mailinden tahmin edilir. */
  msgEn?: { subject: string; body: string } | null
  /** Bu işin maillerinden gelen dosyalar eklenebilsin mi. */
  attach?: boolean; hint?: string; onSent?: () => void
}) {
  const info = useAsync(() => mailApi.opsMail(shipmentId, target), [shipmentId, target])
  const files = useAsync(() => (attach ? mailApi.attachments(shipmentId) : Promise.resolve(null)), [shipmentId, attach])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [lang, setLang] = useState<'tr' | 'en' | null>(null)
  const useEn = !!msgEn && (lang ?? info.data?.lang ?? 'tr') === 'en'
  const msg = useEn ? msgEn! : msgTr
  const [subject, setSubject] = useState(msg.subject)
  const [body, setBody] = useState(msg.body)
  const [editing, setEditing] = useState(false)
  const [replyAll, setReplyAll] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const d = info.data
  // Yanıt olarak gidecekse konu zincirin konusu olur (posta kutularında aynı yazışmada görünsün diye).
  useEffect(() => { setSubject(d?.mode === 'reply' && d.reply_subject ? d.reply_subject : msg.subject); setBody(msg.body); setDone(null) }, [msg.subject, msg.body, d?.mode, d?.reply_subject])

  const usable = (files.data?.attachments ?? []).filter((f) => f.available)
  const pickedBytes = usable.filter((f) => picked.has(f.id)).reduce((s, f) => s + f.size_bytes, 0)
  const saysAttached = /\b(attached|ektedir|ekte)\b/i.test(body)
  const prior = (d?.sent ?? []).find((x) => x.kind === kind && x.subject === subject)
  async function send(again = false) {
    if (!d) return
    const to = [...d.to, ...(replyAll ? d.cc : [])].join(', ')
    const names = usable.filter((f) => picked.has(f.id)).map((f) => f.name)
    if (!again && !window.confirm(`${title}\n\nAlıcı: ${to}\nKonu: ${subject}${names.length ? `\nEkler: ${names.join(', ')}` : ''}\n\nGönderilsin mi?`)) return
    setBusy(true); setError(null)
    try {
      const r = await mailApi.sendOpsMail({ shipment_id: shipmentId, target, kind, subject, body, reply_all: replyAll, again, attachment_ids: [...picked] })
      setDone(r.to); info.reload(); onSent?.()
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.details?.includes('again')) {
        if (window.confirm('Bu bildirim daha önce gönderildi. Yeniden gönderilsin mi?')) { setBusy(false); return send(true) }
      } else setError(e instanceof ApiError ? e : new ApiError(0, 'Gönderilemedi'))
    } finally { setBusy(false) }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(`${subject}\n\n${body}`); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* pano izni yok */ }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-[10px] border border-line bg-subtle p-3">
      <span className="text-[13px] font-semibold">{title}</span>
      <span className="break-all text-[13px] text-ink-2">
        {info.status === 'loading' && !d ? 'Alıcı belirleniyor…' : !d ? 'Alıcı bilgisi alınamadı.' : d.to.length === 0 ? `${TARGET_LABEL[target]}: alıcı yok` : (
          <>Alıcı ({TARGET_LABEL[target]}{d.name ? ` · ${d.name}` : ''}): <strong className="font-medium text-ink">{d.to.join(', ')}</strong> · {d.mode === 'reply' ? 'son mailine yanıt olarak' : 'yeni mail olarak'}</>
        )}
      </span>
      {d?.reason && <span role="status" className="text-[13px] text-warn">{d.reason}</span>}
      {d && target === 'customer' && d.cc.length > 0 && (
        <label className="flex cursor-pointer items-start gap-2 text-[13px]"><input type="checkbox" className="mt-0.5" checked={replyAll} disabled={busy} onChange={(e) => setReplyAll(e.target.checked)} /><span>Bilgideki kişilere de gönder ({d.cc.join(', ')})</span></label>
      )}
      {msgEn && (
        <div role="group" aria-label="Mail dili" className="inline-flex self-start rounded-[9px] bg-neutral-bg p-[3px]">
          {(['tr', 'en'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={useEn === (k === 'en')} disabled={busy} onClick={() => setLang(k)} className={`min-h-[30px] rounded-[7px] px-3 text-[12.5px] font-semibold ${useEn === (k === 'en') ? 'bg-surface text-ink shadow-card' : 'text-ink-2'}`}>{k === 'tr' ? 'Türkçe' : 'English'}</button>
          ))}
        </div>
      )}
      {editing ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={`om-s-${kind}-${target}`} className="label">Konu</label>
          <input id={`om-s-${kind}-${target}`} className="field" value={subject} maxLength={250} onChange={(e) => setSubject(e.target.value)} />
          <label htmlFor={`om-b-${kind}-${target}`} className="label">Metin</label>
          <textarea id={`om-b-${kind}-${target}`} className="field min-h-[220px] font-sans leading-relaxed" value={body} maxLength={5000} onChange={(e) => setBody(e.target.value)} />
        </div>
      ) : <pre className="m-0 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface p-2.5 font-sans text-[13px] text-ink-2">{`Konu: ${subject}\n\n${body}`}</pre>}
      {attach && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-surface p-2.5">
          <span className="text-[12.5px] font-semibold">Ekler · bu işin maillerinden gelen dosyalar</span>
          {files.status === 'loading' && !files.data ? <span className="text-[13px] text-ink-2">Dosyalar yükleniyor…</span>
            : usable.length === 0 ? <span className="text-[13px] text-ink-2">Bu işe bağlı maillerde indirilmiş dosya yok{files.data?.pending_mails ? ` (${files.data.pending_mails} mailin ekleri sıradaki eşitlemede inecek)` : ''}.</span>
            : usable.map((f) => (
              <label key={f.id} className="flex cursor-pointer items-start gap-2 text-[13px]">
                <input type="checkbox" className="mt-0.5" disabled={busy} checked={picked.has(f.id)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(f.id)) n.delete(f.id); else n.add(f.id); return n })} />
                <span className="min-w-0 break-all">{f.name} <span className="text-ink-3">· {(f.size_bytes / 1024).toFixed(0)} KB · {f.from_name ?? f.from_email ?? ''}</span></span>
              </label>
            ))}
          {pickedBytes > 3 * 1024 * 1024 && <span className="text-[13px] text-bad">Seçilen dosyalar 3 MB sınırını aşıyor; daha az dosya seçin.</span>}
          {saysAttached && picked.size === 0 && <span className="text-[13px] text-warn">Metin "ekte" diyor ama dosya seçilmedi.</span>}
        </div>
      )}
      {error && <ErrorState message={error.message} details={error.details} />}
      {done && <span role="status" className="flex items-center gap-1.5 text-[13px] font-medium text-ok"><Check size={15} aria-hidden /> Gönderildi: {done}</span>}
      {!done && prior && <span role="status" className="text-[13px] text-ok">Bu bildirim {when(prior.sent_at)} tarihinde gönderildi ({prior.to_email ?? '—'}).</span>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => send()} disabled={busy || !d?.can_send || !subject.trim() || !body.trim() || pickedBytes > 3 * 1024 * 1024}><Send size={15} aria-hidden /> {busy ? 'Gönderiliyor…' : prior || done ? 'Yeniden gönder' : 'Gönder'}</Button>
        <Button variant="secondary" onClick={() => setEditing((v) => !v)} disabled={busy}>{editing ? 'Metni kapat' : 'Metni düzenle'}</Button>
        <Button variant="secondary" onClick={copy}>{copied ? <><Check size={15} aria-hidden /> Kopyalandı</> : <><Copy size={15} aria-hidden /> Kopyala</>}</Button>
      </div>
      <span className="hint">{hint ?? 'Mail bağlı posta kutusundan, siz "Gönder"e bastığınızda gider ve Yazışmalar sekmesine kaydedilir.'}</span>
    </div>
  )
}
