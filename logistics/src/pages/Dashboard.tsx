import { api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { EmptyState, ErrorState, LinkButton, Loading, PageHeader, SectionTitle, Stat } from '@/design/ui'
import { ShipmentTable, WaitingCard } from '@/components/ShipmentBits'

export default function Dashboard() {
  const d = useAsync(() => api.dashboard(), [])
  if (d.status === 'loading' && !d.data) return <Loading />
  if (d.status === 'error' && !d.data) return <ErrorState message={d.error.message} details={d.error.details} onRetry={d.reload} />
  const data = d.data!
  const { counts } = data
  const total = counts.you + counts.agent + counts.external + counts.blocked
  const title = counts.you === 0 ? 'Sizi bekleyen iş yok' : `${counts.you} iş sizi bekliyor`
  const today = new Date().toLocaleDateString('tr-TR', { weekday: 'long', day: 'numeric', month: 'long' })

  return (
    <>
      <PageHeader eyebrow={today} title={title}
        desc={total === 0 ? 'Henüz açık iş yok. İlk talebi oluşturarak başlayın.' : `${total} açık iş var. Siz onaylamadan dışarıya hiçbir şey gönderilmez.`} />
      {d.status === 'error' && <ErrorState message={`Güncellenemedi: ${d.error.message}`} onRetry={d.reload} />}
      <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(200px,1fr))]">
        <Stat kind="you" label="Sizi bekliyor" value={counts.you} />
        <Stat kind="agent" label="Ajan çalışıyor" value={counts.agent} />
        <Stat kind="ext" label="Dış yanıt bekleniyor" value={counts.external} />
        <Stat kind="done" label="Bu hafta tamamlanan" value={counts.closed_this_week} />
      </div>

      {total === 0 ? (
        <EmptyState title="İlk işinizi oluşturun" desc="Müşteri talebini formla girin; sistem eksik bilgileri işaretler ve ücrete esas ağırlığı hesaplar."
          action={<span className="flex flex-wrap justify-center gap-2"><LinkButton to="/yeni">Yeni iş</LinkButton><LinkButton to="/baslangic" variant="secondary">Başlangıç rehberi</LinkButton></span>} />
      ) : (
        <>
          <section className="flex flex-col gap-3">
            <SectionTitle>Sizi bekleyenler</SectionTitle>
            {data.waiting_on_you.length === 0
              ? <p className="m-0 text-sm text-ink-2">Şu an sizden beklenen bir adım yok.</p>
              : data.waiting_on_you.map((s) => <WaitingCard key={s.id} s={s} />)}
          </section>
          {data.in_progress.length > 0 && (
            <section className="flex flex-col gap-3">
              <SectionTitle right={<LinkButton to="/isler" variant="ghost">Tüm işler</LinkButton>}>Devam edenler</SectionTitle>
              <ShipmentTable rows={data.in_progress} />
            </section>
          )}
        </>
      )}
    </>
  )
}
