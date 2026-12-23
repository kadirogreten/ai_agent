import { convert, type FxRates } from '@shared/fx'
import ReminderButton from '@/components/ReminderButton'
import { useMemo, useState } from 'react'
import { Check, Copy, Plus, Trash2 } from 'lucide-react'
import { OFFER_DECISION_LABEL } from '@shared/offerReply'
import BookingRequestCard from './BookingRequestCard'
import { ReplyComposer } from './Mail'
import {
  CURRENCIES, CURRENCY_SYMBOL, OFFER_STATUS_LABEL, QUOTE_KIND_LABEL, QUOTE_TO_LINE, STEP_TOTAL_LABEL, computeOfferTotals, defaultOfferSteps, packageLines,
  parseOfferInput, renderOfferText, suggestSale, type Currency, type OfferAction, type OfferContext, type OfferStatus,
} from '@shared/offer'
import { ApiError, api, mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { fmtDate } from '@/lib/format'
import type { CostQuote, Offer, ShipmentDetail } from '@/lib/types'
import { Button, Card, EmptyState, ErrorState, Loading, SectionTitle, StatusPill } from '@/design/ui'
import { money } from './JobCosts'

type LineDraft = { label: string; amount: string; at_cost: boolean }
type StepDraft = { key: 'af' | 'dob'; title: string; transit: string; lines: LineDraft[] }
type Draft = { currency: Currency; language: 'tr' | 'en'; addressee: string; intro: string; steps: StepDraft[]; valid_until: string; revision_reason: string }

export function offerContext(d: ShipmentDetail): OfferContext {
  const s = d.shipment
  const cities = [...new Set(d.pickups.map((p) => p.city).filter(Boolean))] as string[]
  return {
    origin: cities.length ? cities.join(' + ') : s.origin_country, dest_port: s.dest_port, dest_airport: s.dest_airport, delivery_mode: s.delivery_mode,
    cargo_type: s.cargo_type, stackable: s.stackable, package_lines: packageLines(d.packages), chargeable_kg: d.weight.chargeable_kg > 0 ? d.weight.chargeable_kg : null,
  }
}

const PILL: Record<OfferStatus, 'you' | 'agent' | 'ext' | 'done' | 'bad'> = {
  draft: 'you', pending_approval: 'you', approved: 'you', sent: 'ext', accepted: 'done', rejected: 'bad', superseded: 'agent',
}

/** Seçili maliyetlerden satış önerileri: aynı para birimindeki maliyet × (1 + müşteri marjı). Anahtar: "adım:satır". */
function suggestions(quotes: CostQuote[], currency: Currency, marginPct: number | null | undefined, rates: FxRates = {}): Map<string, number> {
  const out = new Map<string, number>()
  if (marginPct == null) return out
  const cost = new Map<string, number>()
  for (const q of quotes) {
    const to = QUOTE_TO_LINE[q.kind]
    if (!q.selected || q.amount == null || !to) continue
    // Başka para birimindeki maliyet, Ayarlar'daki kurla teklifin para birimine çevrilir; kur yoksa öneriye girmez.
    const amt = convert(Number(q.amount), q.currency, currency, rates)
    if (amt == null) continue
    const k = `${to.step}:${to.line}`
    cost.set(k, (cost.get(k) ?? 0) + amt)
  }
  for (const [k, c] of cost) out.set(k, suggestSale(c, Number(marginPct)))
  return out
}

function initialDraft(d: ShipmentDetail, quotes: CostQuote[], from?: Offer): Draft {
  if (from) {
    return {
      currency: from.currency, language: from.language, addressee: from.addressee ?? '', intro: from.intro ?? '', valid_until: from.valid_until?.slice(0, 10) ?? '', revision_reason: '',
      steps: from.steps.map((s) => ({ key: s.key, title: s.title, transit: s.transit ?? '', lines: s.lines.map((l) => ({ label: l.label, amount: l.amount == null ? '' : String(l.amount), at_cost: l.at_cost })) })),
    }
  }
  const af = quotes.find((q) => q.selected && q.kind === 'airfreight')
  const dob = quotes.find((q) => q.selected && q.kind === 'dob')
  const kg = af?.chargeable_kg ?? (d.weight.chargeable_kg || null)
  const sug = suggestions(quotes, 'USD', d.shipment.customer?.margin_pct)
  const label = af ? `Airfreight${kg ? ` (${Number(kg)}kg)` : ''}${af.carrier ? ` (${af.carrier})` : ''}` : 'Airfreight'
  return {
    currency: 'USD', language: 'tr', addressee: '', intro: '', valid_until: '', revision_reason: '',
    steps: defaultOfferSteps(d.shipment.delivery_mode === 'vessel', label, d.shipment.cargo_type === 'dg').map((s) => ({
      key: s.key, title: s.title, transit: (s.key === 'af' ? af?.transit_time : dob?.transit_time) ?? '',
      // Müşteri marjı tanımlıysa satış tutarları öneriyle dolu gelir; DG satırı araya girdiği için sıra kalıptaki sıradır.
      lines: s.lines.map((l, i) => ({ label: l.label, amount: String(sug.get(`${s.key}:${i}`) ?? ''), at_cost: l.at_cost })),
    })),
  }
}

function Editor({ detail, quotes, from, editing, needReason, onDone, onCancel }: {
  detail: ShipmentDetail; quotes: CostQuote[]; from?: Offer; editing?: Offer; needReason: boolean; onDone: () => void; onCancel?: () => void
}) {
  const [d, setD] = useState<Draft>(() => initialDraft(detail, quotes, editing ?? from))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const ctx = useMemo(() => offerContext(detail), [detail])
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))
  const setStep = (k: string, patch: Partial<StepDraft>) => set({ steps: d.steps.map((s) => (s.key === k ? { ...s, ...patch } : s)) })
  const setLine = (k: string, i: number, patch: Partial<LineDraft>) => setStep(k, { lines: d.steps.find((s) => s.key === k)!.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })

  // Aynı doğrulama ve toplam kodu API'de de çalışır (@shared); kaydedilen metin sunucuda yeniden üretilir.
  const parsed = useMemo(() => parseOfferInput(d), [d])
  const totals = useMemo(() => (parsed.ok ? computeOfferTotals(parsed.value) : null), [parsed])
  const text = useMemo(() => (parsed.ok ? renderOfferText(parsed.value, ctx) : ''), [parsed, ctx])
  const selected = quotes.filter((q) => q.selected && q.amount != null)
  const sameCur = selected.length > 0 && selected.every((q) => q.currency === d.currency)
  const cost = selected.reduce((a, q) => a + Number(q.amount), 0)
  const reasonMissing = needReason && !editing && !d.revision_reason.trim()
  const customerMargin = detail.shipment.customer?.margin_pct ?? null
  // Marj: müşteriye tanımlıysa o gelir; tanımlı değilse (ya da bu iş için farklıysa) buradan yazılır. Yalnız bu teklifin önerisini etkiler.
  const [marginText, setMarginText] = useState(customerMargin == null ? '' : String(customerMargin))
  const marginNum = Number(marginText.trim().replace(',', '.'))
  const margin = marginText.trim() !== '' && Number.isFinite(marginNum) && marginNum >= 0 && marginNum <= 500 ? marginNum : null
  const fx = useAsync(() => api.fxRates(), [])
  const rates: FxRates = useMemo(() => Object.fromEntries((fx.data?.rates ?? []).map((r) => [r.currency, r.per_usd])), [fx.data])
  const hint = useAsync(() => api.marginHint(detail.shipment.id), [detail.shipment.id])
  const sug = useMemo(() => suggestions(quotes, d.currency, margin, rates), [quotes, d.currency, margin, rates])
  const foreign = selected.filter((q) => q.currency !== d.currency)
  const unconverted = foreign.filter((q) => convert(Number(q.amount), q.currency, d.currency, rates) == null)
  const stat = (label: string, x: { n: number; avg: number; min: number; max: number } | null | undefined) => (x ? `${label}: ortalama %${String(x.avg).replace('.', ',')} (${x.n} iş, %${String(x.min).replace('.', ',')}–%${String(x.max).replace('.', ',')})` : null)
  const hints = [stat('Bu müşteri', hint.data?.customer), stat('Bu kalkış ülkesi', hint.data?.route), stat('Tüm işler', hint.data?.all)].filter(Boolean)
  const applySuggestions = () => set({ steps: d.steps.map((s) => ({ ...s, lines: s.lines.map((l, i) => (sug.has(`${s.key}:${i}`) && !l.at_cost ? { ...l, amount: String(sug.get(`${s.key}:${i}`)) } : l)) })) })

  async function save() {
    if (!parsed.ok) return
    setSaving(true); setError(null)
    try {
      if (editing) await api.updateOffer(editing.id, parsed.value); else await api.createOffer(detail.shipment.id, parsed.value)
      onDone()
    } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Teklif kaydedilemedi')); setSaving(false) }
  }

  return (
    <div className="flex flex-wrap items-start gap-6">
      <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
        <Card>
          <div className="flex flex-col gap-4">
            <SectionTitle>{editing ? `Teklif v${editing.version} · taslağı düzenle` : from ? `Yeni sürüm (v${from.version + 1})` : 'Teklif hazırla'}</SectionTitle>
            <div className="grid gap-3.5 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5 sm:col-span-1"><label htmlFor="of-to" className="label">Hitap</label><input id="of-to" className="field" value={d.addressee} onChange={(e) => set({ addressee: e.target.value })} placeholder="Örn. Doruk Bey" /></div>
              <div className="flex flex-col gap-1.5"><label htmlFor="of-lang" className="label">Dil</label>
                <select id="of-lang" className="field" value={d.language} onChange={(e) => set({ language: e.target.value as 'tr' | 'en' })}><option value="tr">Türkçe</option><option value="en">İngilizce</option></select></div>
              <div className="flex flex-col gap-1.5"><label htmlFor="of-cur" className="label">Para birimi</label>
                <select id="of-cur" className="field" value={d.currency} onChange={(e) => set({ currency: e.target.value as Currency })}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="of-intro" className="label">Giriş metni</label>
              <textarea id="of-intro" rows={2} className="field py-2.5" value={d.intro} onChange={(e) => set({ intro: e.target.value })} placeholder="Boş bırakırsanız SOP'deki standart giriş kullanılır. Uçuş programını buraya ekleyebilirsiniz." />
            </div>
          </div>
        </Card>

        {d.steps.map((s, si) => (
          <Card key={s.key}>
            <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
              <legend className="mb-2 p-0 text-base font-semibold">{s.title} <span className="text-[13px] font-medium text-ink-3">({d.currency})</span></legend>
              {s.lines.map((l, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <input aria-label={`${s.title} satır ${i + 1} açıklama`} className="field min-w-[200px] flex-[3_1_240px]" value={l.label} onChange={(e) => setLine(s.key, i, { label: e.target.value })} />
                  <input aria-label={`${s.title} satır ${i + 1} tutar`} inputMode="decimal" disabled={l.at_cost} className="field w-[120px] flex-none text-right disabled:bg-neutral-bg" value={l.at_cost ? '' : l.amount}
                    placeholder={l.at_cost ? 'At cost' : '0,00'} onChange={(e) => setLine(s.key, i, { amount: e.target.value })} />
                  <label className="flex min-h-[40px] cursor-pointer items-center gap-1.5 text-[13px] text-ink-2">
                    <input type="checkbox" checked={l.at_cost} onChange={(e) => setLine(s.key, i, { at_cost: e.target.checked })} className="accent-[#1F4FD8]" /> At cost
                  </label>
                  <button type="button" aria-label={`${s.title} satır ${i + 1} sil`} disabled={s.lines.length === 1} onClick={() => setStep(s.key, { lines: s.lines.filter((_, j) => j !== i) })}
                    className="flex h-10 w-10 flex-none items-center justify-center rounded-lg text-ink-3 hover:bg-neutral-bg disabled:opacity-40"><Trash2 size={16} aria-hidden /></button>
                </div>
              ))}
              <div className="flex flex-wrap items-end justify-between gap-3">
                <Button variant="secondary" onClick={() => setStep(s.key, { lines: [...s.lines, { label: '', amount: '', at_cost: false }] })} disabled={s.lines.length >= 20}><Plus size={16} aria-hidden /> Satır ekle</Button>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`of-tt-${s.key}`} className="label">{s.key === 'af' ? 'Transit süre (TT)' : 'Teslim süresi'}</label>
                  <input id={`of-tt-${s.key}`} className="field w-[220px]" value={s.transit} onChange={(e) => setStep(s.key, { transit: e.target.value })} placeholder={s.key === 'af' ? 'Örn. 2–3 Days' : 'Örn. Estimated 2 Days'} />
                </div>
              </div>
              <div className="flex items-center justify-between rounded-lg bg-subtle px-3 py-2.5 text-sm" aria-live="polite">
                <span className="font-medium">{STEP_TOTAL_LABEL[s.key]}</span><span className="text-base font-bold">{totals ? totals.steps[si]?.label : '—'}</span>
              </div>
            </fieldset>
          </Card>
        ))}

        <Card>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5"><label htmlFor="of-val" className="label">Teklif geçerliliği</label><input id="of-val" type="date" className="field" value={d.valid_until} onChange={(e) => set({ valid_until: e.target.value })} /><span className="hint">İsteğe bağlı</span></div>
            {!editing && from && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="of-reason" className="label">Revizyon gerekçesi</label>
                <textarea id="of-reason" rows={2} className="field py-2.5" value={d.revision_reason} onChange={(e) => set({ revision_reason: e.target.value })} placeholder="Örn. Uçuş iptal edildi; tek seçenek direkt uçuş" />
                <span className="hint">{needReason ? 'Müşteriye gitmiş teklif var; gerekçe zorunlu.' : 'İsteğe bağlı'}</span>
              </div>
            )}
          </div>
        </Card>
      </div>

      <div className="flex min-w-0 flex-[1_1_340px] flex-col gap-4 lg:sticky lg:top-4">
        <Card>
          <div className="flex flex-col gap-3">
            <SectionTitle>Maliyet → satış</SectionTitle>
            {selected.length === 0 ? <span className="text-sm text-ink-2">Maliyet sekmesinde seçili maliyet yok. Teklifi yine de hazırlayabilirsiniz; fark gösterilemez.</span> : (
              <ul className="m-0 flex list-none flex-col p-0 text-sm">
                {selected.map((q) => (
                  <li key={q.id} className="flex items-start justify-between gap-3 border-t border-line py-2 first:border-t-0 first:pt-0">
                    <span>{QUOTE_KIND_LABEL[q.kind]}<span className="block text-[13px] text-ink-2">{q.party.name}{q.carrier ? ` · ${q.carrier}` : ''}</span></span>
                    <span className="whitespace-nowrap font-semibold">{money(q.amount, q.currency)}</span>
                  </li>))}
              </ul>
            )}
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 border-t border-line pt-3 text-sm">
              <dt className="text-ink-2">Satış toplamı</dt><dd className="m-0 font-bold">{totals?.label ?? '—'}</dd>
              {sameCur && totals && (<><dt className="text-ink-2">Seçili maliyet</dt><dd className="m-0">{money(cost, d.currency)}</dd>
                <dt className="text-ink-2">Fark</dt><dd className={`m-0 font-bold ${totals.total - cost < 0 ? 'text-bad' : 'text-ok'}`}>{money(Math.round((totals.total - cost) * 100) / 100, d.currency)}</dd></>)}
            </dl>
            {selected.length > 0 && (
              <div className="flex flex-col gap-2 rounded-lg bg-subtle px-3 py-2.5">
                <div className="flex flex-wrap items-end justify-between gap-2">
                  <div className="flex flex-col gap-1">
                    <label htmlFor="of-margin" className="text-[13px] font-medium">Kâr marjı (%)</label>
                    <input id="of-margin" className="field h-9 w-24 tabular-nums" inputMode="decimal" placeholder="örn. 15" value={marginText} onChange={(e) => setMarginText(e.target.value)} />
                  </div>
                  <Button variant="secondary" onClick={applySuggestions} disabled={sug.size === 0}>Satış tutarlarını öner</Button>
                </div>
                <span className="text-[12.5px] text-ink-2">
                  {customerMargin != null ? `${detail.shipment.customer?.name ?? 'Müşteri'} için tanımlı marj %${String(customerMargin).replace('.', ',')}.` : 'Bu iş için müşteri marjı tanımlı değil; buraya yazdığınız oran yalnız bu teklifin önerisinde kullanılır.'}
                  {margin != null && sug.size === 0 && selected.length > 0 ? ' Seçili maliyetler teklifin para birimine çevrilemediği için öneri üretilemedi.' : ''}
                </span>
                {foreign.length > 0 && (
                  <span className={`text-[12.5px] ${unconverted.length ? 'text-warn' : 'text-ink-2'}`}>
                    {unconverted.length > 0 ? `${[...new Set(unconverted.map((q) => q.currency))].join(', ')} için kur girilmemiş; bu maliyetler öneriye girmedi. Ayarlar → Kurlar'dan ekleyin.`
                      : `Başka para birimindeki maliyetler Ayarlar'daki kurla ${d.currency}'ye çevrildi: ${foreign.map((q) => `${Number(q.amount).toLocaleString('tr-TR')} ${q.currency} → ${convert(Number(q.amount), q.currency, d.currency, rates)?.toLocaleString('tr-TR')} ${d.currency}`).join('; ')}.`}
                  </span>
                )}
                {hints.length > 0 && <span className="text-[12.5px] text-ink-2">Kabul edilen geçmiş tekliflerde gerçekleşen marj — {hints.join(' · ')}. Yalnız bilgi içindir; oranı siz belirlersiniz.</span>}
              </div>
            )}
            <span className="hint">{selected.length > 0 && !sameCur ? 'Maliyetler teklifle aynı para biriminde değil; kur tanımlı olmadığı için fark hesaplanmadı.' : 'Öneri yalnız başlangıçtır; özel durumlarda tutarı elle değiştirin. Toplamları sistem hesaplar.'}</span>
          </div>
        </Card>
        <Card>
          <div className="flex flex-col gap-3">
            <SectionTitle>Müşteriye gidecek metin</SectionTitle>
            {parsed.ok ? <pre className="m-0 max-h-[360px] overflow-auto whitespace-pre-wrap rounded-lg bg-subtle p-3 font-mono text-[12.5px]">{text}</pre>
              : <ErrorState message="Düzeltilmesi gerekenler" details={parsed.errors} />}
            {error && <ErrorState message={error.message} details={error.details} />}
            <Button lg className="w-full" onClick={save} disabled={!parsed.ok || saving || reasonMissing}>{saving ? 'Kaydediliyor…' : editing ? 'Taslağı kaydet' : 'Taslak olarak kaydet'}</Button>
            {onCancel && <Button variant="secondary" className="w-full" onClick={onCancel} disabled={saving}>Vazgeç</Button>}
            <span className="hint text-center">Kaydetmek müşteriye bir şey göndermez; önce onaya gider.</span>
          </div>
        </Card>
      </div>
    </div>
  )
}

