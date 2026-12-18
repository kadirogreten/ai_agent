import { useState } from 'react'
import { DOC_LABEL, DOC_STATUSES, DOC_STATUS_LABEL, type DocKind, type DocStatus } from '@shared/ops'
import { ApiError, api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { fmtDate } from '@/lib/format'
import type { ShipmentDetail } from '@/lib/types'
import { Button, Card, ErrorState, Loading, StatusPill } from '@/design/ui'

const PILL: Record<DocStatus, 'you' | 'done' | 'agent'> = { missing: 'you', received: 'done', sent: 'done', not_needed: 'agent' }

function Row({ shipmentId, doc, onSaved }: { shipmentId: string; doc: { kind: DocKind; status: DocStatus; reference: string | null; note: string | null; updated_at: string | null }; onSaved: () => void }) {
  const [status, setStatus] = useState<DocStatus>(doc.status)
  const [reference, setReference] = useState(doc.reference ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dirty = status !== doc.status || reference.trim() !== (doc.reference ?? '')
  async function save() {
    setSaving(true); setError(null)
    try { await api.saveDocument(shipmentId, doc.kind, { status, reference, note: doc.note }); onSaved() } catch (e) { setError(e instanceof ApiError ? e.message : 'Kaydedilemedi') } finally { setSaving(false) }
  }
  return (
    <tr className="border-t border-line align-top">
      <th scope="row" className="px-5 py-3 text-left font-semibold">{DOC_LABEL[doc.kind]}{doc.updated_at && <span className="block text-[13px] font-normal text-ink-3">Güncellendi: {fmtDate(doc.updated_at)}</span>}</th>
      <td className="px-5 py-3"><StatusPill kind={PILL[doc.status]}>{DOC_STATUS_LABEL[doc.status]}</StatusPill></td>
      <td className="px-5 py-2">
        <select aria-label={`${DOC_LABEL[doc.kind]} durumu`} className="field min-w-[140px]" value={status} onChange={(e) => setStatus(e.target.value as DocStatus)}>
          {DOC_STATUSES.map((k) => <option key={k} value={k}>{DOC_STATUS_LABEL[k]}</option>)}
        </select>
      </td>
      <td className="px-5 py-2">
        <input aria-label={`${DOC_LABEL[doc.kind]} nerede`} className="field min-w-[200px]" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Örn. beyanname no, e-posta konusu, klasör" />
        {error && <span role="alert" className="mt-1 block text-[13px] text-bad">{error}</span>}
      </td>
      <td className="px-5 py-2"><Button variant={dirty ? 'primary' : 'secondary'} disabled={!dirty || saving} onClick={save}>{saving ? 'Kaydediliyor…' : 'Kaydet'}</Button></td>
    </tr>
  )
}

/** İş detayı · Belgeler sekmesi: bu iş için beklenen belgelerin kontrol listesi. Dosya saklanmaz. */
export default function JobDocs({ detail }: { detail: ShipmentDetail }) {
  const id = detail.shipment.id
  const o = useAsync(() => api.ops(id), [id])
  if (o.status === 'loading' && !o.data) return <Loading />
  if (!o.data) return <ErrorState message={o.error?.message ?? 'Belgeler yüklenemedi'} onRetry={o.reload} />
  const docs = o.data.documents
  const missing = docs.filter((d) => d.status === 'missing').length
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 max-w-2xl text-sm text-ink-2">
        Bu iş için beklenen belgeler{missing > 0 ? `; ${missing} tanesi eksik` : '; hepsi tamam'}. Dosyalar sistemde saklanmıyor: burada durumunu ve nerede olduğunu işaretlersiniz.
      </p>
      <Card pad="p-0" className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-sm">
            <thead className="bg-subtle"><tr className="text-left text-xs font-semibold text-ink-3">
              <th scope="col" className="px-5 py-2.5">Belge</th><th scope="col" className="px-5 py-2.5">Durum</th><th scope="col" className="px-5 py-2.5">Değiştir</th>
              <th scope="col" className="px-5 py-2.5">Nerede / referans</th><th scope="col" className="px-5 py-2.5"><span className="sr-only">İşlem</span></th>
            </tr></thead>
            <tbody>{docs.map((d) => <Row key={`${d.kind}-${d.status}-${d.reference ?? ''}`} shipmentId={id} doc={d} onSaved={o.reload} />)}</tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}
