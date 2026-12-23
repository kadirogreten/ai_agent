import { useEffect, useRef, useState } from 'react'
import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react'
import { ApiError, usersApi, type OrgUser } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { fmtDate } from '@/lib/format'
import { Button, Card, ErrorState, Loading, PageHeader, StatusPill } from '@/design/ui'

/** Geçici şifre yalnız bir kez gösterilir; sayfadan çıkınca bir daha görülemez. */
function TempPassword({ name, email, password, onClose }: { name: string; email: string; password: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try { await navigator.clipboard.writeText(password); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* pano izni yok */ }
  }
  return (
    <div role="alertdialog" aria-labelledby="tp-title" className="flex flex-col gap-3 rounded-xl border border-warn-line bg-warn-bg p-4">
      <h2 id="tp-title" className="m-0 text-base font-semibold">{name} için geçici şifre</h2>
      <p className="m-0 text-sm text-ink-2">Bu şifre yalnız şimdi gösteriliyor. {email} adresiyle birlikte kullanıcıya güvenli bir yoldan iletin; ilk girişte kendi şifresini belirlemesi istenecek.</p>
      <div className="flex flex-wrap items-center gap-2">
        <code className="select-all rounded-lg border border-line bg-surface px-3 py-2 font-mono text-base tracking-wide">{password}</code>
        <Button variant="secondary" onClick={copy}>{copied ? <><Check size={15} aria-hidden /> Kopyalandı</> : <><Copy size={15} aria-hidden /> Kopyala</>}</Button>
        <Button onClick={onClose}>Şifreyi ilettim, kapat</Button>
      </div>
    </div>
  )
}

function AddForm({ onDone, onCancel }: { onDone: (u: OrgUser, pw: string) => void; onCancel: () => void }) {
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState<'member' | 'admin'>('member')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  async function save() {
    setSaving(true); setError(null)
    try { const r = await usersApi.create({ email, full_name: name, role }); onDone(r.user, r.temp_password) } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, 'Kullanıcı eklenemedi')); setSaving(false) }
  }
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <h2 id="user-form-title" className="m-0 text-lg font-semibold">Kullanıcı ekle</h2>
      <div className="flex flex-col gap-1.5"><label htmlFor="uf-name" className="label">Ad soyad</label><input id="uf-name" className="field" required autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="flex flex-col gap-1.5"><label htmlFor="uf-email" className="label">E-posta</label><input id="uf-email" type="email" className="field" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} /><span className="hint">Giriş adı olarak kullanılır. Sistem e-posta göndermez.</span></div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="uf-role" className="label">Yetki</label>
        <select id="uf-role" className="field" value={role} onChange={(e) => setRole(e.target.value as 'member' | 'admin')}><option value="member">Kullanıcı</option><option value="admin">Yönetici</option></select>
        <span className="hint">Yönetici: teklifleri onaylar ve kullanıcıları yönetir. Kullanıcı: işleri yürütür, teklifi onaya gönderir.</span>
      </div>
      {error && <ErrorState message={error.message} details={error.details} />}
      <div className="flex justify-end gap-2"><Button variant="secondary" onClick={onCancel} disabled={saving}>Vazgeç</Button><Button type="submit" disabled={saving || !email.trim() || !name.trim()}>{saving ? 'Ekleniyor…' : 'Ekle ve geçici şifre üret'}</Button></div>
    </form>
  )
}

