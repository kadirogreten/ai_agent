import { describe, expect, it } from 'vitest'
import {
  expectedDocs, flowFromMilestones, nextMilestone, parseBookingInput, parseDispatchInput, parseDocInput, parseMilestoneInput, renderPickupNotice,
  renderPodRequest, renderPreAlert, renderStatusUpdate, weightDiff, type MilestoneKind,
} from '../logistics/ops'

const ms = (...kinds: MilestoneKind[]) => kinds.map((kind, i) => ({ kind, occurred_at: `2026-09-${String(25 + i).padStart(2, '0')}T10:00:00.000Z` }))
const ctx = { reference: 'PML262104', customer_ref: null, vessel_name: 'FETHIYE M', dest_port: 'Dakar', dest_airport: 'DSS', mawb: '235-46137276',
  flight: 'TK0501', flight_date: '2026-09-30', pieces: 6, weight_kg: 146, consignee_block: 'MASTER OF MV FETHIYE M' }

describe('aşama kilometre taşlarından türetilir', () => {
  it('kayıt yokken Rezervasyon; en ileri adım aşamayı belirler', () => {
    expect(flowFromMilestones([])).toMatchObject({ stage: 'rezervasyon', waiting_on: 'you', blocked: false })
    expect(flowFromMilestones(ms('booked')).stage).toBe('toplama')
    expect(flowFromMilestones(ms('booked', 'picked_up', 'warehouse_in')).stage).toBe('ambar_gumruk')
    expect(flowFromMilestones(ms('booked', 'departed')).stage).toBe('yolda')
    expect(flowFromMilestones(ms('departed', 'arrived')).stage).toBe('varis_gumruk')
    expect(flowFromMilestones(ms('delivered'))).toMatchObject({ stage: 'pod', waiting_on: 'you' })
    expect(flowFromMilestones(ms('delivered', 'pod_received'))).toMatchObject({ stage: 'kapandi', waiting_on: 'none' })
  })
  it('sıra dışı girilen eski adım aşamayı geri almaz; not aşamayı değiştirmez', () => {
    expect(flowFromMilestones(ms('departed', 'booked', 'note')).stage).toBe('yolda')
  })
  it('açık sorun işi bloke eder; "giderildi" kaydı açar; kapanmış iş bloke görünmez', () => {
    expect(flowFromMilestones(ms('booked', 'problem')).blocked).toBe(true)
    expect(flowFromMilestones(ms('booked', 'problem', 'problem_resolved')).blocked).toBe(false)
    expect(flowFromMilestones(ms('booked', 'problem', 'problem_resolved', 'problem')).blocked).toBe(true)
    expect(flowFromMilestones(ms('problem', 'delivered', 'pod_received')).blocked).toBe(false)
  })
  it('sıradaki adım: havalimanı teslimde gemi adımları atlanır', () => {
    expect(nextMilestone([], true)).toBe('booked')
    expect(nextMilestone(['booked', 'arrived'], true)).toBe('import_cleared')
    expect(nextMilestone(['booked', 'arrived'], false)).toBe('delivered')
    expect(nextMilestone(['pod_received'], true)).toBeNull()
  })
})

