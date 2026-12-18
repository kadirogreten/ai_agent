/**
 * PostgreSQL bağlantısı (düz pg; Supabase yok).
 * DATABASE_URL tanımlı değilse ve üretimde değilsek yerel docker-compose veritabanı kullanılır.
 */
import pg from 'pg'

const LOCAL_URL = 'postgres://agentarmy:agentarmy@127.0.0.1:5433/agentarmy'

// DATE → 'YYYY-AA-GG' (JS Date'e çevrilirse saat dilimi kayması olur); NUMERIC → sayı.
pg.types.setTypeParser(1082, (v) => v)
pg.types.setTypeParser(1700, (v) => Number(v))

export function databaseUrl(): string {
  const url = process.env.DATABASE_URL
  if (url) return url
  if (process.env.NODE_ENV === 'production') throw new Error('DATABASE_URL tanımlı değil')
  return LOCAL_URL
}

let pool: pg.Pool | null = null

export function getPool(): pg.Pool {
  if (!pool) {
    const max = Number(process.env.DATABASE_POOL_MAX) || 10
    pool = new pg.Pool({ connectionString: databaseUrl(), max, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 })
    // Boştaki bağlantı koparsa süreç çökmesin
    pool.on('error', (e) => console.error('[db] havuz hatası:', e.message))
  }
  return pool
}

export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
  const r = await getPool().query<T>(text, params)
  return r.rows
}

export async function queryOne<T extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(text, params)
  return rows[0] ?? null
}

export async function closePool(): Promise<void> {
  if (pool) { await pool.end(); pool = null }
}

/** Postgres hata kodu (ör. 23505 unique ihlali). */
export function pgCode(e: unknown): string | null {
  return e != null && typeof e === 'object' && 'code' in e && typeof (e as { code: unknown }).code === 'string'
    ? (e as { code: string }).code : null
}
