/**
 * /api/logistics — Faz 2: maliyet kayıtları, teklifler, onaylar; taraf ve rehber bakım uçları.
 * Erişim kuralı logistics.ts ile aynı: her sorgu kullanıcının org_id'siyle süzülür, tüm sorgular parametrelidir.
 */
import { Router } from 'express'
import { pgCode, query, queryOne } from '../lib/db.js'
import { HttpError } from '../lib/requireUser.js'
import { chargeableWeight } from '../lib/logistics/calc.js'
import {
  OFFER_ACTIONS, OFFER_TRANSITIONS, computeOfferTotals, packageLines, parseOfferInput, parseQuoteInput, renderCostRequest, renderOfferText,
  type OfferAction, type OfferContext, type OfferInput, type OfferStatus, type QuoteKind, type RequestContext,
} from '../lib/logistics/offer.js'
import { handle, idParam } from './logistics.js'

const router = Router()
type Row = Record<string, unknown>

/** İş bu organizasyona mı ait? Değilse 404 (varlığını da sızdırmaz). */
export async function shipmentOf(orgId: string, id: string): Promise<Row> {
  const s = await queryOne<Row>('SELECT * FROM lg_shipments WHERE id = $1 AND org_id = $2', [id, orgId])
  if (!s) throw new HttpError(404, 'İş bulunamadı')
  return s
}

/** Akış durumu: yalnız iş henüz ticari aşamalardayken (Talep–Onay) ilerletilir; operasyon aşamalarına dokunulmaz. */
async function setFlow(shipmentId: string, f: { stage?: string; waiting_on: string; next_step: string }): Promise<void> {
  await query(
    `UPDATE lg_shipments SET stage = COALESCE($2, stage), waiting_on = $3, next_step = $4
      WHERE id = $1 AND stage IN ('talep','maliyet','teklif','onay')`,
    [shipmentId, f.stage ?? null, f.waiting_on, f.next_step])
}

export async function contextOf(s: Row): Promise<RequestContext> {
  const [pickups, packages] = await Promise.all([
    query<Row>('SELECT * FROM lg_pickups WHERE shipment_id = $1 ORDER BY seq', [s.id]),
    query<Row>('SELECT * FROM lg_packages WHERE shipment_id = $1 ORDER BY seq', [s.id]),
  ])
  const pk = packages.map((p) => ({
    quantity: (p.quantity as number) ?? 1, length_cm: (p.length_cm as number) ?? null, width_cm: (p.width_cm as number) ?? null,
    height_cm: (p.height_cm as number) ?? null, weight_kg: (p.weight_kg as number) ?? null,
  }))
  const w = chargeableWeight(pk)
  const cities = [...new Set(pickups.map((p) => p.city as string | null).filter(Boolean))] as string[]
  const origin = cities.length ? cities.join(' + ') : ((s.origin_country as string) ?? null)
  const ready = pickups.length === 0 ? null
    : pickups.every((p) => p.ready_now) ? 'Ready'
    : (pickups.map((p) => p.ready_date as string | null).filter(Boolean).sort().pop() ?? null)
  return {
    reference: s.reference as string, vessel_name: (s.vessel_name as string) ?? null, vessel_eta: (s.vessel_eta as string) ?? null,
    deadline: (s.deadline as string) ?? null, origin, dest_port: (s.dest_port as string) ?? null, dest_airport: (s.dest_airport as string) ?? null,
    delivery_mode: s.delivery_mode as 'airport' | 'vessel', cargo_type: s.cargo_type as string, stackable: (s.stackable as boolean) ?? null,
    package_lines: packageLines(pk), chargeable_kg: w.chargeable_kg > 0 ? w.chargeable_kg : null,
    pickup_lines: pickups.map((p) => (p.city_limits_only
      ? `${[p.city, p.country].filter(Boolean).join(', ')} city limits`
      : [p.company, p.address, p.city, p.country].filter(Boolean).join(', '))).filter(Boolean),
    ready_line: ready && /^\d{4}-/.test(ready) ? ready.slice(0, 10).split('-').reverse().join('.') : ready,
  }
}