describe('girdi doğrulama', () => {
  it('MAWB 11 hane; boşluk/tire farkı normalleştirilir', () => {
    expect(parseBookingInput({ mawb: '23546137276' }).value?.mawb).toBe('235-46137276')
    expect(parseBookingInput({ mawb: '235 4613 7276' }).value?.mawb).toBe('235-46137276')
    expect(parseBookingInput({ mawb: '235-4613' }).ok).toBe(false)
    expect(parseBookingInput({}).value).toMatchObject({ mode: 'air', mawb: null, weighed_pieces: null })
  })
  it('kap tam sayı, ağırlık pozitif; taraf kimliği UUID olmalı', () => {
    expect(parseBookingInput({ weighed_pieces: '6', weighed_gross_kg: '146,5', flight_no: 'tk0501' }).value).toMatchObject({ weighed_pieces: 6, weighed_gross_kg: 146.5, flight_no: 'TK0501' })
    expect(parseBookingInput({ weighed_pieces: 2.5 }).ok).toBe(false)
    expect(parseBookingInput({ booked_weight_kg: -1 }).ok).toBe(false)
    expect(parseBookingInput({ forwarder_party_id: 'x' }).ok).toBe(false)
    expect(parseBookingInput({ flight_date: '2026-02-30' }).ok).toBe(false)
  })
  it('kilometre taşı: ileri tarih, bilinmeyen tür ve açıklamasız not/sorun reddedilir', () => {
    const now = new Date('2026-12-18T12:00:00Z')
    expect(parseMilestoneInput({ kind: 'booked', occurred_at: '2026-12-18T11:00:00.000Z' }, now).ok).toBe(true)
    expect(parseMilestoneInput({ kind: 'booked' }, now).value?.occurred_at).toBeNull()
    expect(parseMilestoneInput({ kind: 'booked', occurred_at: '2026-12-19T12:00:00.000Z' }, now).ok).toBe(false)
    expect(parseMilestoneInput({ kind: 'uçtu' }, now).ok).toBe(false)
    expect(parseMilestoneInput({ kind: 'problem' }, now).ok).toBe(false)
    expect(parseMilestoneInput({ kind: 'note', note: 'Müşteri aradı' }, now).ok).toBe(true)
    expect(parseMilestoneInput({ kind: 'booked', occurred_at: 'dün' }, now).ok).toBe(false)
  })
  it('toplama aracı ve belge durumu', () => {
    expect(parseDispatchInput({ vehicle_plate: '34 abc 123', pickup_at: '2026-09-29T09:00:00.000Z' }).value).toMatchObject({ vehicle_plate: '34 ABC 123' })
    expect(parseDocInput({ status: 'received', reference: ' 26341200EX123 ' }).value).toEqual({ status: 'received', reference: '26341200EX123', note: null })
    expect(parseDocInput({ status: 'kayıp' }).ok).toBe(false)
  })
  it('beklenen belgeler: MSDS yalnız DG, pre-alert yalnız gemi teslim', () => {
    expect(expectedDocs({ cargo_type: 'general', delivery_mode: 'airport' })).not.toContain('msds')
    expect(expectedDocs({ cargo_type: 'general', delivery_mode: 'airport' })).not.toContain('pre_alert')
    expect(expectedDocs({ cargo_type: 'dg', delivery_mode: 'vessel' })).toEqual(expect.arrayContaining(['msds', 'pre_alert', 'pod']))
  })
})

describe('tartı farkı', () => {
  it('PML262104: 165 kg teklif, 146 kg tartı, kap 3 → 6: kap değiştiği için revizyon', () => {
    const d = weightDiff(165, 3, { weighed_pieces: 6, weighed_gross_kg: 146, weighed_chargeable_kg: 146 })
    expect(d).toMatchObject({ diff_kg: -19, pieces_changed: true, needs_revision: true })
  })
  it('PML262118: 235 → 360 kg: revizyon; hafif gelen tartıda fiyat değişmez; tartı yoksa uyarı yok', () => {
    expect(weightDiff(235, 8, { weighed_pieces: 11, weighed_gross_kg: 360, weighed_chargeable_kg: 360 })).toMatchObject({ diff_kg: 125, needs_revision: true })
    const lighter = weightDiff(165, 3, { weighed_pieces: 3, weighed_gross_kg: 146, weighed_chargeable_kg: null })
    expect(lighter).toMatchObject({ needs_revision: false, weighed_kg: 146 })
    expect(lighter.summary).toContain('Satış fiyatı değişmez')
    expect(weightDiff(165, 3, null)).toMatchObject({ has_weighing: false, needs_revision: false })
  })
})

describe('bildirim metinleri', () => {
  it('müşteri bildirimi referansı, uçuşu ve notu taşır; not/sorun için metin yoktur', () => {
    const r = renderStatusUpdate('departed', ctx, '2026-09-30T05:46:00.000Z', 'Direkt uçuş')!
    expect(r.subject).toBe('PML262104 // FETHIYE M // Kalkış')
    expect(r.body).toContain('TK0501')
    expect(r.body).toContain('30.09.2026 08:46')
    expect(r.body).toContain('Not: Direkt uçuş')
    expect(renderStatusUpdate('note', ctx, null, 'x')).toBeNull()
    expect(renderStatusUpdate('problem', ctx, null, 'x')).toBeNull()
  })
  it('toplama bildirimi, pre-alert ve POD talebi', () => {
    expect(renderPickupNotice(ctx, { company: 'ABC', city: 'Tuzla', pickup_at: null, vehicle_plate: '34 ABC 123', driver_name: 'Ali', driver_phone: null }).body).toContain('34 ABC 123')
    const pa = renderPreAlert(ctx)
    expect(pa.subject).toContain('PRE-ALERT')
    expect(pa.body).toContain('MAWB: 235-46137276')
    expect(pa.body).toContain('MASTER OF MV FETHIYE M')
    expect(renderPreAlert({ ...ctx, mawb: null }).body).toContain('MAWB: …')
    expect(renderPodRequest(ctx).body).toContain('stamped and signed POD')
  })
})
