import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Pencil, Plus, Search, Send, Trash2 } from 'lucide-react'
import { QUOTE_KIND_LABEL } from '@shared/offer'
import { PARTY_ROLES, type PartyRole } from '@shared/shipment'
import { ApiError, api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import type { Party, PartyActivity, PartyContact } from '@/lib/types'
import { fmtDate } from '@/lib/format'
import { money } from './JobCosts'
import { Button, Card, EmptyState, ErrorState, Loading, PageHeader, SectionTitle } from '@/design/ui'

const ROLE_LABEL: Record<PartyRole, string> = {
  customer: 'Müşteri', supplier: 'Tedarikçi', forwarder: 'Forwarder', courier: 'Kurye', customs_broker: 'Gümrük müşaviri',
  destination_agent: 'Varış acentası', boat_agent: 'Bot acentası', warehouse: 'Depo',
}
const FILTERS: { key: PartyRole | ''; label: string }[] = [
  { key: '', label: 'Tümü' }, { key: 'forwarder', label: 'Forwarder' }, { key: 'destination_agent', label: 'Varış acentası' },
  { key: 'customs_broker', label: 'Gümrük' }, { key: 'customer', label: 'Müşteri' }, { key: 'supplier', label: 'Tedarikçi' },
]
const rolesText = (p: Party) => p.roles.map((r) => ROLE_LABEL[r as PartyRole] ?? r).join(' + ')
const placeText = (p: Party) => [p.city, p.country].filter(Boolean).join(', ') || '—'

type Draft = {
  name: string; roles: PartyRole[]; country: string; city: string; coverage: string; language: 'tr' | 'en'
  contacts: { name: string; title: string; email: string; phone: string }[]; consignee_block: string; notes: string; is_active: boolean; margin_pct: string
}
const emptyContact = () => ({ name: '', title: '', email: '', phone: '' })
const toDraft = (p?: Party): Draft => ({
  name: p?.name ?? '', roles: (p?.roles as PartyRole[]) ?? [], country: p?.country ?? '', city: p?.city ?? '', coverage: p?.coverage ?? '',
  language: p?.language ?? 'en',
  contacts: p?.contacts?.length ? p.contacts.map((c) => ({ name: c.name ?? '', title: c.title ?? '', email: c.email ?? '', phone: c.phone ?? '' })) : [emptyContact()],
  consignee_block: p?.consignee_block ?? '', notes: p?.notes ?? '', is_active: p?.is_active ?? true,
  margin_pct: p?.margin_pct == null ? '' : String(p.margin_pct),
})

function PartyForm({ party, onDone, onCancel }: { party?: Party; onDone: (p: Party) => void; onCancel: () => void }) {
  const [d, setD] = useState<Draft>(() => toDraft(party))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }))
  const setContact = (i: number, patch: Partial<Draft['contacts'][number]>) => set({ contacts: d.contacts.map((c, k) => (k === i ? { ...c, ...patch } : c)) })
  const toggleRole = (r: PartyRole) => set({ roles: d.roles.includes(r) ? d.roles.filter((x) => x !== r) : [...d.roles, r] })
  const showConsignee = d.roles.some((r) => r === 'destination_agent' || r === 'boat_agent')
  const isCustomer = d.roles.includes('customer')

  async function save() {
    setSaving(true); setError(null)
    try {
      const body = { ...d, consignee_block: showConsignee ? d.consignee_block : (party?.consignee_block ?? ''),
        margin_pct: isCustomer && d.margin_pct.trim() !== '' ? Number(d.margin_pct.replace(',', '.')) : null }
      const r = party ? await api.updateParty(party.id, body) : await api.createParty(body)
      onDone(r.party)
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'Kaydedilemedi'))
      setSaving(false)
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h2 id="party-form-title" className="m-0 text-lg font-semibold">{party ? `${party.name} · Düzenle` : 'Taraf ekle'}</h2>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="pf-name" className="label">Ad</label>
        <input id="pf-name" className="field" required value={d.name} onChange={(e) => set({ name: e.target.value })} />
      </div>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="label mb-1.5 p-0">Rol</legend>
        <div className="flex flex-wrap gap-2">
          {PARTY_ROLES.map((r) => {
            const on = d.roles.includes(r)
            return (
              <label key={r} className={`flex min-h-[36px] cursor-pointer items-center gap-2 rounded-lg px-3 text-[13px] font-medium ${on ? 'border-2 border-brand bg-brand-50 text-brand' : 'border border-line-strong bg-surface text-ink-2'}`}>
                <input type="checkbox" className="sr-only" checked={on} onChange={() => toggleRole(r)} />{ROLE_LABEL[r]}
              </label>
            )
          })}
        </div>
        <span className="hint">Bir taraf birden fazla rol taşıyabilir.</span>
      </fieldset>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5"><label htmlFor="pf-city" className="label">Şehir</label><input id="pf-city" className="field" value={d.city} onChange={(e) => set({ city: e.target.value })} /></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="pf-ctry" className="label">Ülke</label><input id="pf-ctry" className="field" value={d.country} onChange={(e) => set({ country: e.target.value })} /></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="pf-cov" className="label">Kapsam</label><input id="pf-cov" className="field" value={d.coverage} onChange={(e) => set({ coverage: e.target.value })} placeholder="Örn. DSS · Dakar limanı" /></div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="pf-lang" className="label">Yazışma dili</label>
          <select id="pf-lang" className="field" value={d.language} onChange={(e) => set({ language: e.target.value as 'tr' | 'en' })}><option value="tr">Türkçe</option><option value="en">İngilizce</option></select>
        </div>
      </div>

      <fieldset className="m-0 flex flex-col gap-2.5 border-0 p-0">
        <legend className="label mb-1.5 p-0">Kişiler</legend>
        {d.contacts.map((c, i) => (
          <div key={i} className="grid items-center gap-2 rounded-[10px] border border-line bg-subtle p-3 sm:grid-cols-2">
            <input aria-label={`Kişi ${i + 1} ad`} className="field" placeholder="Ad soyad" value={c.name} onChange={(e) => setContact(i, { name: e.target.value })} />
            <input aria-label={`Kişi ${i + 1} görev`} className="field" placeholder="Görev" value={c.title} onChange={(e) => setContact(i, { title: e.target.value })} />
            <input aria-label={`Kişi ${i + 1} e-posta`} type="email" className="field" placeholder="E-posta" value={c.email} onChange={(e) => setContact(i, { email: e.target.value })} />
            <div className="flex gap-2">
              <input aria-label={`Kişi ${i + 1} telefon`} inputMode="tel" className="field min-w-0 flex-1" placeholder="Telefon" value={c.phone} onChange={(e) => setContact(i, { phone: e.target.value })} />
              <button type="button" aria-label={`Kişi ${i + 1} satırını sil`} disabled={d.contacts.length === 1} onClick={() => set({ contacts: d.contacts.filter((_, k) => k !== i) })}
                className="flex h-10 w-10 flex-none items-center justify-center rounded-lg text-ink-3 hover:bg-neutral-bg disabled:opacity-40"><Trash2 size={16} aria-hidden /></button>
            </div>
          </div>
        ))}
        <div><Button variant="secondary" onClick={() => set({ contacts: [...d.contacts, emptyContact()] })} disabled={d.contacts.length >= 30}><Plus size={16} aria-hidden /> Kişi ekle</Button></div>
      </fieldset>

      {isCustomer && (
        <div className="flex max-w-xs flex-col gap-1.5">
          <label htmlFor="pf-margin" className="label">Kâr marjı (%)</label>
          <input id="pf-margin" inputMode="decimal" className="field text-right" value={d.margin_pct} onChange={(e) => set({ margin_pct: e.target.value })} placeholder="Örn. 15" />
          <span className="hint">Teklifte satış tutarı önerisi bu marjla hesaplanır; teklifte elle değiştirebilirsiniz.</span>
        </div>
      )}
      {showConsignee && (
        <div className="flex flex-col gap-1.5">
          <label htmlFor="pf-cons" className="label">Consignee bloğu</label>
          <textarea id="pf-cons" rows={4} className="field py-2.5 font-mono text-[13px]" value={d.consignee_block} onChange={(e) => set({ consignee_block: e.target.value })} placeholder={'MASTER OF MV [GEMİ] C/O …'} />
          <span className="hint">AWB ve pre-alert metinlerinde kullanılır.</span>
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="pf-notes" className="label">Notlar</label>
        <textarea id="pf-notes" rows={3} className="field py-2.5" value={d.notes} onChange={(e) => set({ notes: e.target.value })} />
      </div>
      {party && (
        <label className="flex cursor-pointer items-center gap-2 text-[13px]">
          <input type="checkbox" checked={d.is_active} onChange={(e) => set({ is_active: e.target.checked })} className="accent-[#1F4FD8]" /> Aktif (pasif taraflar seçim listelerinde önerilmez)
        </label>
      )}
      {error && <ErrorState message={error.message} details={error.details} />}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel} disabled={saving}>Vazgeç</Button>
        <Button type="submit" disabled={saving || !d.name.trim() || d.roles.length === 0}>{saving ? 'Kaydediliyor…' : 'Kaydet'}</Button>
      </div>
    </form>
  )
}

