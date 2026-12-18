import { useEffect, useMemo, useRef, useState } from 'react'
import { Pencil, Plus, Search, Trash2 } from 'lucide-react'
import type { PortAirport } from '@/lib/types'
import { ApiError, api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Button, Card, EmptyState, ErrorState, Loading, PageHeader } from '@/design/ui'

function AddForm({ row, onDone, onCancel }: { row?: PortAirport; onDone: () => void; onCancel: () => void }) {
  const [port, setPort] = useState(row?.port_name ?? '')
  const [country, setCountry] = useState(row?.country ?? '')
  const [airports, setAirports] = useState(row?.airports.join(', ') ?? '')
  const [reason, setReason] = useState(row?.reason ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const codes = airports.toUpperCase().split(/[\s,;/]+/).filter(Boolean)
  const bad = codes.filter((c) => !/^[A-Z]{3}$/.test(c))

  async function save() {
    setSaving(true); setError(null)
    try {
      const body = { port_name: port, country, airports: codes, reason }
      if (row) await api.updatePortAirport(row.id, body); else await api.createPortAirport(body)
      onDone()
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'Kaydedilemedi'))
      setSaving(false)
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h2 id="pa-form-title" className="m-0 text-lg font-semibold">{row ? `${row.port_name} · Düzenle` : 'Liman ekle'}</h2>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5"><label htmlFor="pa-port" className="label">Liman</label><input id="pa-port" className="field" required value={port} onChange={(e) => setPort(e.target.value)} placeholder="Örn. Fujairah" /></div>
        <div className="flex flex-col gap-1.5"><label htmlFor="pa-ctry" className="label">Ülke</label><input id="pa-ctry" className="field" value={country} onChange={(e) => setCountry(e.target.value)} /></div>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="pa-apt" className="label">Havalimanı kodları</label>
        <input id="pa-apt" className="field uppercase" required value={airports} onChange={(e) => setAirports(e.target.value)} placeholder="Örn. DXB, FJR" aria-describedby="pa-apt-hint" />
        <span id="pa-apt-hint" className={`hint ${bad.length ? '!text-bad' : ''}`}>{bad.length ? `3 harfli olmalı: ${bad.join(', ')}` : '3 harfli kodlar; birden fazlaysa virgülle ayırın. İlk sıradaki tercih edilendir.'}</span>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="pa-reason" className="label">Neden bu havalimanı?</label>
        <textarea id="pa-reason" rows={3} className="field py-2.5" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Örn. acenta teyit etti; transit süresi daha kısa" />
        <span className="hint">Yeni iş formunda öneriyle birlikte gösterilir.</span>
      </div>
      {error && <ErrorState message={error.message} details={error.details} />}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel} disabled={saving}>Vazgeç</Button>
        <Button type="submit" disabled={saving || !port.trim() || codes.length === 0 || bad.length > 0}>{saving ? 'Kaydediliyor…' : 'Kaydet'}</Button>
      </div>
    </form>
  )
}

