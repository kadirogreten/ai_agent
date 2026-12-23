import { Link } from 'react-router-dom'
import { api, mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Card, SectionTitle } from '@/design/ui'
import { fmtDate } from '@/lib/format'
import { MILESTONE_LABEL } from '@shared/ops'
import { OFFER_STATUS_LABEL, QUOTE_KIND_LABEL } from '@shared/offer'
import type { ShipmentDetail } from '@/lib/types'
import { money } from './JobCosts'
import { OUT_KIND } from './JobThreads'

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—')

function Block({ title, to, children }: { title: string; to: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[13px] font-semibold text-ink-2">{title}</span>
        <Link to={to} replace className="flex-none text-[12.5px] font-semibold text-brand">Aç</Link>
      </div>
      <div className="flex flex-col gap-0.5 text-sm">{children}</div>
    </div>
  )
}
const Dim = ({ children }: { children: React.ReactNode }) => <span className="text-[13px] text-ink-2">{children}</span>

/**
 * Özet sekmesindeki "İşin durumu" kartı: maliyet, teklif, rezervasyon, operasyon adımları ve son yazışmalar tek bakışta.
 * Yalnız okur; her bölüm ilgili sekmeye bağlanır. Bir bölümün verisi alınamazsa o bölüm "alınamadı" yazar, diğerleri etkilenmez.
 */
