import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Check, Copy, Pencil, Plus, Trash2 } from 'lucide-react'
import {
  MILESTONE_FLOW, MILESTONE_KINDS, MILESTONE_LABEL, flowFromMilestones, hasStatusText, nextMilestone, renderPickupNotice, renderPodRequest, renderPreAlert,
  renderStatusUpdate, weightDiff, type MilestoneKind, type MsgContext,
} from '@shared/ops'
import { ApiError, api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { fmtDate, fmtKg } from '@/lib/format'
import type { OpsData, ShipmentDetail } from '@/lib/types'
import { Button, Card, EmptyState, ErrorState, Loading, SectionTitle } from '@/design/ui'
import BookingConfirmCard from './BookingConfirmCard'
import OpsMailBox from './OpsMailBox'
import OpsUpdatesCard from './OpsUpdatesCard'

const fmtWhen = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '—')
/** datetime-local alanı için yerel saat metni (YYYY-AA-GGTSS:DD). */
const toLocal = (iso: string | null | undefined) => {
  const d = iso ? new Date(iso) : new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const fromLocal = (v: string) => (v ? new Date(v).toISOString() : '')
const n2s = (n: number | null | undefined) => (n == null ? '' : String(n))

export function CopyBox({ title, msg, hint }: { title: string; msg: { subject: string; body: string }; hint?: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try { await navigator.clipboard.writeText(`${msg.subject}\n\n${msg.body}`); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* pano izni yok */ }
  }
  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-line bg-subtle p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-semibold">{title}</span>
        <Button variant="secondary" onClick={copy}>{copied ? <><Check size={15} aria-hidden /> Kopyalandı</> : <><Copy size={15} aria-hidden /> Kopyala</>}</Button>
      </div>
      <pre className="m-0 max-h-60 overflow-auto whitespace-pre-wrap font-mono text-[12.5px] text-ink-2">{`Konu: ${msg.subject}\n\n${msg.body}`}</pre>
      <span className="hint">{hint ?? 'E-posta gönderimi henüz sistemde yok; metni kopyalayıp kendi postanızdan gönderin.'}</span>
    </div>
  )
}

function Modal({ open, onClose, labelledBy, children, wide }: { open: boolean; onClose: () => void; labelledBy: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open && !el.open) el.showModal()
    if (!open && el.open) el.close()
  }, [open])
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby={labelledBy}
      className={`max-h-[92vh] ${wide ? 'w-[min(94vw,720px)]' : 'w-[min(94vw,520px)]'} overflow-y-auto rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40`}>
      {open && <div className="p-5">{children}</div>}
    </dialog>
  )
}

function F({ id, label, children, hint, className = '' }: { id: string; label: string; children: ReactNode; hint?: string; className?: string }) {
  return <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}><label htmlFor={id} className="label">{label}</label>{children}{hint && <span className="hint">{hint}</span>}</div>
}

