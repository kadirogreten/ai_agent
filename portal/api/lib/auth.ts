/**
 * Kimlik doğrulama çekirdeği: şifre hash'i (scrypt) ve oturum token'ı (JWT, HS256).
 * Yalnız node:crypto kullanır; dış bağımlılık yoktur.
 */
import { createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

// ── Şifre ────────────────────────────────────────────────────────────────────
const N = 16384, R = 8, P = 1, KEYLEN = 64
export const MIN_PASSWORD_LENGTH = 10

function scryptAsync(password: string, salt: Buffer, n: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, keylen, { N: n, r, p }, (err, key) => (err ? reject(err) : resolve(key)))
  })
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Şifre en az ${MIN_PASSWORD_LENGTH} karakter olmalı`)
  const salt = randomBytes(16)
  const key = await scryptAsync(password, salt, N, R, P, KEYLEN)
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const n = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3])
  if (![n, r, p].every((x) => Number.isInteger(x) && x > 0) || n > 2 ** 20) return false
  const salt = Buffer.from(parts[4], 'base64')
  const expected = Buffer.from(parts[5], 'base64')
  if (salt.length === 0 || expected.length === 0) return false
  try {
    const key = await scryptAsync(password, salt, n, r, p, expected.length)
    return key.length === expected.length && timingSafeEqual(key, expected)
  } catch {
    return false
  }
}

export const MAX_PASSWORD_LENGTH = 256

/** Yeni şifre kuralları. Hata metni döner; uygunsa null. */
export function validateNewPassword(password: unknown, email: string, currentPassword?: string): string | null {
  if (typeof password !== 'string') return 'Yeni şifre zorunlu'
  if (password.length < MIN_PASSWORD_LENGTH) return `Şifre en az ${MIN_PASSWORD_LENGTH} karakter olmalı`
  if (password.length > MAX_PASSWORD_LENGTH) return `Şifre en fazla ${MAX_PASSWORD_LENGTH} karakter olabilir`
  if (password.trim().length === 0) return 'Şifre yalnız boşluktan oluşamaz'
  const local = email.split('@')[0]?.toLowerCase() ?? ''
  if (password.toLowerCase() === email.toLowerCase() || (local.length >= 4 && password.toLowerCase() === local)) return 'Şifre e-posta adresinizle aynı olamaz'
  if (new Set(password).size < 4) return 'Şifre çok basit; daha farklı karakterler kullanın'
  if (currentPassword != null && password === currentPassword) return 'Yeni şifre eskisiyle aynı olamaz'
  return null
}

/** Şifre değiştikten önce üretilmiş oturum belirteci geçersizdir (iat saniye hassasiyetindedir). */
export function tokenIssuedBeforePasswordChange(iat: number, passwordChangedAt: Date | string | null | undefined): boolean {
  if (passwordChangedAt == null) return false
  const ms = new Date(passwordChangedAt).getTime()
  return Number.isFinite(ms) && iat < Math.floor(ms / 1000)
}

/** Kullanıcı bulunamadığında da aynı süreyi harcamak için (zamanlama ile e-posta sızdırmayı önler). */
const DUMMY_HASH = `scrypt$${N}$${R}$${P}$${Buffer.alloc(16, 1).toString('base64')}$${Buffer.alloc(KEYLEN, 1).toString('base64')}`
export async function burnPasswordCheck(password: string): Promise<void> {
  await verifyPassword(password, DUMMY_HASH)
}

// ── Token (JWT HS256) ────────────────────────────────────────────────────────
export type TokenClaims = { sub: string; org: string; role: string; iat: number; exp: number }

export const TOKEN_TTL_SECONDS = 12 * 60 * 60

export function jwtSecret(): string {
  const s = process.env.AUTH_JWT_SECRET
  if (!s || s.length < 32) throw new Error('AUTH_JWT_SECRET tanımlı değil veya 32 karakterden kısa')
  return s
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url')
const HEADER = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))

function sign(data: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(data).digest()
}

export function signToken(claims: { sub: string; org: string; role: string }, secret: string, ttlSeconds = TOKEN_TTL_SECONDS, nowMs = Date.now()): string {
  const iat = Math.floor(nowMs / 1000)
  const body = b64u(JSON.stringify({ ...claims, iat, exp: iat + ttlSeconds }))
  return `${HEADER}.${body}.${sign(`${HEADER}.${body}`, secret).toString('base64url')}`
}

/** Geçersiz, süresi dolmuş veya başka algoritmayla imzalanmış token için null döner. */
export function verifyToken(token: string, secret: string, nowMs = Date.now()): TokenClaims | null {
  if (typeof token !== 'string' || token.length > 2048) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [h, b, s] = parts
  // Yalnız bizim ürettiğimiz başlık kabul edilir ("alg: none" ve algoritma değiştirme saldırılarına karşı).
  if (h !== HEADER) return null
  const expected = sign(`${h}.${b}`, secret)
  let given: Buffer
  try { given = Buffer.from(s, 'base64url') } catch { return null }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  let claims: unknown
  try { claims = JSON.parse(Buffer.from(b, 'base64url').toString('utf8')) } catch { return null }
  const c = claims as Partial<TokenClaims> | null
  if (!c || typeof c.sub !== 'string' || typeof c.org !== 'string' || typeof c.role !== 'string'
    || typeof c.exp !== 'number' || typeof c.iat !== 'number') return null
  if (c.exp * 1000 <= nowMs) return null
  return c as TokenClaims
}

// ── Giriş denemesi sınırı (bellek içi; tek süreç) ────────────────────────────
const attempts = new Map<string, { count: number; resetAt: number }>()
export const LOGIN_MAX_ATTEMPTS = 8
export const LOGIN_WINDOW_MS = 10 * 60 * 1000

/** true = devam edebilir. Başarısız her deneme sayılır; başarılı girişte clearLoginAttempts çağrılır. */
export function registerLoginAttempt(key: string, nowMs = Date.now()): boolean {
  const cur = attempts.get(key)
  if (!cur || cur.resetAt <= nowMs) {
    attempts.set(key, { count: 1, resetAt: nowMs + LOGIN_WINDOW_MS })
    if (attempts.size > 10_000) for (const [k, v] of attempts) if (v.resetAt <= nowMs) attempts.delete(k)
    return true
  }
  cur.count += 1
  return cur.count <= LOGIN_MAX_ATTEMPTS
}

export function clearLoginAttempts(key: string): void {
  attempts.delete(key)
}
