/**
 * /api/auth — kendi kullanıcı tablomuzla giriş (Supabase Auth yok).
 */
import { Router, type Request, type Response } from 'express'
import {
  burnPasswordCheck, clearLoginAttempts, hashPassword, jwtSecret, registerLoginAttempt, signToken, TOKEN_TTL_SECONDS, validateNewPassword, verifyPassword,
} from '../lib/auth.js'
import { query, queryOne } from '../lib/db.js'
import { HttpError, requireUser } from '../lib/requireUser.js'

const router = Router()

router.post('/login', async (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 254) : ''
    const password = typeof body.password === 'string' ? body.password.slice(0, 1024) : ''
    if (!email || !password) { res.status(400).json({ error: 'E-posta ve şifre zorunlu' }); return }

    const key = `${req.ip ?? '?'}|${email}`
    if (!registerLoginAttempt(key)) {
      res.status(429).json({ error: 'Çok fazla deneme yapıldı. 10 dakika sonra tekrar deneyin.' }); return
    }

    const u = await queryOne<{ id: string; org_id: string; role: string; email: string; full_name: string; password_hash: string; is_active: boolean; must_change_password: boolean }>(
      'SELECT id, org_id, role, email, full_name, password_hash, is_active, must_change_password FROM users WHERE email = $1', [email])
    let ok = false
    if (u) ok = await verifyPassword(password, u.password_hash)
    else await burnPasswordCheck(password)
    // Hangi bilginin yanlış olduğu söylenmez
    if (!u || !ok || !u.is_active) { res.status(401).json({ error: 'E-posta veya şifre hatalı' }); return }

    clearLoginAttempts(key)
    await query('UPDATE users SET last_login_at = now() WHERE id = $1', [u.id])
    const token = signToken({ sub: u.id, org: u.org_id, role: u.role }, jwtSecret())
    res.json({ token, expires_in: TOKEN_TTL_SECONDS, user: { id: u.id, email: u.email, full_name: u.full_name, role: u.role, must_change_password: u.must_change_password } })
  } catch (e) {
    console.error('[auth] login', e instanceof Error ? e.message : e)
    res.status(500).json({ error: 'Giriş yapılamadı' })
  }
})

router.get('/me', async (req: Request, res: Response) => {
  try {
    const u = await requireUser(req)
    const org = await queryOne<{ name: string }>('SELECT name FROM organizations WHERE id = $1', [u.orgId])
    res.json({ user: { id: u.userId, email: u.email, full_name: u.fullName, role: u.role, must_change_password: u.mustChangePassword, org_name: org?.name ?? null } })
  } catch (e) {
    if (e instanceof HttpError) { res.status(e.status).json({ error: e.message }); return }
    console.error('[auth] me', e instanceof Error ? e.message : e)
    res.status(500).json({ error: 'Beklenmeyen bir hata oluştu' })
  }
})

/**
 * Kendi şifresini değiştirme. Mevcut şifre doğrulanır; başarılı olunca diğer oturumlar düşer ve bu oturum için yeni belirteç döner.
 * Geçici şifreyle giren kullanıcının yapabildiği tek işlem budur.
 */
router.post('/change-password', async (req: Request, res: Response) => {
  try {
    const u = await requireUser(req)
    const body = (req.body ?? {}) as Record<string, unknown>
    const current = typeof body.current_password === 'string' ? body.current_password.slice(0, 1024) : ''
    const key = `pw|${u.userId}`
    if (!registerLoginAttempt(key)) { res.status(429).json({ error: 'Çok fazla deneme yapıldı. 10 dakika sonra tekrar deneyin.' }); return }
    const row = await queryOne<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1 AND is_active', [u.userId])
    if (!row || !current || !(await verifyPassword(current, row.password_hash))) { res.status(400).json({ error: 'Mevcut şifre hatalı' }); return }
    const problem = validateNewPassword(body.new_password, u.email, current)
    if (problem) { res.status(400).json({ error: problem }); return }
    const hash = await hashPassword(body.new_password as string)
    // Zaman damgası uygulama saatinden ve saniyeye yuvarlı: yeni belirtecin iat değeriyle aynı an (veritabanı saati farklı olsa da tutarlı).
    const nowMs = Date.now()
    await query('UPDATE users SET password_hash = $2, must_change_password = false, password_changed_at = to_timestamp($3) WHERE id = $1', [u.userId, hash, Math.floor(nowMs / 1000)])
    clearLoginAttempts(key)
    const token = signToken({ sub: u.userId, org: u.orgId, role: u.role }, jwtSecret(), TOKEN_TTL_SECONDS, nowMs)
    res.json({ token, expires_in: TOKEN_TTL_SECONDS, user: { id: u.userId, email: u.email, full_name: u.fullName, role: u.role, must_change_password: false } })
  } catch (e) {
    if (e instanceof HttpError) { res.status(e.status).json({ error: e.message }); return }
    console.error('[auth] change-password', e instanceof Error ? e.message : e)
    res.status(500).json({ error: 'Şifre değiştirilemedi' })
  }
})

export default router
