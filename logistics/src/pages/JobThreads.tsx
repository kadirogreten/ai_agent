import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowUpRight, Paperclip } from 'lucide-react'
import { mailApi, type MailMessage, type OutboxRow } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import type { ShipmentDetail } from '@/lib/types'
import { Card, EmptyState, ErrorState, Loading } from '@/design/ui'
import { MailItem } from './Mail'

export const OUT_KIND: Record<string, string> = {
  missing_info: 'Eksik bilgi isteği', job_created: 'İş açıldı bildirimi', cost_request: 'Maliyet sorgusu', offer: 'Teklif', offer_ack: 'Onay sonrası ara yanıt',
  booking_request: 'Rezervasyon talebi', schedule_confirm: 'Uçuş programı onayı', flight_info: 'Uçuş bilgisi', dob_request: 'DOB sorgusu', pre_alert: 'Pre-alert',
  status_update: 'Durum bildirimi', pod_request: 'POD talebi', reminder: 'Hatırlatma', other: 'Gönderilen mail',
}
const fmtWhen = (iso: string | null) => (iso ? new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—')

/** Sistemden gönderilen bir mail: zaman çizgisinde gelen maillerle aynı listede, "Gönderildi" etiketiyle. */
function OutItem({ o }: { o: OutboxRow }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="flex flex-col gap-2 border-t border-line bg-subtle px-5 py-3.5 first:border-t-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex min-w-0 flex-col gap-0.5 text-left">
        <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          <ArrowUpRight size={15} aria-hidden className="flex-none text-brand" />{o.subject}
          {o.attachment_name && <Paperclip size={14} aria-label={`Ek: ${o.attachment_name}`} className="flex-none text-ink-3" />}
          <span className="flex-none rounded-full bg-brand-50 px-2 py-0.5 text-[11.5px] font-medium text-brand">Gönderildi · {OUT_KIND[o.kind] ?? OUT_KIND.other}</span>
        </span>
        <span className="break-all text-[13px] text-ink-2">Kime: {o.to_email ?? '—'} · {fmtWhen(o.sent_at)}{o.sent_by_name ? ` · gönderen ${o.sent_by_name}` : ''}</span>
        {!open && <span className="line-clamp-2 text-[13px] text-ink-3">{o.body_text}</span>}
      </button>
      {open && <pre className="m-0 max-h-[420px] overflow-auto whitespace-pre-wrap rounded-lg bg-surface p-3.5 font-sans text-[13px] text-ink-2">{o.body_text}{o.attachment_name ? `\n\nEk: ${o.attachment_name}` : ''}</pre>}
    </li>
  )
}

/** İş detayı · Yazışmalar sekmesi: bu işin gelen ve sistemden giden bütün mailleri tek zaman çizgisinde, yeniden eskiye. */
export default function JobThreads({ detail }: { detail: ShipmentDetail }) {
  const id = detail.shipment.id
  const list = useAsync(() => mailApi.messages('shipment', id), [id])
  const out = useAsync(() => mailApi.outbox(id), [id])
  const replyTo = useSearchParams()[0].get('yanit')
  const reload = () => { list.reload(); out.reload() }
  if ((list.status === 'loading' && !list.data) || (out.status === 'loading' && !out.data)) return <Loading />
  if (!list.data) return <ErrorState message={list.error?.message ?? 'Yazışmalar yüklenemedi'} onRetry={list.reload} />
  const rows = list.data.messages
  const sent = out.data?.rows ?? []
  if (rows.length === 0 && sent.length === 0) {
    return <EmptyState title="Bu işe bağlı mail yok"
      desc={`Konusunda ${detail.shipment.reference} geçen mailler eşitlemede kendiliğinden buraya bağlanır. Eşleşmeyen mailleri E-posta sayfasından elle bağlayabilirsiniz.`}
      action={<Link to="/eposta" className="text-sm font-semibold text-brand">E-posta sayfasına git</Link>} />
  }
  type Entry = { at: number; key: string } & ({ dir: 'in'; m: MailMessage } | { dir: 'out'; o: OutboxRow })
  const timeline: Entry[] = [
    ...rows.map((m): Entry => ({ dir: 'in', m, at: m.received_at ? new Date(m.received_at).getTime() : 0, key: `in-${m.id}` })),
    ...sent.map((o): Entry => ({ dir: 'out', o, at: new Date(o.sent_at).getTime(), key: `out-${o.id}` })),
  ].sort((a, b) => b.at - a.at)
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-sm text-ink-2">{rows.length} gelen, {sent.length} gönderilen mail; en yenisi üstte. Sistem yalnız sizin "Gönder"e bastığınız maili gönderir.</p>
      {out.status === 'error' && <ErrorState message={out.error.message} onRetry={out.reload} />}
      <Card pad="p-0" className="overflow-hidden">
        <ul className="m-0 list-none p-0">
          {timeline.map((e) => (e.dir === 'in'
            ? <MailItem key={e.key} m={e.m} onChanged={reload} showJob={false} autoReply={replyTo === e.m.id && !e.m.replied_at} />
            : <OutItem key={e.key} o={e.o} />))}
        </ul>
      </Card>
    </div>
  )
}
