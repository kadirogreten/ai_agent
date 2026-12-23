import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Card, ErrorState, Loading, PageHeader, SectionTitle, Stat } from '@/design/ui'
import { fmtDate } from '@/lib/format'
import { QUOTE_KIND_LABEL } from '@shared/offer'
import { money } from './JobCosts'

const STAGES: [string, string][] = [['talep', 'Talep'], ['maliyet', 'Maliyet'], ['teklif', 'Teklif'], ['onay', 'Onay'], ['rezervasyon', 'Rezervasyon'], ['toplama', 'Toplama'],
  ['ambar_gumruk', 'Ambar / gümrük'], ['yolda', 'Yolda'], ['varis_gumruk', 'Varış gümrüğü'], ['teslim', 'Teslim'], ['pod', 'POD']]
const STAGE_LABEL = Object.fromEntries(STAGES)
const PERIODS: [30 | 90 | 365, string][] = [[30, 'Son 30 gün'], [90, 'Son 90 gün'], [365, 'Son 12 ay']]
const jobLink = (id: string, label: string) => <Link to={`/isler/${id}`} className="font-semibold text-brand">{label}</Link>
const Empty = ({ children }: { children: React.ReactNode }) => <p className="m-0 text-sm text-ink-2">{children}</p>

/** Gösterge paneli: işlerin genel gidişi. Yalnız okur; "bugün ne yapmalıyım" listesi Ana sayfa'dadır. */
export default function Analytics() {
  const [days, setDays] = useState<30 | 90 | 365>(30)
  const d = useAsync(() => api.analytics(days), [days])
  if (d.status === 'loading' && !d.data) return <Loading />
  if (!d.data) return <ErrorState message={d.error?.message ?? 'Gösterge paneli yüklenemedi'} onRetry={d.reload} />
  const a = d.data
  const p = a.period
  const open = a.funnel.reduce((s, f) => s + f.n, 0)
  const max = Math.max(1, ...a.funnel.map((f) => f.n))
  const decided = p.offers_accepted + p.offers_rejected
  const rate = decided > 0 ? Math.round((p.offers_accepted / decided) * 100) : null
  const dayText = (n: number | null) => (n == null ? '—' : `${n.toLocaleString('tr-TR')} gün`)

  return (
    <>
      <PageHeader eyebrow="Gösterge paneli" title="İşler nasıl gidiyor?" desc={`${open} açık iş. Dönem rakamları seçilen aralığa göre; aşama dağılımı ve listeler şu anki durumu gösterir.`} />
      <div role="group" aria-label="Dönem" className="flex flex-wrap gap-2">
        {PERIODS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={days === k} onClick={() => setDays(k)}
            className={`cursor-pointer rounded-full border px-3.5 py-1.5 text-[13px] font-semibold ${days === k ? 'border-brand bg-brand text-white' : 'border-line bg-surface text-ink-2'}`}>{label}</button>
        ))}
      </div>

      <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(190px,1fr))]">
        <Stat label="Açılan iş" value={p.jobs_opened} sub={`${p.jobs_closed} iş kapandı`} />
        <Stat label="Teklif gönderilen iş" value={p.offers_sent} />
        <Stat label="Onaylanan teklif" value={p.offers_accepted} sub={rate == null ? 'Karar verilen teklif yok' : `Kabul oranı %${rate} (${decided} karar)`} />
        <Stat label="Talepten teklife" value={dayText(p.days_to_offer)} sub="ortalama" />
        <Stat label="Tekliften onaya" value={dayText(p.days_to_accept)} sub="ortalama" />
      </div>

      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[999_1_480px] flex-col gap-5">
          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle>Açık işler hangi aşamada?</SectionTitle>
              {open === 0 ? <Empty>Açık iş yok.</Empty> : (
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                  {STAGES.map(([k, label]) => {
                    const n = a.funnel.find((f) => f.stage === k)?.n ?? 0
                    return (
                      <li key={k} className="grid grid-cols-[130px_1fr_32px] items-center gap-3 text-sm">
                        <span className={n ? '' : 'text-ink-3'}>{label}</span>
                        <span aria-hidden className="h-2.5 rounded-full bg-neutral-bg"><span className="block h-2.5 rounded-full bg-brand" style={{ width: `${(n / max) * 100}%` }} /></span>
                        <span className={`text-right tabular-nums ${n ? 'font-semibold' : 'text-ink-3'}`}>{n}</span>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </Card>

          <Card pad="p-0" className="overflow-hidden">
            <div className="px-5 pb-2 pt-4"><SectionTitle>Ciro ve kâr · onaylanan teklifler</SectionTitle></div>
            {a.money.length === 0 ? <div className="px-5 pb-4"><Empty>Bu dönemde onaylanan teklif yok.</Empty></div> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] border-collapse text-sm">
                  <thead><tr className="text-left text-xs font-semibold text-ink-3">
                    <th scope="col" className="px-5 py-2">Para birimi</th><th scope="col" className="px-5 py-2 text-right">İş</th><th scope="col" className="px-5 py-2 text-right">Satış</th>
                    <th scope="col" className="px-5 py-2 text-right">Maliyet</th><th scope="col" className="px-5 py-2 text-right">Kâr</th><th scope="col" className="px-5 py-2 text-right">Marj</th>
                  </tr></thead>
                  <tbody>{a.money.map((m) => {
                    const profit = m.revenue - m.cost
                    return (
                      <tr key={m.currency} className="border-t border-line">
                        <th scope="row" className="px-5 py-2.5 text-left font-semibold">{m.currency}</th>
                        <td className="px-5 py-2.5 text-right tabular-nums">{m.jobs}</td>
                        <td className="px-5 py-2.5 text-right tabular-nums">{money(m.revenue, m.currency)}</td>
                        <td className="px-5 py-2.5 text-right tabular-nums">{money(m.cost, m.currency)}</td>
                        <td className="px-5 py-2.5 text-right font-semibold tabular-nums">{money(profit, m.currency)}</td>
                        <td className="px-5 py-2.5 text-right tabular-nums">{m.cost > 0 ? `%${Math.round((profit / m.cost) * 100)}` : '—'}</td>
                      </tr>
                    )
                  })}</tbody>
                </table>
              </div>
            )}
            <p className="m-0 px-5 pb-4 pt-2 text-[13px] text-ink-3">Maliyet, seçili maliyetlerin Ayarlar → Kurlar'daki kurla teklifin para birimine çevrilmiş toplamıdır.
              {a.money.some((m) => m.jobs_with_other_currency > 0) ? ` ${a.money.reduce((s, m) => s + m.jobs_with_other_currency, 0)} işte kuru girilmemiş para biriminde maliyet var; bu tutarlar toplama girmedi, kâr olduğundan yüksek görünür.` : ''} Marj maliyet üzerinden hesaplanır.</p>
          </Card>

          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle>Riskli işler · son tarihe 7 gün ve daha az</SectionTitle>
              {a.risky.length === 0 ? <Empty>Son tarihi yaklaşıp henüz yola çıkmamış iş yok.</Empty> : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {a.risky.map((r) => (
                    <li key={r.id} className="flex flex-col gap-0.5 border-t border-line py-2.5 text-sm first:border-t-0 first:pt-0">
                      <span className="flex flex-wrap items-baseline justify-between gap-2">
                        <span>{jobLink(r.id, r.reference)}{r.vessel_name ? ` · ${r.vessel_name}` : ''} <span className="text-ink-2">· {STAGE_LABEL[r.stage] ?? r.stage}</span></span>
                        <span className={`text-[13px] font-semibold ${r.days_left < 0 ? 'text-bad' : 'text-warn'}`}>{r.days_left < 0 ? `${-r.days_left} gün geçti` : r.days_left === 0 ? 'Bugün' : `${r.days_left} gün kaldı`} · {fmtDate(r.due)}</span>
                      </span>
                      {r.next_step && <span className="text-[13px] text-ink-2">{r.next_step}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>
        </div>

        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-5">
          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle>Önümüzdeki 7 günün uçuşları</SectionTitle>
              {a.upcoming.length === 0 ? <Empty>Planlı uçuş yok.</Empty> : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {a.upcoming.map((u) => (
                    <li key={u.id} className="flex flex-col gap-0.5 border-t border-line py-2.5 text-sm first:border-t-0 first:pt-0">
                      <span className="flex justify-between gap-2"><span>{jobLink(u.id, u.reference)}{u.vessel_name ? ` · ${u.vessel_name}` : ''}</span><span className="flex-none font-semibold">{fmtDate(u.flight_date)}</span></span>
                      <span className="text-[13px] text-ink-2">{[u.flight_no ?? u.carrier, u.routing, u.mawb ? `MAWB ${u.mawb}` : null].filter(Boolean).join(' · ') || 'Uçuş ayrıntısı girilmedi'}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle>Yanıt beklenen fiyat sorguları</SectionTitle>
              {a.waiting.length === 0 ? <Empty>Yanıt beklenen sorgu yok.</Empty> : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {a.waiting.map((w) => (
                    <li key={w.id} className="flex justify-between gap-2 border-t border-line py-2.5 text-sm first:border-t-0 first:pt-0">
                      <span className="min-w-0"><span className="font-medium">{w.party}</span> <span className="text-ink-2">· {QUOTE_KIND_LABEL[w.kind as keyof typeof QUOTE_KIND_LABEL] ?? w.kind} · </span><Link to={`/isler/${w.shipment_id}?sekme=maliyet`} className="font-semibold text-brand">{w.reference}</Link></span>
                      <span className={`flex-none text-[13px] font-semibold ${w.days_waiting >= 2 ? 'text-warn' : 'text-ink-2'}`}>{w.days_waiting === 0 ? 'bugün' : `${w.days_waiting} gün`}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

          <Card>
            <div className="flex flex-col gap-3">
              <SectionTitle>Yapay zekâ harcaması · bu ay</SectionTitle>
              {!a.llm ? <Empty>Harcama bilgisi alınamadı.</Empty> : (
                <>
                  <span className="text-[22px] font-bold tracking-tight">{a.llm.month_cost.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${a.llm.budget != null ? <span className="text-sm font-medium text-ink-2"> / {a.llm.budget.toLocaleString('tr-TR')} $</span> : null}</span>
                  {a.llm.budget != null && a.llm.budget > 0 && (
                    <span aria-hidden className="h-2.5 rounded-full bg-neutral-bg"><span className={`block h-2.5 rounded-full ${a.llm.month_cost / a.llm.budget >= 0.8 ? 'bg-warn' : 'bg-brand'}`} style={{ width: `${Math.min(100, (a.llm.month_cost / a.llm.budget) * 100)}%` }} /></span>
                  )}
                  <span className="text-[13px] text-ink-2">{a.llm.month_calls} okuma{a.llm.month_calls > 0 ? ` · okuma başına ${(a.llm.month_cost / a.llm.month_calls).toLocaleString('tr-TR', { maximumFractionDigits: 3 })} $` : ''}. Ayrıntı Ayarlar sayfasında.</span>
                </>
              )}
            </div>
          </Card>
        </div>
      </div>
    </>
  )
}
