/**
 * Migration çalıştırıcı: db/migrations/*.sql dosyalarını sırayla, her birini tek transaction içinde uygular.
 *   npm run db:migrate --prefix portal
 * Uygulanmış bir dosya sonradan değiştirilmişse durur (sağlama toplamı denetimi).
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { databaseUrl } from './db.js'
import './loadEnv.js'

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../db/migrations')
const LOCK_KEY = 7216041 // pg_advisory_lock anahtarı: iki çalıştırıcı aynı anda çalışmasın

export async function migrate(connectionString: string, dir = DIR, log: (m: string) => void = console.log): Promise<string[]> {
  const client = new pg.Client({ connectionString })
  await client.connect()
  const applied: string[] = []
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY])
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`)
    const done = new Map((await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations')).rows.map((r) => [r.name, r.checksum]))
    const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort()
    for (const f of files) {
      const sql = readFileSync(path.join(dir, f), 'utf8')
      const checksum = createHash('sha256').update(sql).digest('hex')
      const prev = done.get(f)
      if (prev) {
        if (prev !== checksum) throw new Error(`${f} uygulandıktan sonra değiştirilmiş. Değişikliği yeni bir migration dosyasıyla yapın.`)
        continue
      }
      log(`→ ${f}`)
      try {
        await client.query('BEGIN')
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [f, checksum])
        await client.query('COMMIT')
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw new Error(`${f} uygulanamadı: ${e instanceof Error ? e.message : String(e)}`)
      }
      applied.push(f)
    }
    log(applied.length ? `${applied.length} migration uygulandı.` : 'Veritabanı güncel; uygulanacak migration yok.')
    return applied
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined)
    await client.end()
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  migrate(databaseUrl()).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
}