/** Hangi iş için sorulacağını seçtirir; Maliyet sekmesini bu taraf seçili olarak açar. */
function AskCost({ p, onCancel }: { p: Party; onCancel: () => void }) {
  const nav = useNavigate()
  const jobs = useAsync(() => api.shipments('open'), [])
  const [jobId, setJobId] = useState('')
  const rows = jobs.data?.shipments ?? []
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (jobId) nav(`/isler/${jobId}?sekme=maliyet&taraf=${p.id}`) }}>
      <h2 id="ask-title" className="m-0 text-lg font-semibold">{p.name} · Maliyet sor</h2>
      {jobs.status === 'error' ? <ErrorState message={jobs.error.message} onRetry={jobs.reload} />
        : jobs.status === 'loading' && !jobs.data ? <Loading />
        : rows.length === 0 ? <p className="m-0 text-sm text-ink-2">Açık iş yok. Önce Yeni iş ile talebi oluşturun.</p> : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="ask-job" className="label">Hangi iş için?</label>
            <select id="ask-job" className="field" required value={jobId} onChange={(e) => setJobId(e.target.value)}>
              <option value="">Seçin</option>
              {rows.map((s) => <option key={s.id} value={s.id}>{s.reference}{s.vessel_name ? ` · ${s.vessel_name}` : ''}{s.dest_port || s.dest_airport ? ` → ${s.dest_port ?? s.dest_airport}` : ''}</option>)}
            </select>
            <span className="hint">İşin Maliyet sekmesi açılır; sorgu metni orada hazırlanır.</span>
          </div>
        )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>Vazgeç</Button>
        <Button type="submit" disabled={!jobId}>Devam</Button>
      </div>
    </form>
  )
}