export default function JobOverview({ detail }: { detail: ShipmentDetail }) {
  const id = detail.shipment.id
  const base = `/isler/${id}?sekme=`
  const quotes = useAsync(() => api.quotes(id), [id])
  const offers = useAsync(() => api.offers(id), [id])
  const ops = useAsync(() => api.ops(id), [id])
  const mails = useAsync(async () => {
    const [inc, out] = await Promise.all([mailApi.messages('shipment', id), mailApi.outbox(id).catch(() => ({ rows: [] }))])
    return [
      ...inc.messages.map((m) => ({ key: m.id, at: m.received_at, out: false, label: m.from_name || m.from_email || 'Gelen mail', text: m.subject ?? '(konu yok)' })),
      ...out.rows.map((o) => ({ key: o.id, at: o.sent_at, out: true, label: OUT_KIND[o.kind] ?? OUT_KIND.other, text: o.to_email ?? '' })),
    ].sort((a, b) => new Date(b.at ?? 0).getTime() - new Date(a.at ?? 0).getTime())
  }, [id])
  const failed = <Dim>Alınamadı.</Dim>

  const qs = quotes.data?.quotes ?? []
  const selected = qs.filter((q) => q.selected)
  const waiting = qs.filter((q) => q.status === 'requested')
  const os = offers.data?.offers ?? []
  const offer = os.length ? os.reduce((a, b) => (b.version > a.version ? b : a)) : null
  const b = ops.data?.booking ?? null
  const ms = [...(ops.data?.milestones ?? [])].sort((x, y) => new Date(y.occurred_at).getTime() - new Date(x.occurred_at).getTime())
  const docs = ops.data?.documents ?? []
  const feed = mails.data ?? []
  // Varış acentasının yazdığı "havalimanında en geç" tarihi ile uçuş tarihi karşılaştırılır.
  const latestBy = qs.map((q) => (q.kind === 'dob' || q.kind === 'customs' ? q.reply?.suggestion?.latest_arrival_date ?? null : null)).filter((x): x is string => !!x).sort()[0] ?? null
  const lateFlight = !!(latestBy && b?.flight_date && b.flight_date.slice(0, 10) > latestBy)

  return (
    <Card>
      <div className="flex flex-col gap-3">
        <SectionTitle>İşin durumu</SectionTitle>

        <Block title="Maliyet" to={`${base}maliyet`}>
          {quotes.status === 'error' ? failed : qs.length === 0 ? <Dim>Henüz maliyet sorulmadı.</Dim> : (
            <>
              {selected.map((q) => (
                <span key={q.id}><strong className="font-semibold">{money(q.amount, q.currency)}</strong> · {QUOTE_KIND_LABEL[q.kind]} · {q.party.name}{q.carrier ? ` · ${q.carrier}` : ''}</span>
              ))}
              {selected.length === 0 && <Dim>Teklife girecek maliyet seçilmedi ({qs.filter((q) => q.status === 'received').length} alındı).</Dim>}
              {waiting.length > 0 && <Dim>Yanıt bekleniyor: {waiting.map((q) => `${q.party.name} (${QUOTE_KIND_LABEL[q.kind]})${q.reply ? ' — yanıt geldi' : ''}`).join(', ')}</Dim>}
              {detail.shipment.delivery_mode === 'vessel' && !qs.some((q) => q.kind === 'dob' || q.kind === 'customs') && <span className="text-[13px] text-warn">Varış acentasına DOB fiyatı sorulmadı.</span>}
            </>
          )}
        </Block>

        <Block title="Teklif" to={`${base}teklif`}>
          {offers.status === 'error' ? failed : !offer ? <Dim>Teklif hazırlanmadı.</Dim> : (
            <>
              <span><strong className="font-semibold">{money(offer.total, offer.currency)}</strong>{offer.has_at_cost ? ' + maliyetine kalemler' : ''} · v{offer.version} · {OFFER_STATUS_LABEL[offer.status]}</span>
              <Dim>{offer.sent_at ? `Gönderildi: ${when(offer.sent_at)}` : offer.approved_at ? `Onaylandı: ${when(offer.approved_at)}; müşteriye gönderilmedi` : `Oluşturuldu: ${when(offer.created_at)}`}{offer.valid_until ? ` · Geçerlilik: ${fmtDate(offer.valid_until)}` : ''}</Dim>
              {offer.customer_reply && <Dim>Müşteri yanıtı: {when(offer.customer_reply.received_at)}{offer.customer_reply.read ? '' : ' · okunmadı'}</Dim>}
            </>
          )}
        </Block>

        <Block title="Rezervasyon ve uçuş" to={`${base}operasyon`}>
          {ops.status === 'error' ? failed : !b ? <Dim>Rezervasyon kaydı yok.</Dim> : (
            <>
              <span>{(b.flight_no && b.carrier && b.flight_no.toUpperCase().startsWith(b.carrier.toUpperCase()) ? b.flight_no : [b.carrier, b.flight_no].filter(Boolean).join(' ')) || 'Uçuş girilmedi'}{b.flight_date ? ` · ${fmtDate(b.flight_date)}` : ''}{b.routing ? ` · ${b.routing}` : ''}</span>
              <Dim>MAWB: {b.mawb ?? '—'}{b.hawb ? ` · HAWB: ${b.hawb}` : ''}{b.tracking_no ? ` · Takip: ${b.tracking_no}` : ''}</Dim>
              <Dim>Forwarder: {b.forwarder?.name ?? '—'} · Varış acentası: {b.dest_agent?.name ?? '—'}</Dim>
              {latestBy && <span className={`text-[13px] ${lateFlight ? 'font-semibold text-bad' : 'text-ink-2'}`}>{lateFlight ? `Uçuş, acentanın istediği en geç varış tarihinden (${fmtDate(latestBy)}) sonra. Daha erken uçuş isteyin ya da acentayla teyitleşin.` : `Acentanın istediği en geç varış: ${fmtDate(latestBy)}; uçuş bu tarihe uyuyor.`}</span>}
              {detail.shipment.delivery_mode === 'vessel' && !b.dest_agent?.consignee_block && <span className="text-[13px] text-warn">Consignee bilgisi yok; AWB için varış acentası seçilmeli.</span>}
              {b.weighed_chargeable_kg != null && <Dim>Tartılan: {b.weighed_pieces ?? '?'} kap · ücrete esas {Number(b.weighed_chargeable_kg)} kg</Dim>}
            </>
          )}
        </Block>

        <Block title="Operasyon adımları" to={`${base}operasyon`}>
          {ops.status === 'error' ? failed : ms.length === 0 ? <Dim>Henüz adım girilmedi.</Dim> : ms.slice(0, 4).map((m) => (
            <span key={m.id} className="flex justify-between gap-3"><span>{MILESTONE_LABEL[m.kind]}{m.note ? <span className="text-ink-3"> · {m.note}</span> : null}</span><span className="flex-none text-[13px] text-ink-2">{when(m.occurred_at)}</span></span>
          ))}
          {ms.length > 4 && <Dim>ve {ms.length - 4} adım daha</Dim>}
        </Block>

        {docs.length > 0 && (
          <Block title="Belgeler" to={`${base}belgeler`}>
            <Dim>{docs.filter((x) => x.status === 'received' || x.status === 'sent').length} / {docs.filter((x) => x.status !== 'not_needed').length} belge tamam</Dim>
          </Block>
        )}

        <Block title="Son yazışmalar" to={`${base}yazismalar`}>
          {mails.status === 'error' ? failed : feed.length === 0 ? <Dim>Bu işe bağlı mail yok.</Dim> : feed.slice(0, 5).map((f) => (
            <span key={f.key} className="flex justify-between gap-3">
              <span className="min-w-0 truncate"><span className={`mr-1.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium ${f.out ? 'bg-brand-50 text-brand' : 'bg-neutral-bg text-ink-2'}`}>{f.out ? 'Giden' : 'Gelen'}</span>{f.label}<span className="text-ink-3"> · {f.text}</span></span>
              <span className="flex-none text-[13px] text-ink-2">{when(f.at)}</span>
            </span>
          ))}
          {feed.length > 5 && <Dim>Toplam {feed.length} mail</Dim>}
        </Block>
      </div>
    </Card>
  )
}
