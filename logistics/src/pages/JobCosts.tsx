import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Pencil, Plus, Trash2 } from 'lucide-react'
import { CURRENCIES, CURRENCY_SYMBOL, QUOTE_KINDS, QUOTE_KIND_LABEL, type Currency, type QuoteKind, type QuoteStatus } from '@shared/offer'
import { formatMoney } from '@shared/calc'
import { ApiError, api, mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { fmtDate } from '@/lib/format'
import type { CostQuote, ShipmentDetail } from '@/lib/types'
import { FEE_BASES, FEE_BASIS_LABEL, type CostFee, type CostOption } from '@shared/costExtract'
import CostRequestCard from './CostRequestCard'
import ReminderButton from '@/components/ReminderButton'
import { Button, Card, EmptyState, ErrorState, LinkButton, Loading, SectionTitle, StatusPill } from '@/design/ui'

type Draft = { party_id: string; kind: QuoteKind; status: QuoteStatus; currency: Currency; amount: string; rate_per_kg: string; chargeable_kg: string
  carrier: string; routing: string; transit_time: string; valid_until: string; notes: string }
const s = (n: number | null | undefined) => (n == null ? '' : String(n))
const toNum = (v: string) => Number(v.trim().replace(',', '.'))

export function money(amount: number | null, currency: string) {
  return amount == null ? '—' : formatMoney(Number(amount), CURRENCY_SYMBOL[currency as Currency] ?? `${currency} `)
}

function QuoteForm({ detail, quote, presetPartyId, onDone, onCancel }: { detail: ShipmentDetail; quote?: CostQuote; presetPartyId?: string; onDone: () => void; onCancel: () => void }) {
  const parties = useAsync(() => api.parties(), [])
  const [d, setD] = useState<Draft>(() => ({
    party_id: quote?.party_id ?? presetPartyId ?? '', kind: quote?.kind ?? (detail.shipment.delivery_mode === 'vessel' && presetPartyId ? 'dob' : 'airfreight'),
    status: quote ? (quote.status === 'requested' ? 'received' : quote.status) : 'requested', currency: quote?.currency ?? 'USD',
    amount: s(quote?.amount), rate_per_kg: s(quote?.rate_per_kg), chargeable_kg: s(quote?.chargeable_kg ?? (detail.weight.chargeable_kg || null)),
    carrier: quote?.carrier ?? '', routing: quote?.routing ?? '', transit_time: quote?.transit_time ?? '', valid_until: quote?.valid_until?.slice(0, 10) ?? '', notes: quote?.notes ?? '',
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [copied, setCopied] = useState(false)
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))
  const request = useAsync(() => (d.status === 'requested' ? api.costRequest(detail.shipment.id, d.kind) : Promise.resolve(null)), [d.status, d.kind])
  // Yalnız müşteri olan taraflardan maliyet sorulmaz.
  const list = (parties.data?.parties ?? []).filter((p) => p.id === d.party_id || (p.is_active && p.roles.some((r) => r !== 'customer')))
  const calc = d.rate_per_kg && d.chargeable_kg && Number.isFinite(toNum(d.rate_per_kg) * toNum(d.chargeable_kg)) ? Math.round(toNum(d.rate_per_kg) * toNum(d.chargeable_kg) * 100) / 100 : null

  async function save() {
    setSaving(true); setError(null)
    try {
      const received = d.status === 'received'
      const body = { ...d, amount: received ? d.amount : '', rate_per_kg: received ? d.rate_per_kg : '', chargeable_kg: d.kind === 'airfreight' ? d.chargeable_kg : '', selected: quote?.selected && received }
      if (quote) await api.updateQuote(quote.id, body); else await api.createQuote(detail.shipment.id, body)
      onDone()
    } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Kaydedilemedi')); setSaving(false) }
  }
  async function copy() {
    if (!request.data) return
    try { await navigator.clipboard.writeText(`${request.data.subject}\n\n${request.data.body}`); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* pano izni yok */ }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h2 id="quote-form-title" className="m-0 text-lg font-semibold">{quote ? 'Maliyeti düzenle' : 'Maliyet sor / ekle'}</h2>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="qf-party" className="label">Taraf</label>
          <select id="qf-party" className="field" required disabled={!!quote} value={d.party_id} onChange={(e) => set({ party_id: e.target.value })}>
            <option value="">{parties.status === 'loading' && !parties.data ? 'Yükleniyor…' : 'Seçin'}</option>
            {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {!quote && <span className="hint">Listede yoksa Taraflar sayfasından ekleyin.</span>}
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="qf-kind" className="label">Tür</label>
          <select id="qf-kind" className="field" value={d.kind} onChange={(e) => set({ kind: e.target.value as QuoteKind })}>
            {QUOTE_KINDS.map((k) => <option key={k} value={k}>{QUOTE_KIND_LABEL[k]}</option>)}
          </select>
        </div>
      </div>
      <div role="radiogroup" aria-label="Durum" className="flex flex-wrap gap-2">
        {([['requested', 'Sorgu gönderildi, yanıt bekleniyor'], ['received', 'Yanıt geldi'], ['declined', 'Fiyat vermedi']] as const).map(([k, label]) => (
          <label key={k} className={`flex min-h-[36px] cursor-pointer items-center gap-2 rounded-lg px-3 text-[13px] font-medium ${d.status === k ? 'border-2 border-brand bg-brand-50 text-brand' : 'border border-line-strong bg-surface text-ink-2'}`}>
            <input type="radio" name="qf-status" className="sr-only" checked={d.status === k} onChange={() => set({ status: k })} />{label}
          </label>
        ))}
      </div>

      {d.status === 'requested' && (
        <div className="flex flex-col gap-2 rounded-[10px] border border-line bg-subtle p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold">Sorgu metni</span>
            <Button variant="secondary" onClick={copy} disabled={!request.data}>{copied ? <><Check size={15} aria-hidden /> Kopyalandı</> : <><Copy size={15} aria-hidden /> Kopyala</>}</Button>
          </div>
          {request.data ? <pre className="m-0 max-h-56 overflow-auto whitespace-pre-wrap font-mono text-[12.5px] text-ink-2">{`Konu: ${request.data.subject}\n\n${request.data.body}`}</pre>
            : <span className="text-sm text-ink-2">{request.status === 'error' ? 'Metin üretilemedi.' : 'Hazırlanıyor…'}</span>}
          <span className="hint">E-posta gönderimi henüz sistemde yok; metni kopyalayıp kendi postanızdan gönderin. Gemi adı metne yazılmaz.</span>
        </div>
      )}

      {d.status === 'received' && (
        <>
          <div className="grid gap-3.5 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="qf-cur" className="label">Para birimi</label>
              <select id="qf-cur" className="field" value={d.currency} onChange={(e) => set({ currency: e.target.value as Currency })}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select>
            </div>
            {d.kind === 'airfreight' && (
              <>
                <div className="flex flex-col gap-1.5"><label htmlFor="qf-rate" className="label">Kg fiyatı</label><input id="qf-rate" inputMode="decimal" className="field text-right" value={d.rate_per_kg} onChange={(e) => set({ rate_per_kg: e.target.value })} /></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="qf-kg" className="label">Ücrete esas (kg)</label><input id="qf-kg" inputMode="decimal" className="field text-right" value={d.chargeable_kg} onChange={(e) => set({ chargeable_kg: e.target.value })} /></div>
              </>
            )}
            <div className="flex flex-col gap-1.5">
              <label htmlFor="qf-amt" className="label">Toplam maliyet</label>
              <input id="qf-amt" inputMode="decimal" className="field text-right" required value={d.amount} onChange={(e) => set({ amount: e.target.value })} />
              {d.kind === 'airfreight' && calc != null && s(calc) !== d.amount.replace(',', '.') && (
                <button type="button" className="text-left text-xs font-semibold text-brand underline" onClick={() => set({ amount: String(calc) })}>Kg × fiyat = {money(calc, d.currency)} — uygula</button>
              )}
            </div>
          </div>
          <div className="grid gap-3.5 sm:grid-cols-2">
            {d.kind === 'airfreight' && <div className="flex flex-col gap-1.5"><label htmlFor="qf-car" className="label">Havayolu</label><input id="qf-car" className="field" value={d.carrier} onChange={(e) => set({ carrier: e.target.value })} placeholder="Örn. TK" /></div>}
            {d.kind === 'airfreight' && <div className="flex flex-col gap-1.5"><label htmlFor="qf-rt" className="label">Rota / uçuş</label><input id="qf-rt" className="field" value={d.routing} onChange={(e) => set({ routing: e.target.value })} placeholder="Örn. IST–DSS direkt, her gün" /></div>}
            <div className="flex flex-col gap-1.5"><label htmlFor="qf-tt" className="label">Süre</label><input id="qf-tt" className="field" value={d.transit_time} onChange={(e) => set({ transit_time: e.target.value })} placeholder="Örn. 2–3 gün" /></div>
            <div className="flex flex-col gap-1.5"><label htmlFor="qf-val" className="label">Geçerlilik</label><input id="qf-val" type="date" className="field" value={d.valid_until} onChange={(e) => set({ valid_until: e.target.value })} /></div>
          </div>
        </>
      )}
      <div className="flex flex-col gap-1.5"><label htmlFor="qf-notes" className="label">Not</label><textarea id="qf-notes" rows={2} className="field py-2.5" value={d.notes} onChange={(e) => set({ notes: e.target.value })} placeholder="Örn. AWB ücreti dahil, depolama 7 gün ücretsiz" /></div>
      {error && <ErrorState message={error.message} details={error.details} />}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel} disabled={saving}>Vazgeç</Button>
        <Button type="submit" disabled={saving || !d.party_id}>{saving ? 'Kaydediliyor…' : 'Kaydet'}</Button>
      </div>
    </form>
  )
}

const STATUS: Record<QuoteStatus, { kind: 'ext' | 'done' | 'bad'; label: string }> = {
  requested: { kind: 'ext', label: 'Yanıt bekleniyor' }, received: { kind: 'done', label: 'Alındı' }, declined: { kind: 'bad', label: 'Fiyat vermedi' },
}

/** İş detayı · Maliyet sekmesi: acentalardan istenen ve alınan alış fiyatları; teklife girecek olanlar seçilir. */
export default function JobCosts({ detail, presetPartyId, onChanged }: { detail: ShipmentDetail; presetPartyId?: string; onChanged: () => void }) {
  const id = detail.shipment.id
  const q = useAsync(() => api.quotes(id), [id])
  const [form, setForm] = useState<{ quote?: CostQuote; presetPartyId?: string } | null>(presetPartyId ? { presetPartyId } : null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (form && !el.open) el.showModal()
    if (!form && el.open) el.close()
  }, [form])
  const quotes = q.data?.quotes ?? []
  const groups = useMemo(() => QUOTE_KINDS.map((k) => ({ kind: k, rows: quotes.filter((x) => x.kind === k) })).filter((g) => g.rows.length > 0), [quotes])
  const selectedTotals = useMemo(() => {
    const m = new Map<string, number>()
    for (const x of quotes) if (x.selected && x.amount != null) m.set(x.currency, (m.get(x.currency) ?? 0) + Number(x.amount))
    return [...m.entries()]
  }, [quotes])
  const done = () => { setForm(null); q.reload(); onChanged() }

  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key); setError(null)
    try { await fn(); q.reload(); onChanged() } catch (e) { setError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'İşlem başarısız') } finally { setBusy(null) }
  }
  // Forwarder yanıtındaki öneri formda dolu açılır; kullanıcı kontrol edip kaydedince maliyet kaydına yazılır.
  // opt verilirse fiyat tablosundaki o havayolu seçeneği, verilmezse mailde yazan toplam kullanılır.
  const review = (x: CostQuote, opt?: CostOption) => {
    const g = x.reply?.suggestion
    if (!g) return
    const note = [g.currency && !(CURRENCIES as readonly string[]).includes(g.currency) ? `Para birimi ${g.currency} listede yok; elle seçin` : null, !opt && g.includes?.length ? `All-in; kapsam: ${g.includes.join(', ')}` : null, opt?.breakdown ? `Hesap: ${opt.breakdown}` : null, opt?.frequency ? `Sefer: ${opt.frequency}` : null, g.notes, ...g.uncertain].filter(Boolean).join(' · ').slice(0, 900)
    setForm({ quote: { ...x, amount: opt ? opt.total : g.amount, currency: ((CURRENCIES as readonly string[]).includes(g.currency ?? '') ? g.currency as Currency : x.currency), rate_per_kg: opt ? opt.rate_per_kg : g.rate_per_kg, chargeable_kg: g.chargeable_kg ?? x.chargeable_kg,
      carrier: opt ? opt.carrier : g.carrier, routing: opt ? opt.routing : g.routing, transit_time: opt ? opt.transit_time : g.transit_time, valid_until: g.valid_until, notes: note || null } })
  }
  const feeBlock = (x: CostQuote) => {
    const g = x.reply!.suggestion!
                                        const seen = new Set<string>()
                                        const fees = [...(g.common_fees ?? []), ...g.options.flatMap((o) => o.fees ?? [])].filter((f) => f.unit_key !== undefined && !seen.has(`${f.label}|${f.unit_key}`) && !!seen.add(`${f.label}|${f.unit_key}`))
                                        if (fees.length === 0) return null
                                        return (
                                          <details className="rounded-md border border-brand-100 bg-surface px-2.5 py-1.5" open={fees.some((f) => f.basis === 'unknown')}>
                                            <summary className="cursor-pointer text-[12.5px] font-semibold">Ücret kalemleri ve neye göre çarpıldıkları ({fees.length})</summary>
                                            <span className="mt-1.5 flex flex-col gap-1">
                                              {fees.map((f) => (
                                                <label key={`${f.label}|${f.unit_key}`} className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                                                  <span><strong className="font-medium">{f.label}</strong> <span className="tabular-nums">{f.amount}</span> <span className="text-ink-3">{f.unit ?? '(birim yazılmamış)'}</span></span>
                                                  <select aria-label={`${f.label} neye göre çarpılsın`} className={`field h-8 w-auto py-0 text-[12.5px] ${f.basis === 'unknown' ? 'border-warn' : ''}`} value={f.basis} disabled={busy === x.id} onChange={(e) => teach(x, f, e.target.value)}>
                                                    {FEE_BASES.map((b) => <option key={b} value={b}>{FEE_BASIS_LABEL[b]}</option>)}
                                                  </select>
                                                </label>
                                              ))}
                                              <span className="text-[12px] text-ink-3">Bir seçimi değiştirdiğinizde aynı birim yazan tüm ücretler için hatırlanır ve toplamlar yeniden hesaplanır. Tedarikçi başına ücretler {g.suppliers ?? 1} toplama adresiyle çarpılır.</span>
                                            </span>
                                          </details>
                                        )
  }
  const saveConsignee = async (x: CostQuote) => {
    try { await mailApi.applyConsignee(x.reply!.message_id); window.alert(`Consignee bilgisi ${x.party.name} kaydına işlendi.`) }
    catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.details?.length && window.confirm(`${x.party.name} kaydında başka bir consignee bloğu var. Üzerine yazılsın mı?`)) {
        try { await mailApi.applyConsignee(x.reply!.message_id, true) } catch (e2) { window.alert(e2 instanceof ApiError ? e2.message : 'Kaydedilemedi') }
      } else window.alert(e instanceof ApiError ? e.message : 'Kaydedilemedi')
    }
  }
  // "Öğretme": bir birimin neye göre çarpılacağı seçilince kuruluş için hatırlanır ve toplamlar yeniden hesaplanır (token harcamaz).
  const teach = (x: CostQuote, f: CostFee, basis: string) => act(x.id, () => mailApi.setFeeRule(f.unit ?? '', basis))
  const readReply = (x: CostQuote) => act(x.id, () => mailApi.readCost(x.reply!.message_id))
  const toggle = (x: CostQuote) => act(x.id, () => api.updateQuote(x.id, { ...x, selected: !x.selected }))
  const remove = (x: CostQuote) => { if (window.confirm(`${x.party.name} · ${QUOTE_KIND_LABEL[x.kind]} maliyet kaydı silinsin mi?`)) void act(x.id, () => api.deleteQuote(x.id)) }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="m-0 max-w-2xl text-sm text-ink-2">Acentalardan istediğiniz ve aldığınız alış fiyatları. Teklife girecek olanları seçin; satış fiyatını Teklif sekmesinde siz belirlersiniz.</p>
        <Button onClick={() => setForm({})}><Plus size={16} aria-hidden /> Maliyet sor / ekle</Button>
      </div>
      <CostRequestCard shipmentId={detail.shipment.id} onSent={() => { q.reload(); onChanged() }} />
      {detail.shipment.delivery_mode === 'vessel' && <CostRequestCard kind="dob" shipmentId={detail.shipment.id} onSent={() => { q.reload(); onChanged() }} />}
      {error && <p role="alert" className="m-0 text-sm text-bad">{error}</p>}
      {q.status === 'error' && <ErrorState message={q.error.message} onRetry={q.reload} />}
      {q.status === 'loading' && !q.data ? <Loading />
        : quotes.length === 0 && q.status !== 'error' ? (
          <EmptyState title="Henüz maliyet yok" desc="Forwarder ve varış acentasına sorgu gönderin; yanıt gelince tutarı buraya girin."
            action={<Button onClick={() => setForm({})}>Maliyet sor / ekle</Button>} />
        ) : (
          <>
            {groups.map((g) => (
              <Card key={g.kind} pad="p-0" className="overflow-hidden">
                <div className="px-5 pb-2 pt-4"><SectionTitle>{QUOTE_KIND_LABEL[g.kind]}</SectionTitle></div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] border-collapse text-sm">
                    <thead><tr className="text-left text-xs font-semibold text-ink-3">
                      <th scope="col" className="px-5 py-2">Taraf</th><th scope="col" className="px-5 py-2">Ayrıntı</th><th scope="col" className="px-5 py-2 text-right">Maliyet</th>
                      <th scope="col" className="px-5 py-2">Durum</th><th scope="col" className="px-5 py-2">Teklife</th><th scope="col" className="px-5 py-2"><span className="sr-only">İşlem</span></th>
                    </tr></thead>
                    <tbody>{g.rows.map((x) => (
                      <tr key={x.id} className={`border-t border-line align-top ${x.selected ? 'bg-brand-50' : ''}`}>
                        <th scope="row" className="px-5 py-3 text-left font-semibold">{x.party.name}</th>
                        <td className="px-5 py-3 text-ink-2">
                          {[x.carrier, x.routing].filter(Boolean).join(' · ') || (x.status === 'requested' ? `Soruldu: ${fmtDate(x.requested_at)}` : '—')}
                          {x.rate_per_kg != null && <span className="block text-[13px]">{money(Number(x.rate_per_kg), x.currency)}/kg{x.chargeable_kg != null ? ` × ${Number(x.chargeable_kg)} kg` : ''}</span>}
                          {x.transit_time && <span className="block text-[13px]">Süre: {x.transit_time}</span>}
                          {x.valid_until && <span className="block text-[13px]">Geçerlilik: {fmtDate(x.valid_until)}</span>}
                          {x.notes && <span className="block text-[13px] text-ink-3">{x.notes}</span>}
                          {x.status === 'requested' && x.reply && (
                            <span className="mt-1.5 flex flex-col gap-1 rounded-lg border border-brand-100 bg-brand-50 px-3 py-2 text-[13px] text-ink">
                              <span className="font-semibold">Yanıt geldi{x.reply.from_email ? ` · ${x.reply.from_email}` : ''}{x.reply.received_at ? ` · ${fmtDate(x.reply.received_at)}` : ''}</span>
                              {x.reply.suggestion ? (
                                x.reply.suggestion.declined ? <span>Karşı taraf fiyat veremeyeceğini yazmış görünüyor.</span>
                                  : (x.reply.suggestion.options ?? []).length > 0 ? (
                                    <span className="flex flex-col gap-1.5">
                                      <span className="text-ink-2">Mailde {x.reply.suggestion.options.length} seçenek var. Toplamlar {x.reply.suggestion.chargeable_kg ?? '?'} kg üzerinden sistemde hesaplandı (navlun + yakıt + hat ücretleri + diğer ücretler).</span>
                                      <span className="overflow-x-auto">
                                        <table className="w-full min-w-[460px] border-collapse text-[12.5px]">
                                          <thead><tr className="text-left text-ink-3"><th scope="col" className="py-1 pr-3 font-medium">Havayolu</th><th scope="col" className="py-1 pr-3 font-medium">Rota · süre</th><th scope="col" className="py-1 pr-3 text-right font-medium">kg ücreti</th><th scope="col" className="py-1 pr-3 text-right font-medium">Toplam</th><th scope="col" className="py-1"><span className="sr-only">Seç</span></th></tr></thead>
                                          <tbody>{x.reply.suggestion.options.map((o, i) => (
                                            <tr key={i} className="border-t border-brand-100 align-top">
                                              <td className="py-1.5 pr-3 font-semibold">{o.carrier ?? '—'}</td>
                                              <td className="py-1.5 pr-3 text-ink-2">{[o.routing, o.transit_time].filter(Boolean).join(' · ') || '—'}{o.frequency ? <span className="block text-ink-3">Sefer: {o.frequency}</span> : null}</td>
                                              <td className="whitespace-nowrap py-1.5 pr-3 text-right tabular-nums">{o.rate_per_kg ?? '—'}{o.fsc_per_kg != null ? ` + ${o.fsc_per_kg}` : ''}</td>
                                              <td className="whitespace-nowrap py-1.5 pr-3 text-right font-semibold tabular-nums" title={o.breakdown}>{money(o.total, x.reply!.suggestion!.currency ?? x.currency)}</td>
                                              <td className="py-1"><button type="button" disabled={o.total == null} onClick={() => review(x, o)} className="cursor-pointer rounded-md border border-brand bg-surface px-2 py-1 text-[12px] font-semibold text-brand disabled:opacity-40">Kullan</button></td>
                                            </tr>))}</tbody>
                                        </table>
                                      </span>
                                      {x.reply.suggestion.uncertain.map((u) => <span key={u} className="text-warn">{u}</span>)}
                                      {feeBlock(x)}
                                    </span>
                                  )
                                  : x.reply.suggestion.has_price ? <span>Okunan: <strong>{x.reply.suggestion.amount?.toLocaleString('tr-TR')} {x.reply.suggestion.currency ?? x.currency}</strong>{x.reply.suggestion.amount_computed ? ' (hesaplandı)' : ' (mailde yazan toplam)'}{x.reply.suggestion.includes?.length ? <span className="block text-ink-2">Kapsam: {x.reply.suggestion.includes.join(' · ')}</span> : null}{(x.reply.suggestion.uncertain ?? []).map((u) => <span key={u} className="block text-warn">{u}</span>)}{x.reply.suggestion.rate_per_kg != null ? ` · ${x.reply.suggestion.rate_per_kg}/kg` : ''}{x.reply.suggestion.carrier ? ` · ${x.reply.suggestion.carrier}` : ''}{x.reply.suggestion.airport || x.reply.suggestion.clearance_time || x.reply.suggestion.latest_arrival ? <span className="block text-ink-2">{[x.reply.suggestion.airport ? `Havalimanı: ${x.reply.suggestion.airport}` : null, x.reply.suggestion.clearance_time ? `Gümrük süresi: ${x.reply.suggestion.clearance_time}` : null, x.reply.suggestion.latest_arrival ? `Havalimanına en geç varış: ${x.reply.suggestion.latest_arrival}` : null].filter(Boolean).join(' · ')}</span> : null}{feeBlock(x)}{x.reply.suggestion.consignee ? <span className="mt-1 flex flex-col gap-1 rounded-md border border-brand-100 bg-surface px-2.5 py-1.5"><span className="text-[12.5px] font-semibold">Consignee (AWB için)</span><span className="whitespace-pre-wrap text-[12.5px] text-ink-2">{x.reply.suggestion.consignee}</span><button type="button" onClick={() => saveConsignee(x)} className="cursor-pointer self-start rounded-md border border-brand bg-surface px-2 py-1 text-[12px] font-semibold text-brand">Acenta kaydına işle</button></span> : null}</span>
                                  : <span>Mailde fiyat bulunamadı; maili açıp elle girin.</span>
                              ) : <span className="text-ink-2">Fiyat henüz okunmadı.</span>}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-5 py-3 text-right font-semibold">{money(x.amount, x.currency)}</td>
                        <td className="px-5 py-3"><StatusPill kind={STATUS[x.status].kind}>{STATUS[x.status].label}</StatusPill></td>
                        <td className="px-5 py-3">
                          {x.status === 'received'
                            ? <Button variant={x.selected ? 'primary' : 'secondary'} aria-pressed={x.selected} disabled={busy === x.id} onClick={() => toggle(x)}>{x.selected ? <><Check size={15} aria-hidden /> Seçildi</> : 'Seç'}</Button>
                            : x.status === 'requested' ? (
                              <span className="flex flex-col items-start gap-1.5">
                                {x.reply?.suggestion?.has_price && (x.reply.suggestion.options ?? []).length === 0 ? <Button onClick={() => review(x)}>Öneriyi incele</Button>
                                  : x.reply && !x.reply.read ? <Button variant="secondary" disabled={busy === x.id} onClick={() => readReply(x)}>{busy === x.id ? 'Okunuyor…' : 'Maliyeti oku'}</Button>
                                  : <Button variant="secondary" onClick={() => setForm({ quote: x })}>Yanıt gir</Button>}
                                {!x.reply && <ReminderButton quoteId={x.id} />}
                                {x.reply?.read && <button type="button" disabled={busy === x.id} onClick={() => readReply(x)} className="cursor-pointer border-0 bg-transparent p-0 text-[12.5px] font-semibold text-brand underline disabled:opacity-40">{busy === x.id ? 'Okunuyor…' : 'Yeniden oku'}</button>}
                              </span>
                            ) : '—'}
                        </td>
                        <td className="px-5 py-3">
                          <span className="flex gap-1">
                            <button type="button" aria-label={`${x.party.name} maliyetini düzenle`} onClick={() => setForm({ quote: x })} className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-3 hover:bg-neutral-bg"><Pencil size={16} aria-hidden /></button>
                            <button type="button" aria-label={`${x.party.name} maliyetini sil`} disabled={busy === x.id} onClick={() => remove(x)} className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-3 hover:bg-neutral-bg disabled:opacity-40"><Trash2 size={16} aria-hidden /></button>
                          </span>
                        </td>
                      </tr>))}</tbody>
                  </table>
                </div>
              </Card>
            ))}
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-sm text-ink-2">Seçilen maliyetlerin toplamı</span>
                <span className="text-base font-bold">{selectedTotals.length ? selectedTotals.map(([c, a]) => money(a, c)).join(' + ') : 'Henüz seçim yok'}</span>
              </div>
              {selectedTotals.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                  <span className="text-sm text-ink-2">{detail.shipment.delivery_mode === 'vessel' && !quotes.some((x) => x.selected && (x.kind === 'dob' || x.kind === 'customs'))
                    ? 'Havayolu maliyeti seçildi. Gemi teslim (DOB) maliyeti henüz seçilmedi; teklifi şimdi açıp DOB satırını sonra da doldurabilirsiniz.'
                    : 'Seçili maliyetler teklif taslağına satır satır aktarılır; satış tutarını siz belirlersiniz.'}</span>
                  <LinkButton to={`/isler/${id}?sekme=teklif`}>Teklif taslağını aç</LinkButton>
                </div>
              )}
              {selectedTotals.length > 1 && <span className="hint mt-1 block">Farklı para birimleri ayrı gösterilir; kur henüz sistemde tanımlı değil.</span>}
            </Card>
          </>
        )}

      <dialog ref={dialog} onClose={() => setForm(null)} aria-labelledby="quote-form-title"
        className="max-h-[92vh] w-[min(94vw,680px)] overflow-y-auto rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40">
        {form && <div className="p-5"><QuoteForm key={form.quote?.id ?? 'new'} detail={detail} quote={form.quote} presetPartyId={form.presetPartyId} onDone={done} onCancel={() => setForm(null)} /></div>}
      </dialog>
    </div>
  )
}
