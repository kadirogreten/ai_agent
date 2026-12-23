import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { AlertCircle, Check, ChevronRight, Pencil, Trash2 } from 'lucide-react'
import { ApiError, api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Button, Card, ErrorState, LinkButton, Loading, SectionTitle, StageBar, StatusPill } from '@/design/ui'
import JobCosts from './JobCosts'
import JobOffer from './JobOffer'
import JobOps from './JobOps'
import JobDocs from './JobDocs'
import JobThreads from './JobThreads'
import ModaltransPanel from './ModaltransPanel'
import JobOverview from './JobOverview'
import { dueLabel, fmtDate, fmtKg, routeLabel, serviceLabel, stageIndex, statusOf } from '@/lib/format'

function KV({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="m-0 grid grid-cols-[130px_1fr] gap-x-3 gap-y-2 text-sm">
      {rows.map(([k, v]) => (<div key={k} className="contents"><dt className="text-ink-2">{k}</dt><dd className="m-0">{v}</dd></div>))}
    </dl>
  )
}

/** İş detayı — Faz 1: Özet sekmesi. Operasyon, Teklif, Belgeler, Yazışmalar sekmeleri Faz 2–3'te eklenecek. */
export default function JobDetail() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const [sp, setSp] = useSearchParams()
  const TABS = ['ozet', 'maliyet', 'teklif', 'operasyon', 'belgeler', 'yazismalar'] as const
  const tab = TABS.find((t) => t === sp.get('sekme')) ?? 'ozet'
  const d = useAsync(() => api.shipment(id), [id])
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (confirming && !el.open) el.showModal()
    if (!confirming && el.open) el.close()
  }, [confirming])

  async function remove() {
    setDeleting(true); setDeleteError(null)
    try {
      await api.deleteShipment(id)
      nav('/isler', { replace: true })
    } catch (e) {
      setDeleteError(e instanceof ApiError ? e.message : 'İş silinemedi')
      setDeleting(false)
    }
  }

  if (d.status === 'loading' && !d.data) return <Loading />
  if (!d.data) return <ErrorState message={d.error?.message ?? 'İş yüklenemedi'} onRetry={d.reload} />
  const { shipment: s, pickups, packages, items, checklist, weight } = d.data
  const missing = checklist.filter((c) => !c.ok)
  const closed = s.stage === 'kapandi' || s.stage === 'iptal'

  return (
    <>
      <nav aria-label="Konum" className="flex items-center gap-1.5 text-[13px] text-ink-3">
        <Link to="/isler" className="text-ink-2 no-underline hover:text-brand">İşler</Link>
        <ChevronRight size={14} aria-hidden /><span className="font-medium text-ink">{s.reference}</span>
      </nav>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="m-0 text-2xl font-bold tracking-tight">{s.reference}{s.vessel_name ? ` · ${s.vessel_name}` : ''}</h1>
          <StatusPill kind={statusOf(s)} />
          <div className="ml-auto flex flex-wrap gap-2">
            {!closed && <LinkButton to={`/isler/${s.id}/duzenle`} variant="secondary"><Pencil size={15} aria-hidden /> Düzenle</LinkButton>}
            <Button variant="danger" onClick={() => { setDeleteError(null); setConfirming(true) }}><Trash2 size={15} aria-hidden /> Sil</Button>
          </div>
        </div>
        <p className="m-0 text-[15px] text-ink-2">
          {s.customer?.name ?? 'Müşteri belirtilmedi'} · {routeLabel(s)} · {serviceLabel(s.service_type)} · {dueLabel(s)}
        </p>
      </div>
      <dialog ref={dialog} onClose={() => setConfirming(false)} aria-labelledby="del-title"
        className="w-[min(92vw,440px)] rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40">
        <div className="flex flex-col gap-3 p-5">
          <h2 id="del-title" className="m-0 text-lg font-semibold">{s.reference} silinsin mi?</h2>
          <p className="m-0 text-sm text-ink-2">İş; toplama adresleri, paketleri, maliyet kayıtları, teklifleri ve operasyon kayıtlarıyla birlikte kalıcı olarak silinir. Bu işlem geri alınamaz.</p>
          {deleteError && <p role="alert" className="m-0 text-sm text-bad">{deleteError}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={deleting}>Vazgeç</Button>
            <Button variant="danger" onClick={remove} disabled={deleting}>{deleting ? 'Siliniyor…' : 'Kalıcı olarak sil'}</Button>
          </div>
        </div>
      </dialog>
      <Card pad="px-4 py-3.5"><StageBar current={stageIndex(s.stage)} /></Card>

      <div role="tablist" aria-label="İş bölümleri" className="flex gap-1 overflow-x-auto border-b border-line">
        {([['ozet', 'Özet'], ['maliyet', 'Maliyet'], ['teklif', 'Teklif'], ['operasyon', 'Operasyon'], ['belgeler', 'Belgeler'], ['yazismalar', 'Yazışmalar']] as const).map(([k, label]) => (
          <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls="tab-panel"
            onClick={() => setSp(k === 'ozet' ? {} : { sekme: k }, { replace: true })}
            className={`-mb-px min-h-[42px] flex-none border-b-2 px-4 text-sm font-semibold ${tab === k ? 'border-brand text-brand' : 'border-transparent text-ink-2 hover:text-ink'}`}>{label}</button>
        ))}
      </div>
      <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="flex flex-col gap-6">
      {tab === 'maliyet' && <JobCosts detail={d.data} presetPartyId={sp.get('taraf') ?? undefined} onChanged={d.reload} />}
      {tab === 'teklif' && <JobOffer detail={d.data} onChanged={d.reload} />}
      {tab === 'operasyon' && <JobOps detail={d.data} onChanged={d.reload} />}
      {tab === 'belgeler' && <JobDocs detail={d.data} />}
      {tab === 'yazismalar' && <JobThreads detail={d.data} />}
      {tab === 'ozet' && (
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[999_1_520px] flex-col gap-5">
          <Card className={statusOf(s) === 'you' ? 'border-warn-line' : ''}>
            <div className="flex flex-col gap-2">
              <span className="text-[15px] font-semibold">Sıradaki adım</span>
              <span className="text-sm text-ink-2">{s.next_step ?? '—'}</span>
            </div>
          </Card>
          <JobOverview detail={d.data} />
          <ModaltransPanel detail={d.data} onChanged={d.reload} />

          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle>Talep</SectionTitle>
              <KV rows={[
                ['Müşteri', s.customer?.name ?? '—'], ['Müşteri referansı', s.customer_ref ?? '—'], ['Gemi', s.vessel_name ?? '—'],
                ['Teslim', s.delivery_mode === 'vessel' ? `Gemiye teslim · ${s.dest_port ?? '?'}` : 'Havalimanı teslim'],
                ['Varış havalimanı', s.dest_airport ?? '—'], ['Gemi ETA', fmtDate(s.vessel_eta)], ['Deadline', fmtDate(s.deadline)],
                ['Kargo türü', s.cargo_type === 'general' ? 'Genel kargo' : s.cargo_type === 'dg' ? 'Tehlikeli madde (DG)' : 'Belirtilmedi'],
                ['Rota', routeLabel(s)], ['İstiflenebilir', s.stackable == null ? 'Belirtilmedi' : s.stackable ? 'Evet' : 'Hayır'], ['Uçuş tercihi', s.flight_preference ?? '—'],
              ]} />
              {s.notes && <p className="m-0 text-sm text-ink-2">{s.notes}</p>}
            </div>
          </Card>

          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle>Toplama adresleri</SectionTitle>
              {pickups.length === 0 ? <p className="m-0 text-sm text-ink-2">Toplama adresi girilmedi.</p> : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {pickups.map((p) => (
                    <li key={p.id} className="flex flex-col gap-0.5 border-t border-line py-2.5 text-sm first:border-t-0 first:pt-0">
                      <span className="font-medium">{p.company ?? `Adres ${p.seq}`}</span>
                      <span className="text-ink-2">{p.city_limits_only ? `Açık adres yok — ${p.city ?? p.country ?? ''} şehir sınırları` : [p.address, p.city, p.country].filter(Boolean).join(', ') || '—'}</span>
                      <span className="text-[13px] text-ink-3">{p.ready_now ? 'Hazır' : p.ready_date ? `Hazır olma: ${fmtDate(p.ready_date)}` : 'Hazır bilgisi yok'}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          <Card pad="p-0" className="overflow-hidden">
            <div className="px-5 pb-2 pt-4"><SectionTitle>Paketler</SectionTitle></div>
            {packages.length === 0 ? <p className="m-0 px-5 pb-4 text-sm text-ink-2">Paket girilmedi.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] border-collapse text-sm">
                  <thead><tr className="text-left text-xs font-semibold text-ink-3">
                    <th scope="col" className="px-5 py-2">Adet</th><th scope="col" className="px-5 py-2">Ölçü (cm)</th>
                    <th scope="col" className="px-5 py-2">Ağırlık / adet</th><th scope="col" className="px-5 py-2">Ambalaj</th>
                  </tr></thead>
                  <tbody>{packages.map((p) => (
                    <tr key={p.id} className="border-t border-line">
                      <td className="px-5 py-2.5">{p.quantity}</td>
                      <td className="px-5 py-2.5">{p.length_cm && p.width_cm && p.height_cm ? `${p.length_cm} × ${p.width_cm} × ${p.height_cm}` : '—'}{p.dims_assumed && <span className="ml-2 text-xs text-ink-3">(varsayım)</span>}</td>
                      <td className="px-5 py-2.5">{p.weight_kg != null ? fmtKg(Number(p.weight_kg)) : '—'}</td>
                      <td className="px-5 py-2.5 text-ink-2">{p.packaging ?? '—'}</td>
                    </tr>))}</tbody>
                </table>
              </div>
            )}
          </Card>

          {items.length > 0 && (
            <Card>
              <div className="flex flex-col gap-3">
                <SectionTitle>Kalemler</SectionTitle>
                <ul className="m-0 flex list-none flex-col p-0 text-sm">
                  {items.map((it) => (
                    <li key={it.id} className="grid grid-cols-[140px_1fr_auto] gap-3 border-t border-line py-2 first:border-t-0">
                      <span className="text-ink-2">{it.po_number ?? '—'}</span><span>{it.description}</span>
                      <span className="text-ink-2">{it.quantity ?? ''} {it.unit ?? ''}</span>
                    </li>))}
                </ul>
              </div>
            </Card>
          )}
        </div>

        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-4">
          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle right={<StatusPill kind={missing.length ? 'you' : 'done'}>{checklist.length - missing.length} / {checklist.length} tamam</StatusPill>}>Talep bilgileri</SectionTitle>
              <ul className="m-0 list-none p-0">
                {checklist.map((c) => (
                  <li key={c.key} className="flex items-start gap-2.5 border-t border-line py-2 text-sm first:border-t-0">
                    {c.ok ? <Check size={17} aria-hidden className="mt-0.5 flex-none text-ok" /> : <AlertCircle size={17} aria-hidden className="mt-0.5 flex-none text-warn" />}
                    <span>{c.label}{c.detail && <span className="block text-[13px] text-ink-2">{c.detail}</span>}</span>
                  </li>))}
              </ul>
            </div>
          </Card>
          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle>Ağırlık</SectionTitle>
              <KV rows={[['Kap', String(weight.pieces)], ['Toplam brüt', fmtKg(weight.gross_kg)], ['Hacimsel (÷6000)', fmtKg(weight.volumetric_kg)],
                ['Ücrete esas', <strong key="c">{fmtKg(weight.chargeable_kg)}</strong>]]} />
              <span className="hint">{weight.incomplete ? 'Bazı paketlerde ölçü veya ağırlık eksik; sonuç eksik veriye dayanıyor.' : 'Sistem tarafından hesaplandı.'}</span>
            </div>
          </Card>
        </div>
      </div>
      )}
      </div>
    </>
  )
}
