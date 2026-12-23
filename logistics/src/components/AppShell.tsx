import { useState, type ReactNode } from 'react'
import { NavLink, Outlet } from 'react-router-dom'
import { BookOpen, Box, Mail as MailIcon, CheckCircle2, UserCog, Users as UsersIcon, Globe, Home, List, LogOut, Menu, Plus, Route as RouteIcon, X, BarChart3, Settings as SettingsIcon } from 'lucide-react'
import { logout } from '@/lib/api'
import type { SessionUser } from '@/lib/session'
import { LinkButton } from '@/design/ui'

type Item = { to: string; label: string; icon: ReactNode; soon?: boolean }
const MAIN: Item[] = [
  { to: '/', label: 'Ana sayfa', icon: <Home size={17} aria-hidden /> },
  { to: '/gosterge', label: 'Gösterge paneli', icon: <BarChart3 size={17} aria-hidden /> },
  { to: '/isler', label: 'İşler', icon: <List size={17} aria-hidden /> },
  { to: '/onaylar', label: 'Onaylar', icon: <CheckCircle2 size={17} aria-hidden /> },
  { to: '/eposta', label: 'E-posta', icon: <MailIcon size={17} aria-hidden /> },
]
const LOG: Item[] = [
  { to: '/taraflar', label: 'Taraflar ve acentalar', icon: <Globe size={17} aria-hidden /> },
  { to: '/rehber', label: 'Liman–havalimanı rehberi', icon: <RouteIcon size={17} aria-hidden /> },
]

function NavItem({ item, onNavigate }: { item: Item; onNavigate: () => void }) {
  if (item.soon) {
    return (
      <span aria-disabled className="flex min-h-[38px] items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium text-ink-3">
        {item.icon}<span>{item.label}</span>
        <span className="ml-auto rounded-full bg-neutral-bg px-2 text-[11px] font-semibold text-ink-3">Yakında</span>
      </span>
    )
  }
  return (
    <NavLink to={item.to} end={item.to === '/'} onClick={onNavigate}
      className={({ isActive }) => `flex min-h-[38px] items-center gap-2.5 rounded-lg px-2.5 text-sm no-underline ${isActive ? 'bg-brand-50 font-semibold text-brand' : 'font-medium text-ink-2 hover:bg-subtle'}`}>
      {item.icon}<span>{item.label}</span>
    </NavLink>
  )
}

export default function AppShell({ user }: { user: SessionUser }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const initials = user.full_name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toLocaleUpperCase('tr') || '?'
  return (
    <div className="flex min-h-full flex-col bg-bg text-ink lg:flex-row">
      <aside className={`${open ? 'flex' : 'hidden'} w-full flex-shrink-0 flex-col gap-[18px] border-b border-line bg-surface px-3 py-4 lg:flex lg:w-[248px] lg:border-b-0 lg:border-r`}>
        <div className="flex items-center gap-2.5 px-1">
          <span className="flex h-[30px] w-[30px] items-center justify-center rounded-lg bg-ink text-white"><Box size={17} aria-hidden /></span>
          <span className="text-base font-bold tracking-tight">AgentArmy</span>
          <span className="rounded-md bg-brand-50 px-1.5 py-0.5 text-[11px] font-semibold text-brand">Lojistik</span>
        </div>
        <nav aria-label="Ana menü" className="flex flex-col gap-[18px]">
          <div className="flex flex-col gap-0.5">{MAIN.map((i) => <NavItem key={i.to} item={i} onNavigate={close} />)}</div>
          <div className="flex flex-col gap-0.5">
            <span className="px-2.5 text-[11px] font-semibold tracking-wider text-ink-3">LOJİSTİK</span>
            {LOG.map((i) => <NavItem key={i.to} item={i} onNavigate={close} />)}
          </div>
        </nav>
        <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-2.5">
          <NavItem item={{ to: '/ayarlar', label: 'Ayarlar', icon: <SettingsIcon size={17} aria-hidden /> }} onNavigate={close} />
          <NavItem item={{ to: '/baslangic', label: 'Başlangıç rehberi', icon: <BookOpen size={17} aria-hidden /> }} onNavigate={close} />
          {user.role === 'admin' && <NavItem item={{ to: '/kullanicilar', label: 'Kullanıcılar', icon: <UsersIcon size={17} aria-hidden /> }} onNavigate={close} />}
          <NavItem item={{ to: '/hesap', label: 'Hesabım', icon: <UserCog size={17} aria-hidden /> }} onNavigate={close} />
          <button type="button" onClick={logout}
            className="flex min-h-[38px] w-full items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium text-ink-2 hover:bg-subtle">
            <LogOut size={17} aria-hidden /> Çıkış yap
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-3 lg:px-8">
          <button type="button" aria-label={open ? 'Menüyü kapat' : 'Menüyü aç'} aria-expanded={open} onClick={() => setOpen((o) => !o)}
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-line lg:hidden">
            {open ? <X size={18} aria-hidden /> : <Menu size={18} aria-hidden />}
          </button>
          <div className="ml-auto flex items-center gap-2.5">
            <LinkButton to="/yeni"><Plus size={16} aria-hidden /> Yeni iş</LinkButton>
            <span title={`${user.full_name} · ${user.email}`} aria-label={`Oturum: ${user.full_name}`} className="flex h-9 w-9 items-center justify-center rounded-full bg-brand-100 text-[13px] font-bold text-brand">{initials}</span>
          </div>
        </header>
        <main className="flex w-full max-w-[1240px] flex-col gap-6 px-4 pb-12 pt-7 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
