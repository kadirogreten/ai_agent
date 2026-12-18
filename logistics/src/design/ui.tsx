import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertCircle, Inbox, Loader2 } from 'lucide-react'
import { STAGE_LABELS, type StatusKind } from '@/lib/format'

/** Beş durum etiketi — tüm ekranlarda aynı metin ve renk (tasarım: "Durum dili"). */
const STATUS: Record<StatusKind, { label: string; cls: string; dot: string }> = {
  you: { label: 'Sizi bekliyor', cls: 'text-warn bg-warn-bg', dot: 'bg-warn-dot' },
  agent: { label: 'Ajan çalışıyor', cls: 'text-brand bg-brand-50', dot: 'bg-brand' },
  ext: { label: 'Dış yanıt bekleniyor', cls: 'text-ink-2 bg-neutral-bg', dot: 'bg-neutral-dot' },
  done: { label: 'Tamamlandı', cls: 'text-ok bg-ok-bg', dot: 'bg-ok-dot' },
  bad: { label: 'Sorun var', cls: 'text-bad bg-bad-bg', dot: 'bg-bad-dot' },
}

export function StatusPill({ kind, children }: { kind: StatusKind; children?: ReactNode }) {
  const s = STATUS[kind]
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${s.cls}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {children ?? s.label}
    </span>
  )
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
const BTN: Record<Variant, string> = {
  primary: 'bg-brand text-white border-brand hover:bg-brand-hover',
  secondary: 'bg-surface text-ink border-line-strong hover:bg-subtle',
  ghost: 'bg-transparent text-brand border-transparent hover:bg-brand-50',
  danger: 'bg-surface text-bad border-line-strong hover:bg-bad-bg',
}
const btnCls = (v: Variant, lg?: boolean, extra = '') =>
  `inline-flex items-center justify-center gap-2 rounded-lg border px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${lg ? 'min-h-[44px]' : 'min-h-[40px]'} ${BTN[v]} ${extra}`

export function Button({ variant = 'primary', lg, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; lg?: boolean }) {
  return <button type="button" {...p} className={btnCls(variant, lg, className)} />
}

export function LinkButton({ to, variant = 'primary', lg, className, children }: { to: string; variant?: Variant; lg?: boolean; className?: string; children: ReactNode }) {
  return <Link to={to} className={btnCls(variant, lg, className)}>{children}</Link>
}

export function Card({ children, className = '', pad = 'p-5' }: { children: ReactNode; className?: string; pad?: string }) {
  return <div className={`rounded-xl border border-line bg-surface shadow-card ${pad} ${className}`}>{children}</div>
}

export function PageHeader({ title, desc, eyebrow, actions }: { title: string; desc?: string; eyebrow?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1.5">
        {eyebrow && <span className="text-[13px] font-medium text-ink-3">{eyebrow}</span>}
        <h1 className="m-0 text-2xl font-bold tracking-tight">{title}</h1>
        {desc && <p className="m-0 text-[15px] text-ink-2">{desc}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2.5">{actions}</div>}
    </div>
  )
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h2 className="m-0 text-base font-semibold">{children}</h2>
      {right}
    </div>
  )
}

/** 9 aşamalı ilerleme çubuğu. `current`: 0–8; 9 = hepsi tamam. */
export function StageBar({ current, compact }: { current: number; compact?: boolean }) {
  const label = current >= STAGE_LABELS.length ? 'Kapandı' : STAGE_LABELS[current]
  return (
    <div className={`flex flex-col gap-1.5 ${compact ? 'min-w-[150px]' : ''}`}>
      {compact && <span className="text-[13px] font-medium">{label}</span>}
      <div role="img" aria-label={`Aşama: ${label}`} className="flex gap-1">
        {STAGE_LABELS.map((s, i) => (
          <div key={s} className="flex flex-1 flex-col gap-1.5">
            <div className={`h-1 rounded-sm ${i < current ? 'bg-brand' : i === current ? 'bg-warn-dot' : 'bg-line'}`} />
            {!compact && <span className={`text-xs ${i === current ? 'font-semibold text-ink' : i < current ? 'text-ink' : 'text-ink-3'}`}>{s}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

export function Stat({ label, value, sub, kind }: { label: string; value: ReactNode; sub?: string; kind?: StatusKind }) {
  return (
    <Card pad="px-[18px] py-4">
      <div className="flex flex-col gap-1.5">
        <span className="flex items-center gap-2 text-[13px] font-medium text-ink-2">
          {kind && <span aria-hidden className={`h-2 w-2 rounded-full ${STATUS[kind].dot}`} />}
          {label}
        </span>
        <span className="text-[26px] font-bold tracking-tight">{value}</span>
        {sub && <span className="text-xs text-ink-3">{sub}</span>}
      </div>
    </Card>
  )
}

// ── Durum ekranları: her liste yükleniyor / boş / hata durumunu gösterir ─────
export function Loading({ label = 'Yükleniyor' }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center justify-center gap-2 py-16 text-sm text-ink-2">
      <Loader2 size={18} className="animate-spin" aria-hidden /> {label}…
    </div>
  )
}

export function ErrorState({ message, details, onRetry }: { message: string; details?: string[]; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-bad bg-bad-bg p-4">
      <span className="flex items-center gap-2 text-sm font-semibold text-bad"><AlertCircle size={18} aria-hidden /> {message}</span>
      {details && details.length > 0 && (
        <ul className="m-0 list-disc pl-5 text-sm text-ink">{details.map((d) => <li key={d}>{d}</li>)}</ul>
      )}
      {onRetry && <Button variant="secondary" onClick={onRetry}>Tekrar dene</Button>}
    </div>
  )
}

export function EmptyState({ title, desc, action }: { title: string; desc?: string; action?: ReactNode }) {
  return (
    <Card className="flex flex-col items-center gap-3 py-12 text-center">
      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-neutral-bg text-ink-3"><Inbox size={22} aria-hidden /></span>
      <span className="text-base font-semibold">{title}</span>
      {desc && <span className="max-w-md text-sm text-ink-2">{desc}</span>}
      {action}
    </Card>
  )
}
