import { Link, useSearchParams } from 'react-router-dom'
import { mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import type { ShipmentDetail } from '@/lib/types'
import { Card, EmptyState, ErrorState, Loading } from '@/design/ui'
import { MailItem } from './Mail'

/** İş detayı · Yazışmalar sekmesi: bu işe bağlanmış mailler, yeniden eskiye. */
export default function JobThreads({ detail }: { detail: ShipmentDetail }) {
  const id = detail.shipment.id
  const list = useAsync(() => mailApi.messages('shipment', id), [id])
  const out = useAsync(() => mailApi.outbox(id), [id])
  const replyTo = useSearchParams()[0].get('yanit')
  const reload = () => { list.reload(); out.reload() }
  const sent = out.data?.rows ?? []
  if (list.status === 'loading' && !list.data) return <Loading />
  if (!list.data) return <ErrorState message={list.error?.message ?? 'Yazışmalar yüklenemedi'} onRetry={list.reload} />
  const rows = list.data.messages
  if (rows.length === 0) {
    return <EmptyState title="Bu işe bağlı mail yok"
      desc={`Konusunda ${detail.shipment.reference} geçen mailler eşitlemede kendiliğinden buraya bağlanır. Eşleşmeyen mailleri E-posta sayfasından elle bağlayabilirsiniz.`}
      action={<Link to="/eposta" className="text-sm font-semibold text-brand">E-posta sayfasına git</Link>} />
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-sm text-ink-2">{rows.length} gelen mail{sent.length ? `, ${sent.length} gönderilen yanıt` : ''}. Sistem yalnız sizin "Gönder"e bastığınız yanıtı gönderir.</p>
      <Card pad="p-0" className="overflow-hidden">
        <ul className="m-0 list-none p-0">{rows.map((m) => <MailItem key={m.id} m={m} onChanged={reload} showJob={false} autoReply={replyTo === m.id && !m.replied_at} />)}</ul>
      </Card>
      {sent.length > 0 && (
        <Card>
          <div className="flex flex-col gap-3">
            <span className="text-[15px] font-semibold">Gönderilen yanıtlar</span>
            {sent.map((o) => (
              <details key={o.id} className="rounded-lg border border-line px-3.5 py-2.5">
                <summary className="cursor-pointer text-sm"><strong>{o.subject}</strong> <span className="text-ink-3">· {o.to_email ?? '—'} · {new Date(o.sent_at).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}{o.sent_by_name ? ` · ${o.sent_by_name}` : ''}{o.attachment_name ? ` · ek: ${o.attachment_name}` : ''}</span></summary>
                <pre className="m-0 mt-2 whitespace-pre-wrap font-sans text-[13px] text-ink-2">{o.body_text}</pre>
              </details>
            ))}
          </div>
        </Card>
      )}
    </div>
  )
}