/** İş detayı · Teklif sekmesi: sürümler, onay akışı ve müşteriye gidecek metin. */
export default function JobOffer({ detail, onChanged }: { detail: ShipmentDetail; onChanged: () => void }) {
  const id = detail.shipment.id
  const offers = useAsync(() => api.offers(id), [id])
  const quotes = useAsync(() => api.quotes(id), [id])
  const [mode, setMode] = useState<'view' | 'new' | 'edit'>('view')
  const [version, setVersion] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [replyAll, setReplyAll] = useState(true)
  const [attachPdf, setAttachPdf] = useState(true)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [ackOpen, setAckOpen] = useState(false)
  const latestId = offers.data?.offers[0]?.id
  const send = useAsync(() => (latestId ? mailApi.offerSendPreview(latestId) : Promise.resolve(null)), [latestId])

  if ((offers.status === 'loading' && !offers.data) || (quotes.status === 'loading' && !quotes.data)) return <Loading />
  if (!offers.data) return <ErrorState message={offers.error?.message ?? 'Teklifler yüklenemedi'} onRetry={offers.reload} />
  const list = offers.data.offers
  const qs = quotes.data?.quotes ?? []
  const latest = list[0]
  const cur = list.find((o) => o.version === version) ?? latest
  const closed = detail.shipment.stage === 'kapandi' || detail.shipment.stage === 'iptal'
  const needReason = list.some((o) => o.status === 'sent' || o.status === 'accepted')
  const done = () => { setMode('view'); setVersion(null); offers.reload(); onChanged() }

  if (mode === 'new' || (mode === 'view' && !latest && !closed && qs.length > 0)) {
    return <Editor key="new" detail={detail} quotes={qs} from={latest} needReason={needReason} onDone={done} onCancel={latest ? () => setMode('view') : undefined} />
  }
  if (!latest) {
    return <EmptyState title="Henüz teklif yok" desc={closed ? 'Bu iş kapalı.' : 'Önce Maliyet sekmesinde acentalardan gelen fiyatları girin; isterseniz maliyet girmeden de teklif hazırlayabilirsiniz.'}
      action={!closed ? <Button onClick={() => setMode('new')}>Teklif hazırla</Button> : undefined} />
  }
  if (mode === 'edit' && cur.status === 'draft') return <Editor key={cur.id} detail={detail} quotes={qs} editing={cur} needReason={false} onDone={done} onCancel={() => setMode('view')} />

  async function go(action: OfferAction, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return
    setBusy(true); setError(null)
    try { await api.offerTransition(cur.id, action); offers.reload(); onChanged() } catch (e) { setError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'İşlem başarısız') } finally { setBusy(false) }
  }
  // Sistemden gönderim: teklif, müşterinin talep mailine yanıt olarak bağlı posta kutusundan gider.
  async function sendToCustomer(approveFirst: boolean) {
    const to = send.data?.to?.email
    const cc = replyAll && (send.data?.cc.length ?? 0) > 0 ? ` (bilgi: ${send.data!.cc.join(', ')})` : ''
    if (!window.confirm(`${approveFirst ? 'Teklif onaylanacak ve ' : 'Teklif '}${to} adresine${cc} gönderilecek. Gönderilen mail geri alınamaz. Devam edilsin mi?`)) return
    setBusy(true); setError(null)
    try {
      if (approveFirst) await api.offerTransition(cur.id, 'approve')
      const r = await mailApi.sendOffer(cur.id, replyAll, attachPdf)
      setSentTo(r.marked ? r.to : `${r.to} (mail gitti ama durum güncellenemedi; "Müşteriye gönderildi"ye elle basın)`)
    } catch (e) { setError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'Gönderilemedi') }
    finally { setBusy(false); offers.reload(); onChanged() }
  }
  async function readReply() {
    const id = cur.customer_reply?.message_id
    if (!id) return
    setBusy(true); setError(null)
    try { await mailApi.readOfferReply(id); offers.reload() } catch (e) { setError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'Yanıt okunamadı') } finally { setBusy(false) }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(cur.body_text); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* pano izni yok */ }
  }
  const sym = CURRENCY_SYMBOL[cur.currency]
  const sendInfo = send.data?.can_send ? (
    <span className="flex flex-col gap-1 rounded-lg bg-subtle px-3 py-2 text-[13px] text-ink-2">
      <span>Kime: <strong className="break-all text-ink">{send.data.to?.name ? `${send.data.to.name} · ` : ''}{send.data.to?.email}</strong></span>
      <span className="break-words">Konu: {send.data.subject}</span>
      {send.data.cc.length > 0 && <label className="flex cursor-pointer items-start gap-2"><input type="checkbox" className="mt-0.5" checked={replyAll} onChange={(e) => setReplyAll(e.target.checked)} /><span className="break-all">Bilgideki kişilere de gönder: {send.data.cc.join(', ')}</span></label>}
      <label className="flex cursor-pointer items-start gap-2"><input type="checkbox" className="mt-0.5" checked={attachPdf} onChange={(e) => setAttachPdf(e.target.checked)} /><span>Teklif özetini PDF olarak ekle</span></label>
      <span>Talep mailine yanıt olarak, aynı zincirde gider.</span>
    </span>
  ) : null
  const totalLabel = `${money(cur.total, cur.currency)}${cur.has_at_cost ? ' + at cost' : ''}`

  return (
    <div className="flex flex-wrap items-start gap-6">
      <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Teklif sürümleri" className="inline-flex flex-wrap rounded-[9px] bg-neutral-bg p-[3px]">
            {[...list].reverse().map((o) => (
              <button key={o.id} type="button" aria-pressed={o.id === cur.id} onClick={() => setVersion(o.version)}
                className={`min-h-[34px] rounded-[7px] px-3.5 text-[13px] font-semibold ${o.id === cur.id ? 'bg-surface text-ink shadow-card' : 'text-ink-2'}`}>v{o.version} · {fmtDate(o.created_at)}</button>
            ))}
          </div>
          <StatusPill kind={PILL[cur.status]}>{OFFER_STATUS_LABEL[cur.status]}</StatusPill>
        </div>
        <Card>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SectionTitle>Teklif v{cur.version} · {totalLabel}</SectionTitle>
              <Button variant="secondary" onClick={copy}>{copied ? <><Check size={15} aria-hidden /> Kopyalandı</> : <><Copy size={15} aria-hidden /> Metni kopyala</>}</Button>
            </div>
            <pre className="m-0 overflow-auto whitespace-pre-wrap rounded-lg bg-subtle p-4 font-mono text-[13px]">{cur.body_text}</pre>
            <span className="hint">Toplamlar sistem tarafından hesaplandı ({sym}). Standart şartlar metni henüz eklenmiyor.</span>
          </div>
        </Card>
      </div>

      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-4">
        <Card className={cur.id === latest.id && PILL[cur.status] === 'you' ? 'border-warn-line' : ''}>
          <div className="flex flex-col gap-3">
            <SectionTitle>Sıradaki işlem</SectionTitle>
            {error && <p role="alert" className="m-0 text-sm text-bad">{error}</p>}
            {sentTo && <p role="status" className="m-0 rounded-lg border border-ok bg-ok-bg px-3 py-2 text-sm text-ok">Teklif gönderildi: {sentTo}</p>}
            {cur.id !== latest.id || cur.status === 'superseded' ? <span className="text-sm text-ink-2">Bu eski bir sürüm. Geçerli sürüm v{latest.version}.</span>
              : cur.status === 'draft' ? (<>
                <span className="text-sm text-ink-2">Taslak hazır. Müşteriye gitmeden önce onaylanması gerekir.</span>
                <Button onClick={() => go('submit')} disabled={busy}>Onaya gönder</Button>
                <Button variant="secondary" onClick={() => setMode('edit')} disabled={busy}>Taslağı düzenle</Button></>)
              : cur.status === 'pending_approval' ? (<>
                <span className="text-sm text-ink-2">{offers.data.can_approve ? 'Tutarları ve metni kontrol edip onaylayın.' : 'Yönetici onayı bekleniyor.'}</span>
                {offers.data.can_approve && send.data?.can_send && <Button onClick={() => sendToCustomer(true)} disabled={busy}>{busy ? 'Gönderiliyor…' : 'Onayla ve müşteriye gönder'}</Button>}
                {offers.data.can_approve && send.data?.can_send && sendInfo}
                {offers.data.can_approve && <Button variant={send.data?.can_send ? 'secondary' : 'primary'} onClick={() => go('approve')} disabled={busy}>{send.data?.can_send ? 'Yalnız onayla (göndermeden)' : 'Teklifi onayla'}</Button>}
                {offers.data.can_approve && send.data && !send.data.can_send && <span className="hint">{send.data.reason}</span>}
                <Button variant="secondary" onClick={() => go('return')} disabled={busy}>Taslağa geri al</Button></>)
              : cur.status === 'approved' ? (<>
                <span className="text-sm text-ink-2">{send.data?.can_send ? 'Onaylandı. Sistemden gönderebilir ya da kendi postanızdan gönderip işaretleyebilirsiniz.' : 'Onaylandı. Metni kopyalayıp müşteriye kendi postanızdan gönderin, sonra burada işaretleyin.'}</span>
                {send.data?.can_send && <Button onClick={() => sendToCustomer(false)} disabled={busy}>{busy ? 'Gönderiliyor…' : 'Müşteriye gönder'}</Button>}
                {send.data?.can_send && sendInfo}
                {send.data && !send.data.can_send && <span className="hint">{send.data.reason}</span>}
                <Button variant={send.data?.can_send ? 'secondary' : 'primary'} onClick={() => go('mark_sent', 'Teklif müşteriye gönderildi olarak işaretlensin mi? Bu işaret geri alınamaz; değişiklik için yeni sürüm açılır.')} disabled={busy}>Müşteriye gönderildi</Button>
                <Button variant="secondary" onClick={() => go('return')} disabled={busy}>Taslağa geri al</Button></>)
              : cur.status === 'sent' ? (<>
                {!cur.customer_reply ? <span className="flex flex-col items-start gap-2 text-sm text-ink-2">Müşterinin yanıtı bekleniyor. Yanıt klasöre düşünce burada görünür.{cur.id === latest.id && <ReminderButton offerId={cur.id} />}</span> : (
                  <div className="flex flex-col gap-2 rounded-lg border border-brand-100 bg-brand-50 px-3 py-2.5 text-[13px]">
                    <span className="font-semibold">Müşteri yanıt verdi{cur.customer_reply.from_email ? ` · ${cur.customer_reply.from_email}` : ''}{cur.customer_reply.received_at ? ` · ${fmtDate(cur.customer_reply.received_at)}` : ''}</span>
                    {cur.customer_reply.reply ? (<>
                      <span className={`font-semibold ${cur.customer_reply.reply.decision === 'accepted' ? 'text-ok' : cur.customer_reply.reply.decision === 'rejected' ? 'text-bad' : 'text-warn'}`}>{OFFER_DECISION_LABEL[cur.customer_reply.reply.decision]}</span>
                      {cur.customer_reply.reply.summary && <span>{cur.customer_reply.reply.summary}</span>}
                      {cur.customer_reply.reply.counter_amount != null && <span>İstenen fiyat: <strong>{cur.customer_reply.reply.counter_amount.toLocaleString('tr-TR')} {cur.customer_reply.reply.counter_currency ?? ''}</strong>{cur.customer_reply.reply.counter_diff != null ? ` (teklifimizden ${Math.abs(cur.customer_reply.reply.counter_diff).toLocaleString('tr-TR')} ${cur.currency} ${cur.customer_reply.reply.counter_diff < 0 ? 'düşük' : 'yüksek'})` : ''}</span>}
                      {[['İstenen değişiklikler', cur.customer_reply.reply.requested_changes], ['Koşullar', cur.customer_reply.reply.conditions], ['Sorular', cur.customer_reply.reply.questions]].map(([title, items]) => (items as string[]).length > 0 && (
                        <span key={title as string}><span className="font-medium">{title as string}:</span><ul className="m-0 list-disc pl-5">{(items as string[]).map((x) => <li key={x}>{x}</li>)}</ul></span>
                      ))}
                      <span className="text-ink-3">Bu bir öneridir; maili Yazışmalar sekmesinden okuyup kararı aşağıdan siz işaretleyin.</span>
                    </>) : (<>
                      {cur.customer_reply.preview && <span className="line-clamp-3 text-ink-2">{cur.customer_reply.preview}</span>}
                      <Button variant="secondary" onClick={readReply} disabled={busy}>{busy ? 'Okunuyor…' : 'Yanıtı oku'}</Button>
                    </>)}
                  </div>
                )}
                <Button onClick={() => go('customer_accept', 'Müşteri teklifi onayladı olarak işaretlensin mi? İş Rezervasyon aşamasına geçer.')} disabled={busy}>Müşteri onayladı</Button>
                <Button variant="danger" onClick={() => go('customer_reject', 'Müşteri teklifi reddetti olarak işaretlensin mi?')} disabled={busy}>Müşteri reddetti</Button></>)
              : cur.status === 'accepted' ? <span className="text-sm text-ink-2">Müşteri onayladı{cur.decided_at ? ` · ${fmtDate(cur.decided_at)}` : ''}. Sıradaki adım rezervasyon.</span>
              : <span className="text-sm text-ink-2">Müşteri reddetti{cur.decided_at ? ` · ${fmtDate(cur.decided_at)}` : ''}. Yeni sürümle revize edebilirsiniz.</span>}
            {!closed && cur.id === latest.id && cur.status !== 'draft' && <Button variant="secondary" onClick={() => setMode('new')} disabled={busy}><Plus size={16} aria-hidden /> Yeni sürüm oluştur</Button>}
          </div>
        </Card>
        {cur.id === latest.id && cur.status === 'accepted' && !closed && <BookingRequestCard shipmentId={id} onSent={onChanged} />}
        {cur.id === latest.id && cur.status === 'accepted' && !closed && cur.customer_reply && (
          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle>Müşteriye ara yanıt</SectionTitle>
              {ackOpen ? <ReplyComposer mailId={cur.customer_reply.message_id} kind="offer_ack" onSent={() => { offers.reload(); onChanged() }} onClose={() => setAckOpen(false)} />
                : (<>
                  {cur.customer_reply.ack_sent_at
                    ? <span role="status" className="rounded-lg border border-ok bg-ok-bg px-3 py-2 text-sm text-ok">Ara yanıt gönderildi · {fmtDate(cur.customer_reply.ack_sent_at)}</span>
                    : <span className="text-sm text-ink-2">Müşteriyi bekletmemek için: onayına teşekkür eden ve uçuş ile teslim bilgisinin forwarder teyidi gelince paylaşılacağını söyleyen kısa bir yanıt. Tarih sözü vermez.</span>}
                  <div><Button variant="secondary" onClick={() => setAckOpen(true)}>{cur.customer_reply.ack_sent_at ? 'Yeniden gönder' : 'Ara yanıtı hazırla'}</Button></div>
                </>)}
            </div>
          </Card>
        )}
        <Card>
          <dl className="m-0 grid grid-cols-[120px_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-ink-2">Hazırlayan</dt><dd className="m-0">{cur.created_by_name ?? '—'} · {fmtDate(cur.created_at)}</dd>
            <dt className="text-ink-2">Onaylayan</dt><dd className="m-0">{cur.approved_by_name ? `${cur.approved_by_name} · ${fmtDate(cur.approved_at)}` : '—'}</dd>
            <dt className="text-ink-2">Gönderildi</dt><dd className="m-0">{fmtDate(cur.sent_at)}</dd>
            <dt className="text-ink-2">Geçerlilik</dt><dd className="m-0">{fmtDate(cur.valid_until)}</dd>
            {cur.revision_reason && (<><dt className="text-ink-2">Revizyon</dt><dd className="m-0">{cur.revision_reason}</dd></>)}
          </dl>
        </Card>
      </div>
    </div>
  )
}
