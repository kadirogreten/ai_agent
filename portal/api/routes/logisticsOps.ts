/**
 * /api/logistics — Faz 3: operasyon takibi (rezervasyon, toplama aracı, kilometre taşları, belgeler, iş sahibi).
 * Erişim kuralı diğer lojistik uçlarıyla aynı: her sorgu kullanıcının org_id'siyle süzülür, tüm sorgular parametrelidir.
 */
import { Router } from 'express'
import { query, queryOne } from '../lib/db.js'
import { HttpError } from '../lib/requireUser.js'
import { chargeableWeight } from '../lib/logistics/calc.js'
import {
  BOOKING_COLS, DOC_KINDS, expectedDocs, flowFromMilestones, parseBookingInput, parseDispatchInput, parseDocInput, parseMilestoneInput,
  type DocKind, type MilestoneRow,
} from '../lib/logistics/ops.js'
import { handle, idParam, recomputeEarlyState } from './logistics.js'

const router = Router()
type Row = Record<string, unknown>
const OPS_STAGES = ['rezervasyon', 'toplama', 'ambar_gumruk', 'yolda', 'varis_gumruk', 'teslim', 'pod', 'kapandi']

async function shipmentOf(orgId: string, id: string): Promise<Row> {
  const s = await queryOne<Row>('SELECT * FROM lg_shipments WHERE id = $1 AND org_id = $2', [id, orgId])
  if (!s) throw new HttpError(404, 'İş bulunamadı')
  return s
}

/** Operasyon kaydı yalnız müşterinin onayından sonra (Rezervasyon ve sonrası) girilir. */
function assertOps(s: Row): void {
  if (s.stage === 'iptal') throw new HttpError(409, 'İptal edilmiş işte operasyon kaydı girilemez')
  if (!OPS_STAGES.includes(s.stage as string)) throw new HttpError(409, 'İş henüz operasyon aşamasında değil; önce teklif müşteri tarafından onaylanmalı')
}

async function partyInOrg(orgId: string, id: string | null, label: string): Promise<void> {
  if (id == null) return
  if (!(await queryOne('SELECT 1 AS x FROM lg_parties WHERE id = $1 AND org_id = $2', [id, orgId]))) throw new HttpError(400, `${label} bulunamadı`)
}

/** Aşama, bekleme durumu ve sıradaki adım kilometre taşlarından yeniden hesaplanır. */
export async function syncFlow(shipmentId: string): Promise<void> {
  const ms = await query<{ kind: string; occurred_at: Date | string }>('SELECT kind, occurred_at FROM lg_milestones WHERE shipment_id = $1', [shipmentId])
  const f = flowFromMilestones(ms.map((m) => ({ kind: m.kind, occurred_at: new Date(m.occurred_at).toISOString() })) as MilestoneRow[])
  await query(
    `UPDATE lg_shipments SET stage = $2, waiting_on = $3, next_step = $4, blocked = $5,
            closed_at = CASE WHEN $2 = 'kapandi' THEN COALESCE(closed_at, now()) ELSE NULL END
      WHERE id = $1 AND stage = ANY($6::text[])`,
    [shipmentId, f.stage, f.waiting_on, f.next_step, f.blocked, OPS_STAGES])
  // Karar 18.12: şoför bilgisi arşivlenmez. İş kapanınca silinir (arşiv e-postadır).
  if (f.stage === 'kapandi') {
    await query('UPDATE lg_pickups SET driver_name = NULL, driver_phone = NULL, vehicle_plate = NULL WHERE shipment_id = $1', [shipmentId])
  }
}

router.get('/shipments/:id/ops', handle(async ({ user, req }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  const [booking, milestones, docs, pickups, packages, offer, users] = await Promise.all([
    queryOne<Row>(`
      SELECT b.*, CASE WHEN f.id IS NULL THEN NULL ELSE json_build_object('id', f.id, 'name', f.name) END AS forwarder,
             CASE WHEN a.id IS NULL THEN NULL ELSE json_build_object('id', a.id, 'name', a.name, 'consignee_block', a.consignee_block) END AS dest_agent
        FROM lg_bookings b LEFT JOIN lg_parties f ON f.id = b.forwarder_party_id LEFT JOIN lg_parties a ON a.id = b.dest_agent_party_id
       WHERE b.shipment_id = $1`, [s.id]),
    query<Row>(`SELECT m.*, u.full_name AS created_by_name FROM lg_milestones m LEFT JOIN users u ON u.id = m.created_by
                 WHERE m.shipment_id = $1 ORDER BY m.occurred_at, m.created_at`, [s.id]),
    query<Row>('SELECT * FROM lg_documents WHERE shipment_id = $1', [s.id]),
    query<Row>('SELECT * FROM lg_pickups WHERE shipment_id = $1 ORDER BY seq', [s.id]),
    query<Row>('SELECT quantity, length_cm, width_cm, height_cm, weight_kg FROM lg_packages WHERE shipment_id = $1 ORDER BY seq', [s.id]),
    queryOne<Row>(`SELECT id, version, status, currency, total, has_at_cost FROM lg_offers WHERE shipment_id = $1 AND status = 'accepted' ORDER BY version DESC LIMIT 1`, [s.id]),
    query<Row>('SELECT id, full_name FROM users WHERE org_id = $1 AND is_active ORDER BY lower(full_name)', [user.orgId]),
  ])
  const byKind = new Map(docs.map((d) => [d.kind as string, d]))
  const expected = expectedDocs({ cargo_type: s.cargo_type as string, delivery_mode: s.delivery_mode as string })
  // Beklenen belgeler + elle durumu girilmiş diğerleri; kayıt yoksa "eksik" sayılır.
  const documents = DOC_KINDS.filter((k) => expected.includes(k) || byKind.has(k)).map((k) => {
    const d = byKind.get(k)
    return { kind: k as DocKind, status: (d?.status as string) ?? 'missing', reference: d?.reference ?? null, note: d?.note ?? null, updated_at: d?.updated_at ?? null }
  })
  const w = chargeableWeight(packages.map((p) => ({ quantity: (p.quantity as number) ?? 1, length_cm: (p.length_cm as number) ?? null,
    width_cm: (p.width_cm as number) ?? null, height_cm: (p.height_cm as number) ?? null, weight_kg: (p.weight_kg as number) ?? null })))
  return {
    can_operate: OPS_STAGES.includes(s.stage as string), assignee_user_id: s.assignee_user_id ?? null,
    booking, milestones, documents, pickups, users, accepted_offer: offer,
    declared: { pieces: w.pieces, gross_kg: w.gross_kg, chargeable_kg: w.chargeable_kg },
  }
}))

