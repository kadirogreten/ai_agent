/**
 * /api/users — organizasyon içi kullanıcı yönetimi. Yalnız yönetici (admin) erişir.
 * Şifreyi yönetici belirlemez: sistem geçici şifre üretir, bir kez gösterir; kullanıcı ilk girişte değiştirir.
 */
import { randomBytes } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { hashPassword } from '../lib/auth.js'
import { pgCode, query, queryOne } from '../lib/db.js'
import { HttpError, requireUser, type AuthedUser } from '../lib/requireUser.js'

const router = Router()
type Row = Record<string, unknown>
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const COLS = 'id, email, full_name, role, is_active, must_change_password, last_login_at, created_at'

function admin(fn: (ctx: { user: AuthedUser; req: Request; res: Response }) => Promise<unknown>) {
  return async (req: Request, res: Response) => {
    try {
      const user = await requireUser(req)
      if (user.mustChangePassword) throw new HttpError(403, 'Önce şifrenizi değiştirin')
      if (user.role !== 'admin') throw new HttpError(403, 'Bu işlem için yönetici yetkisi gerekir')
      const out = await fn({ user, req, res })
      if (!res.headersSent) res.json(out ?? { ok: true })
    } catch (e) {
      if (e instanceof HttpError) { res.status(e.status).json({ error: e.message, details: e.details }); return }
      console.error('[users]', req.method, req.path, e instanceof Error ? e.message : e)
      res.status(500).json({ error: 'Beklenmeyen bir hata oluştu' })
    }
  }
}

function target(req: Request, user: AuthedUser, selfMessage: string): string {
  const id = req.params.id
  if (!UUID_RE.test(id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  if (id === user.userId) throw new HttpError(409, selfMessage)
  return id
}

const tempPassword = () => randomBytes(12).toString('base64url')

router.get('/', admin(async ({ user }) => ({
  users: await query<Row>(`SELECT ${COLS} FROM users WHERE org_id = $1 ORDER BY is_active DESC, lower(full_name)`, [user.orgId]),
  me: user.userId,
})))

router.post('/', admin(async ({ user, req, res }) => {
  const b = (req.body ?? {}) as Row
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase().slice(0, 254) : ''
  const full_name = typeof b.full_name === 'string' ? b.full_name.trim().slice(0, 120) : ''
  const role = b.role === 'admin' ? 'admin' : b.role === 'member' || b.role == null ? 'member' : null
  const errors: string[] = []
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Geçerli bir e-posta girin')
  if (!full_name) errors.push('Ad soyad zorunlu')
  if (role == null) errors.push('Rol geçersiz')
  if (errors.length) throw new HttpError(400, 'Girdi geçersiz', errors)
  const pw = tempPassword()
  try {
    const row = await queryOne<Row>(
      `INSERT INTO users (org_id, email, password_hash, full_name, role, must_change_password) VALUES ($1, $2, $3, $4, $5, true) RETURNING ${COLS}`,
      [user.orgId, email, await hashPassword(pw), full_name, role])
    console.log('[users] oluşturuldu', row?.id, 'yapan', user.userId)
    // Geçici şifre yalnız bu yanıtta döner; hiçbir yerde saklanmaz ve günlüğe yazılmaz.
    res.status(201).json({ user: row, temp_password: pw })
  } catch (e) {
    // E-posta tüm sistemde tekildir; başka organizasyonda da olsa aynı yanıt verilir.
    if (pgCode(e) === '23505') throw new HttpError(409, 'Bu e-posta ile bir kullanıcı zaten var')
    throw e
  }
}))

router.patch('/:id', admin(async ({ user, req }) => {
  const id = target(req, user, 'Kendi rolünüzü veya durumunuzu değiştiremezsiniz; başka bir yönetici yapmalı')
  const b = (req.body ?? {}) as Row
  const sets: string[] = []
  const params: unknown[] = [id, user.orgId]
  if ('full_name' in b) {
    const n = typeof b.full_name === 'string' ? b.full_name.trim().slice(0, 120) : ''
    if (!n) throw new HttpError(400, 'Girdi geçersiz', ['Ad soyad zorunlu'])
    params.push(n); sets.push(`full_name = $${params.length}`)
  }
  if ('role' in b) {
    if (b.role !== 'admin' && b.role !== 'member') throw new HttpError(400, 'Girdi geçersiz', ['Rol geçersiz'])
    params.push(b.role); sets.push(`role = $${params.length}`)
  }
  if ('is_active' in b) {
    if (typeof b.is_active !== 'boolean') throw new HttpError(400, 'Girdi geçersiz', ['Durum geçersiz'])
    params.push(b.is_active); sets.push(`is_active = $${params.length}`)
  }
  if (sets.length === 0) throw new HttpError(400, 'Güncellenecek alan yok')
  // İşlemi yapan yönetici kendini değiştiremediği için organizasyonda her zaman en az bir etkin yönetici kalır.
  const row = await queryOne<Row>(`UPDATE users SET ${sets.join(', ')} WHERE id = $1 AND org_id = $2 RETURNING ${COLS}`, params)
  if (!row) throw new HttpError(404, 'Kullanıcı bulunamadı')
  console.log('[users] güncellendi', id, 'yapan', user.userId)
  return { user: row }
}))

router.post('/:id/reset-password', admin(async ({ user, req }) => {
  const id = target(req, user, 'Kendi şifrenizi Hesabım sayfasından değiştirin')
  const pw = tempPassword()
  // password_changed_at: kullanıcının açık oturumları düşer. Uygulama saati kullanılır (belirteçlerin iat değeriyle aynı saat).
  const row = await queryOne<Row>(
    `UPDATE users SET password_hash = $3, must_change_password = true, password_changed_at = to_timestamp($4) WHERE id = $1 AND org_id = $2 RETURNING ${COLS}`,
    [id, user.orgId, await hashPassword(pw), Math.floor(Date.now() / 1000)])
  if (!row) throw new HttpError(404, 'Kullanıcı bulunamadı')
  console.log('[users] şifre sıfırlandı', id, 'yapan', user.userId)
  return { user: row, temp_password: pw }
}))

/** Yalnız hiç giriş yapmamış kullanıcı silinir (yanlış açılan hesap). Kullanılmış hesap pasife alınır. */
router.delete('/:id', admin(async ({ user, req }) => {
  const id = target(req, user, 'Kendi hesabınızı silemezsiniz')
  const row = await queryOne<{ id: string }>('DELETE FROM users WHERE id = $1 AND org_id = $2 AND last_login_at IS NULL RETURNING id', [id, user.orgId])
  if (!row) {
    if (await queryOne('SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2', [id, user.orgId])) throw new HttpError(409, 'Giriş yapmış kullanıcı silinemez; pasife alın')
    throw new HttpError(404, 'Kullanıcı bulunamadı')
  }
  console.log('[users] silindi', id, 'yapan', user.userId)
  return { deleted: true }
}))

export default router
