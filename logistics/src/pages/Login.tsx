import { useState, type FormEvent } from 'react'
import { Box } from 'lucide-react'
import { ApiError, login } from '@/lib/api'
import { Button, Card } from '@/design/ui'

export default function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    try {
      await login(email.trim(), password)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Giriş yapılamadı')
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-bg p-4">
      <Card className="w-full max-w-sm" pad="p-7">
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-ink text-white"><Box size={20} aria-hidden /></span>
            <span className="text-lg font-bold">AgentArmy Lojistik</span>
          </div>
          <h1 className="m-0 text-xl font-bold tracking-tight">Giriş yapın</h1>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="email" className="label">E-posta</label>
            <input id="email" type="email" autoComplete="username" required className="field" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="password" className="label">Şifre</label>
            <input id="password" type="password" autoComplete="current-password" required className="field" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          {error && <p role="alert" className="m-0 text-sm text-bad">{error}</p>}
          <Button type="submit" lg disabled={busy || !email || !password}>{busy ? 'Giriş yapılıyor…' : 'Giriş yap'}</Button>
          <p className="hint m-0">Hesabınız yoksa yöneticinizden kullanıcı oluşturmasını isteyin.</p>
        </form>
      </Card>
    </div>
  )
}
