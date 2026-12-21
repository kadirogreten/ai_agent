import { useMemo, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { modaltransBooking, normalizePml } from '@shared/modaltrans'
import { ApiError, api } from '@/lib/api'
import type { ShipmentDetail } from '@/lib/types'
import { Button, Card, ErrorState, SectionTitle } from '@/design/ui'

/** Tek değeri panoya kopyalayan düğme. Pano izni yoksa değer seçilebilir metin olarak zaten ekrandadır. */
function CopyBtn({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false)
  if (!value) return null
  return (
    <button type="button" aria-label={`${label} değerini kopyala`} title="Kopyala"
      className="inline-flex h-7 w-7 flex-none cursor-pointer items-center justify-center rounded-md border border-line bg-white text-ink-2 hover:text-ink"
      onClick={async () => { try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 1200) } catch { /* pano kapalı */ } }}>
      {done ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
    </button>
  )
}

function Row({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex items-center gap-3 border-b border-line py-2 last:border-b-0">
      <span className="w-[150px] flex-none text-[13px] text-ink-2">{label}</span>
      <span className="min-w-0 flex-1 break-words text-sm font-medium tabular-nums">{value || <span className="font-normal text-ink-3">—</span>}{hint && value ? <span className="ml-2 text-[12px] font-normal text-ink-3">{hint}</span> : null}</span>
      <CopyBtn value={value} label={label} />
    </div>
  )
}

/**
 * Modaltrans "New Booking" formuna girilecek değerler + oradan alınan PML'i işe yazma.
 * Modaltrans'a bağlanmaz: kaydı kullanıcı kendi tarayıcısında açar, değerleri buradan kopyalar.
 */
export default function ModaltransPanel({ detail, onChanged }: { detail: ShipmentDetail; onChanged: () => void }) {
  const b = useMemo(() => modaltransBooking(detail), [detail])
  const [pml, setPml] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const valid = normalizePml(pml)
  const current = detail.shipment.reference

  async function save() {
    if (!valid) return
    if (!window.confirm(`Bu işin referansı ${current} → ${valid} olarak değişecek. Devam edilsin mi?`)) return
    setBusy(true); setError(null)
    try { await api.setReference(detail.shipment.id, valid); setSaved(valid); setPml(''); onChanged() }
    catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Referans kaydedilemedi')) }
    finally { setBusy(false) }
  }

  return (
    <Card>
      <div className="flex flex-col gap-4">
        <SectionTitle>Modaltrans kaydı</SectionTitle>
        <span className="text-sm text-ink-2">Modaltrans'ta <strong>New Booking</strong> ekranını açın, aşağıdaki değerleri sırayla kopyalayın. Kaydedince verdiği PML numarasını en alta yazın.</span>
        {b.warnings.map((w) => <span key={w} role="status" className="rounded-lg border border-warn-line bg-warn-bg px-3 py-2 text-[13px]">{w}</span>)}

        <div>
          <span className="label">General Information</span>
          {b.general.map((f) => <Row key={f.label} {...f} />)}
        </div>

        {b.lines.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <span className="label">Cargo Details</span>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] border-collapse text-left text-[13px]">
                <thead><tr className="text-ink-3">{['Quantity', 'Package Type', 'L', 'W', 'H', 'Gross Wg. (KG)', 'Volume', 'Stackable'].map((h) => <th key={h} scope="col" className="border-b border-line px-2 py-1.5 font-medium">{h}</th>)}</tr></thead>
                <tbody>{b.lines.map((l, i) => (
                  <tr key={i}>{([['Quantity', l.quantity], ['Package Type', l.package_type], ['L', l.length], ['W', l.width], ['H', l.height], ['Gross Wg.', l.gross_kg], ['Volume', l.volume_m3], ['Stackable', l.stackable]] as const).map(([lab, v]) => (
                    <td key={lab} className="border-b border-line px-2 py-1.5">
                      <span className="inline-flex items-center gap-1.5 font-medium tabular-nums">{v || <span className="font-normal text-ink-3">—</span>}<CopyBtn value={v} label={`${i + 1}. satır ${lab}`} /></span>
                    </td>
                  ))}</tr>
                ))}</tbody>
              </table>
            </div>
            <span className="hint">Gross Wg. ve Volume satır toplamıdır (adet × birim). Ölçüler cm, hacim m³.</span>
          </div>
        )}

        <div>
          {b.cargo.map((f) => <Row key={f.label} {...f} />)}
          <span className="hint mt-1.5 block">Modaltrans toplamları kendisi hesaplıyorsa bu sayılarla aynı çıkmalı; farklıysa satırları kontrol edin.</span>
        </div>

        <div className="flex flex-col gap-2 rounded-[10px] border border-line bg-subtle p-4">
          <label htmlFor="mt-pml" className="label">Modaltrans'ın verdiği PML numarası</label>
          {error && <ErrorState message={error.message} details={error.details} />}
          {saved && <span role="status" className="text-[13px] font-medium text-ok">Referans {saved} olarak kaydedildi.</span>}
          <div className="flex flex-wrap items-center gap-2">
            <input id="mt-pml" className="field w-44 font-mono uppercase" placeholder="PML26____" value={pml} maxLength={12} onChange={(e) => { setPml(e.target.value); setSaved(null) }} aria-describedby="mt-pml-hint" />
            <Button onClick={save} disabled={!valid || busy || valid === current}>{busy ? 'Kaydediliyor…' : 'PML\'i işe bağla'}</Button>
          </div>
          <span id="mt-pml-hint" className="hint">Şu anki referans: <strong>{current}</strong>. Biçim: PML + 6 rakam.{pml && !valid ? ' Girilen numara bu biçime uymuyor.' : ''}</span>
        </div>
      </div>
    </Card>
  )
}