// ── Maliyet kayıtları ───────────────────────────────────────────────────────
const QUOTE_SQL = `
  SELECT q.*, json_build_object('id', p.id, 'name', p.name, 'language', p.language) AS party,
         (SELECT json_build_object('message_id', m.id, 'received_at', m.received_at, 'from_email', m.from_email, 'read', m.cost_read_at IS NOT NULL, 'suggestion', m.cost_suggestion)
            FROM lg_mail_messages m WHERE m.quote_id = q.id AND m.removed_at IS NULL ORDER BY m.received_at DESC NULLS LAST LIMIT 1) AS reply
    FROM lg_cost_quotes q JOIN lg_parties p ON p.id = q.party_id`
const QUOTE_COLS = ['party_id', 'kind', 'status', 'selected', 'currency', 'amount', 'rate_per_kg', 'chargeable_kg',
  'carrier', 'routing', 'transit_time', 'valid_until', 'notes'] as const

export async function afterQuoteChange(shipmentId: string): Promise<void> {
  const c = await queryOne<{ requested: number; received: number; offers: number }>(`
    SELECT count(*) FILTER (WHERE status = 'requested')::int AS requested, count(*) FILTER (WHERE status = 'received')::int AS received,
           (SELECT count(*)::int FROM lg_offers WHERE shipment_id = $1 AND status <> 'superseded') AS offers
      FROM lg_cost_quotes WHERE shipment_id = $1`, [shipmentId])
  if (!c || c.offers > 0) return // teklif varsa akışı teklif yönetir
  // Yalnız Maliyet aşamasındaki işte; eksik bilgili (Talep) iş kendi uyarısını korur.
  const f = c.received > 0 ? { waiting_on: 'you', next_step: c.requested > 0 ? 'Gelen maliyetleri inceleyin; bekleyen sorgular var' : 'Maliyetleri karşılaştırıp teklif hazırlayın' }
    : c.requested > 0 ? { waiting_on: 'external', next_step: 'Acentalardan maliyet bekleniyor' }
    : { waiting_on: 'you', next_step: 'Acentalara maliyet sorgusu gönderin' }
  await query(`UPDATE lg_shipments SET waiting_on = $2, next_step = $3 WHERE id = $1 AND stage = 'maliyet'`, [shipmentId, f.waiting_on, f.next_step])
}

router.get('/shipments/:id/quotes', handle(async ({ user, req }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  return { quotes: await query<Row>(`${QUOTE_SQL} WHERE q.shipment_id = $1 ORDER BY q.kind, q.created_at`, [s.id]) }
}))

/** Sorgu metni: kaydetmeden, kopyalanmak üzere. */
router.get('/shipments/:id/cost-request', handle(async ({ user, req }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  const kind = (typeof req.query.kind === 'string' ? req.query.kind : 'airfreight') as QuoteKind
  return renderCostRequest(kind, await contextOf(s))
}))

router.post('/shipments/:id/quotes', handle(async ({ user, req, res }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  const parsed = parseQuoteInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const v = parsed.value
  const party = await queryOne('SELECT id FROM lg_parties WHERE id = $1 AND org_id = $2', [v.party_id, user.orgId])
  if (!party) throw new HttpError(400, 'Taraf bulunamadı')
  const row = await queryOne<{ id: string }>(
    `INSERT INTO lg_cost_quotes (shipment_id, ${QUOTE_COLS.join(', ')}, received_at, created_by)
     VALUES ($1, ${QUOTE_COLS.map((_, i) => `$${i + 2}`).join(', ')}, CASE WHEN $4 = 'received' THEN now() END, $${QUOTE_COLS.length + 2}) RETURNING id`,
    [s.id, ...QUOTE_COLS.map((c) => v[c]), user.userId])
  await afterQuoteChange(s.id as string)
  res.status(201).json({ quote: await queryOne<Row>(`${QUOTE_SQL} WHERE q.id = $1`, [row!.id]) })
}))

