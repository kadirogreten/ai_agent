import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { ErrorState, Loading, PageHeader } from '@/design/ui'
import { LlmCard, RETURN, SettingsCard } from './Mail'
import Users from './Users'
import FxRatesCard from './FxRatesCard'

/** Ayarlar: posta kutusu bağlantısı ve yapay zekâ (OpenAI) ayarları. Mailler E-posta sayfasındadır. */
export default function Settings({ isAdmin = false }: { isAdmin?: boolean }) {
  const [sp, setSp] = useSearchParams()
  const ret = sp.get('baglanti')
  const settings = useAsync(() => mailApi.settings(), [])
  const llm = useAsync(() => mailApi.llm(), [])
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null)
  // Microsoft'tan dönüş sonucu bir kez gösterilir ve adres çubuğundan temizlenir.
  useEffect(() => { if (ret) { setBanner(RETURN[ret] ?? RETURN.hata); setSp({}, { replace: true }) } }, [ret, setSp])
  const s = settings.data, l = llm.data
  const TABS: [string, string][] = [['posta', 'Posta kutusu'], ['yapay-zeka', 'Yapay zekâ'], ['kurlar', 'Kurlar'], ...(isAdmin ? [['kullanicilar', 'Kullanıcılar'] as [string, string]] : [])]
  // Microsoft dönüşü her zaman posta sekmesinde gösterilir.
  const tab = ret ? 'posta' : TABS.find(([k]) => k === sp.get('sekme'))?.[0] ?? 'posta'
  return (
    <>
      <PageHeader title="Ayarlar" desc="Posta kutusu bağlantısı, yapay zekâ (OpenAI) ve kullanıcılar. Anahtarlar şifreli saklanır ve ekranda yeniden gösterilmez." />
      <div role="tablist" aria-label="Ayar bölümleri" className="flex flex-wrap gap-1 border-b border-line">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setSp(k === 'posta' ? {} : { sekme: k }, { replace: true })}
            className={`-mb-px cursor-pointer border-0 border-b-2 bg-transparent px-3.5 py-2.5 text-sm font-semibold ${tab === k ? 'border-brand text-brand' : 'border-transparent text-ink-2'}`}>{label}</button>
        ))}
      </div>
      {banner && (
        <p role="status" className={`m-0 flex items-start gap-2 rounded-xl border px-4 py-3 text-sm ${banner.ok ? 'border-ok bg-ok-bg text-ok' : 'border-bad bg-bad-bg text-bad'}`}>
          {banner.ok && <CheckCircle2 size={18} aria-hidden className="mt-0.5 flex-none" />}{banner.text}
        </p>
      )}
      {tab === 'posta' && (settings.status === 'loading' && !s ? <Loading />
        : !s ? <ErrorState message={settings.error?.message ?? 'Posta kutusu ayarları yüklenemedi'} onRetry={settings.reload} />
        : <SettingsCard key={`${s.configured}-${s.connected}-${s.client_id}-${s.auto_sync_minutes}-${s.removed_retention_days}`} s={s} onChanged={settings.reload} />)}
      {tab === 'yapay-zeka' && (llm.status === 'error' && !l ? <ErrorState message={llm.error?.message ?? 'Yapay zekâ ayarları yüklenemedi'} onRetry={llm.reload} />
        : l ? <LlmCard key={`${l.configured}-${l.model}-${l.prices.in}-${l.prices.out}-${l.spend.calls}-${l.monthly_budget_usd}-${l.auto_read_costs}`} s={l} onChanged={llm.reload} /> : <Loading />)}
      {tab === 'kurlar' && <FxRatesCard />}
      {tab === 'kullanicilar' && isAdmin && <Users embedded />}
    </>
  )
}
