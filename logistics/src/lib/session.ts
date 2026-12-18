import { useSyncExternalStore } from 'react'

export type SessionUser = { id: string; email: string; full_name: string; role: string; must_change_password?: boolean }
export type Session = { token: string; expiresAt: number; user: SessionUser }

const KEY = 'agentarmy.logistics.session'
const listeners = new Set<() => void>()
let cache: Session | null | undefined

function read(): Session | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as Session
    if (typeof s?.token !== 'string' || typeof s?.expiresAt !== 'number' || s.expiresAt <= Date.now()) return null
    return s
  } catch {
    return null
  }
}

export function getSession(): Session | null {
  if (cache === undefined) cache = read()
  if (cache && cache.expiresAt <= Date.now()) setSession(null)
  return cache ?? null
}

export function setSession(s: Session | null): void {
  cache = s
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s))
    else localStorage.removeItem(KEY)
  } catch { /* depolama kapalıysa oturum yalnız bu sekmede yaşar */ }
  listeners.forEach((l) => l())
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  // Başka sekmede çıkış yapılırsa bu sekme de güncellensin
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) { cache = read(); l() } }
  window.addEventListener('storage', onStorage)
  return () => { listeners.delete(l); window.removeEventListener('storage', onStorage) }
}

export function useSession(): Session | null {
  return useSyncExternalStore(subscribe, getSession, () => null)
}
