/**
 * /api/logistics — Lojistik (ship spares) uygulamasının API'si. Faz 1. Düz PostgreSQL.
 *
 * Kimlik: /api/auth/login'den alınan token (Authorization: Bearer).
 * Erişim: her sorgu kullanıcının organizasyonuyla (org_id) süzülür; org_id her zaman token'daki kullanıcıdan gelir,
 * istek gövdesinden asla okunmaz. Tüm sorgular parametrelidir.
 */
import { Router, type Request, type Response } from 'express'
import { pgCode, query, queryOne } from '../lib/db.js'
import { HttpError, requireUser, type AuthedUser } from '../lib/requireUser.js'
import { assumedDimsFor, chargeableWeight, parseReference, type PackageInput } from '../lib/logistics/calc.js'
import { normalizePml } from '../lib/logistics/modaltrans.js'
import { parseRate } from '../lib/logistics/fx.js'
import {
  STAGES, UUID_RE, infoChecklist, initialState, parsePartyInput, parseShipmentPayload,
  type PackageRow, type PickupInput, type ShipmentInput,
} from '../lib/logistics/shipment.js'

const router = Router()

type Handler = (ctx: { user: AuthedUser; req: Request; res: Response }) => Promise<unknown>

/** Ortak sarmalayıcı: kimlik doğrular, hataları tek biçimde döner, iç hata ayrıntısını sızdırmaz. */
export function handle(fn: Handler) {
  return async (req: Request, res: Response) => {
    try {
      const user = await requireUser(req)
      // Geçici şifreyle giren kullanıcı önce kendi şifresini belirler.
      if (user.mustChangePassword) throw new HttpError(403, 'Önce şifrenizi değiştirin')
      const out = await fn({ user, req, res })
      if (!res.headersSent) res.json(out ?? { ok: true })
    } catch (e) {
      if (e instanceof HttpError) {
        res.status(e.status).json({ error: e.message, details: e.details })
        return
      }
      console.error('[logistics]', req.method, req.path, e instanceof Error ? e.message : e)
      res.status(500).json({ error: 'Beklenmeyen bir hata oluştu' })
    }
  }
}

