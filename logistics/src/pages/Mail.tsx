import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { CheckCircle2, Paperclip, PlugZap, RefreshCw, Reply, Send, Sparkles, Unplug } from 'lucide-react'
import { ApiError, api, mailApi, type LlmSettings, type MailMessage, type MailSettings } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Button, Card, EmptyState, ErrorState, Loading, PageHeader, SectionTitle, StatusPill } from '@/design/ui'

const fmtWhen = (iso: string | null) => (iso ? new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '—')

export const RETURN: Record<string, { ok: boolean; text: string }> = {
  tamam: { ok: true, text: 'Posta kutusu bağlandı. Klasördeki mailler birkaç dakika içinde kendiliğinden okunur; beklemek istemezseniz "Şimdi eşitle"ye basın.' },
  'klasor-yok': { ok: false, text: 'Kutu bağlandı ama klasör bulunamadı. Klasör adını Outlook\'taki adıyla birebir aynı yazın ve kaydedin.' },
  reddedildi: { ok: false, text: 'Microsoft ekranında izin verilmedi; bağlantı kurulmadı.' },
  gecersiz: { ok: false, text: 'Bağlantı isteğinin süresi doldu veya geçersiz. Yeniden "Microsoft\'a bağlan"a basın.' },
  hata: { ok: false, text: 'Bağlantı kurulamadı. Uygulama kimliğini, gizli anahtarı ve Azure\'daki yönlendirme adresini kontrol edin; ayrıntı sunucu günlüğünde.' },
}