async function quoteOf(orgId: string, id: string): Promise<Row> {
  const q = await queryOne<Row>(
    'SELECT q.* FROM lg_cost_quotes q JOIN lg_shipments s ON s.id = q.shipment_id WHERE q.id = $1 AND s.org_id = $2', [id, orgId])
  if (!q) throw new HttpError(404, 'Maliyet kaydı bulunamadı')
  return q
}

router.put('/quotes/:id', handle(async ({ user, req }) => {
  const cur = await quoteOf(user.orgId, idParam(req))
  const parsed = parseQuoteInput({ ...(req.body as Row), party_id: cur.party_id })
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const v = parsed.value
  const cols = QUOTE_COLS.filter((c) => c !== 'party_id')
  await query(
    `UPDATE lg_cost_quotes SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')},
            received_at = CASE WHEN $3 = 'received' THEN COALESCE(received_at, now()) ELSE NULL END
      WHERE id = $1`, [cur.id, ...cols.map((c) => v[c])])
  await afterQuoteChange(cur.shipment_id as string)
  return { quote: await queryOne<Row>(`${QUOTE_SQL} WHERE q.id = $1`, [cur.id]) }
}))

router.delete('/quotes/:id', handle(async ({ user, req }) => {
  const cur = await quoteOf(user.orgId, idParam(req))
  await query('DELETE FROM lg_cost_quotes WHERE id = $1', [cur.id])
  await afterQuoteChange(cur.shipment_id as string)
  return { deleted: true }
}))

// ── Teklifler ───────────────────────────────────────────────────────────────
const OFFER_SQL = `
  SELECT o.*, cu.full_name AS created_by_name, au.full_name AS approved_by_name,
         (SELECT json_build_object('message_id', m.id, 'received_at', m.received_at, 'from_email', m.from_email, 'preview', m.body_preview, 'read', m.offer_reply_read_at IS NOT NULL, 'reply', m.offer_reply,
                                   'ack_sent_at', (SELECT max(x.sent_at) FROM lg_mail_outbox x WHERE x.reply_to_id = m.id AND x.kind = 'offer_ack'))
            FROM lg_mail_messages m WHERE m.offer_id = o.id AND m.removed_at IS NULL ORDER BY m.received_at DESC NULLS LAST LIMIT 1) AS customer_reply
    FROM lg_offers o LEFT JOIN users cu ON cu.id = o.created_by LEFT JOIN users au ON au.id = o.approved_by`

function offerContext(c: RequestContext): OfferContext {
  return { origin: c.origin, dest_port: c.dest_port, dest_airport: c.dest_airport, delivery_mode: c.delivery_mode, cargo_type: c.cargo_type,
    stackable: c.stackable, package_lines: c.package_lines, chargeable_kg: c.chargeable_kg }
}

function checkSteps(s: Row, v: OfferInput): void {
  if (s.delivery_mode !== 'vessel' && v.steps.some((x) => x.key === 'dob')) throw new HttpError(400, 'Girdi geçersiz', ['Havalimanı teslim işte DOB adımı (Step 2) olmaz'])
}

router.get('/shipments/:id/offers', handle(async ({ user, req }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  return { offers: await query<Row>(`${OFFER_SQL} WHERE o.shipment_id = $1 ORDER BY o.version DESC`, [s.id]), can_approve: user.role === 'admin' }
}))

/** Kaydetmeden önizleme: toplamlar ve müşteriye gidecek metin. */
router.post('/shipments/:id/offers/preview', handle(async ({ user, req }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  const parsed = parseOfferInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  checkSteps(s, parsed.value)
  return { totals: computeOfferTotals(parsed.value), body_text: renderOfferText(parsed.value, offerContext(await contextOf(s))) }
}))