export default function PortGuide() {
  const list = useAsync(() => api.portAirports(), [])
  const [q, setQ] = useState('')
  const [form, setForm] = useState<{ row?: PortAirport } | null>(null)
  const adding = form !== null
  const setAdding = (v: boolean) => setForm(v ? {} : null)
  const [error, setError] = useState<string | null>(null)
  async function remove(r: PortAirport) {
    if (!window.confirm(`${r.port_name} kaydınız silinsin mi? Hazır kayıt varsa o geçerli olur.`)) return
    setError(null)
    try { await api.deletePortAirport(r.id); list.reload() } catch (e) { setError(e instanceof ApiError ? e.message : 'Silinemedi') }
  }
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (adding && !el.open) el.showModal()
    if (!adding && el.open) el.close()
  }, [adding])

  const all = list.data?.port_airports ?? []
  // Aynı liman için organizasyonun kendi kaydı varsa platform kaydının önüne geçer (API de böyle önerir).
  const rows = useMemo(() => {
    const own = new Set(all.filter((r) => r.org_id).map((r) => r.port_name.trim().toLocaleLowerCase('tr')))
    const needle = q.trim().toLocaleLowerCase('tr')
    return all
      .map((r) => ({ ...r, overridden: !r.org_id && own.has(r.port_name.trim().toLocaleLowerCase('tr')) }))
      .filter((r) => !needle || [r.port_name, r.country, r.airports.join(' ')].some((v) => v?.toLocaleLowerCase('tr').includes(needle)))
  }, [all, q])

  return (
    <>
      <PageHeader title="Liman–havalimanı rehberi"
        desc="Gemi hangi limana yanaşıyorsa kargonun hangi havalimanına uçacağı. Yeni iş formu öneriyi buradan alır. Hazır kayıtlar değiştirilemez; aynı liman için kendi kaydınızı eklerseniz o geçerli olur."
        actions={<Button onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> Liman ekle</Button>} />

      <label htmlFor="gq" className="sr-only">Rehberde ara</label>
      <div className="flex min-h-[40px] max-w-xs items-center gap-2 rounded-lg border border-line-strong bg-surface px-3">
        <Search size={16} aria-hidden className="text-ink-3" />
        <input id="gq" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Liman, ülke veya kod" className="min-w-0 flex-1 border-0 bg-transparent text-sm outline-none" />
      </div>

      {error && <p role="alert" className="m-0 text-sm text-bad">{error}</p>}
      {list.status === 'error' && <ErrorState message={list.error.message} details={list.error.details} onRetry={list.reload} />}
      {list.status === 'loading' && !list.data ? <Loading />
        : rows.length === 0 && list.status !== 'error' ? (
          <EmptyState title={q ? 'Eşleşen liman yok' : 'Rehber boş'} desc={q ? 'Farklı bir liman adı deneyin veya limanı ekleyin.' : undefined}
            action={<Button onClick={() => setAdding(true)}>Liman ekle</Button>} />
        ) : rows.length > 0 ? (
          <Card pad="p-0" className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-sm">
                <thead className="bg-subtle"><tr className="text-left text-xs font-semibold text-ink-3">
                  <th scope="col" className="px-5 py-2.5">Liman</th><th scope="col" className="px-5 py-2.5">Havalimanı</th>
                  <th scope="col" className="px-5 py-2.5">Neden</th><th scope="col" className="px-5 py-2.5">Kaynak</th><th scope="col" className="px-5 py-2.5"><span className="sr-only">İşlem</span></th>
                </tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={r.id} className={`border-t border-line align-top ${r.overridden ? 'text-ink-3' : ''}`}>
                    <th scope="row" className="px-5 py-3 text-left font-semibold">{r.port_name}{r.country && <span className="block text-[13px] font-normal text-ink-2">{r.country}</span>}</th>
                    <td className="px-5 py-3">
                      <span className="flex flex-wrap gap-1.5">{r.airports.map((a) => <span key={a} className="rounded-md bg-brand-50 px-2 py-0.5 font-mono text-[13px] font-semibold text-brand">{a}</span>)}</span>
                    </td>
                    <td className="max-w-[420px] px-5 py-3 text-ink-2">{r.reason ?? '—'}</td>
                    <td className="whitespace-nowrap px-5 py-3 text-ink-2">{r.org_id ? 'Sizin kaydınız' : r.overridden ? 'Hazır kayıt (sizinki geçerli)' : 'Hazır kayıt'}</td>
                    <td className="px-5 py-2">
                      {r.org_id && (
                        <span className="flex gap-1">
                          <button type="button" aria-label={`${r.port_name} kaydını düzenle`} onClick={() => setForm({ row: r })} className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-3 hover:bg-neutral-bg"><Pencil size={16} aria-hidden /></button>
                          <button type="button" aria-label={`${r.port_name} kaydını sil`} onClick={() => remove(r)} className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-3 hover:bg-neutral-bg"><Trash2 size={16} aria-hidden /></button>
                        </span>
                      )}
                    </td>
                  </tr>))}</tbody>
              </table>
            </div>
          </Card>
        ) : null}

      <dialog ref={dialog} onClose={() => setAdding(false)} aria-labelledby="pa-form-title"
        className="max-h-[92vh] w-[min(94vw,560px)] overflow-y-auto rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40">
        {form && <div className="p-5"><AddForm key={form.row?.id ?? 'new'} row={form.row} onCancel={() => setAdding(false)} onDone={() => { setAdding(false); list.reload() }} /></div>}
      </dialog>
    </>
  )
}
