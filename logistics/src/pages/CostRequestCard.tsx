import { useEffect, useState } from 'react'
import { Send } from 'lucide-react'
import { ApiError, mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Button, Card, ErrorState, SectionTitle } from '@/design/ui'

/**
 * Kalkış ülkesindeki forwarder'lara tek seferde maliyet sorgusu. Liste ve metin kullanıcıya gösterilir;
 * "Gönder"e basılınca her forwarder'a ayrı mail gider ve her biri için "yanıt bekleniyor" kaydı açılır.
 */
export default function CostRequestCard({ shipmentId, onSent, kind = 'airfreight' }: { shipmentId: string; onSent: () => void; kind?: 'airfreight' | 'dob' }) {
  const dob = kind === 'dob'
  const who = dob ? 'varış acentası' : 'forwarder'
  const c = useAsync(() => mailApi.costCandidates(shipmentId, kind), [shipmentId, kind])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [showAll, setShowAll] = useState(false)
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [results, setResults] = useState<{ name: string; ok: boolean; to: string[]; error?: string }[] | null>(null)
  // Varsayılan seçim: kalkış ülkesinde olan, adresi bulunan ve bu iş için henüz sorulmamış forwarder'lar.
  useEffect(() => {
    if (!c.data) return
    setPicked(new Set(c.data.candidates.filter((x) => x.in_origin && x.emails.length > 0 && !x.already_asked).map((x) => x.id)))
    setSubject(c.data.subject); setBody(c.data.body)
  }, [c.data])
  if (c.status === 'loading' && !c.data) return null
  if (!c.data) return <ErrorState message={c.error?.message ?? 'Forwarder listesi alınamadı'} onRetry={c.reload} />
  const d = c.data
  const local = d.candidates.filter((x) => x.in_origin)
  const list = showAll || local.length === 0 ? d.candidates : local
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  async function send() {
    const names = d.candidates.filter((x) => picked.has(x.id)).map((x) => x.name)
    if (!window.confirm(`${dob ? 'DOB sorgusu' : 'Maliyet sorgusu'} şu ${names.length} tarafa ayrı ayrı gönderilecek:\n\n${names.join('\n')}\n\nDevam edilsin mi?`)) return
    setBusy(true); setError(null); setResults(null)
    try { const r = await mailApi.sendCostRequest({ shipment_id: shipmentId, party_ids: [...picked], subject, body, kind }); setResults(r.results); c.reload(); onSent() }
    catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Gönderilemedi')) } finally { setBusy(false) }
  }

  return (
    <Card>
      <div className="flex flex-col gap-3.5">
        <SectionTitle>{dob ? 'Varış acentalarına DOB fiyatı sor' : "Forwarder'lara maliyet sor"}{d.origin_country ? ` · ${d.origin_country}` : ''}</SectionTitle>
        {!d.mailbox_connected && <span role="status" className="text-sm text-warn">Posta kutusu bağlı değil; gönderim için E-posta sayfasından bağlayın.</span>}
        {error && <ErrorState message={error.message} details={error.details} />}
        {results && (
          <ul role="status" className="m-0 flex list-none flex-col gap-1 rounded-lg border border-line bg-subtle p-3 text-sm">
            {results.map((r) => <li key={r.name} className={r.ok ? 'text-ok' : 'text-bad'}>{r.ok ? `Gönderildi: ${r.name} (${r.to.join(', ')})` : `Gönderilemedi: ${r.name} — ${r.error ?? ''}`}</li>)}
          </ul>
        )}
        {d.candidates.length === 0 ? <span className="text-sm text-ink-2">Kayıtlı {who} yok. Taraflar sayfasından "{dob ? 'Varış acentası' : 'forwarder'}" rolüyle, ülkesi ve e-posta adresiyle ekleyin.</span> : (
          <>
            {local.length === 0 && <span className="text-sm text-warn">{dob ? 'Varış' : 'Kalkış'} ülkesinde kayıtlı {who} bulunamadı; hepsi listeleniyor.</span>}
            <ul className="m-0 flex list-none flex-col p-0">
              {list.map((x) => (
                <li key={x.id} className="border-t border-line py-2 first:border-t-0">
                  <label className={`flex items-start gap-2.5 text-sm ${x.emails.length ? 'cursor-pointer' : 'opacity-60'}`}>
                    <input type="checkbox" className="mt-0.5" disabled={x.emails.length === 0 || busy} checked={picked.has(x.id)} onChange={() => toggle(x.id)} />
                    <span className="min-w-0">
                      <span className="font-medium">{x.name}</span> <span className="text-ink-3">· {[x.city, x.country].filter(Boolean).join(', ') || 'ülke girilmemiş'}</span>
                      {x.already_asked && <span className="ml-2 rounded-full bg-neutral-bg px-2 py-0.5 text-[11.5px] font-medium text-ink-2">Bu iş için soruldu</span>}
                      {x.contacts.length === 0 ? <span className="block text-[13px] text-ink-2">E-posta adresi yok — Taraflar sayfasından ekleyin</span>
                        : x.contacts.map((k) => (
                          <span key={k.email} className="block break-all text-[13px] text-ink-2">{k.name ? <><strong className="font-medium text-ink">{k.name}</strong> · </> : <span className="text-ink-3">(ad girilmemiş) · </span>}{k.email}</span>
                        ))}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {local.length > 0 && local.length < d.candidates.length && (
              <button type="button" className="cursor-pointer self-start border-0 bg-transparent p-0 text-[13px] font-semibold text-brand underline" onClick={() => setShowAll((v) => !v)}>
                {showAll ? `Yalnız ${dob ? 'varış' : 'kalkış'} ülkesindekileri göster` : `Diğer ülkelerdeki ${d.candidates.length - local.length} kaydı da göster`}
              </button>
            )}
            {editing ? (
              <div className="flex flex-col gap-2">
                <label htmlFor="cr-subject" className="label">Konu</label>
                <input id="cr-subject" className="field" value={subject} maxLength={250} onChange={(e) => setSubject(e.target.value)} />
                <label htmlFor="cr-body" className="label">Metin</label>
                <textarea id="cr-body" className="field min-h-[300px] font-sans leading-relaxed" value={body} maxLength={5000} onChange={(e) => setBody(e.target.value)} />
              </div>
            ) : (
              <details className="rounded-lg border border-line px-3.5 py-2.5">
                <summary className="cursor-pointer text-sm"><strong>{subject}</strong></summary>
                <pre className="m-0 mt-2 whitespace-pre-wrap font-sans text-[13px] text-ink-2">{body}</pre>
              </details>
            )}
            <div className="flex flex-wrap gap-2">
              <Button onClick={send} disabled={busy || picked.size === 0 || !d.mailbox_connected}><Send size={15} aria-hidden /> {busy ? 'Gönderiliyor…' : `Seçilenlere gönder (${picked.size})`}</Button>
              <Button variant="secondary" onClick={() => setEditing((v) => !v)} disabled={busy}>{editing ? 'Metni kapat' : 'Metni düzenle'}</Button>
            </div>
            <span className="hint">{dob ? 'SOP'deki DOB soru kalıbı gider: DOB maliyeti, varış havalimanı, gümrük için gereken süre, parçanın havalimanında en geç olması gereken tarih ve AWB için consignee. ' : ''}Her tarafa ayrı mail gider; birbirlerini görmezler. Tek irtibat kişisi varsa mail adıyla ("Dear …,") başlar. Gemi adı sorguya yazılmaz. Konudaki PML numarası sayesinde yanıtlar bu işe bağlanır.</span>
          </>
        )}
      </div>
    </Card>
  )
}