/** Yeni sürüm. Önceki sürümler "eski sürüm" olur; müşterinin onayladığı teklif varken gerekçe zorunludur. */
router.post('/shipments/:id/offers', handle(async ({ user, req, res }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  if (s.stage === 'kapandi' || s.stage === 'iptal') throw new HttpError(409, 'Kapanmış işe teklif eklenemez')
  const parsed = parseOfferInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const v = parsed.value
  checkSteps(s, v)
  const prev = await query<{ status: OfferStatus }>(`SELECT status FROM lg_offers WHERE shipment_id = $1 AND status <> 'superseded'`, [s.id])
  if (prev.some((p) => p.status === 'sent' || p.status === 'accepted') && !v.revision_reason) {
    throw new HttpError(400, 'Girdi geçersiz', ['Müşteriye gitmiş bir teklif var; yeni sürüm için revizyon gerekçesi yazın'])
  }
  const totals = computeOfferTotals(v)
  const body = renderOfferText(v, offerContext(await contextOf(s)))
  // Sürüm numarası ve eski sürümlerin kapatılması tek ifadede; UNIQUE(shipment_id, version) eşzamanlı istekte ikinciyi reddeder.
  let id: string
  try {
    const row = await queryOne<{ id: string }>(`
      WITH old AS (UPDATE lg_offers SET status = 'superseded' WHERE shipment_id = $1 AND status <> 'superseded' RETURNING 1)
      INSERT INTO lg_offers (shipment_id, version, currency, language, addressee, intro, steps, total, has_at_cost, body_text, valid_until, revision_reason, created_by)
      SELECT $1, COALESCE((SELECT max(version) FROM lg_offers WHERE shipment_id = $1), 0) + 1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12
        FROM (SELECT count(*) FROM old) _ RETURNING id`,
      [s.id, v.currency, v.language, v.addressee, v.intro, JSON.stringify(v.steps), totals.total, totals.has_at_cost, body, v.valid_until, v.revision_reason, user.userId])
    id = row!.id
  } catch (e) {
    if (pgCode(e) === '23505') throw new HttpError(409, 'Aynı anda başka bir sürüm oluşturuldu; sayfayı yenileyin')
    throw e
  }
  await setFlow(s.id as string, { stage: 'teklif', waiting_on: 'you', next_step: 'Teklif taslağını onaya gönderin' })
  res.status(201).json({ offer: await queryOne<Row>(`${OFFER_SQL} WHERE o.id = $1`, [id]) })
}))

async function offerOf(orgId: string, id: string): Promise<Row> {
  const o = await queryOne<Row>(
    `SELECT o.*, s.reference FROM lg_offers o JOIN lg_shipments s ON s.id = o.shipment_id WHERE o.id = $1 AND s.org_id = $2`, [id, orgId])
  if (!o) throw new HttpError(404, 'Teklif bulunamadı')
  return o
}

/** Yalnız taslak düzenlenir; onaya giden veya gönderilen teklif değişmez (yeni sürüm açılır). */
router.put('/offers/:id', handle(async ({ user, req }) => {
  const cur = await offerOf(user.orgId, idParam(req))
  if (cur.status !== 'draft') throw new HttpError(409, 'Yalnız taslak teklif düzenlenebilir; değişiklik için yeni sürüm oluşturun')
  const s = await shipmentOf(user.orgId, cur.shipment_id as string)
  const parsed = parseOfferInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const v = parsed.value
  checkSteps(s, v)
  const totals = computeOfferTotals(v)
  const upd = await queryOne(
    `UPDATE lg_offers SET currency = $2, language = $3, addressee = $4, intro = $5, steps = $6::jsonb, total = $7, has_at_cost = $8,
            body_text = $9, valid_until = $10, revision_reason = $11
      WHERE id = $1 AND status = 'draft' RETURNING id`,
    [cur.id, v.currency, v.language, v.addressee, v.intro, JSON.stringify(v.steps), totals.total, totals.has_at_cost,
      renderOfferText(v, offerContext(await contextOf(s))), v.valid_until, v.revision_reason])
  if (!upd) throw new HttpError(409, 'Teklif bu sırada değişti; sayfayı yenileyin')
  return { offer: await queryOne<Row>(`${OFFER_SQL} WHERE o.id = $1`, [cur.id]) }
}))

