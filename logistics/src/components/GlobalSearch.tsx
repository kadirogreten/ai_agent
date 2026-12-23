import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search } from 'lucide-react'
import { api, type SearchHit } from '@/lib/api'

/** Üst çubuk araması: PML, gemi, müşteri, müşteri referansı, MAWB / HAWB / takip no. Yazdıkça arar; Enter ilk sonucu açar. */
export default function GlobalSearch() {
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<SearchHit[] | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) { setHits(null); return }
    let stale = false
    const t = window.setTimeout(() => { api.search(term).then((r) => { if (!stale) { setHits(r.results); setActive(0) } }).catch(() => { if (!stale) setHits([]) }) }, 250)
    return () => { stale = true; window.clearTimeout(t) }
  }, [q])
  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])
  const go = (h: SearchHit) => { setOpen(false); setQ(''); setHits(null); nav(`/isler/${h.id}`) }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { setOpen(false); return }
    if (!hits?.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % hits.length) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + hits.length) % hits.length) }
    else if (e.key === 'Enter') { e.preventDefault(); go(hits[active] ?? hits[0]) }
  }
  const show = open && q.trim().length >= 2 && hits !== null
  return (
    <div ref={box} className="relative min-w-0 flex-1 sm:max-w-[420px]">
      <label htmlFor="global-search" className="sr-only">İşlerde ara</label>
      <Search size={16} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" />
      <input id="global-search" type="search" role="combobox" aria-expanded={show} aria-controls="global-search-list" aria-autocomplete="list" autoComplete="off"
        className="field h-10 w-full pl-9" placeholder="PML, gemi, müşteri, MAWB ara" value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
      {show && (
        <ul id="global-search-list" role="listbox" className="absolute left-0 right-0 top-[calc(100%+4px)] z-30 m-0 max-h-[360px] list-none overflow-auto rounded-xl border border-line bg-surface p-1 shadow-card">
          {hits!.length === 0 ? <li className="px-3 py-2.5 text-sm text-ink-2">Sonuç yok.</li> : hits!.map((h, i) => (
            <li key={h.id} role="option" aria-selected={i === active}>
              <button type="button" onMouseEnter={() => setActive(i)} onClick={() => go(h)} className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-lg border-0 px-3 py-2 text-left ${i === active ? 'bg-brand-50' : 'bg-transparent'}`}>
                <span className="text-sm"><strong className="font-semibold">{h.reference}</strong>{h.vessel_name ? ` · ${h.vessel_name}` : ''}</span>
                <span className="text-[12.5px] text-ink-2">{[h.customer, h.mawb ? `MAWB ${h.mawb}` : null, `eşleşen: ${h.matched}`].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