function BookingForm({ shipmentId, ops, onDone, onCancel }: { shipmentId: string; ops: OpsData; onDone: () => void; onCancel: () => void }) {
  const b = ops.booking
  const parties = useAsync(() => api.parties(), [])
  const [d, setD] = useState(() => ({
    mode: b?.mode ?? 'air', forwarder_party_id: b?.forwarder_party_id ?? '', dest_agent_party_id: b?.dest_agent_party_id ?? '', mawb: b?.mawb ?? '', hawb: b?.hawb ?? '',
    carrier: b?.carrier ?? '', flight_no: b?.flight_no ?? '', flight_date: b?.flight_date?.slice(0, 10) ?? '', routing: b?.routing ?? '', warehouse: b?.warehouse ?? '',
    cutoff_at: b?.cutoff_at ? toLocal(b.cutoff_at) : '', tracking_no: b?.tracking_no ?? '', delivery_place: b?.delivery_place ?? '',
    booked_pieces: n2s(b?.booked_pieces ?? (ops.declared.pieces || null)), booked_weight_kg: n2s(b?.booked_weight_kg ?? (ops.declared.chargeable_kg || null)),
    weighed_pieces: n2s(b?.weighed_pieces), weighed_gross_kg: n2s(b?.weighed_gross_kg), weighed_chargeable_kg: n2s(b?.weighed_chargeable_kg), notes: b?.notes ?? '',
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const set = (patch: Partial<typeof d>) => setD((x) => ({ ...x, ...patch }))
  const all = parties.data?.parties ?? []
  const pick = (roles: string[], cur: string) => all.filter((p) => p.id === cur || (p.is_active && p.roles.some((r) => roles.includes(r))))
  const txt = (k: keyof typeof d, id: string, label: string, extra: { placeholder?: string; type?: string; num?: boolean; className?: string; hint?: string } = {}) => (
    <F id={id} label={label} hint={extra.hint} className={extra.className}>
      <input id={id} type={extra.type ?? 'text'} inputMode={extra.num ? 'decimal' : undefined} className={`field ${extra.num ? 'text-right' : ''}`} placeholder={extra.placeholder}
        value={d[k]} onChange={(e) => set({ [k]: e.target.value } as Partial<typeof d>)} />
    </F>
  )
  async function save() {
    setSaving(true); setError(null)
    try { await api.saveBooking(shipmentId, { ...d, cutoff_at: fromLocal(d.cutoff_at) }); onDone() } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Kaydedilemedi')); setSaving(false) }
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h2 id="bk-title" className="m-0 text-lg font-semibold">Rezervasyon ve tartı</h2>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <F id="bk-mode" label="Taşıma"><select id="bk-mode" className="field" value={d.mode} onChange={(e) => set({ mode: e.target.value as 'air' | 'courier' })}><option value="air">Havayolu</option><option value="courier">Kurye</option></select></F>
        <F id="bk-fwd" label={d.mode === 'air' ? 'Forwarder' : 'Kurye firması'}>
          <select id="bk-fwd" className="field" value={d.forwarder_party_id} onChange={(e) => set({ forwarder_party_id: e.target.value })}>
            <option value="">Seçin</option>{pick(['forwarder', 'courier'], d.forwarder_party_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </F>
        {d.mode === 'air' ? (<>
          {txt('mawb', 'bk-mawb', 'MAWB', { placeholder: '235-46137276' })}{txt('hawb', 'bk-hawb', 'HAWB')}
          {txt('carrier', 'bk-car', 'Havayolu', { placeholder: 'TK' })}{txt('flight_no', 'bk-fl', 'Uçuş no', { placeholder: 'TK0501' })}
          {txt('flight_date', 'bk-fd', 'Uçuş tarihi', { type: 'date' })}{txt('routing', 'bk-rt', 'Rota', { placeholder: 'IST–DSS direkt' })}
          {txt('warehouse', 'bk-wh', 'Ambar', { placeholder: 'İstanbul Havalimanı · THY' })}{txt('cutoff_at', 'bk-co', 'Cut-off', { type: 'datetime-local' })}
        </>) : txt('tracking_no', 'bk-trk', 'Takip numarası', { className: 'sm:col-span-2' })}
        <F id="bk-agent" label="Varış acentası">
          <select id="bk-agent" className="field" value={d.dest_agent_party_id} onChange={(e) => set({ dest_agent_party_id: e.target.value })}>
            <option value="">Seçin</option>{pick(['destination_agent', 'boat_agent', 'customs_broker'], d.dest_agent_party_id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </F>
        {txt('delivery_place', 'bk-dp', 'Teslim yeri', { placeholder: 'Örn. tersane / rıhtım' })}
      </div>
      <fieldset className="m-0 grid gap-3.5 rounded-[10px] border border-line bg-subtle p-3 sm:grid-cols-2">
        <legend className="px-1 text-[13px] font-semibold">Rezervasyondaki beyan</legend>
        {txt('booked_pieces', 'bk-bp', 'Kap', { num: true })}{txt('booked_weight_kg', 'bk-bw', 'Ağırlık (kg)', { num: true })}
      </fieldset>
      <fieldset className="m-0 grid gap-3.5 rounded-[10px] border border-line bg-subtle p-3 sm:grid-cols-3">
        <legend className="px-1 text-[13px] font-semibold">Ambar tartısı</legend>
        {txt('weighed_pieces', 'bk-wp', 'Kap', { num: true })}{txt('weighed_gross_kg', 'bk-wg', 'Brüt (kg)', { num: true })}{txt('weighed_chargeable_kg', 'bk-wc', 'Ücrete esas (kg)', { num: true })}
        <span className="hint sm:col-span-3">Ambardan tartı gelince doldurun; teklifle fark varsa sistem uyarır.</span>
      </fieldset>
      <F id="bk-notes" label="Not"><textarea id="bk-notes" rows={2} className="field py-2.5" value={d.notes} onChange={(e) => set({ notes: e.target.value })} /></F>
      {error && <ErrorState message={error.message} details={error.details} />}
      <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onCancel} disabled={saving}>Vazgeç</Button><Button type="submit" disabled={saving}>{saving ? 'Kaydediliyor…' : 'Kaydet'}</Button></div>
    </form>
  )
}

function DispatchForm({ p, onDone, onCancel }: { p: OpsData['pickups'][number]; onDone: () => void; onCancel: () => void }) {
  const [d, setD] = useState({ pickup_at: p.pickup_at ? toLocal(p.pickup_at) : '', vehicle_plate: p.vehicle_plate ?? '', driver_name: p.driver_name ?? '', driver_phone: p.driver_phone ?? '' })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  async function save() {
    setSaving(true); setError(null)
    try { await api.saveDispatch(p.id, { ...d, pickup_at: fromLocal(d.pickup_at) }); onDone() } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Kaydedilemedi')); setSaving(false) }
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h2 id="dp-title" className="m-0 text-lg font-semibold">{p.company ?? `Adres ${p.seq}`} · Toplama aracı</h2>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <F id="dp-at" label="Toplama zamanı"><input id="dp-at" type="datetime-local" className="field" value={d.pickup_at} onChange={(e) => setD({ ...d, pickup_at: e.target.value })} /></F>
        <F id="dp-pl" label="Araç plakası"><input id="dp-pl" className="field uppercase" value={d.vehicle_plate} onChange={(e) => setD({ ...d, vehicle_plate: e.target.value })} /></F>
        <F id="dp-dn" label="Şoför"><input id="dp-dn" className="field" value={d.driver_name} onChange={(e) => setD({ ...d, driver_name: e.target.value })} /></F>
        <F id="dp-dp" label="Şoför telefonu"><input id="dp-dp" inputMode="tel" className="field" value={d.driver_phone} onChange={(e) => setD({ ...d, driver_phone: e.target.value })} /></F>
      </div>
      <span className="hint">Şoför ve araç bilgisi arşivlenmez; iş kapanınca sistemden silinir.</span>
      {error && <ErrorState message={error.message} details={error.details} />}
      <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onCancel} disabled={saving}>Vazgeç</Button><Button type="submit" disabled={saving}>{saving ? 'Kaydediliyor…' : 'Kaydet'}</Button></div>
    </form>
  )
}

function KV({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="m-0 grid grid-cols-[120px_1fr] gap-x-3 gap-y-2 text-sm">{rows.map(([k, v]) => (<div key={k} className="contents"><dt className="text-ink-2">{k}</dt><dd className="m-0 break-words">{v}</dd></div>))}</dl>
}

/** İş detayı · Operasyon sekmesi: zaman çizelgesi, rezervasyon, tartı, toplama aracı ve hazır bildirim metinleri. */
export default function JobOps({ detail, onChanged }: { detail: ShipmentDetail; onChanged: () => void }) {
  const s = detail.shipment
  const o = useAsync(() => api.ops(s.id), [s.id])
  const [modal, setModal] = useState<{ kind: 'booking' } | { kind: 'dispatch'; pickupId: string } | null>(null)
  const [adding, setAdding] = useState(false)
  const [mk, setMk] = useState<MilestoneKind | ''>('')
  const [mAt, setMAt] = useState('')
  const [mNote, setMNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [notify, setNotify] = useState<{ kind: MilestoneKind; at: string | null; note: string | null } | null>(null)
  const [tpl, setTpl] = useState<'prealert' | 'pod' | string | null>(null)

  const ops = o.data
  const vessel = s.delivery_mode === 'vessel'
  const flow = useMemo(() => flowFromMilestones((ops?.milestones ?? []).map((m) => ({ kind: m.kind, occurred_at: m.occurred_at }))), [ops])
  const suggested = useMemo(() => nextMilestone(flow.done, vessel), [flow, vessel])
  const ctx: MsgContext | null = useMemo(() => {
    if (!ops) return null
    const b = ops.booking
    return {
      reference: s.reference, customer_ref: s.customer_ref, vessel_name: s.vessel_name, dest_port: s.dest_port, dest_airport: s.dest_airport, mawb: b?.mawb ?? null,
      flight: b?.flight_no ?? b?.carrier ?? null, flight_date: b?.flight_date ?? null, pieces: b?.weighed_pieces ?? b?.booked_pieces ?? (ops.declared.pieces || null),
      weight_kg: b?.weighed_gross_kg ?? b?.booked_weight_kg ?? (ops.declared.gross_kg || null), consignee_block: s.consignee_block ?? b?.dest_agent?.consignee_block ?? null,
    }
  }, [ops, s])

  const preAlertMsg = useMemo(() => { if (!ctx) return { subject: '', body: '' }; const m = renderPreAlert(ctx); return { subject: m.subject, body: m.body } }, [ctx])
  if (o.status === 'loading' && !ops) return <Loading />
  if (!ops || !ctx) return <ErrorState message={o.error?.message ?? 'Operasyon bilgisi yüklenemedi'} onRetry={o.reload} />
  if (!ops.can_operate) {
    return <EmptyState title="Operasyon henüz başlamadı" desc={s.stage === 'iptal' ? 'Bu iş iptal edildi.' : 'Rezervasyon, toplama ve teslim adımları müşteri teklifi onayladıktan sonra burada takip edilir.'}
      action={s.stage !== 'iptal' ? <Link to={`/isler/${s.id}?sekme=teklif`} className="text-sm font-semibold text-brand">Teklif sekmesine git</Link> : undefined} />
  }
  const b = ops.booking
  const diff = weightDiff(ops.declared.chargeable_kg || null, ops.declared.pieces || null, b)
  const changed = () => { o.reload(); onChanged() }
  const done = () => { setModal(null); changed() }
  const openAdd = () => { setMk(suggested ?? 'note'); setMAt(toLocal(null)); setMNote(''); setError(null); setAdding(true) }

  async function addMilestone() {
    if (!mk) return
    setBusy(true); setError(null)
    try {
      const at = fromLocal(mAt)
      await api.addMilestone(s.id, { kind: mk, occurred_at: at, note: mNote })
      setNotify(hasStatusText(mk) ? { kind: mk, at: at || null, note: mNote.trim() || null } : null)
      setAdding(false); changed()
    } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Kaydedilemedi')) } finally { setBusy(false) }
  }
  async function removeMilestone(id: string, label: string) {
    if (!window.confirm(`"${label}" kaydı silinsin mi? İşin aşaması kalan kayıtlara göre yeniden belirlenir.`)) return
    setBusy(true); setError(null)
    try { await api.deleteMilestone(id); setNotify(null); changed() } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Silinemedi')) } finally { setBusy(false) }
  }
  async function assign(userId: string) {
    try { await api.setAssignee(s.id, userId || null); changed() } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Sorumlu değiştirilemedi')) }
  }
  const remaining = MILESTONE_FLOW.filter((m) => !flow.done.includes(m.kind) && (vessel || !m.vesselOnly))
  const dispatchPickup = modal?.kind === 'dispatch' ? ops.pickups.find((p) => p.id === modal.pickupId) : undefined

  return (
    <div className="flex flex-wrap items-start gap-6">
      <div className="flex min-w-0 flex-[999_1_520px] flex-col gap-5">
        <BookingConfirmCard shipmentId={s.id} onChanged={changed} />
        <OpsUpdatesCard shipmentId={s.id} onChanged={changed} />
        {!ops.accepted_offer && (
          <div role="status" className="flex items-start gap-2.5 rounded-xl border border-warn-line bg-warn-bg p-3.5 text-sm">
            <AlertTriangle size={18} aria-hidden className="mt-0.5 flex-none text-warn" />
            <span>Bu işte müşterinin onayladığı geçerli bir teklif yok (son sürüm reddedilmiş veya revizyon bekliyor olabilir). <Link to={`/isler/${s.id}?sekme=teklif`} className="font-semibold text-brand">Teklif sekmesi</Link></span>
          </div>
        )}
        <Card>
          <div className="flex flex-col gap-4">
            <SectionTitle right={!adding && s.stage !== 'kapandi' ? <Button onClick={openAdd}><Plus size={16} aria-hidden /> Adım ekle</Button> : undefined}>Zaman çizelgesi</SectionTitle>
            {adding && (
              <form className="flex flex-col gap-3 rounded-[10px] border border-line bg-subtle p-3.5" onSubmit={(e) => { e.preventDefault(); void addMilestone() }}>
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <F id="ms-kind" label="Ne oldu?">
                    <select id="ms-kind" className="field" value={mk} onChange={(e) => setMk(e.target.value as MilestoneKind)}>
                      {MILESTONE_KINDS.filter((k) => vessel || !MILESTONE_FLOW.find((m) => m.kind === k)?.vesselOnly).map((k) => <option key={k} value={k}>{MILESTONE_LABEL[k]}{k === suggested ? ' (sıradaki)' : ''}</option>)}
                    </select>
                  </F>
                  <F id="ms-at" label="Ne zaman?"><input id="ms-at" type="datetime-local" className="field" required value={mAt} max={toLocal(new Date(Date.now() + 3_600_000).toISOString())} onChange={(e) => setMAt(e.target.value)} /></F>
                </div>
                <F id="ms-note" label="Açıklama" hint={mk === 'note' || mk === 'problem' ? 'Bu kayıt için zorunlu' : 'İsteğe bağlı; müşteri bildirimine eklenir'}>
                  <textarea id="ms-note" rows={2} className="field py-2.5" value={mNote} onChange={(e) => setMNote(e.target.value)} />
                </F>
                {error && <ErrorState message={error.message} details={error.details} />}
                <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setAdding(false)} disabled={busy}>Vazgeç</Button><Button type="submit" disabled={busy || !mk}>{busy ? 'Kaydediliyor…' : 'Kaydet'}</Button></div>
              </form>
            )}
            {!adding && error && <ErrorState message={error.message} details={error.details} />}
            {notify && renderStatusUpdate(notify.kind, ctx, notify.at, notify.note) && (
              <OpsMailBox shipmentId={s.id} target="customer" kind="status_update" title={`Müşteriye durum bildirimi · ${MILESTONE_LABEL[notify.kind]}`} attach={notify.kind === 'pod_received'}
                msg={renderStatusUpdate(notify.kind, ctx, notify.at, notify.note)!} msgEn={renderStatusUpdate(notify.kind, ctx, notify.at, notify.note, 'en')} />
            )}
            {ops.milestones.length === 0 && !adding ? <p className="m-0 text-sm text-ink-2">Henüz kayıt yok. İlk adım: rezervasyon.</p> : (
              <ol className="m-0 flex list-none flex-col p-0">
                {ops.milestones.map((m) => (
                  <li key={m.id} className="grid grid-cols-[18px_1fr_auto] gap-x-3 border-t border-line py-3 first:border-t-0 first:pt-0">
                    <span aria-hidden className={`mt-1.5 h-2.5 w-2.5 rounded-full ${m.kind === 'problem' ? 'bg-bad-dot' : m.kind === 'note' || m.kind === 'problem_resolved' ? 'bg-line-strong' : 'bg-brand'}`} />
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-sm font-semibold">{MILESTONE_LABEL[m.kind]}</span>
                      {m.note && <span className="whitespace-pre-wrap text-sm text-ink-2">{m.note}</span>}
                      <span className="text-[13px] text-ink-3">{fmtWhen(m.occurred_at)}{m.created_by_name ? ` · ${m.created_by_name}` : ''}</span>
                    </div>
                    <span className="flex items-start gap-1">
                    {hasStatusText(m.kind) && <button type="button" disabled={busy} onClick={() => setNotify({ kind: m.kind, at: m.occurred_at, note: m.note && !m.note.startsWith('Mailden okundu') ? m.note : null })}
                      className="mt-1 cursor-pointer rounded-md border border-line bg-surface px-2 py-1 text-[12px] font-semibold text-brand disabled:opacity-40">Müşteriye bildir</button>}
                    <button type="button" aria-label={`${MILESTONE_LABEL[m.kind]} kaydını sil`} disabled={busy} onClick={() => removeMilestone(m.id, MILESTONE_LABEL[m.kind])}
                      className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-3 hover:bg-neutral-bg disabled:opacity-40"><Trash2 size={16} aria-hidden /></button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {remaining.length > 0 && s.stage !== 'kapandi' && (
              <div className="flex flex-col gap-1.5 border-t border-line pt-3">
                <span className="text-[11px] font-semibold tracking-wider text-ink-3">SIRADAKİ ADIMLAR</span>
                <span className="text-[13px] text-ink-3">{remaining.map((m) => m.label).join(' → ')}</span>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <div className="flex flex-col gap-3">
            <SectionTitle>Toplama</SectionTitle>
            {ops.pickups.length === 0 ? <p className="m-0 text-sm text-ink-2">Toplama adresi yok; Özet sekmesinden işi düzenleyip ekleyin.</p> : (
              <ul className="m-0 flex list-none flex-col p-0">
                {ops.pickups.map((p) => (
                  <li key={p.id} className="flex flex-col gap-2 border-t border-line py-3 first:border-t-0 first:pt-0">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-col gap-0.5 text-sm">
                        <span className="font-medium">{p.company ?? `Adres ${p.seq}`}</span>
                        <span className="text-ink-2">{[p.address, p.city, p.country].filter(Boolean).join(', ') || '—'}</span>
                        <span className="text-[13px] text-ink-3">{p.vehicle_plate || p.driver_name || p.pickup_at
                          ? `${fmtWhen(p.pickup_at)} · ${p.vehicle_plate ?? 'plaka yok'} · ${p.driver_name ?? 'şoför yok'}${p.driver_phone ? ` · ${p.driver_phone}` : ''}` : 'Araç bilgisi girilmedi'}</span>
                      </div>
                      <span className="flex flex-wrap gap-2">
                        <Button variant="secondary" onClick={() => setModal({ kind: 'dispatch', pickupId: p.id })}><Pencil size={15} aria-hidden /> Araç bilgisi</Button>
                        {(p.vehicle_plate || p.driver_name) && <Button variant="secondary" aria-expanded={tpl === p.id} onClick={() => setTpl(tpl === p.id ? null : p.id)}>Bildirim metni</Button>}
                      </span>
                    </div>
                    {tpl === p.id && <OpsMailBox shipmentId={s.id} target="customer" kind="status_update" title="Müşteriye toplama bildirimi" msg={renderPickupNotice(ctx, p)} msgEn={renderPickupNotice(ctx, p, 'en')} />}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>

        <Card>
          <div className="flex flex-col gap-3">
            <SectionTitle>Acentaya gidecek mailler</SectionTitle>
            <div className="flex flex-wrap gap-2">
              {vessel && <Button variant="secondary" aria-expanded={tpl === 'prealert'} onClick={() => setTpl(tpl === 'prealert' ? null : 'prealert')}>Pre-alert (varış acentasına)</Button>}
              <Button variant="secondary" aria-expanded={tpl === 'pod'} onClick={() => setTpl(tpl === 'pod' ? null : 'pod')}>POD talebi</Button>
            </div>
            {tpl === 'prealert' && <OpsMailBox shipmentId={s.id} target="dest_agent" kind="pre_alert" title="Pre-alert (varış acentasına)" msg={preAlertMsg} attach hint="AWB ve ticari belgeleri aşağıdan seçin; bu işin maillerine ek olarak gelmiş dosyalar listelenir. Eksik alanlar (…) rezervasyon girilince dolar." />}
            {tpl === 'pod' && <OpsMailBox shipmentId={s.id} target={vessel ? 'dest_agent' : 'forwarder'} kind="pod_request" title="POD talebi" msg={renderPodRequest(ctx)} />}
          </div>
        </Card>
      </div>

      <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-4">
        <Card className={flow.blocked ? 'border-bad' : ''}>
          <div className="flex flex-col gap-3">
            <SectionTitle>Durum</SectionTitle>
            <span className="text-sm text-ink-2">{flow.blocked ? 'Açık bir sorun var. Giderilince "Sorun giderildi" kaydı ekleyin.' : s.next_step ?? '—'}</span>
            <F id="op-asg" label="Sorumlu">
              <select id="op-asg" className="field" value={ops.assignee_user_id ?? ''} onChange={(e) => assign(e.target.value)}>
                <option value="">Atanmadı</option>{ops.users.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
              </select>
            </F>
          </div>
        </Card>
        <Card>
          <div className="flex flex-col gap-3">
            <SectionTitle right={<Button variant="secondary" onClick={() => setModal({ kind: 'booking' })}><Pencil size={15} aria-hidden /> {b ? 'Düzenle' : 'Gir'}</Button>}>Rezervasyon</SectionTitle>
            {!b ? <span className="text-sm text-ink-2">Rezervasyon bilgisi girilmedi.</span> : b.mode === 'courier' ? (
              <KV rows={[['Kurye', b.forwarder?.name ?? '—'], ['Takip no', b.tracking_no ?? '—'], ['Varış acentası', b.dest_agent?.name ?? '—'], ['Teslim yeri', b.delivery_place ?? '—']]} />
            ) : (
              <KV rows={[['Forwarder', b.forwarder?.name ?? '—'], ['MAWB', b.mawb ?? '—'], ['Uçuş', [b.flight_no ?? b.carrier, b.flight_date ? fmtDate(b.flight_date) : null, b.routing].filter(Boolean).join(' · ') || '—'],
                ['Ambar', b.warehouse ?? '—'], ['Cut-off', fmtWhen(b.cutoff_at)], ['Varış acentası', b.dest_agent?.name ?? '—'], ['Teslim yeri', b.delivery_place ?? '—']]} />
            )}
            {b?.notes && <p className="m-0 text-sm text-ink-2">{b.notes}</p>}
          </div>
        </Card>
        <Card className={diff.needs_revision ? 'border-warn-line' : ''}>
          <div className="flex flex-col gap-3">
            <SectionTitle>Kargo</SectionTitle>
            <KV rows={[
              ['Teklifteki', `${ops.declared.pieces} kap · ücrete esas ${fmtKg(ops.declared.chargeable_kg)}`],
              ['Rezervasyon', b?.booked_pieces || b?.booked_weight_kg ? `${b.booked_pieces ?? '?'} kap · ${b.booked_weight_kg != null ? fmtKg(Number(b.booked_weight_kg)) : '?'}` : '—'],
              ['Ambar tartısı', diff.has_weighing ? `${b?.weighed_pieces ?? '?'} kap · brüt ${b?.weighed_gross_kg != null ? fmtKg(Number(b.weighed_gross_kg)) : '?'} · ücrete esas ${b?.weighed_chargeable_kg != null ? fmtKg(Number(b.weighed_chargeable_kg)) : '?'}` : '—'],
            ]} />
            <span className={`text-sm ${diff.needs_revision ? 'font-semibold text-warn' : 'text-ink-2'}`}>{diff.summary}</span>
            {diff.needs_revision && <Link to={`/isler/${s.id}?sekme=teklif`} className="text-sm font-semibold text-brand">Teklifi revize et</Link>}
          </div>
        </Card>
      </div>

      <Modal open={modal?.kind === 'booking'} onClose={() => setModal(null)} labelledBy="bk-title" wide>
        <BookingForm shipmentId={s.id} ops={ops} onDone={done} onCancel={() => setModal(null)} />
      </Modal>
      <Modal open={!!dispatchPickup} onClose={() => setModal(null)} labelledBy="dp-title">
        {dispatchPickup && <DispatchForm key={dispatchPickup.id} p={dispatchPickup} onDone={done} onCancel={() => setModal(null)} />}
      </Modal>
    </div>
  )
}