const FLOW: Record<OfferAction, { stage: string; waiting_on: string; next_step: string }> = {
  submit: { stage: 'teklif', waiting_on: 'you', next_step: 'Teklif onay bekliyor' },
  approve: { stage: 'teklif', waiting_on: 'you', next_step: 'Onaylanan teklifi müşteriye gönderin' },
  return: { stage: 'teklif', waiting_on: 'you', next_step: 'Teklif taslağını düzeltip onaya gönderin' },
  mark_sent: { stage: 'onay', waiting_on: 'external', next_step: 'Müşteri onayı bekleniyor' },
  customer_accept: { stage: 'rezervasyon', waiting_on: 'you', next_step: 'Rezervasyon yapın' },
  customer_reject: { stage: 'teklif', waiting_on: 'you', next_step: 'Müşteri teklifi reddetti; revize edin veya işi kapatın' },
}

/** Teklif durum geçişi. Rota ve sistemden gönderim (mail) aynı kuralları kullanır. */
export async function applyOfferTransition(user: { orgId: string; userId: string; role: string }, id: string, action: OfferAction, note: string | null): Promise<Row> {
  const cur = await offerOf(user.orgId, id)
  if (!(OFFER_ACTIONS as readonly string[]).includes(action)) throw new HttpError(400, 'İşlem geçersiz')
  const t = OFFER_TRANSITIONS[action]
  if (t.adminOnly && user.role !== 'admin') throw new HttpError(403, 'Teklifi yalnız yönetici onaylayabilir')
  if (!t.from.includes(cur.status as OfferStatus)) throw new HttpError(409, 'Teklif bu işlem için uygun durumda değil; sayfayı yenileyin')
  // Durum koşulu WHERE'de: aynı anda gelen iki istekten yalnız biri geçer.
  const upd = await queryOne(
    `UPDATE lg_offers SET status = $2,
            submitted_at = CASE WHEN $3 = 'submit' THEN now() WHEN $3 = 'return' THEN NULL ELSE submitted_at END,
            approved_by  = CASE WHEN $3 = 'approve' THEN $4::uuid WHEN $3 = 'return' THEN NULL ELSE approved_by END,
            approved_at  = CASE WHEN $3 = 'approve' THEN now() WHEN $3 = 'return' THEN NULL ELSE approved_at END,
            sent_at      = CASE WHEN $3 = 'mark_sent' THEN now() ELSE sent_at END,
            decided_at   = CASE WHEN $3 IN ('customer_accept','customer_reject') THEN now() ELSE decided_at END,
            decision_note = COALESCE($5, decision_note)
      WHERE id = $1 AND status = ANY($6::text[]) RETURNING id`,
    [cur.id, t.to, action, user.userId, note, t.from])
  if (!upd) throw new HttpError(409, 'Teklif bu sırada değişti; sayfayı yenileyin')
  await setFlow(cur.shipment_id as string, FLOW[action])
  return (await queryOne<Row>(`${OFFER_SQL} WHERE o.id = $1`, [cur.id]))!
}

router.post('/offers/:id/transition', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 1000) || null : null
  return { offer: await applyOfferTransition(user, idParam(req), b.action as OfferAction, note) }
}))

// ── Onaylar ─────────────────────────────────────────────────────────────────
router.get('/approvals', handle(async ({ user }) => ({
  can_approve: user.role === 'admin',
  approvals: await query<Row>(`
    SELECT o.id, o.version, o.currency, o.total, o.has_at_cost, o.submitted_at, o.revision_reason, cu.full_name AS created_by_name,
           json_build_object('id', s.id, 'reference', s.reference, 'vessel_name', s.vessel_name, 'origin_country', s.origin_country,
                             'dest_port', s.dest_port, 'dest_airport', s.dest_airport, 'deadline', s.deadline, 'vessel_eta', s.vessel_eta,
                             'customer', c.name) AS shipment
      FROM lg_offers o JOIN lg_shipments s ON s.id = o.shipment_id
      LEFT JOIN lg_parties c ON c.id = s.customer_party_id LEFT JOIN users cu ON cu.id = o.created_by
     WHERE s.org_id = $1 AND o.status = 'pending_approval' AND s.stage NOT IN ('kapandi','iptal')
     ORDER BY COALESCE(s.deadline, s.vessel_eta) ASC NULLS LAST, o.submitted_at`, [user.orgId]),
})))

