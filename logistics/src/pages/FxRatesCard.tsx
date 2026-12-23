import { useState } from 'react'
import { CURRENCIES } from '@shared/offer'
import { ApiError, api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { Button, Card, ErrorState, Loading, SectionTitle } from '@/design/ui'

/** Kurlar: 1 USD kaç birim eder. Elle girilir; başka para birimindeki maliyetlerin teklife ve raporlara çevrilmesinde kullanılır. */
export default function FxRatesCard() {
  const r = useAsync(() => api.fxRates(), [])
  const [cur, setCur] = useState('')
  const [val, setVal] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (r.status === 'loading' && !r.data) return <Loading />
  if (!r.data) return <ErrorState message={r.error?.message ?? 'Kurlar yüklenemedi'} onRetry={r.reload} />
  const rows = r.data.rates
  const options = CURRENCIES.filter((c) => c !== 'USD')
  async function save(currency: string, per: number | null) {
    setBusy(true); setError(null)
    try { await api.setFxRate(currency, per); setCur(''); setVal(''); r.reload() } catch (e) { setError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'Kaydedilemedi') } finally { setBusy(false) }
  }
  const n = Number(val.trim().replace(',', '.'))
  const valid = cur !== '' && val.trim() !== '' && Number.isFinite(n) && n > 0
  return (
    <Card>
      <div className="flex flex-col gap-3.5">
        <SectionTitle>Kurlar</SectionTitle>
        <p className="m-0 text-sm text-ink-2">Her para birimi için <strong>1 USD kaç birim eder</strong> yazın (örn. MAD için 10,05). Sistem kur çekmez; girdiğiniz değer siz değiştirene kadar kullanılır. Çeviri yalnız öneri ve rapor içindir: teklife yazılan tutarı her zaman siz onaylarsınız.</p>
        {error && <span role="alert" className="text-sm text-bad">{error}</span>}
        {rows.length === 0 ? <p className="m-0 text-sm text-ink-2">Henüz kur girilmedi.</p> : (
          <table className="w-full max-w-[560px] border-collapse text-sm">
            <thead><tr className="text-left text-xs font-semibold text-ink-3"><th scope="col" className="py-2">Para birimi</th><th scope="col" className="py-2 text-right">1 USD =</th><th scope="col" className="py-2 pl-4">Güncelleme</th><th scope="col" className="py-2"><span className="sr-only">Sil</span></th></tr></thead>
            <tbody>{rows.map((x) => (
              <tr key={x.currency} className="border-t border-line">
                <th scope="row" className="py-2.5 text-left font-semibold">{x.currency}</th>
                <td className="py-2.5 text-right tabular-nums">{x.per_usd.toLocaleString('tr-TR', { maximumFractionDigits: 6 })} {x.currency}</td>
                <td className="py-2.5 pl-4 text-[13px] text-ink-2">{new Date(x.updated_at).toLocaleDateString('tr-TR')}{x.updated_by_name ? ` · ${x.updated_by_name}` : ''}</td>
                <td className="py-1.5 text-right"><Button variant="secondary" disabled={busy} onClick={() => { if (window.confirm(`${x.currency} kuru silinsin mi?`)) void save(x.currency, null) }}>Sil</Button></td>
              </tr>))}</tbody>
          </table>
        )}
        <form className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-subtle p-3" onSubmit={(e) => { e.preventDefault(); if (valid) void save(cur, n) }}>
          <div className="flex flex-col gap-1.5"><label htmlFor="fx-cur" className="label">Para birimi</label>
            <select id="fx-cur" className="field min-w-[120px]" value={cur} onChange={(e) => setCur(e.target.value)}><option value="">Seçin</option>{options.map((c) => <option key={c} value={c}>{c}</option>)}</select></div>
          <div className="flex flex-col gap-1.5"><label htmlFor="fx-val" className="label">1 USD kaç {cur || 'birim'}?</label>
            <input id="fx-val" className="field w-36 tabular-nums" inputMode="decimal" placeholder="örn. 10,05" value={val} onChange={(e) => setVal(e.target.value)} /></div>
          <Button type="submit" disabled={!valid || busy}>{busy ? 'Kaydediliyor…' : rows.some((x) => x.currency === cur) ? 'Güncelle' : 'Ekle'}</Button>
        </form>
      </div>
    </Card>
  )
}
