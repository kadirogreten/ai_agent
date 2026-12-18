/**
 * İlk kullanıcıyı (veya yeni bir kullanıcıyı) oluşturur. Açık kayıt yoktur; kullanıcılar bu komutla eklenir.
 *   npm run db:create-user --prefix portal -- --email ad@firma.com --name "Ad Soyad" --org "Firma" [--role admin|member]
 * Şifre komut satırına yazılmaz (kabuk geçmişinde kalır): USER_PASSWORD ortam değişkeninden okunur,
 * yoksa rastgele üretilip bir kez ekrana yazılır.
 */
import { randomBytes } from 'node:crypto'
import { hashPassword, MIN_PASSWORD_LENGTH } from './auth.js'
import { closePool, getPool } from './db.js'
import './loadEnv.js'

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1].trim() : null
}

async function main() {
  const email = arg('email')?.toLowerCase()
  const name = arg('name')
  const org = arg('org')
  const role = arg('role') ?? 'admin'
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('--email geçerli bir e-posta olmalı')
  if (!name) throw new Error('--name zorunlu')
  if (!org) throw new Error('--org zorunlu')
  if (!['admin', 'member'].includes(role)) throw new Error('--role admin veya member olmalı')

  let password = process.env.USER_PASSWORD ?? ''
  const generated = password === ''
  if (generated) password = randomBytes(12).toString('base64url')
  if (password.length < MIN_PASSWORD_LENGTH) throw new Error(`Şifre en az ${MIN_PASSWORD_LENGTH} karakter olmalı`)
  const hash = await hashPassword(password)

  const client = await getPool().connect()
  try {
    await client.query('BEGIN')
    const o = await client.query<{ id: string }>(
      `INSERT INTO organizations (name) VALUES ($1)
       ON CONFLICT (lower(btrim(name))) DO UPDATE SET name = organizations.name RETURNING id`, [org])
    await client.query(
      'INSERT INTO users (org_id, email, password_hash, full_name, role) VALUES ($1, $2, $3, $4, $5)',
      [o.rows[0].id, email, hash, name, role])
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined)
    if (e != null && typeof e === 'object' && (e as { code?: string }).code === '23505') throw new Error('Bu e-posta ile bir kullanıcı zaten var')
    throw e
  } finally {
    client.release()
  }
  console.log(`Kullanıcı oluşturuldu: ${email} (${role}) · organizasyon: ${org}`)
  if (generated) console.log(`Geçici şifre (bir kez gösterilir): ${password}`)
}

main().then(() => closePool()).catch(async (e) => { console.error(e instanceof Error ? e.message : e); await closePool(); process.exit(1) })
