import { describe, expect, it } from 'vitest'
import {
  clearLoginAttempts, hashPassword, LOGIN_MAX_ATTEMPTS, LOGIN_WINDOW_MS, registerLoginAttempt, signToken, tokenIssuedBeforePasswordChange, validateNewPassword, verifyPassword, verifyToken,
} from '../auth.js'

const SECRET = 'x'.repeat(40)
const CLAIMS = { sub: 'u1', org: 'o1', role: 'admin' }

describe('şifre', () => {
  it('hash → doğrulama; yanlış şifre reddedilir; her hash farklıdır', async () => {
    const h1 = await hashPassword('doğru-at-pil-zımba')
    const h2 = await hashPassword('doğru-at-pil-zımba')
    expect(h1).not.toBe(h2)
    expect(h1.startsWith('scrypt$')).toBe(true)
    expect(h1).not.toContain('doğru')
    expect(await verifyPassword('doğru-at-pil-zımba', h1)).toBe(true)
    expect(await verifyPassword('doğru-at-pil-zimba', h1)).toBe(false)
  })
  it('kısa şifre reddedilir; bozuk hash false döner, hata fırlatmaz', async () => {
    await expect(hashPassword('kısa')).rejects.toThrow(/en az/)
    expect(await verifyPassword('x', '')).toBe(false)
    expect(await verifyPassword('x', 'scrypt$abc$8$1$AA==$AA==')).toBe(false)
    expect(await verifyPassword('x', 'bcrypt$1$2$3$4$5')).toBe(false)
    expect(await verifyPassword('x', 'scrypt$1073741824$8$1$AAAA$AAAA')).toBe(false)
  })
})

describe('token', () => {
  it('imzala → doğrula', () => {
    const t = signToken(CLAIMS, SECRET, 60, 1_000_000)
    expect(verifyToken(t, SECRET, 1_000_000)).toMatchObject({ sub: 'u1', org: 'o1', role: 'admin', exp: 1060 })
  })
  it('süresi dolmuş, yanlış anahtar, değiştirilmiş gövde reddedilir', () => {
    const t = signToken(CLAIMS, SECRET, 60, 1_000_000)
    expect(verifyToken(t, SECRET, 1_061_000)).toBeNull()
    expect(verifyToken(t, 'y'.repeat(40), 1_000_000)).toBeNull()
    const [h, , s] = t.split('.')
    const forged = Buffer.from(JSON.stringify({ sub: 'u1', org: 'BAŞKA', role: 'admin', iat: 1000, exp: 9999999999 })).toString('base64url')
    expect(verifyToken(`${h}.${forged}.${s}`, SECRET, 1_000_000)).toBeNull()
  })
  it('"alg: none" ve bozuk biçim reddedilir', () => {
    const body = Buffer.from(JSON.stringify({ ...CLAIMS, iat: 1, exp: 9999999999 })).toString('base64url')
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
    expect(verifyToken(`${none}.${body}.`, SECRET)).toBeNull()
    expect(verifyToken('a.b', SECRET)).toBeNull()
    expect(verifyToken('', SECRET)).toBeNull()
    expect(verifyToken('x'.repeat(5000), SECRET)).toBeNull()
  })
})

describe('giriş denemesi sınırı', () => {
  it('sınır aşılınca reddeder, süre dolunca sıfırlanır, başarılı girişte temizlenir', () => {
    const k = 'ip|a@b.co'
    for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i++) expect(registerLoginAttempt(k, 0)).toBe(true)
    expect(registerLoginAttempt(k, 1)).toBe(false)
    expect(registerLoginAttempt(k, LOGIN_WINDOW_MS + 1)).toBe(true)
    for (let i = 0; i < LOGIN_MAX_ATTEMPTS; i++) registerLoginAttempt(k, LOGIN_WINDOW_MS + 2)
    clearLoginAttempts(k)
    expect(registerLoginAttempt(k, LOGIN_WINDOW_MS + 3)).toBe(true)
  })
})

describe('kullanıcı yönetimi', () => {
  it('yeni şifre kuralları', () => {
    const email = 'kadir@patika.com'
    expect(validateNewPassword('doğru-at-pil-zımba', email)).toBeNull()
    expect(validateNewPassword('kısa', email)).toMatch(/en az/)
    expect(validateNewPassword(undefined, email)).toMatch(/zorunlu/)
    expect(validateNewPassword('x'.repeat(300), email)).toMatch(/en fazla/)
    expect(validateNewPassword(' '.repeat(12), email)).toMatch(/boşluk/)
    expect(validateNewPassword('KADIR@patika.com', email)).toMatch(/e-posta/)
    expect(validateNewPassword('aaaaaaaaaaaa', email)).toMatch(/basit/)
    expect(validateNewPassword('ababababababab', email)).toMatch(/basit/)
    expect(validateNewPassword('doğru-at-pil-zımba', email, 'doğru-at-pil-zımba')).toMatch(/eskisiyle aynı/)
    expect(validateNewPassword('yeni-uzun-bir-şifre', email, 'doğru-at-pil-zımba')).toBeNull()
  })
  it('şifre değişmeden önce üretilen belirteç geçersiz; aynı saniyede ve sonrasında üretilen geçerli', () => {
    const changed = new Date('2026-12-18T12:00:00.000Z')
    const sec = Math.floor(changed.getTime() / 1000)
    expect(tokenIssuedBeforePasswordChange(sec - 1, changed)).toBe(true)
    expect(tokenIssuedBeforePasswordChange(sec, changed)).toBe(false)
    expect(tokenIssuedBeforePasswordChange(sec + 5, changed)).toBe(false)
    expect(tokenIssuedBeforePasswordChange(sec - 1000, null)).toBe(false)
    expect(tokenIssuedBeforePasswordChange(sec - 1, changed.toISOString())).toBe(true)
    expect(tokenIssuedBeforePasswordChange(sec - 1, 'bozuk')).toBe(false)
  })
})