/** Kullanıcılar: yalnız yönetici görür. Şifreyi yönetici belirlemez; sistem geçici şifre üretir. */
export default function Users({ embedded = false }: { embedded?: boolean }) {
  const list = useAsync(() => usersApi.list(), [])
  const [adding, setAdding] = useState(false)
  const [temp, setTemp] = useState<{ name: string; email: string; password: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    if (adding && !el.open) el.showModal()
    if (!adding && el.open) el.close()
  }, [adding])
  const rows = list.data?.users ?? []
  const me = list.data?.me

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id); setError(null)
    try { await fn(); list.reload() } catch (e) { setError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'İşlem başarısız') } finally { setBusy(null) }
  }
  const reset = (u: OrgUser) => {
    if (!window.confirm(`${u.full_name} için şifre sıfırlansın mı? Mevcut şifresi ve açık oturumları geçersiz olur.`)) return
    void act(u.id, async () => { const r = await usersApi.resetPassword(u.id); setTemp({ name: u.full_name, email: u.email, password: r.temp_password }) })
  }
  const toggleActive = (u: OrgUser) => {
    if (u.is_active && !window.confirm(`${u.full_name} pasife alınsın mı? Giriş yapamaz; kayıtları durur.`)) return
    void act(u.id, () => usersApi.update(u.id, { is_active: !u.is_active }))
  }
  const remove = (u: OrgUser) => {
    if (!window.confirm(`${u.full_name} (${u.email}) hesabı silinsin mi? Bu işlem geri alınamaz.`)) return
    void act(u.id, () => usersApi.remove(u.id))
  }

  return (
    <>
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="m-0 text-[15px] text-ink-2">Sisteme kimlerin girebildiği. Yeni kullanıcıya geçici şifre üretilir; ilk girişte kendi şifresini belirler.</p>
          <Button onClick={() => { setTemp(null); setAdding(true) }}><Plus size={16} aria-hidden /> Kullanıcı ekle</Button>
        </div>
      ) : (
        <PageHeader title="Kullanıcılar" desc="Sisteme kimlerin girebildiği. Yeni kullanıcıya geçici şifre üretilir; ilk girişte kendi şifresini belirler."
          actions={<Button onClick={() => { setTemp(null); setAdding(true) }}><Plus size={16} aria-hidden /> Kullanıcı ekle</Button>} />
      )}
      {temp && <TempPassword {...temp} onClose={() => setTemp(null)} />}
      {error && <p role="alert" className="m-0 text-sm text-bad">{error}</p>}
      {list.status === 'error' && <ErrorState message={list.error.message} onRetry={list.reload} />}
      {list.status === 'loading' && !list.data ? <Loading /> : rows.length > 0 && (
        <Card pad="p-0" className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-sm">
              <thead className="bg-subtle"><tr className="text-left text-xs font-semibold text-ink-3">
                <th scope="col" className="px-5 py-2.5">Kullanıcı</th><th scope="col" className="px-5 py-2.5">Yetki</th><th scope="col" className="px-5 py-2.5">Durum</th>
                <th scope="col" className="px-5 py-2.5">Son giriş</th><th scope="col" className="px-5 py-2.5"><span className="sr-only">İşlemler</span></th>
              </tr></thead>
              <tbody>{rows.map((u) => {
                const self = u.id === me
                return (
                  <tr key={u.id} className={`border-t border-line align-middle ${u.is_active ? '' : 'text-ink-3'}`}>
                    <th scope="row" className="px-5 py-3 text-left"><span className="font-semibold">{u.full_name}{self && <span className="ml-2 text-xs font-medium text-ink-3">(siz)</span>}</span><span className="block break-all text-[13px] font-normal text-ink-2">{u.email}</span></th>
                    <td className="px-5 py-2">
                      {self ? (u.role === 'admin' ? 'Yönetici' : 'Kullanıcı') : (
                        <select aria-label={`${u.full_name} yetkisi`} className="field w-auto min-w-[130px]" value={u.role} disabled={busy === u.id}
                          onChange={(e) => act(u.id, () => usersApi.update(u.id, { role: e.target.value as 'admin' | 'member' }))}>
                          <option value="member">Kullanıcı</option><option value="admin">Yönetici</option>
                        </select>
                      )}
                    </td>
                    <td className="px-5 py-3">{!u.is_active ? <StatusPill kind="agent">Pasif</StatusPill> : u.must_change_password ? <StatusPill kind="you">Geçici şifre</StatusPill> : <StatusPill kind="done">Etkin</StatusPill>}</td>
                    <td className="whitespace-nowrap px-5 py-3 text-ink-2">{u.last_login_at ? fmtDate(u.last_login_at) : 'Hiç girmedi'}</td>
                    <td className="px-5 py-2">
                      {self ? <span className="text-[13px] text-ink-3">Şifreniz: Hesabım sayfası</span> : (
                        <span className="flex flex-wrap justify-end gap-2">
                          {u.is_active && <Button variant="secondary" disabled={busy === u.id} onClick={() => reset(u)}><KeyRound size={15} aria-hidden /> Şifre sıfırla</Button>}
                          <Button variant="secondary" disabled={busy === u.id} onClick={() => toggleActive(u)}>{u.is_active ? 'Pasife al' : 'Etkinleştir'}</Button>
                          {!u.last_login_at && <Button variant="danger" disabled={busy === u.id} aria-label={`${u.full_name} hesabını sil`} onClick={() => remove(u)}><Trash2 size={15} aria-hidden /> Sil</Button>}
                        </span>
                      )}
                    </td>
                  </tr>
                )
              })}</tbody>
            </table>
          </div>
        </Card>
      )}
      <p className="hint m-0 max-w-2xl">Kendi yetkinizi veya durumunuzu değiştiremezsiniz; böylece sistemde her zaman en az bir yönetici kalır. Giriş yapmış bir hesap silinmez, pasife alınır.</p>

      <dialog ref={dialog} onClose={() => setAdding(false)} aria-labelledby="user-form-title"
        className="w-[min(94vw,480px)] rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/40">
        {adding && <div className="p-5"><AddForm onCancel={() => setAdding(false)} onDone={(u, pw) => { setAdding(false); setTemp({ name: u.full_name, email: u.email, password: pw }); list.reload() }} /></div>}
      </dialog>
    </>
  )
}