export function SettingsCard({ s, onChanged }: { s: MailSettings; onChanged: () => void }) {
  const [clientId, setClientId] = useState(s.client_id ?? '')
  const [secret, setSecret] = useState('')
  const [folder, setFolder] = useState(s.folder_name ?? 'Lojistik deneme')
  const [editing, setEditing] = useState(!s.configured)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [mins, setMins] = useState(String(s.auto_sync_minutes))
  const [days, setDays] = useState(s.removed_retention_days == null ? '' : String(s.removed_retention_days))
  const prefsDirty = mins !== String(s.auto_sync_minutes) || days !== (s.removed_retention_days == null ? '' : String(s.removed_retention_days))

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key); setError(null); setSyncMsg(null)
    try { await fn() } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'İşlem başarısız')) } finally { setBusy(null) }
  }
  const save = () => run('save', async () => { await mailApi.saveSettings({ client_id: clientId, client_secret: secret, folder_name: folder }); setSecret(''); setEditing(false); onChanged() })
  const savePrefs = () => run('prefs', async () => { await mailApi.savePrefs({ sync_interval_minutes: Number(mins), removed_retention_days: days.trim() === '' ? null : Number(days) }); onChanged() })
  const connect = () => run('connect', async () => { const r = await mailApi.connectUrl(); window.location.assign(r.url) })
  const sync = () => run('sync', async () => {
    const r = await mailApi.sync()
    setSyncMsg(`${r.read} mail okundu; ${r.added} yeni, ${r.matched} tanesi işe bağlandı, ${r.unmatched} tanesi eşleşmedi.`)
    onChanged()
  })
  const disconnect = () => { if (window.confirm('Posta kutusu bağlantısı kesilsin mi? Okunmuş mailler durur; yeni mail okunmaz.')) void run('disc', async () => { await mailApi.disconnect(); onChanged() }) }

  return (
    <Card>
      <div className="flex flex-col gap-4">
        <SectionTitle right={s.connected ? <StatusPill kind="done">Bağlı</StatusPill> : s.configured ? <StatusPill kind="you">Bağlanmadı</StatusPill> : <StatusPill kind="agent">Ayarlanmadı</StatusPill>}>Posta kutusu bağlantısı</SectionTitle>
        {s.connected && (
          <dl className="m-0 grid grid-cols-[130px_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-ink-2">Kutu</dt><dd className="m-0 break-all">{s.email ?? '—'}</dd>
            <dt className="text-ink-2">Okunan klasör</dt><dd className="m-0">{s.folder_name}{!s.folder_found && <span className="ml-2 text-bad">(bulunamadı)</span>}</dd>
            <dt className="text-ink-2">Son eşitleme</dt><dd className="m-0">{fmtWhen(s.last_sync_at)} <span className="text-ink-3">· {s.auto_sync_minutes} dakikada bir kendiliğinden</span></dd>
          </dl>
        )}
        {s.last_error && <p role="alert" className="m-0 rounded-lg bg-bad-bg px-3 py-2.5 text-sm text-bad">Son hata: {s.last_error}</p>}
        {syncMsg && <p role="status" className="m-0 rounded-lg bg-ok-bg px-3 py-2.5 text-sm text-ok">{syncMsg}</p>}
        {error && <ErrorState message={error.message} details={error.details} />}

        {!s.can_manage ? <span className="text-sm text-ink-2">Bağlantıyı yalnız yönetici ayarlayabilir.</span> : editing ? (
          <form className="flex flex-col gap-3.5 rounded-[10px] border border-line bg-subtle p-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="ms-cid" className="label">Uygulama (client) ID</label>
              <input id="ms-cid" className="field font-mono text-[13px]" required autoComplete="off" spellCheck={false} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" />
              <span className="hint">Azure → App registrations → AgentArmy Lojistik → Overview → Application (client) ID</span>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="ms-sec" className="label">Gizli anahtar (client secret)</label>
              <input id="ms-sec" type="password" className="field font-mono text-[13px]" autoComplete="off" spellCheck={false} required={!s.has_secret} value={secret} onChange={(e) => setSecret(e.target.value)}
                placeholder={s.has_secret ? 'Kayıtlı. Değiştirmek için yeni değeri yazın' : 'Certificates & secrets → Value sütunu'} />
              <span className="hint">"Secret ID" değil, <strong>Value</strong> sütunundaki değer. Şifreli saklanır ve bir daha gösterilmez.</span>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="ms-fol" className="label">Okunacak klasör</label>
              <input id="ms-fol" className="field" required value={folder} onChange={(e) => setFolder(e.target.value)} />
              <span className="hint">Sistem yalnız bu klasördeki mailleri okur; kutunun geri kalanına bakmaz.</span>
            </div>
            <span className="hint">Azure'daki yönlendirme adresi (Redirect URI) şu olmalı: <code className="rounded bg-neutral-bg px-1.5 py-0.5 font-mono text-[12.5px]">{s.redirect_uri}</code></span>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy !== null}>{busy === 'save' ? 'Kaydediliyor…' : 'Kaydet'}</Button>
              {s.configured && <Button variant="secondary" onClick={() => { setEditing(false); setSecret(''); setError(null) }} disabled={busy !== null}>Vazgeç</Button>}
            </div>
            {s.connected && <span className="hint">Uygulama kimliği veya anahtarı değişirse bağlantı düşer; yeniden bağlanmanız gerekir.</span>}
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            {s.connected
              ? <Button onClick={sync} disabled={busy !== null}><RefreshCw size={15} aria-hidden className={busy === 'sync' ? 'animate-spin' : ''} /> {busy === 'sync' ? 'Okunuyor…' : 'Şimdi eşitle'}</Button>
              : <Button onClick={connect} disabled={busy !== null}><PlugZap size={15} aria-hidden /> {busy === 'connect' ? 'Yönlendiriliyor…' : 'Microsoft\'a bağlan'}</Button>}
            <Button variant="secondary" onClick={() => setEditing(true)} disabled={busy !== null}>Ayarları düzenle</Button>
            {s.connected && <Button variant="danger" onClick={disconnect} disabled={busy !== null}><Unplug size={15} aria-hidden /> Bağlantıyı kes</Button>}
          </div>
        )}
        {s.configured && s.can_manage && !editing && (
          <form className="flex flex-wrap items-end gap-x-4 gap-y-3 rounded-[10px] border border-line bg-subtle p-4" onSubmit={(e) => { e.preventDefault(); void savePrefs() }}>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="mail-mins" className="label">Eşitleme aralığı (dakika)</label>
              <input id="mail-mins" type="number" min={1} max={120} step={1} required className="field w-28 tabular-nums" value={mins} onChange={(e) => setMins(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="mail-days" className="label">Silinenleri sakla (gün)</label>
              <input id="mail-days" type="number" min={0} max={3650} step={1} className="field w-28 tabular-nums" placeholder="süresiz" value={days} onChange={(e) => setDays(e.target.value)} />
            </div>
            <Button type="submit" variant="secondary" disabled={busy !== null || !prefsDirty}>{busy === 'prefs' ? 'Kaydediliyor…' : 'Kaydet'}</Button>
            <span className="hint basis-full">En kısa aralık 1 dakika. Kutudan silinen mail bu kadar gün "Silinenler"de kalır, sonra listelerden kalkar; kayıt silinmez ve işe bağlı mailler işin yazışmalarında kalmaya devam eder. Boş bırakırsanız süresiz kalır.</span>
          </form>
        )}
        {!s.connected && s.configured && !editing && s.can_manage && (
          <span className="hint">"Microsoft'a bağlan"a basınca Microsoft'un sayfası açılır; orada hesabınızla girip mail okuma ve gönderme iznini siz verirsiniz. Sistem şifrenizi görmez. Bu sürümde sistem mail göndermez, yalnız okur.</span>
        )}
      </div>
    </Card>
  )
}

const usd = (n: number) => `${n.toLocaleString('tr-TR', { minimumFractionDigits: n < 1 ? 4 : 2, maximumFractionDigits: n < 1 ? 4 : 2 })} $`

function LlmUsageList() {
  const u = useAsync(() => mailApi.llmUsage(), [])
  if (u.status === 'loading' && !u.data) return <span className="text-sm text-ink-3">Yükleniyor…</span>
  if (u.error) return <ErrorState message={u.error.message} />
  const rows = u.data?.rows ?? []
  if (!rows.length) return <span className="text-sm text-ink-3">Henüz okuma yapılmadı.</span>
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-collapse text-left text-[13px]">
        <thead><tr className="text-ink-3">{['Tarih', 'Mail', 'Model', 'Giriş', 'Çıkış', 'Tutar'].map((h) => <th key={h} scope="col" className="border-b border-line px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={r.id}>
            <td className="whitespace-nowrap border-b border-line px-2 py-1.5">{new Date(r.created_at).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
            <td className="border-b border-line px-2 py-1.5">{r.mail_subject ?? '—'}{r.user_name ? <span className="text-ink-3"> · {r.user_name}</span> : null}</td>
            <td className="border-b border-line px-2 py-1.5 font-mono text-[12px]">{r.model}</td>
            <td className="border-b border-line px-2 py-1.5 tabular-nums">{r.input_tokens}</td>
            <td className="border-b border-line px-2 py-1.5 tabular-nums">{r.output_tokens}{r.reasoning_tokens ? <span className="text-ink-3"> ({r.reasoning_tokens} akıl y.)</span> : null}</td>
            <td className="border-b border-line px-2 py-1.5 font-medium tabular-nums">{r.cost_usd == null ? 'fiyat yok' : usd(r.cost_usd)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

export function LlmCard({ s, onChanged }: { s: LlmSettings; onChanged: () => void }) {
  const [key, setKey] = useState('')
  const [model, setModel] = useState(s.model)
  const ps = (n: number | null) => (n == null ? '' : String(n))
  const [pIn, setPIn] = useState(ps(s.prices.in))
  const [pCached, setPCached] = useState(ps(s.prices.cached))
  const [pOut, setPOut] = useState(ps(s.prices.out))
  const [showUsage, setShowUsage] = useState(false)
  const [budget, setBudget] = useState(String(s.monthly_budget_usd))
  const [autoCosts, setAutoCosts] = useState(s.auto_read_costs)
  const pct = s.monthly_budget_usd > 0 ? Math.min(100, Math.round((s.spend.month_cost / s.monthly_budget_usd) * 100)) : 100
  // Model adı değişince, o modelin bilinen liste fiyatı varsa alanlara yazılır; yoksa alanlar boşalır ki eski modelin fiyatı kalmasın.
  function changeModel(v: string) {
    setModel(v)
    const k = s.known_prices[v.trim()]
    setPIn(k ? String(k.in) : ''); setPCached(k ? String(k.cached) : ''); setPOut(k ? String(k.out) : '')
  }
  const [editing, setEditing] = useState(!s.configured)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError(null)
    try { await fn(); setKey(''); setEditing(false); onChanged() } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'İşlem başarısız')) } finally { setBusy(false) }
  }
  return (
    <Card>
      <div className="flex flex-col gap-4">
        <SectionTitle right={s.configured ? <StatusPill kind="done">Ayarlı</StatusPill> : <StatusPill kind="agent">Ayarlanmadı</StatusPill>}>Yapay zekâ (OpenAI)</SectionTitle>
        <span className="text-sm text-ink-2">Bir mailde "Bu mailden iş oluştur"a bastığınızda o mailin içeriği OpenAI'ye gönderilir ve Yeni iş formu dolu açılır. Kendiliğinden hiçbir mail gönderilmez; işi her zaman siz kaydedersiniz.</span>
        {error && <ErrorState message={error.message} details={error.details} />}
        {s.configured && (
          <div className="flex flex-col gap-2 rounded-[10px] border border-line bg-subtle p-3.5">
            <div className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between gap-3 text-sm"><span>Aylık bütçe</span><span className="tabular-nums"><strong>{usd(s.spend.month_cost)}</strong> / {usd(s.monthly_budget_usd)}</span></div>
              <div role="progressbar" aria-label="Aylık bütçe kullanımı" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-2 overflow-hidden rounded-full bg-neutral-bg">
                <div className={`h-full rounded-full ${pct >= 80 ? 'bg-warn' : 'bg-brand'}`} style={{ width: `${pct}%` }} />
              </div>
              <span className="text-[12.5px] text-ink-3">Sınır dolunca okuma yapılmaz; işler elle oluşturulmaya devam eder. Ay başında sıfırlanır.</span>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm">
              <span>Bu ay: <strong className="tabular-nums">{usd(s.spend.month_cost)}</strong> <span className="text-ink-3">· {s.spend.month_calls} okuma · {s.spend.month_tokens.toLocaleString('tr-TR')} token</span></span>
              <span>Toplam: <strong className="tabular-nums">{usd(s.spend.cost)}</strong> <span className="text-ink-3">· {s.spend.calls} okuma</span></span>
              <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-brand underline" aria-expanded={showUsage} onClick={() => setShowUsage((v) => !v)}>{showUsage ? 'Dökümü gizle' : 'Dökümü göster'}</button>
            </div>
            {s.spend.unpriced > 0 && <span className="text-[12.5px] text-warn">{s.spend.unpriced} okumada fiyat girilmemişti; tutarları toplama dahil değil.</span>}
            {showUsage && <LlmUsageList />}
          </div>
        )}
        {!s.can_manage ? <span className="text-sm text-ink-2">{s.configured ? `Model: ${s.model}` : 'Bağlantıyı yalnız yönetici ayarlayabilir.'}</span> : editing ? (
          <form className="flex flex-col gap-3.5 rounded-[10px] border border-line bg-subtle p-4" onSubmit={(e) => { e.preventDefault(); void run(() => mailApi.saveLlm({ api_key: key, model, price_in: pIn, price_cached: pCached, price_out: pOut, monthly_budget_usd: budget, auto_read_costs: autoCosts })) }}>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="llm-key" className="label">OpenAI API anahtarı</label>
              <input id="llm-key" type="password" className="field font-mono text-[13px]" autoComplete="off" spellCheck={false} required={!s.has_key} value={key} onChange={(e) => setKey(e.target.value)}
                placeholder={s.has_key ? 'Kayıtlı. Değiştirmek için yeni anahtarı yazın' : 'sk-…'} />
              <span className="hint">platform.openai.com → API keys. Şifreli saklanır ve bir daha gösterilmez.</span>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="llm-model" className="label">Model</label>
              <input id="llm-model" className="field font-mono text-[13px]" spellCheck={false} value={model} onChange={(e) => changeModel(e.target.value)} />
              <span className="hint">Varsayılan: {s.default_model}. Her okumada harcanan token sayısı formun üstünde gösterilir. Hesabınızda bu model yoksa OpenAI'nin model listesinden bir ad yazın.</span>
            </div>
            <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
              <legend className="label mb-1.5 p-0">Birim fiyat (USD / 1 milyon token)</legend>
              <div className="grid grid-cols-3 gap-2">
                {([['Giriş', pIn, setPIn], ['Önbellekli giriş', pCached, setPCached], ['Çıkış', pOut, setPOut]] as const).map(([lab, v, set]) => (
                  <label key={lab} className="flex flex-col gap-1 text-[12.5px] text-ink-2">{lab}
                    <input className="field tabular-nums" inputMode="decimal" value={v} onChange={(e) => set(e.target.value)} placeholder="—" />
                  </label>
                ))}
              </div>
              <span className="hint">Maliyet bu fiyatlarla hesaplanır. Boş bırakırsanız yalnız token sayısı tutulur. Fiyatlar değişebilir; OpenAI'nin fiyat sayfasından doğrulayın.</span>
            </fieldset>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="llm-budget" className="label">Aylık bütçe (USD)</label>
              <input id="llm-budget" className="field w-32 tabular-nums" inputMode="decimal" required value={budget} onChange={(e) => setBudget(e.target.value)} />
              <span className="hint">Bu ayki harcama bu tutarı aşacaksa mail OpenAI'ye gönderilmez.</span>
            </div>
            <label className="flex cursor-pointer items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5" checked={autoCosts} onChange={(e) => setAutoCosts(e.target.checked)} />
              <span>Forwarder ve müşteri yanıtlarını kendiliğinden oku<span className="hint block">Açıkken, maliyet sorduğunuz ya da rezervasyon istediğiniz forwarder'dan, ya da teklif gönderdiğiniz müşteriden yanıt gelince mail OpenAI'ye gönderilir; fiyat Maliyet sekmesine, müşterinin kararı Teklif sekmesine öneri olarak düşer, rezervasyon teyidi Operasyon'daki kayda işlenir. Kapalıyken düğmeyle siz okutursunuz. Her iki durumda da son kararı siz işaretlersiniz.</span></span></label>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy}>{busy ? 'Kaydediliyor…' : 'Kaydet'}</Button>
              {s.configured && <Button variant="secondary" onClick={() => { setEditing(false); setKey(''); setModel(s.model); setPIn(ps(s.prices.in)); setPCached(ps(s.prices.cached)); setPOut(ps(s.prices.out)); setBudget(String(s.monthly_budget_usd)); setError(null) }} disabled={busy}>Vazgeç</Button>}
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm">Model: <code className="rounded bg-neutral-bg px-1.5 py-0.5 font-mono text-[12.5px]">{s.model}</code></span>
            <Button variant="secondary" onClick={() => setEditing(true)} disabled={busy}>Ayarları düzenle</Button>
            <Button variant="danger" disabled={busy} onClick={() => { if (window.confirm('OpenAI anahtarı silinsin mi? "Bu mailden iş oluştur" çalışmaz.')) void run(() => mailApi.removeLlm()) }}>Anahtarı sil</Button>
          </div>
        )}
      </div>
    </Card>
  )
}

/** Yanıt hazırlama: kalıptan gelen metin düzenlenebilir; "Gönder"e basılmadan hiçbir şey gitmez. */
export function ReplyComposer({ mailId, onSent, onClose, kind }: { mailId: string; onSent: () => void; onClose: () => void; kind?: 'offer_ack' | 'flight_info' }) {
  const [lang, setLang] = useState<'tr' | 'en' | undefined>(undefined)
  const d = useAsync(() => mailApi.replyDraft(mailId, lang, kind), [mailId, lang, kind])
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [sent, setSent] = useState<string | null>(null)
  // Ara yanıtta booking özeti eklenmez (müşteri onu ilk yanıtta aldı); istenirse işaretlenir.
  const [attach, setAttach] = useState(!kind)
  const [replyAll, setReplyAll] = useState(true)
  // Taslak (ya da dil) değişince alanlar yeniden dolar.
  useEffect(() => { if (d.data) { setSubject(d.data.draft.subject); setBody(d.data.draft.body) } }, [d.data])
  if (sent) return <p role="status" className="m-0 rounded-lg border border-ok bg-ok-bg px-3.5 py-2.5 text-sm text-ok">Yanıt {sent} adresine gönderildi.</p>
  if (d.status === 'loading' && !d.data) return <span className="text-[13px] text-ink-3">Taslak hazırlanıyor…</span>
  if (!d.data) return <ErrorState message={d.error?.message ?? 'Taslak hazırlanamadı'} onRetry={d.reload} />
  const { draft, to, cc, replied_at, removed } = d.data
  async function preview() {
    // Pencere tıklama anında açılır (açılır pencere engeline takılmasın), içerik gelince doldurulur.
    const w = window.open('', '_blank')
    try { const blob = await mailApi.bookingPdf(mailId, draft.lang); const url = URL.createObjectURL(blob); if (w) w.location.href = url; else window.location.href = url; setTimeout(() => URL.revokeObjectURL(url), 60_000) }
    catch (e) { w?.close(); setError(e instanceof ApiError ? e : new ApiError(0, 'PDF açılamadı')) }
  }
  async function send() {
    if (!window.confirm(`Bu mail ${to.email ?? 'gönderene'} adresine${attach ? ', booking özeti PDF\'i ekli olarak,' : ''} bağlı posta kutusundan gönderilecek. Devam edilsin mi?`)) return
    setBusy(true); setError(null)
    try { const r = await mailApi.reply(mailId, { subject, body, kind: draft.kind, again: !!replied_at, attach_pdf: attach, lang: draft.lang, reply_all: replyAll && cc.length > 0 }); setSent(r.to); onSent() }
    catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Mail gönderilemedi')) } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-col gap-3 rounded-[10px] border border-line bg-subtle p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold">{draft.kind === 'missing_info' ? `Eksik bilgi iste (${draft.missing.length} madde)` : draft.kind === 'offer_ack' ? 'Onay için teşekkür ve bilgilendirme' : draft.kind === 'flight_info' ? 'Uçuş bilgisi'  : 'İşin açıldığını bildir'}</span>
        <div role="group" aria-label="Yanıt dili" className="inline-flex rounded-[9px] bg-neutral-bg p-[3px]">
          {(['tr', 'en'] as const).map((k) => (
            <button key={k} type="button" aria-pressed={draft.lang === k} onClick={() => setLang(k)}
              className={`min-h-[30px] rounded-[7px] px-3 text-[12.5px] font-semibold ${draft.lang === k ? 'bg-surface text-ink shadow-card' : 'text-ink-2'}`}>{k === 'tr' ? 'Türkçe' : 'English'}</button>
          ))}
        </div>
      </div>
      {replied_at && <span role="status" className="text-[13px] text-warn">{kind ? 'Bu bilgi' : 'Bu maile yanıt'} {fmtWhen(replied_at)} tarihinde gönderilmişti; yeniden gönderirseniz ikinci bir mail gider.</span>}
      {removed && <span role="status" className="text-[13px] text-warn">Mail posta kutusundaki klasörde artık yok; sistem yanıt gönderemez.</span>}
      {error && <ErrorState message={error.message} details={error.details} />}
      <span className="text-[13px] text-ink-2">Kime: <strong className="break-all">{to.name ? `${to.name} · ` : ''}{to.email ?? '—'}</strong></span>
      {cc.length > 0 && (
        <label className="flex cursor-pointer items-start gap-2 text-[13px] text-ink-2"><input type="checkbox" className="mt-0.5" checked={replyAll} onChange={(e) => setReplyAll(e.target.checked)} />
          <span>Bilgideki kişilere de gönder (tümünü yanıtla): <span className="break-all">{cc.join(', ')}</span></span></label>
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`rs-${mailId}`} className="label">Konu</label>
        <input id={`rs-${mailId}`} className="field" value={subject} maxLength={250} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`rb-${mailId}`} className="label">Metin</label>
        <textarea id={`rb-${mailId}`} className="field min-h-[260px] font-sans leading-relaxed" value={body} maxLength={5000} onChange={(e) => setBody(e.target.value)} />
        <span className="hint">Metin kalıptan hazırlandı; göndermeden önce düzeltebilirsiniz. Özgün mail yanıtın altına alıntılanır.</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex cursor-pointer items-center gap-2 text-sm"><input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} /> Booking özetini PDF olarak ekle</label>
        <button type="button" className="cursor-pointer border-0 bg-transparent p-0 text-[13px] font-semibold text-brand underline" onClick={preview}>PDF'i önizle</button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={send} disabled={busy || removed || !to.email || body.trim().length < 10}><Send size={15} aria-hidden /> {busy ? 'Gönderiliyor…' : 'Gönder'}</Button>
        <Button variant="secondary" onClick={onClose} disabled={busy}>Vazgeç</Button>
      </div>
    </div>
  )
}

/** Tek bir mail satırı: özet, açılınca düz metin gövde, işe bağlama. Mail içeriği dış veridir; yalnız metin olarak gösterilir. */
export function MailItem({ m, jobs, onChanged, showJob = true, canExtract = false, autoReply = false }: { m: MailMessage; jobs?: { id: string; label: string }[]; onChanged: () => void; showJob?: boolean; canExtract?: boolean; autoReply?: boolean }) {
  const [replying, setReplying] = useState(autoReply)
  const nav = useNavigate()
  const [extracting, setExtracting] = useState(false)
  async function extract() {
    if (!window.confirm('Bu mailin içeriği iş taslağı çıkarmak için OpenAI\'ye gönderilecek. Devam edilsin mi?')) return
    setExtracting(true); setError(null)
    try { const r = await mailApi.extract(m.id); nav('/yeni', { state: { draft: r.draft, mailId: m.id, mailSubject: m.subject, usage: r.usage, model: r.model, costUsd: r.cost_usd } }) }
    catch (e) { setError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'Taslak çıkarılamadı'); setExtracting(false) }
  }
  const [open, setOpen] = useState(false)
  const [body, setBody] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function toggle() {
    const next = !open
    setOpen(next)
    if (next && body === null) {
      try { const r = await mailApi.message(m.id); setBody(r.message.body_text ?? '') } catch (e) { setError(e instanceof ApiError ? e.message : 'Mail açılamadı') }
    }
  }
  async function link(shipmentId: string | null) {
    setBusy(true); setError(null)
    try { await mailApi.link(m.id, shipmentId); onChanged() } catch (e) { setError(e instanceof ApiError ? e.message : 'Bağlanamadı') } finally { setBusy(false) }
  }
  return (
    <li className="flex flex-col gap-2 border-t border-line px-5 py-3.5 first:border-t-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button type="button" aria-expanded={open} onClick={toggle} className="flex min-w-0 flex-[1_1_320px] flex-col gap-0.5 text-left">
          <span className="flex items-center gap-2 text-sm font-semibold">{m.subject ?? '(konu yok)'}{m.has_attachments && <Paperclip size={14} aria-label="Eki var" className="flex-none text-ink-3" />}{m.removed_at && <span className="flex-none rounded-full bg-neutral-bg px-2 py-0.5 text-[11.5px] font-medium text-ink-2">Kutudan silindi</span>}{/^(postmaster|mailer-daemon)@/i.test(m.from_email ?? '') && <span className="flex-none rounded-full bg-bad-bg px-2 py-0.5 text-[11.5px] font-medium text-bad">Teslim edilemedi bildirimi</span>}{m.quote_id && <span className="flex-none rounded-full bg-brand-50 px-2 py-0.5 text-[11.5px] font-medium text-brand">Maliyet yanıtı</span>}{m.offer_id && <span className="flex-none rounded-full bg-brand-50 px-2 py-0.5 text-[11.5px] font-medium text-brand">Teklif yanıtı</span>}{m.booking_reply && <span className="flex-none rounded-full bg-brand-50 px-2 py-0.5 text-[11.5px] font-medium text-brand">Rezervasyon yanıtı</span>}{m.replied_at && <span className="flex-none rounded-full bg-ok-bg px-2 py-0.5 text-[11.5px] font-medium text-ok">Yanıtlandı</span>}</span>
          <span className="break-all text-[13px] text-ink-2">{m.from_name ?? m.from_email ?? 'Gönderen bilinmiyor'}{m.from_name && m.from_email ? ` · ${m.from_email}` : ''} · {fmtWhen(m.received_at)}</span>
          {!open && m.body_preview && <span className="line-clamp-2 text-[13px] text-ink-3">{m.body_preview}</span>}
        </button>
        {showJob && (
          <div className="flex flex-none flex-wrap items-center gap-2">
            {m.shipment ? (
              <>
                <span className="flex flex-col items-end text-[13px]">
                  <Link to={`/isler/${m.shipment.id}?sekme=yazismalar`} className="font-semibold text-brand no-underline hover:underline">{m.shipment.reference}{m.shipment.vessel_name ? ` · ${m.shipment.vessel_name}` : ''}</Link>
                  <span className="text-ink-3">{m.match_reason}</span>
                </span>
                <Button variant="ghost" disabled={busy} onClick={() => link(null)}>Bağı kaldır</Button>
              </>
            ) : canExtract || (jobs && jobs.length > 0) ? (
              <>
                {canExtract && <Button variant="secondary" disabled={extracting || busy} onClick={extract}><Sparkles size={15} aria-hidden /> {extracting ? 'Okunuyor…' : 'Bu mailden iş oluştur'}</Button>}
                {jobs && jobs.length > 0 && (
                  <select aria-label={`${m.subject ?? 'Mail'} için iş seç`} className="field w-auto min-w-[170px]" value="" disabled={busy || extracting} onChange={(e) => e.target.value && link(e.target.value)}>
                    <option value="">İşe bağla…</option>{jobs.map((j) => <option key={j.id} value={j.id}>{j.label}</option>)}
                  </select>
                )}
              </>
            ) : <span className="text-[13px] text-ink-3">Eşleşmedi</span>}
          </div>
        )}
      </div>
      {error && <span role="alert" className="text-[13px] text-bad">{error}</span>}
      {m.shipment_id && !m.removed_at && !replying && (
        <div><Button variant="secondary" onClick={() => setReplying(true)}><Reply size={15} aria-hidden /> {m.replied_at ? 'Yeniden yanıtla' : 'Yanıt hazırla'}</Button></div>
      )}
      {replying && m.shipment_id && <ReplyComposer mailId={m.id} onSent={onChanged} onClose={() => setReplying(false)} />}
      {open && (body === null && !error ? <span className="text-[13px] text-ink-3">Yükleniyor…</span>
        : <>
          {(m.to_emails.length > 0 || m.cc_emails.length > 0) && <span className="break-all text-[12.5px] text-ink-3">{m.to_emails.length > 0 && `Kime: ${m.to_emails.join(', ')}`}{m.cc_emails.length > 0 && `${m.to_emails.length ? ' · ' : ''}Bilgi: ${m.cc_emails.join(', ')}`}</span>}
          <pre className="m-0 max-h-[420px] overflow-auto whitespace-pre-wrap rounded-lg bg-subtle p-3.5 font-sans text-[13px] text-ink-2">{body || '(gövde boş)'}</pre>
        </>)}
    </li>
  )
}

export default function Mail() {
  const settings = useAsync(() => mailApi.settings(), [])
  const [scope, setScope] = useState<'unmatched' | 'all' | 'removed'>('unmatched')
  const list = useAsync(() => mailApi.messages(scope), [scope])
  const jobs = useAsync(() => api.shipments('open'), [])
  const llm = useAsync(() => mailApi.llm(), [])
  const [syncing, setSyncing] = useState(false)
  const [syncMsg, setSyncMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const rows = list.data?.messages ?? []
  const jobOptions = (jobs.data?.shipments ?? []).map((s) => ({ id: s.id, label: `${s.reference}${s.vessel_name ? ` · ${s.vessel_name}` : ''}` }))
  const reload = () => { settings.reload(); list.reload() }
  async function syncNow() {
    setSyncing(true); setSyncMsg(null)
    try { const r = await mailApi.sync(); setSyncMsg({ ok: true, text: `${r.read} mail okundu; ${r.added} yeni, ${r.matched} tanesi işe bağlandı, ${r.unmatched} tanesi eşleşmedi.` }); reload() }
    catch (e) { setSyncMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Eşitlenemedi' }) } finally { setSyncing(false) }
  }
  const st = settings.data
  // Sunucu kutuyu kendiliğinden eşitler; sayfa açıkken liste dakikada bir yenilenir (sekme arka plandayken değil).
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') { list.reload(); settings.reload() } }, 60_000)
    return () => window.clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      <PageHeader title="E-posta" desc="Bağlı posta kutusundaki seçili klasörden okunan mailler. PML numarası veya yanıt zinciriyle işe kendiliğinden bağlanır; emin olunmayan mail size sorulur." />
      {st && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-sm">
          {st.connected ? (
            <span className="min-w-0 text-ink-2"><strong className="font-semibold text-ink">{st.email ?? 'Posta kutusu'}</strong> · klasör: {st.folder_name ?? '—'} · son eşitleme: {st.last_sync_at ? new Date(st.last_sync_at).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'henüz yok'}
              {st.last_error ? <span className="block text-warn">Son eşitleme hatası: {st.last_error}</span> : null}{!st.folder_found ? <span className="block text-warn">Klasör bulunamadı; Ayarlar'dan klasör adını kontrol edin.</span> : null}</span>
          ) : <span className="text-warn">Posta kutusu bağlı değil; mail okunmuyor ve gönderilemiyor.</span>}
          <span className="flex flex-wrap gap-2">
            {st.connected && <Button variant="secondary" onClick={syncNow} disabled={syncing}>{syncing ? 'Eşitleniyor…' : 'Şimdi eşitle'}</Button>}
            <Link to="/ayarlar" className="inline-flex min-h-[38px] items-center rounded-[9px] border border-line bg-surface px-3.5 text-sm font-semibold text-ink">{st.connected ? 'Ayarlar' : 'Ayarlar\'dan bağlayın'}</Link>
          </span>
        </div>
      )}
      {settings.status === 'error' && !st && <ErrorState message={settings.error?.message ?? 'Posta kutusu durumu alınamadı'} onRetry={settings.reload} />}
      {syncMsg && <p role="status" className={`m-0 text-sm ${syncMsg.ok ? 'text-ok' : 'text-bad'}`}>{syncMsg.text}</p>}

      <div role="group" aria-label="Mail filtresi" className="inline-flex self-start rounded-[9px] bg-neutral-bg p-[3px]">
        {([['unmatched', 'Eşleşmeyenler'], ['all', 'Tümü'], ['removed', 'Silinenler']] as const).map(([k, label]) => (
          <button key={k} type="button" aria-pressed={scope === k} onClick={() => setScope(k)}
            className={`min-h-[34px] rounded-[7px] px-3.5 text-[13px] font-semibold ${scope === k ? 'bg-surface text-ink shadow-card' : 'text-ink-2'}`}>{label}</button>
        ))}
      </div>
      {list.status === 'error' && <ErrorState message={list.error.message} onRetry={list.reload} />}
      {list.status === 'loading' && !list.data ? <Loading />
        : rows.length === 0 && list.status !== 'error' ? (
          <EmptyState title={scope === 'unmatched' ? 'Eşleşmeyen mail yok' : scope === 'removed' ? 'Silinen mail yok' : 'Henüz mail okunmadı'}
            desc={scope === 'unmatched' ? 'Okunan her mail bir işe bağlı. Yeni mailler birkaç dakika içinde kendiliğinden gelir.' : scope === 'removed' ? 'Posta kutusundaki klasörden sildiğiniz ya da başka klasöre taşıdığınız mailler burada görünür.' : 'Kutu bağlandıktan sonra klasördeki mailler kendiliğinden okunur.'} />
        ) : rows.length > 0 ? (
          <Card pad="p-0" className="overflow-hidden"><ul className="m-0 list-none p-0">{rows.map((m) => <MailItem key={m.id} m={m} jobs={jobOptions} onChanged={list.reload} canExtract={!!llm.data?.configured && scope !== 'removed'} />)}</ul></Card>
        ) : null}
    </>
  )
}