export function idParam(req: Request, name = 'id'): string {
  const v = req.params[name]
  if (!UUID_RE.test(v ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  return v
}

type Row = Record<string, unknown>

const LIST_SQL = `
  SELECT s.id, s.reference, s.vessel_name, s.service_type, s.delivery_mode, s.origin_country, s.dest_port, s.dest_airport,
         s.vessel_eta, s.deadline, s.stage, s.waiting_on, s.blocked, s.next_step, s.created_at, s.updated_at, s.closed_at,
         CASE WHEN c.id IS NULL THEN NULL ELSE json_build_object('id', c.id, 'name', c.name) END AS customer
    FROM lg_shipments s
    LEFT JOIN lg_parties c ON c.id = s.customer_party_id`
const OPEN = `s.stage NOT IN ('kapandi','iptal')`
/** Seçili maliyetin (q) teklifin (o) para birimindeki karşılığı; kur eksikse NULL. rq / ro: lg_fx_rates birleştirmeleri. */
const FX_COST = `(q.amount / COALESCE(rq.per_usd, CASE WHEN q.currency = 'USD' THEN 1 END) * COALESCE(ro.per_usd, CASE WHEN o.currency = 'USD' THEN 1 END))`
/** Önce sizi bekleyenler, sonra son tarihi en yakın olan. */
const LIST_ORDER = `ORDER BY (s.waiting_on = 'you' AND NOT s.blocked) DESC, COALESCE(s.deadline, s.vessel_eta) ASC NULLS LAST, s.updated_at DESC`

// ── Pano ─────────────────────────────────────────────────────────────────────
router.get('/dashboard', handle(async ({ user }) => {
  const [counts, waiting, progress] = await Promise.all([
    queryOne<Row>(`
      SELECT count(*) FILTER (WHERE ${OPEN} AND s.waiting_on = 'you' AND NOT s.blocked)::int      AS you,
             count(*) FILTER (WHERE ${OPEN} AND s.waiting_on = 'agent' AND NOT s.blocked)::int    AS agent,
             count(*) FILTER (WHERE ${OPEN} AND s.waiting_on = 'external' AND NOT s.blocked)::int AS external,
             count(*) FILTER (WHERE ${OPEN} AND s.blocked)::int                                    AS blocked,
             count(*) FILTER (WHERE s.stage = 'kapandi' AND s.closed_at >= now() - interval '7 days')::int AS closed_this_week
        FROM lg_shipments s WHERE s.org_id = $1`, [user.orgId]),
    query<Row>(`${LIST_SQL} WHERE s.org_id = $1 AND ${OPEN} AND s.waiting_on = 'you' AND NOT s.blocked ${LIST_ORDER} LIMIT 10`, [user.orgId]),
    query<Row>(`${LIST_SQL} WHERE s.org_id = $1 AND ${OPEN} AND (s.waiting_on <> 'you' OR s.blocked) ${LIST_ORDER} LIMIT 10`, [user.orgId]),
  ])
  return { counts, waiting_on_you: waiting, in_progress: progress }
}))

// ── Gösterge paneli: sayılar ve süreler (yalnız okur) ───────────────────────
router.get('/analytics', handle(async ({ user, req }) => {
  const days = [30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30
  const org = user.orgId
  const safe = async <T>(p: Promise<T>, fallback: T): Promise<T> => { try { return await p } catch (e) { console.warn('[analytics]', e instanceof Error ? e.message : e); return fallback } }
  const [funnel, period, money, upcoming, risky, waiting, llm] = await Promise.all([
    query<Row>(`SELECT s.stage, count(*)::int AS n FROM lg_shipments s WHERE s.org_id = $1 AND ${OPEN} GROUP BY s.stage`, [org]),
    queryOne<Row>(`
      SELECT (SELECT count(*)::int FROM lg_shipments s WHERE s.org_id = $1 AND s.created_at >= now() - make_interval(days => $2)) AS jobs_opened,
             (SELECT count(*)::int FROM lg_shipments s WHERE s.org_id = $1 AND s.stage = 'kapandi' AND s.closed_at >= now() - make_interval(days => $2)) AS jobs_closed,
             (SELECT count(DISTINCT o.shipment_id)::int FROM lg_offers o JOIN lg_shipments s ON s.id = o.shipment_id WHERE s.org_id = $1 AND o.sent_at >= now() - make_interval(days => $2)) AS offers_sent,
             (SELECT count(DISTINCT o.shipment_id)::int FROM lg_offers o JOIN lg_shipments s ON s.id = o.shipment_id WHERE s.org_id = $1 AND o.status = 'accepted' AND o.decided_at >= now() - make_interval(days => $2)) AS offers_accepted,
             (SELECT count(DISTINCT o.shipment_id)::int FROM lg_offers o JOIN lg_shipments s ON s.id = o.shipment_id WHERE s.org_id = $1 AND o.status = 'rejected' AND o.decided_at >= now() - make_interval(days => $2)) AS offers_rejected,
             (SELECT round(avg(extract(epoch FROM (f.first_sent - s.created_at)) / 86400)::numeric, 1)::float
                FROM lg_shipments s JOIN (SELECT shipment_id, min(sent_at) AS first_sent FROM lg_offers WHERE sent_at IS NOT NULL GROUP BY shipment_id) f ON f.shipment_id = s.id
               WHERE s.org_id = $1 AND f.first_sent >= now() - make_interval(days => $2)) AS days_to_offer,
             (SELECT round(avg(extract(epoch FROM (o.decided_at - o.sent_at)) / 86400)::numeric, 1)::float
                FROM lg_offers o JOIN lg_shipments s ON s.id = o.shipment_id
               WHERE s.org_id = $1 AND o.status = 'accepted' AND o.sent_at IS NOT NULL AND o.decided_at >= now() - make_interval(days => $2)) AS days_to_accept`, [org, days]),
    // Kabul edilen teklifler: satış teklifin para biriminde; maliyet kur tablosuyla teklifin para birimine çevrilir. Kuru girilmemiş kalem toplama girmez ve sayılır.
    safe(query<Row>(`
      SELECT o.currency, count(*)::int AS jobs, sum(o.total)::float AS revenue,
             COALESCE(sum(c.cost), 0)::float AS cost, (count(*) FILTER (WHERE COALESCE(c.unconverted, 0) > 0))::int AS jobs_with_other_currency
        FROM lg_offers o JOIN lg_shipments s ON s.id = o.shipment_id
        LEFT JOIN LATERAL (SELECT sum(${FX_COST}) AS cost, count(*) FILTER (WHERE ${FX_COST} IS NULL) AS unconverted
                             FROM lg_cost_quotes q LEFT JOIN lg_fx_rates rq ON rq.org_id = s.org_id AND rq.currency = q.currency
                             LEFT JOIN lg_fx_rates ro ON ro.org_id = s.org_id AND ro.currency = o.currency
                            WHERE q.shipment_id = o.shipment_id AND q.selected AND q.amount IS NOT NULL) c ON true
       WHERE s.org_id = $1 AND o.status = 'accepted' AND o.decided_at >= now() - make_interval(days => $2)
       GROUP BY o.currency ORDER BY sum(o.total) DESC`, [org, days]), [] as Row[]),
    query<Row>(`
      SELECT s.id, s.reference, s.vessel_name, b.carrier, b.flight_no, b.flight_date, b.routing, b.mawb
        FROM lg_bookings b JOIN lg_shipments s ON s.id = b.shipment_id
       WHERE s.org_id = $1 AND ${OPEN} AND b.flight_date BETWEEN current_date AND current_date + 7 ORDER BY b.flight_date, s.reference LIMIT 20`, [org]),
    // Riskli: son tarihine 7 gün ve daha az kalmış (ya da geçmiş) ama henüz yola çıkmamış işler.
    query<Row>(`
      SELECT s.id, s.reference, s.vessel_name, s.stage, s.next_step, s.waiting_on, COALESCE(s.deadline, s.vessel_eta) AS due, (COALESCE(s.deadline, s.vessel_eta) - current_date)::int AS days_left
        FROM lg_shipments s
       WHERE s.org_id = $1 AND s.stage IN ('talep','maliyet','teklif','onay','rezervasyon','toplama','ambar_gumruk')
         AND COALESCE(s.deadline, s.vessel_eta) IS NOT NULL AND COALESCE(s.deadline, s.vessel_eta) <= current_date + 7
       ORDER BY due LIMIT 20`, [org]),
    query<Row>(`
      SELECT q.id, s.id AS shipment_id, s.reference, p.name AS party, q.kind, q.requested_at, floor(extract(epoch FROM (now() - q.requested_at)) / 86400)::int AS days_waiting
        FROM lg_cost_quotes q JOIN lg_shipments s ON s.id = q.shipment_id JOIN lg_parties p ON p.id = q.party_id
       WHERE s.org_id = $1 AND ${OPEN} AND q.status = 'requested' ORDER BY q.requested_at LIMIT 20`, [org]),
    safe(queryOne<Row>(`
      SELECT COALESCE((SELECT sum(u.cost_usd) FROM lg_llm_usage u WHERE u.org_id = $1 AND u.created_at >= date_trunc('month', now())), 0)::float AS month_cost,
             (SELECT count(*)::int FROM lg_llm_usage u WHERE u.org_id = $1 AND u.created_at >= date_trunc('month', now())) AS month_calls,
             (SELECT l.monthly_budget_usd::float FROM lg_llm_settings l WHERE l.org_id = $1) AS budget`, [org]), null),
  ])
  return { days, funnel, period, money, upcoming, risky, waiting, llm }
}))

// ── Kurlar (elle girilir; 1 USD = per_usd birim) ────────────────────────────
router.get('/fx-rates', handle(async ({ user }) => ({
  rates: await query<Row>(`SELECT r.currency, r.per_usd::float AS per_usd, r.updated_at, u.full_name AS updated_by_name FROM lg_fx_rates r LEFT JOIN users u ON u.id = r.updated_by WHERE r.org_id = $1 ORDER BY r.currency`, [user.orgId]),
})))
router.put('/fx-rates', handle(async ({ user, req }) => {
  const v = parseRate(req.body)
  if (v.ok === false) throw new HttpError(400, 'Girdi geçersiz', v.errors)
  if (v.per_usd == null) await query('DELETE FROM lg_fx_rates WHERE org_id = $1 AND currency = $2', [user.orgId, v.currency])
  else await query(`INSERT INTO lg_fx_rates (org_id, currency, per_usd, updated_by) VALUES ($1, $2, $3, $4)
                    ON CONFLICT (org_id, currency) DO UPDATE SET per_usd = EXCLUDED.per_usd, updated_by = EXCLUDED.updated_by, updated_at = now()`, [user.orgId, v.currency, v.per_usd, user.userId])
  console.log('[logistics] kur', v.currency, v.per_usd, 'yapan', user.userId)
  return { ok: true }
}))

// ── Marj ipucu: geçmişte kabul edilen tekliflerde gerçekleşen marj (yalnız istatistik; fiyatı kullanıcı belirler) ──
router.get('/shipments/:id/margin-hint', handle(async ({ user, req }) => {
  const id = req.params.id ?? ''
  if (!UUID_RE.test(id)) throw new HttpError(400, 'Geçersiz kimlik')
  const s = await queryOne<{ customer_party_id: string | null; origin_country: string | null }>('SELECT customer_party_id, origin_country FROM lg_shipments WHERE id = $1 AND org_id = $2', [id, user.orgId])
  if (!s) throw new HttpError(404, 'İş bulunamadı')
  // Her iş için kabul edilen son teklif; maliyet teklifin para birimine çevrilir, çevrilemeyen iş sayılmaz.
  const rows = await query<{ customer_party_id: string | null; origin_country: string | null; margin: number }>(`
    SELECT x.customer_party_id, x.origin_country, round(((x.total - x.cost) / x.cost * 100)::numeric, 1)::float AS margin
      FROM (SELECT DISTINCT ON (o.shipment_id) o.shipment_id, sh.customer_party_id, sh.origin_country, o.total::float AS total, o.decided_at,
                   (SELECT CASE WHEN bool_or(${FX_COST} IS NULL) THEN NULL ELSE sum(${FX_COST}) END
                      FROM lg_cost_quotes q LEFT JOIN lg_fx_rates rq ON rq.org_id = sh.org_id AND rq.currency = q.currency
                      LEFT JOIN lg_fx_rates ro ON ro.org_id = sh.org_id AND ro.currency = o.currency
                     WHERE q.shipment_id = o.shipment_id AND q.selected AND q.amount IS NOT NULL)::float AS cost
              FROM lg_offers o JOIN lg_shipments sh ON sh.id = o.shipment_id
             WHERE sh.org_id = $1 AND o.status = 'accepted' AND o.shipment_id <> $2 ORDER BY o.shipment_id, o.version DESC) x
     WHERE x.cost > 0 ORDER BY x.decided_at DESC NULLS LAST LIMIT 200`, [user.orgId, id])
  const stat = (list: number[]) => (list.length === 0 ? null : { n: list.length, avg: Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10, min: Math.min(...list), max: Math.max(...list) })
  return {
    customer: s.customer_party_id ? stat(rows.filter((r) => r.customer_party_id === s.customer_party_id).slice(0, 10).map((r) => r.margin)) : null,
    route: s.origin_country ? stat(rows.filter((r) => r.origin_country === s.origin_country).slice(0, 20).map((r) => r.margin)) : null,
    all: stat(rows.slice(0, 50).map((r) => r.margin)),
  }
}))

// ── Genel arama: referans, gemi, müşteri, müşteri referansı, MAWB / HAWB / takip no ──
router.get('/search', handle(async ({ user, req }) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 60) : ''
  if (q.length < 2) return { results: [] }
  const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`
  // MAWB aramasında tire ve boşluk fark etmesin.
  const digits = q.replace(/[^0-9A-Za-z]/g, '')
  const results = await query<Row>(`
    SELECT s.id, s.reference, s.vessel_name, s.stage, c.name AS customer, b.mawb,
           CASE WHEN s.reference ILIKE $2 THEN 'Referans' WHEN s.vessel_name ILIKE $2 THEN 'Gemi' WHEN c.name ILIKE $2 THEN 'Müşteri' WHEN s.customer_ref ILIKE $2 THEN 'Müşteri referansı'
                WHEN b.hawb ILIKE $2 THEN 'HAWB' WHEN b.tracking_no ILIKE $2 THEN 'Takip no' ELSE 'MAWB' END AS matched
      FROM lg_shipments s LEFT JOIN lg_parties c ON c.id = s.customer_party_id LEFT JOIN lg_bookings b ON b.shipment_id = s.id
     WHERE s.org_id = $1 AND (s.reference ILIKE $2 OR s.vessel_name ILIKE $2 OR c.name ILIKE $2 OR s.customer_ref ILIKE $2 OR b.hawb ILIKE $2 OR b.tracking_no ILIKE $2
            OR ($3 <> '' AND regexp_replace(COALESCE(b.mawb, ''), '[^0-9A-Za-z]', '', 'g') ILIKE '%' || $3 || '%'))
     ORDER BY (s.stage IN ('kapandi','iptal')), s.updated_at DESC LIMIT 8`, [user.orgId, like, digits.length >= 4 ? digits : ''])
  return { results }
}))

// ── Talepler ─────────────────────────────────────────────────────────────────
router.get('/shipments', handle(async ({ user, req }) => {
  const scope = typeof req.query.scope === 'string' ? req.query.scope : 'open'
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : ''
  const where = ['s.org_id = $1']
  const params: unknown[] = [user.orgId]
  if (scope === 'open') where.push(OPEN)
  else if (scope === 'you') where.push(OPEN, `s.waiting_on = 'you'`, 'NOT s.blocked')
  else if (scope === 'closed') where.push(`s.stage IN ('kapandi','iptal')`)
  else if (scope !== 'all') throw new HttpError(400, 'Geçersiz filtre')
  if (q) {
    // LIKE joker karakterlerini etkisizleştir; değer parametre olarak gider
    params.push(`%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`)
    where.push(`(s.reference ILIKE $${params.length} OR s.vessel_name ILIKE $${params.length} OR c.name ILIKE $${params.length})`)
  }
  return { shipments: await query<Row>(`${LIST_SQL} WHERE ${where.join(' AND ')} ${LIST_ORDER} LIMIT 300`, params) }
}))

/** Doğrulama + SOP kontrolü + ücrete esas ağırlık: kaydetmeden önizleme. */
router.post('/shipments/preview', handle(async ({ req }) => {
  const parsed = parseShipmentPayload(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const checks = infoChecklist(parsed.value)
  return {
    checklist: checks,
    weight: chargeableWeight(parsed.value.packages as PackageInput[]),
    initial: initialState(checks, parsed.value.shipment.cargo_type),
  }
}))

router.post('/shipments', handle(async ({ user, req, res }) => {
  const parsed = parseShipmentPayload(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const { shipment, pickups, packages, items } = parsed.value
  const checks = infoChecklist(parsed.value)
  const init = initialState(checks, shipment.cargo_type)
  let id: string
  try {
    const r = await queryOne<{ id: string }>('SELECT lg_create_shipment($1, $2, $3::jsonb) AS id',
      [user.orgId, user.userId, JSON.stringify({ shipment: { ...shipment, ...init }, pickups, packages, items })])
    id = r!.id
    // Elle girilen PML numarası sayacın ilerisindeyse sayaç ona çekilir; sonraki otomatik numara çakışmaz.
    const manual = shipment.reference ? parseReference(shipment.reference) : null
    if (manual) {
      await query(`INSERT INTO lg_ref_counters (org_id, year, last_seq) VALUES ($1, $2, $3)
                   ON CONFLICT (org_id, year) DO UPDATE SET last_seq = GREATEST(lg_ref_counters.last_seq, EXCLUDED.last_seq)`, [user.orgId, manual.year, manual.seq])
    }
  } catch (e) {
    const code = pgCode(e)
    if (code === '23505') throw new HttpError(409, 'Bu referansla bir iş zaten var')
    if (code === 'P0002') throw new HttpError(400, 'Müşteri bulunamadı')
    throw e
  }
  const row = await queryOne<Row>('SELECT id, reference, stage, waiting_on, next_step FROM lg_shipments WHERE id = $1 AND org_id = $2', [id, user.orgId])
  res.status(201).json({ shipment: row, checklist: checks })
}))

export async function loadShipment(orgId: string, id: string) {
  const shipment = await queryOne<Row>(`
    SELECT s.*, CASE WHEN c.id IS NULL THEN NULL ELSE json_build_object('id', c.id, 'name', c.name, 'margin_pct', c.margin_pct, 'language', c.language) END AS customer
      FROM lg_shipments s LEFT JOIN lg_parties c ON c.id = s.customer_party_id
     WHERE s.id = $1 AND s.org_id = $2`, [id, orgId])
  if (!shipment) throw new HttpError(404, 'İş bulunamadı')
  const [pickups, packages, items] = await Promise.all([
    query<Row>('SELECT * FROM lg_pickups WHERE shipment_id = $1 ORDER BY seq', [id]),
    query<Row>('SELECT * FROM lg_packages WHERE shipment_id = $1 ORDER BY seq', [id]),
    query<Row>('SELECT * FROM lg_items WHERE shipment_id = $1 ORDER BY seq', [id]),
  ])
  const pk: PackageRow[] = packages.map((p) => ({
    quantity: (p.quantity as number) ?? 1,
    length_cm: (p.length_cm as number) ?? null, width_cm: (p.width_cm as number) ?? null, height_cm: (p.height_cm as number) ?? null,
    weight_kg: (p.weight_kg as number) ?? null, packaging: (p.packaging as string) ?? null,
    stackable: p.stackable !== false, dims_assumed: p.dims_assumed === true, pickup_index: null,
  }))
  const checklist = infoChecklist({
    shipment: shipment as unknown as ShipmentInput,
    pickups: pickups as unknown as PickupInput[],
    packages: pk,
  })
  const weight = chargeableWeight(packages.map((p, i) => ({ ...pk[i], actual_weight_kg: (p.actual_weight_kg as number) ?? null })))
  return { shipment, pickups, packages, items, checklist, weight }
}

router.get('/shipments/:id', handle(async ({ user, req }) => loadShipment(user.orgId, idParam(req))))

export async function msdsReceived(shipmentId: string): Promise<boolean> {
  return !!(await queryOne(`SELECT 1 AS x FROM lg_documents WHERE shipment_id = $1 AND kind = 'msds' AND status IN ('received','sent')`, [shipmentId]))
}

/**
 * MSDS durumu değişince tehlikeli madde işinin başlangıç durumu yeniden hesaplanır.
 * Yalnız aşama değişiyorsa veya iş hâlâ Talep'teyse yazar; Maliyet'te ilerlemiş bir işin "sıradaki adım" metnini ezmez.
 */
export async function recomputeEarlyState(orgId: string, id: string): Promise<void> {
  const d = await loadShipment(orgId, id)
  const cur = d.shipment.stage as string
  if (cur !== 'talep' && cur !== 'maliyet') return
  if (await queryOne(`SELECT 1 AS x FROM lg_offers WHERE shipment_id = $1 AND status <> 'superseded'`, [id])) return
  const init = initialState(d.checklist, d.shipment.cargo_type as ShipmentInput['cargo_type'], await msdsReceived(id))
  if (init.stage === cur && cur !== 'talep') return
  await query('UPDATE lg_shipments SET stage = $2, waiting_on = $3, next_step = $4 WHERE id = $1 AND org_id = $5', [id, init.stage, init.waiting_on, init.next_step, orgId])
}

/** Güncellenebilir metin kolonları. Kolon adları yalnız bu sabit listeden gelir (SQL'e kullanıcı girdisi karışmaz). */
const PATCH_TEXT = ['customer_ref', 'vessel_name', 'vessel_imo', 'dest_port', 'dest_airport', 'dest_country', 'origin_country',
  'consignee_block', 'billing_address', 'notes', 'next_step'] as const
const PATCH_DATE = ['vessel_eta', 'deadline'] as const

router.patch('/shipments/:id', handle(async ({ user, req }) => {
  const id = idParam(req)
  const body = (req.body ?? {}) as Row
  const patch: Record<string, unknown> = {}
  const errors: string[] = []
  for (const k of PATCH_TEXT) {
    if (!(k in body)) continue
    const v = body[k]
    if (v === null || v === '') patch[k] = null
    else if (typeof v !== 'string') errors.push(`${k}: metin olmalı`)
    else patch[k] = v.trim().slice(0, 4000) || null
  }
  for (const k of PATCH_DATE) {
    if (!(k in body)) continue
    const v = body[k]
    if (v === null || v === '') patch[k] = null
    else if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) errors.push(`${k}: tarih biçimi YYYY-AA-GG`)
    else patch[k] = v
  }
  if ('stage' in body) {
    if (typeof body.stage !== 'string' || !(STAGES as readonly string[]).includes(body.stage)) errors.push('Aşama geçersiz')
    else {
      patch.stage = body.stage
      if (body.stage === 'kapandi' || body.stage === 'iptal') { patch.closed_at = new Date().toISOString(); patch.waiting_on = 'none' }
      else patch.closed_at = null
    }
  }
  if ('waiting_on' in body && !('waiting_on' in patch)) {
    if (!['you', 'agent', 'external', 'none'].includes(body.waiting_on as string)) errors.push('Bekleme durumu geçersiz')
    else patch.waiting_on = body.waiting_on
  }
  if ('cargo_type' in body) {
    if (!['general', 'dg', 'unknown'].includes(body.cargo_type as string)) errors.push('Kargo türü geçersiz')
    else patch.cargo_type = body.cargo_type
  }
  if ('blocked' in body) {
    if (typeof body.blocked !== 'boolean') errors.push('blocked: true/false olmalı')
    else patch.blocked = body.blocked
  }
  if (errors.length) throw new HttpError(400, 'Girdi geçersiz', errors)
  const cols = Object.keys(patch)
  if (cols.length === 0) throw new HttpError(400, 'Güncellenecek alan yok')

  const sets = cols.map((c, i) => `${c} = $${i + 3}`).join(', ')
  const upd = await queryOne<{ id: string }>(`UPDATE lg_shipments SET ${sets} WHERE id = $1 AND org_id = $2 RETURNING id`,
    [id, user.orgId, ...cols.map((c) => patch[c])])
  if (!upd) throw new HttpError(404, 'İş bulunamadı')
  return loadShipment(user.orgId, id)
}))

/**
 * İşin referansını Modaltrans'ın verdiği PML numarasıyla değiştirir. Numara kuruluş içinde tekildir;
 * sayaç gerekiyorsa ileri çekilir ki sonraki otomatik numara bununla çakışmasın.
 */
router.put('/shipments/:id/reference', handle(async ({ user, req }) => {
  const id = idParam(req)
  const ref = normalizePml((req.body as Row | undefined)?.reference)
  if (!ref) throw new HttpError(400, 'Girdi geçersiz', ['Referans PML ve ardından 6 rakam olmalı (ör. PML262831)'])
  const cur = await queryOne<{ reference: string }>('SELECT reference FROM lg_shipments WHERE id = $1 AND org_id = $2', [id, user.orgId])
  if (!cur) throw new HttpError(404, 'İş bulunamadı')
  if (cur.reference !== ref) {
    try {
      await query('UPDATE lg_shipments SET reference = $3 WHERE id = $1 AND org_id = $2', [id, user.orgId, ref])
    } catch (e) {
      if (pgCode(e) === '23505') throw new HttpError(409, 'Bu referansla başka bir iş zaten var')
      throw e
    }
    const parsed = parseReference(ref)
    if (parsed) {
      await query(`INSERT INTO lg_ref_counters (org_id, year, last_seq) VALUES ($1, $2, $3)
                   ON CONFLICT (org_id, year) DO UPDATE SET last_seq = GREATEST(lg_ref_counters.last_seq, EXCLUDED.last_seq)`, [user.orgId, parsed.year, parsed.seq])
    }
    console.log('[logistics] referans değişti', cur.reference, '→', ref, 'kullanıcı', user.userId)
  }
  return { id, reference: ref, previous: cur.reference }
}))

/** Talebi düzenle: form alanları + toplama + paketler baştan yazılır. Referans ve kalemler korunur. */
router.put('/shipments/:id', handle(async ({ user, req }) => {
  const id = idParam(req)
  const parsed = parseShipmentPayload(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const cur = await queryOne<{ stage: string }>('SELECT stage FROM lg_shipments WHERE id = $1 AND org_id = $2', [id, user.orgId])
  if (!cur) throw new HttpError(404, 'İş bulunamadı')
  if (cur.stage === 'kapandi' || cur.stage === 'iptal') throw new HttpError(409, 'Kapanmış veya iptal edilmiş iş düzenlenemez')
  const { shipment, pickups, packages } = parsed.value
  // Referans ve kaynak değişmez. Aşama yalnız iş henüz Talep/Maliyet'teyken eksik bilgiye göre yeniden belirlenir.
  const { reference: _ref, source: _src, raw_request: _raw, ...fields } = shipment as ShipmentInput & Row
  const early = cur.stage === 'talep' || cur.stage === 'maliyet'
  const state = early ? initialState(infoChecklist(parsed.value), shipment.cargo_type, await msdsReceived(id)) : {}
  try {
    await queryOne('SELECT lg_update_shipment($1, $2, $3::jsonb)', [user.orgId, id, JSON.stringify({ shipment: { ...fields, ...state }, pickups, packages })])
  } catch (e) {
    const code = pgCode(e)
    if (code === 'P0002') throw new HttpError(400, 'Müşteri bulunamadı')
    if (code === 'P0001') throw new HttpError(404, 'İş bulunamadı')
    throw e
  }
  return loadShipment(user.orgId, id)
}))

/** Kalıcı silme: toplama, paket ve kalem satırları da silinir (ON DELETE CASCADE). Geri alınamaz. */
router.delete('/shipments/:id', handle(async ({ user, req }) => {
  const id = idParam(req)
  const row = await queryOne<{ reference: string }>('DELETE FROM lg_shipments WHERE id = $1 AND org_id = $2 RETURNING reference', [id, user.orgId])
  if (!row) throw new HttpError(404, 'İş bulunamadı')
  console.log('[logistics] iş silindi', row.reference, 'kullanıcı', user.userId)
  return { deleted: true, reference: row.reference }
}))

// ── Hesap ────────────────────────────────────────────────────────────────────
router.post('/calc/chargeable-weight', handle(async ({ req }) => {
  const parsed = parseShipmentPayload({ packages: (req.body as Row | null)?.packages })
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  return { weight: chargeableWeight(parsed.value.packages as PackageInput[]) }
}))

router.get('/calc/assumed-dims', handle(async ({ req }) => {
  const w = Number(req.query.weight_kg)
  if (!Number.isFinite(w) || w <= 0) throw new HttpError(400, 'weight_kg pozitif bir sayı olmalı')
  return { dims: assumedDimsFor(w) }
}))

// ── Liman–havalimanı rehberi ────────────────────────────────────────────────
router.get('/port-airports', handle(async ({ user }) => ({
  port_airports: await query<Row>('SELECT * FROM lg_port_airports WHERE org_id IS NULL OR org_id = $1 ORDER BY lower(port_name), org_id NULLS LAST', [user.orgId]),
})))

router.get('/port-airports/suggest', handle(async ({ user, req }) => {
  const port = typeof req.query.port === 'string' ? req.query.port.trim().slice(0, 80) : ''
  if (port.length < 2) return { suggestion: null }
  // "Dakar, Senegal" → "dakar". Organizasyonun kendi satırı platform satırının önüne geçer.
  const key = port.split(',')[0].trim().toLowerCase()
  const hit = await queryOne<Row>(`
    SELECT port_name, country, airports, reason FROM lg_port_airports
     WHERE (org_id IS NULL OR org_id = $1) AND lower(btrim(port_name)) = $2
     ORDER BY org_id NULLS LAST LIMIT 1`, [user.orgId, key])
  return { suggestion: hit }
}))

router.post('/port-airports', handle(async ({ user, req, res }) => {
  const b = (req.body ?? {}) as Row
  const port_name = typeof b.port_name === 'string' ? b.port_name.trim().slice(0, 120) : ''
  const airports = Array.isArray(b.airports)
    ? [...new Set(b.airports.filter((a): a is string => typeof a === 'string').map((a) => a.trim().toUpperCase()).filter((a) => /^[A-Z]{3}$/.test(a)))]
    : []
  const errors: string[] = []
  if (!port_name) errors.push('Liman adı zorunlu')
  if (airports.length === 0) errors.push('En az bir havalimanı kodu girin (3 harf, ör. AMS)')
  if (errors.length) throw new HttpError(400, 'Girdi geçersiz', errors)
  const txt = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) || null : null)
  try {
    const row = await queryOne<Row>(
      'INSERT INTO lg_port_airports (org_id, port_name, country, airports, reason) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [user.orgId, port_name, txt(b.country, 80), airports, txt(b.reason, 600)])
    res.status(201).json({ port_airport: row })
  } catch (e) {
    if (pgCode(e) === '23505') throw new HttpError(409, 'Bu liman için kaydınız zaten var')
    throw e
  }
}))

// ── Taraflar ─────────────────────────────────────────────────────────────────
router.get('/parties', handle(async ({ user, req }) => {
  const role = typeof req.query.role === 'string' ? req.query.role : null
  const parties = role
    ? await query<Row>('SELECT * FROM lg_parties WHERE org_id = $1 AND roles @> ARRAY[$2]::text[] ORDER BY lower(name) LIMIT 1000', [user.orgId, role])
    : await query<Row>('SELECT * FROM lg_parties WHERE org_id = $1 ORDER BY lower(name) LIMIT 1000', [user.orgId])
  return { parties }
}))

const PARTY_COLS = ['name', 'roles', 'country', 'city', 'coverage', 'language', 'contacts', 'consignee_block', 'notes', 'is_active', 'margin_pct'] as const

function partyParams(v: Record<string, unknown>): unknown[] {
  return PARTY_COLS.map((c) => (c === 'contacts' ? JSON.stringify(v[c]) : v[c]))
}

router.post('/parties', handle(async ({ user, req, res }) => {
  const parsed = parsePartyInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  try {
    const row = await queryOne<Row>(
      `INSERT INTO lg_parties (org_id, ${PARTY_COLS.join(', ')})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12) RETURNING *`,
      [user.orgId, ...partyParams(parsed.value)])
    res.status(201).json({ party: row })
  } catch (e) {
    if (pgCode(e) === '23505') throw new HttpError(409, 'Bu adla bir taraf zaten var')
    throw e
  }
}))

router.put('/parties/:id', handle(async ({ user, req }) => {
  const id = idParam(req)
  const parsed = parsePartyInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  try {
    const row = await queryOne<Row>(
      `UPDATE lg_parties SET name = $3, roles = $4, country = $5, city = $6, coverage = $7, language = $8,
              contacts = $9::jsonb, consignee_block = $10, notes = $11, is_active = $12, margin_pct = $13
        WHERE id = $1 AND org_id = $2 RETURNING *`,
      [id, user.orgId, ...partyParams(parsed.value)])
    if (!row) throw new HttpError(404, 'Taraf bulunamadı')
    return { party: row }
  } catch (e) {
    if (pgCode(e) === '23505') throw new HttpError(409, 'Bu adla bir taraf zaten var')
    throw e
  }
}))

export default router