function Detail({ p, activity, onEdit, onAsk, onDeleted }: { p: Party; activity?: PartyActivity; onEdit: () => void; onAsk: () => void; onDeleted: () => void }) {
  const contacts: PartyContact[] = p.contacts ?? []
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lq = activity?.last_quote
  async function remove() {
    if (!window.confirm(`${p.name} kalıcı olarak silinsin mi? Bu işlem geri alınamaz.`)) return
    setDeleting(true); setError(null)
    try { await api.deleteParty(p.id); onDeleted() } catch (e) { setError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'Silinemedi'); setDeleting(false) }
  }
  return (
    <Card>
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="m-0 text-lg font-semibold">{p.name}</h2>
            <span className="text-[13px] text-ink-2">{rolesText(p)} · {placeText(p)}</span>
          </div>
          {!p.is_active && <span className="rounded-full bg-neutral-bg px-2 py-0.5 text-[11px] font-semibold text-ink-3">Pasif</span>}
        </div>
        <dl className="m-0 grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-sm">
          <dt className="text-ink-2">Kapsam</dt><dd className="m-0">{p.coverage ?? '—'}</dd>
          <dt className="text-ink-2">Yazışma dili</dt><dd className="m-0">{p.language === 'tr' ? 'Türkçe' : 'İngilizce'}</dd>
          {p.roles.includes('customer') && (<><dt className="text-ink-2">Kâr marjı</dt><dd className="m-0">{p.margin_pct == null ? 'Tanımlı değil' : `%${String(p.margin_pct).replace('.', ',')}`}</dd></>)}
        </dl>
        {lq && (
          <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-subtle p-3">
            <span className="text-[11px] font-semibold tracking-wider text-ink-3">SON MALİYETİ{lq.received_at ? ` · ${fmtDate(lq.received_at)}` : ''}</span>
            <span className="text-sm"><strong>{money(lq.amount, lq.currency)}</strong> · {QUOTE_KIND_LABEL[lq.kind]}{lq.carrier ? ` · ${lq.carrier}` : ''}</span>
            {lq.transit_time && <span className="text-[13px] text-ink-2">Süre: {lq.transit_time}</span>}
            {lq.notes && <span className="text-[13px] text-ink-2">{lq.notes}</span>}
            <Link to={`/isler/${lq.shipment_id}?sekme=maliyet`} className="text-[13px] font-semibold text-brand">{lq.reference}</Link>
          </div>
        )}
        {p.consignee_block && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold tracking-wider text-ink-3">CONSIGNEE BLOĞU</span>
            <pre className="m-0 whitespace-pre-wrap rounded-lg bg-subtle p-3 font-mono text-[13px]">{p.consignee_block}</pre>
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-semibold tracking-wider text-ink-3">KİŞİLER</span>
          {contacts.length === 0 ? <span className="text-sm text-ink-2">Kişi eklenmedi.</span> : (
            <ul className="m-0 flex list-none flex-col p-0">
              {contacts.map((c, i) => (
                <li key={i} className="flex flex-col gap-0.5 border-t border-line py-2 text-sm first:border-t-0 first:pt-0">
                  <span className="font-medium">{c.name ?? '—'}{c.title ? ` · ${c.title}` : ''}</span>
                  <span className="break-all text-[13px] text-ink-2">{[c.email, c.phone].filter(Boolean).join(' · ') || '—'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {p.notes && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold tracking-wider text-ink-3">NOTLAR</span>
            <p className="m-0 whitespace-pre-wrap text-sm text-ink-2">{p.notes}</p>
          </div>
        )}
        {error && <p role="alert" className="m-0 text-sm text-bad">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={onEdit}><Pencil size={15} aria-hidden /> Düzenle</Button>
          {p.is_active && p.roles.some((r) => r !== 'customer') && <Button onClick={onAsk}><Send size={15} aria-hidden /> Maliyet sor</Button>}
          <Button variant="danger" onClick={remove} disabled={deleting}><Trash2 size={15} aria-hidden /> Sil</Button>
        </div>
      </div>
    </Card>
  )
}

export default function Parties() {
  const list = useAsync(() => api.parties(), [])
  const act = useAsync(() => api.partyActivity(), [])
  const [country, setCountry] = useState('')
  const [asking, setAsking] = useState<Party | null>(null)
  const askDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = askDialog.current
    if (!el) return
    if (asking && !el.open) el.showModal()
    if (!asking && el.open) el.close()
  }, [asking])
  const [role, setRole] = useState<PartyRole | ''>('')
  const [q, setQ] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [form, setForm] = useState<{ party?: Party } | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (form && !el.open) el.showModal()
    if (!form && el.open) el.close()
  }, [form])

  const all = list.data?.parties ?? []
  const rows = useMemo(() => {
    const needle = q.trim().toLocaleLowerCase('tr')
    return all.filter((p) => (!role || p.roles.includes(role)) && (!country || p.country === country)
      && (!needle || [p.name, p.city, p.country, p.coverage].some((v) => v?.toLocaleLowerCase('tr').includes(needle))))
  }, [all, role, q, country])
  const countries = useMemo(() => [...new Set(all.map((p) => p.country).filter(Boolean))].sort((a, b) => a!.localeCompare(b!, 'tr')) as string[], [all])
  const activity = useMemo(() => new Map((act.data?.activity ?? []).map((a) => [a.party_id, a])), [act.data])
  const selected = rows.find((p) => p.id === selectedId) ?? null

  return (
    <>
      <PageHeader title="Taraflar ve acentalar"
        desc="Fiyat sorduğunuz ve birlikte çalıştığınız herkes: müşteri, forwarder, varış acentası, gümrük müşaviri, kurye, depo."
        actions={<Button onClick={() => setForm({})}><Plus size={16} aria-hidden /> Taraf ekle</Button>} />

      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Rol filtresi" className="inline-flex flex-wrap rounded-[9px] bg-neutral-bg p-[3px]">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" aria-pressed={role === f.key} onClick={() => setRole(f.key)}
              className={`min-h-[34px] rounded-[7px] px-3.5 text-[13px] font-semibold ${role === f.key ? 'bg-surface text-ink shadow-card' : 'text-ink-2'}`}>{f.label}</button>
          ))}
        </div>
        <label htmlFor="pq" className="sr-only">Listede ara</label>
        <div className="flex min-h-[40px] max-w-xs flex-1 items-center gap-2 rounded-lg border border-line-strong bg-surface px-3">
          <Search size={16} aria-hidden className="text-ink-3" />
          <input id="pq" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Listede ara" className="min-w-0 flex-1 border-0 bg-transparent text-sm outline-none" />
        </div>
        {countries.length > 0 && (
          <>
            <label htmlFor="pctry" className="sr-only">Ülke</label>
            <select id="pctry" className="field w-auto min-w-[140px]" value={country} onChange={(e) => setCountry(e.target.value)}>
              <option value="">Tüm ülkeler</option>{countries.map((c) => <option key={c}>{c}</option>)}
            </select>
          </>
        )}
      </div>

      {list.status === 'error' && <ErrorState message={list.error.message} details={list.error.details} onRetry={list.reload} />}
      {list.status === 'loading' && !list.data ? <Loading />
        : all.length === 0 && list.status !== 'error' ? (
          <EmptyState title="Henüz taraf yok" desc="Forwarder, varış acentası ve müşterilerinizi ekleyin; maliyet sorgularında ve tekliflerde buradan seçilir."
            action={<Button onClick={() => setForm({})}>Taraf ekle</Button>} />
        ) : rows.length === 0 && list.status !== 'error' ? (
          <EmptyState title="Eşleşen taraf yok" desc="Filtreyi veya aramayı değiştirin." />
        ) : rows.length > 0 ? (
          <div className="flex flex-wrap items-start gap-6">
            <Card pad="p-0" className="min-w-0 flex-[999_1_560px] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] border-collapse text-sm">
                  <thead className="bg-subtle"><tr className="text-left text-xs font-semibold text-ink-3">
                    <th scope="col" className="px-5 py-2.5">Ad</th><th scope="col" className="px-5 py-2.5">Rol</th><th scope="col" className="px-5 py-2.5">Konum</th>
                    <th scope="col" className="px-5 py-2.5">Kapsam</th><th scope="col" className="px-5 py-2.5">Dil</th><th scope="col" className="px-5 py-2.5">Son iş</th>
                  </tr></thead>
                  <tbody>{rows.map((p) => (
                    <tr key={p.id} className={`border-t border-line ${selected?.id === p.id ? 'bg-brand-50' : 'hover:bg-subtle'}`}>
                      <th scope="row" className="px-5 py-0 text-left font-semibold">
                        <button type="button" aria-pressed={selected?.id === p.id} onClick={() => setSelectedId(p.id)}
                          className="min-h-[44px] w-full text-left font-semibold text-ink hover:text-brand">{p.name}{!p.is_active && <span className="ml-2 text-xs font-medium text-ink-3">(pasif)</span>}</button>
                      </th>
                      <td className="px-5 py-2.5 text-ink-2">{rolesText(p)}</td>
                      <td className="px-5 py-2.5 text-ink-2">{placeText(p)}</td>
                      <td className="px-5 py-2.5 text-ink-2">{p.coverage ?? '—'}</td>
                      <td className="px-5 py-2.5 text-ink-2">{p.language.toUpperCase()}</td>
                      <td className="whitespace-nowrap px-5 py-2.5">{activity.get(p.id)?.last_shipment
                        ? <Link to={`/isler/${activity.get(p.id)!.last_shipment!.id}`} className="font-medium text-brand no-underline hover:underline">{activity.get(p.id)!.last_shipment!.reference}</Link>
                        : <span className="text-ink-3">—</span>}</td>
                    </tr>))}</tbody>
                </table>
              </div>
            </Card>
            <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-4">
              {selected ? <Detail key={selected.id} p={selected} activity={activity.get(selected.id)} onEdit={() => setForm({ party: selected })} onAsk={() => setAsking(selected)}
                onDeleted={() => { setSelectedId(null); list.reload() }} /> : (
                <Card><div className="flex flex-col gap-1.5"><SectionTitle>Ayrıntı</SectionTitle><span className="text-sm text-ink-2">Kişileri, consignee bloğunu ve notları görmek için listeden bir taraf seçin.</span></div></Card>
              )}
            </div>
          </div>
        ) : null}

      <dialog ref={askDialog} onClose={() => setAsking(null)} aria-labelledby="ask-title"
        className="w-[min(94vw,480px)] rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40">
        {asking && <div className="p-5"><AskCost key={asking.id} p={asking} onCancel={() => setAsking(null)} /></div>}
      </dialog>
      <dialog ref={dialog} onClose={() => setForm(null)} aria-labelledby="party-form-title"
        className="max-h-[92vh] w-[min(94vw,640px)] overflow-y-auto rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40">
        {form && (
          <div className="p-5">
            <PartyForm key={form.party?.id ?? 'new'} party={form.party} onCancel={() => setForm(null)}
              onDone={(p) => { setForm(null); setSelectedId(p.id); list.reload() }} />
          </div>
        )}
      </dialog>
    </>
  )
}