// ── Taraflar: son iş / son maliyet özeti ve silme ───────────────────────────
router.get('/parties/activity', handle(async ({ user }) => ({
  activity: await query<Row>(`
    SELECT p.id AS party_id,
           (SELECT json_build_object('id', s.id, 'reference', s.reference) FROM lg_shipments s
             WHERE s.org_id = p.org_id AND (s.customer_party_id = p.id OR EXISTS (SELECT 1 FROM lg_cost_quotes q WHERE q.shipment_id = s.id AND q.party_id = p.id))
             ORDER BY s.created_at DESC LIMIT 1) AS last_shipment,
           (SELECT json_build_object('kind', q.kind, 'amount', q.amount, 'currency', q.currency, 'received_at', q.received_at,
                                     'transit_time', q.transit_time, 'carrier', q.carrier, 'notes', q.notes, 'reference', s.reference, 'shipment_id', s.id)
              FROM lg_cost_quotes q JOIN lg_shipments s ON s.id = q.shipment_id
             WHERE q.party_id = p.id AND q.status = 'received' ORDER BY q.received_at DESC LIMIT 1) AS last_quote
      FROM lg_parties p WHERE p.org_id = $1`, [user.orgId]),
})))

router.delete('/parties/:id', handle(async ({ user, req }) => {
  const id = idParam(req)
  const used = await queryOne<{ jobs: number; quotes: number }>(`
    SELECT (SELECT count(*)::int FROM lg_shipments WHERE customer_party_id = $1 AND org_id = $2) AS jobs,
           (SELECT count(*)::int FROM lg_cost_quotes q JOIN lg_shipments s ON s.id = q.shipment_id WHERE q.party_id = $1 AND s.org_id = $2) AS quotes`, [id, user.orgId])
  if (used && (used.jobs > 0 || used.quotes > 0)) {
    throw new HttpError(409, 'Bu taraf işlerde kullanılıyor; silmek yerine pasife alın',
      [used.jobs > 0 ? `${used.jobs} işin müşterisi` : '', used.quotes > 0 ? `${used.quotes} maliyet kaydı` : ''].filter(Boolean))
  }
  try {
    const row = await queryOne('DELETE FROM lg_parties WHERE id = $1 AND org_id = $2 RETURNING id', [id, user.orgId])
    if (!row) throw new HttpError(404, 'Taraf bulunamadı')
  } catch (e) {
    if (pgCode(e) === '23503' || pgCode(e) === '23001') throw new HttpError(409, 'Bu taraf işlerde kullanılıyor; silmek yerine pasife alın')
    throw e
  }
  return { deleted: true }
}))

// ── Rehber: organizasyonun kendi kaydını düzenle / sil (hazır kayıtlar salt okunur) ──
router.put('/port-airports/:id', handle(async ({ user, req }) => {
  const id = idParam(req)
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
      'UPDATE lg_port_airports SET port_name = $3, country = $4, airports = $5, reason = $6 WHERE id = $1 AND org_id = $2 RETURNING *',
      [id, user.orgId, port_name, txt(b.country, 80), airports, txt(b.reason, 600)])
    if (!row) throw new HttpError(404, 'Kayıt bulunamadı veya hazır kayıt (değiştirilemez)')
    return { port_airport: row }
  } catch (e) {
    if (pgCode(e) === '23505') throw new HttpError(409, 'Bu liman için kaydınız zaten var')
    throw e
  }
}))

router.delete('/port-airports/:id', handle(async ({ user, req }) => {
  const row = await queryOne('DELETE FROM lg_port_airports WHERE id = $1 AND org_id = $2 RETURNING id', [idParam(req), user.orgId])
  if (!row) throw new HttpError(404, 'Kayıt bulunamadı veya hazır kayıt (silinemez)')
  return { deleted: true }
}))

export default router
