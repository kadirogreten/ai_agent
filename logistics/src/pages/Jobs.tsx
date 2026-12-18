import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { api } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { EmptyState, ErrorState, LinkButton, Loading, PageHeader } from '@/design/ui'
import { ShipmentTable } from '@/components/ShipmentBits'

type Scope = 'open' | 'you' | 'closed'
const SCOPES: { key: Scope; label: string }[] = [
  { key: 'open', label: 'Açık' }, { key: 'you', label: 'Sizi bekleyen' }, { key: 'closed', label: 'Kapanan' },
]

export default function Jobs() {
  const [scope, setScope] = useState<Scope>('open')
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(input.trim()), 300); return () => clearTimeout(t) }, [input])
  const list = useAsync(() => api.shipments(scope, q), [scope, q])
  const rows = list.data?.shipments ?? []

  return (
    <>
      <PageHeader title="İşler" desc="Önce sizi bekleyenler, sonra son tarihi en yakın olanlar listelenir." />
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="Filtre" className="inline-flex rounded-[9px] bg-neutral-bg p-[3px]">
          {SCOPES.map((s) => (
            <button key={s.key} type="button" aria-pressed={scope === s.key} onClick={() => setScope(s.key)}
              className={`min-h-[34px] rounded-[7px] px-3.5 text-[13px] font-semibold ${scope === s.key ? 'bg-surface text-ink shadow-card' : 'text-ink-2'}`}>
              {s.label}
            </button>
          ))}
        </div>
        <label htmlFor="q" className="sr-only">Referans veya gemi ara</label>
        <div className="flex min-h-[40px] max-w-xs flex-1 items-center gap-2 rounded-lg border border-line-strong bg-surface px-3">
          <Search size={16} aria-hidden className="text-ink-3" />
          <input id="q" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Referans veya gemi"
            className="flex-1 border-0 bg-transparent text-sm outline-none" />
        </div>
      </div>

      {list.status === 'error' && <ErrorState message={list.error.message} details={list.error.details} onRetry={list.reload} />}
      {list.status === 'loading' && !list.data ? <Loading />
        : rows.length === 0 && list.status !== 'error' ? (
          <EmptyState title={q ? 'Aramayla eşleşen iş yok' : scope === 'you' ? 'Sizi bekleyen iş yok' : scope === 'closed' ? 'Kapanan iş yok' : 'Henüz iş yok'}
            desc={q ? 'Farklı bir referans veya gemi adı deneyin.' : undefined}
            action={!q && scope === 'open' ? <LinkButton to="/yeni">Yeni iş</LinkButton> : undefined} />
        ) : rows.length > 0 ? <ShipmentTable rows={rows} /> : null}
    </>
  )
}
