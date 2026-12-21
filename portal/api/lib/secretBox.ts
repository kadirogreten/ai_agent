/**
 * Veritabanında saklanan sırlar (OAuth istemci anahtarı, yenileme belirteci) için şifreleme: AES-256-GCM.
 * Anahtar AUTH_JWT_SECRET'tan ayrı bir amaç etiketiyle türetilir; o değer değişirse saklı sırlar okunamaz
 * ve bağlantının yeniden kurulması gerekir (bilinçli: sızan bir veritabanı yedeği tek başına işe yaramaz).
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

const keys = new Map<string, Buffer>()
function keyFor(secret: string, purpose: string): Buffer {
  const k = `${purpose}|${secret}`
  let v = keys.get(k)
  if (!v) { v = scryptSync(secret, `agentarmy:${purpose}:v1`, 32); keys.set(k, v) }
  return v
}

export function seal(plain: string, secret: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', keyFor(secret, 'secretbox'), iv)
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`
}

/** Bozuk, değiştirilmiş veya başka anahtarla şifrelenmiş değer için null döner. */
export function open(sealed: string | null | undefined, secret: string): string | null {
  if (typeof sealed !== 'string') return null
  const p = sealed.split('.')
  if (p.length !== 4 || p[0] !== 'v1') return null
  try {
    const d = createDecipheriv('aes-256-gcm', keyFor(secret, 'secretbox'), Buffer.from(p[1], 'base64url'))
    d.setAuthTag(Buffer.from(p[2], 'base64url'))
    return Buffer.concat([d.update(Buffer.from(p[3], 'base64url')), d.final()]).toString('utf8')
  } catch { return null }
}

// ── OAuth "state": geri dönüş isteğinin bizim başlattığımız bağlantıya ait olduğunu kanıtlar ──
export type OAuthState = { org: string; user: string; exp: number; nonce: string }

export function signState(s: { org: string; user: string }, secret: string, ttlSeconds = 600, nowMs = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...s, exp: Math.floor(nowMs / 1000) + ttlSeconds, nonce: randomBytes(9).toString('base64url') })).toString('base64url')
  return `${body}.${createHmac('sha256', keyFor(secret, 'oauth-state')).update(body).digest('base64url')}`
}

export function verifyState(state: unknown, secret: string, nowMs = Date.now()): OAuthState | null {
  if (typeof state !== 'string' || state.length > 1024) return null
  const [body, sig, extra] = state.split('.')
  if (!body || !sig || extra !== undefined) return null
  const expected = createHmac('sha256', keyFor(secret, 'oauth-state')).update(body).digest()
  let given: Buffer
  try { given = Buffer.from(sig, 'base64url') } catch { return null }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<OAuthState>
    if (typeof o.org !== 'string' || typeof o.user !== 'string' || typeof o.exp !== 'number' || o.exp * 1000 <= nowMs) return null
    return o as OAuthState
  } catch { return null }
}