router.put('/shipments/:id/booking', handle(async ({ user, req }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  assertOps(s)
  const parsed = parseBookingInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const v = parsed.value
  await partyInOrg(user.orgId, v.forwarder_party_id, 'Forwarder')
  await partyInOrg(user.orgId, v.dest_agent_party_id, 'Varış acentası')
  const cols = BOOKING_COLS
  await query(
    `INSERT INTO lg_bookings (shipment_id, ${cols.join(', ')}, created_by)
     VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')}, $${cols.length + 2})
     ON CONFLICT (shipment_id) DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`,
    [s.id, ...cols.map((c) => v[c]), user.userId])
  return { ok: true }
}))

router.put('/pickups/:id/dispatch', handle(async ({ user, req }) => {
  const id = idParam(req)
  const p = await queryOne<Row>('SELECT p.id, s.stage FROM lg_pickups p JOIN lg_shipments s ON s.id = p.shipment_id WHERE p.id = $1 AND s.org_id = $2', [id, user.orgId])
  if (!p) throw new HttpError(404, 'Toplama adresi bulunamadı')
  assertOps(p)
  const parsed = parseDispatchInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const v = parsed.value
  await query('UPDATE lg_pickups SET pickup_at = $2, vehicle_plate = $3, driver_name = $4, driver_phone = $5 WHERE id = $1',
    [id, v.pickup_at, v.vehicle_plate, v.driver_name, v.driver_phone])
  return { ok: true }
}))

router.post('/shipments/:id/milestones', handle(async ({ user, req, res }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  assertOps(s)
  const parsed = parseMilestoneInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const v = parsed.value
  const row = await queryOne<Row>(
    'INSERT INTO lg_milestones (shipment_id, kind, occurred_at, note, created_by) VALUES ($1, $2, COALESCE($3::timestamptz, now()), $4, $5) RETURNING *',
    [s.id, v.kind, v.occurred_at, v.note, user.userId])
  await syncFlow(s.id as string)
  res.status(201).json({ milestone: row })
}))

router.delete('/milestones/:id', handle(async ({ user, req }) => {
  const row = await queryOne<{ shipment_id: string }>(
    'DELETE FROM lg_milestones m USING lg_shipments s WHERE m.id = $1 AND s.id = m.shipment_id AND s.org_id = $2 RETURNING m.shipment_id', [idParam(req), user.orgId])
  if (!row) throw new HttpError(404, 'Kayıt bulunamadı')
  await syncFlow(row.shipment_id)
  return { deleted: true }
}))

router.put('/shipments/:id/documents/:kind', handle(async ({ user, req }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  const kind = req.params.kind
  if (!(DOC_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, 'Belge türü geçersiz')
  const parsed = parseDocInput(req.body)
  if (!parsed.ok) throw new HttpError(400, 'Girdi geçersiz', parsed.errors)
  const v = parsed.value
  await query(
    `INSERT INTO lg_documents (shipment_id, kind, status, reference, note, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (shipment_id, kind) DO UPDATE SET status = EXCLUDED.status, reference = EXCLUDED.reference, note = EXCLUDED.note, updated_by = EXCLUDED.updated_by`,
    [s.id, kind, v.status, v.reference, v.note, user.userId])
  if (kind === 'msds') await recomputeEarlyState(user.orgId, s.id as string)
  return { ok: true }
}))

router.put('/shipments/:id/assignee', handle(async ({ user, req }) => {
  const s = await shipmentOf(user.orgId, idParam(req))
  const uid = (req.body as Row | null)?.user_id
  if (uid != null && (typeof uid !== 'string' || !/^[0-9a-f-]{36}$/i.test(uid))) throw new HttpError(400, 'Kullanıcı geçersiz')
  if (uid != null && !(await queryOne('SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2 AND is_active', [uid, user.orgId]))) throw new HttpError(400, 'Kullanıcı bulunamadı')
  await query('UPDATE lg_shipments SET assignee_user_id = $2 WHERE id = $1', [s.id, uid ?? null])
  return { ok: true }
}))

export default router
