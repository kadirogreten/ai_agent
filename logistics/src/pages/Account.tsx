import { useState } from 'react'
import { KeyRound } from 'lucide-react'
import { ApiError, changePassword, logout } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Button, Card, ErrorState, PageHeader } from '@/design/ui'

const MIN = 10

export function PasswordForm({ forced, onDone }: { forced?: boolean; onDone?: () => void }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState(false)
  const mismatch = again.length > 0 && next !== again
  const short = next.length > 0 && next.length < MIN

  async function save() {
    setSaving(true); setError(null); setOk(false)
    try {
      await changePassword(current, next)
      setCurrent(''); setNext(''); setAgain(''); setOk(true)
      onDone?.()
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Şifre değiştirilemedi') } finally { setSaving(false) }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (!mismatch && !short) void save() }}>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="pw-cur" className="label">{forced ? 'Size verilen geçici şifre' : 'Mevcut şifre'}</label>
        <input id="pw-cur" type="password" autoComplete="current-password" required className="field" value={current} onChange={(e) => setCurrent(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="pw-new" className="label">Yeni şifre</label>
        <input id="pw-new" type="password" autoComplete="new-password" required minLength={MIN} className="field" value={next} onChange={(e) => setNext(e.target.value)} aria-describedby="pw-new-hint" />
        <span id="pw-new-hint" className={`hint ${short ? '!text-bad' : ''}`}>En az {MIN} karakter. Uzun bir cümle, kısa ve karmaşık bir şifreden daha güvenlidir.</span>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="pw-again" className="label">Yeni şifre (tekrar)</label>
        <input id="pw-again" type="password" autoComplete="new-password" required className="field" value={again} onChange={(e) => setAgain(e.target.value)} aria-invalid={mismatch} />
        {mismatch && <span role="alert" className="hint !text-bad">İki şifre aynı değil.</span>}
      </div>
      {error && <ErrorState message={error} />}
      {ok && <p role="status" className="m-0 rounded-lg bg-ok-bg px-3 py-2.5 text-sm text-ok">Şifreniz değiştirildi. Diğer cihazlardaki oturumlarınız kapatıldı.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving || !current || !next || !again || mismatch || short}>{saving ? 'Kaydediliyor…' : 'Şifreyi değiştir'}</Button>
        {forced && <Button variant="secondary" onClick={logout} disabled={saving}>Çıkış yap</Button>}
      </div>
    </form>
  )
}

/** Geçici şifreyle giren kullanıcının gördüğü tek ekran. */
export function ForcedPasswordChange() {
  const session = useSession()
  return (
    <div className="flex min-h-full items-center justify-center bg-bg p-4 text-ink">
      <Card className="w-full max-w-md">
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand"><KeyRound size={18} aria-hidden /></span>
            <h1 className="m-0 text-xl font-bold tracking-tight">Şifrenizi belirleyin</h1>
          </div>
          <p className="m-0 text-sm text-ink-2">Merhaba {session?.user.full_name}. Hesabınız geçici bir şifreyle açıldı; devam etmeden önce yalnız sizin bildiğiniz bir şifre belirleyin.</p>
          <PasswordForm forced />
        </div>
      </Card>
    </div>
  )
}

export default function Account() {
  const session = useSession()
  const u = session?.user
  return (
    <>
      <PageHeader title="Hesabım" desc="Giriş bilgileriniz ve şifreniz." />
      <div className="grid max-w-3xl gap-5">
        <Card>
          <dl className="m-0 grid grid-cols-[120px_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-ink-2">Ad soyad</dt><dd className="m-0">{u?.full_name}</dd>
            <dt className="text-ink-2">E-posta</dt><dd className="m-0 break-all">{u?.email}</dd>
            <dt className="text-ink-2">Yetki</dt><dd className="m-0">{u?.role === 'admin' ? 'Yönetici' : 'Kullanıcı'}</dd>
          </dl>
          <span className="hint mt-3 block">Adınızı veya yetkinizi bir yönetici Kullanıcılar sayfasından değiştirebilir.</span>
        </Card>
        <Card>
          <div className="flex flex-col gap-4">
            <h2 className="m-0 text-base font-semibold">Şifre değiştir</h2>
            <PasswordForm />
          </div>
        </Card>
      </div>
    </>
  )
}
