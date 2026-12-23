import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { ErrorState, Loading, PageHeader } from '@/design/ui'
import { LlmCard, RETURN, SettingsCard } from './Mail'

/** Ayarlar: posta kutusu bağlantısı ve yapay zekâ (OpenAI) ayarları. Mailler E-posta sayfasındadır. */
export default function Settings() {
  const [sp, setSp] = useSearchParams()
  const ret = sp.get('baglanti')
  const settings = useAsync(() => mailApi.settings(), [])
  const llm = useAsync(() => mailApi.llm(), [])
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null)
  // Microsoft'tan dönüş sonucu bir kez gösterilir ve adres çubuğundan temizlenir.
  useEffect(() => { if (ret) { setBanner(RETURN[ret] ?? RETURN.hata); setSp({}, { replace: true }) } }, [ret, setSp])
  const s = settings.data, l = llm.data
  return (
    <>
      <PageHeader title="Ayarlar" desc="Posta kutusu bağlantısı, eşitleme sıklığı ve yapay zekâ (OpenAI) ayarları. Anahtarlar şifreli saklanır ve ekranda yeniden gösterilmez." />
      {banner && (
        <p role="status" className={`m-0 flex items-start gap-2 rounded-xl border px-4 py-3 text-sm ${banner.ok ? 'border-ok bg-ok-bg text-ok' : 'border-bad bg-bad-bg text-bad'}`}>
          {banner.ok && <CheckCircle2 size={18} aria-hidden className="mt-0.5 flex-none" />}{banner.text}
        </p>
      )}
      {settings.status === 'loading' && !s ? <Loading />
        : !s ? <ErrorState message={settings.error?.message ?? 'Posta kutusu ayarları yüklenemedi'} onRetry={settings.reload} />
        : <SettingsCard key={`${s.configured}-${s.connected}-${s.client_id}-${s.auto_sync_minutes}-${s.removed_retention_days}`} s={s} onChanged={settings.reload} />}
      {llm.status === 'error' && !l ? <ErrorState message={llm.error?.message ?? 'Yapay zekâ ayarları yüklenemedi'} onRetry={llm.reload} />
        : l ? <LlmCard key={`${l.configured}-${l.model}-${l.prices.in}-${l.prices.out}-${l.spend.calls}-${l.monthly_budget_usd}-${l.auto_read_costs}`} s={l} onChanged={llm.reload} /> : null}
    </>
  )
}
