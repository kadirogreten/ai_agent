import { describe, expect, it } from 'vitest'
import { modaltransBooking, normalizePml } from '../logistics/modaltrans'

const base = { shipment: { vessel_name: 'BOZBURUN M', customer_ref: 'PO-7', stackable: false, cargo_type: 'general', customer: { name: 'Deniz Shipping' } }, items: [] as { description: string }[] }

describe('modaltransBooking', () => {
  it('satır ve toplamları hesaplar', () => {
    const b = modaltransBooking({ ...base, packages: [{ quantity: 2, length_cm: 120, width_cm: 80, height_cm: 80, weight_kg: 75, packaging: 'Pallet' }, { quantity: 1, length_cm: 50, width_cm: 40, height_cm: 30, weight_kg: 12.5 }] })
    expect(b.lines[0]).toEqual({ quantity: '2', package_type: 'Pallet', length: '120', width: '80', height: '80', gross_kg: '150', volume_m3: '1.536', stackable: 'No' })
    expect(b.lines[1].volume_m3).toBe('0.06')
    const c = Object.fromEntries(b.cargo.map((f) => [f.label, f.value]))
    // hacimsel: 2*128 + 10 = 266 kg > brüt 162,5 → ücrete esas 266
    expect(c).toMatchObject({ 'Total Pack': '3', 'Total Weight': '162.5', 'Total Volume': '1.596', 'Chargeable Weight': '266', Commodity: 'SHIP SPARES IN TRANSIT - MV BOZBURUN M' })
    expect(b.general.map((f) => f.value)).toEqual(['Deniz Shipping', 'PO-7', 'Air'])
    expect(b.warnings).toEqual([])
  })
  it('ambar tartısı varsa onu kullanır, kalem varsa Commodity ondan gelir', () => {
    const b = modaltransBooking({ ...base, items: [{ description: 'Piston ring' }, { description: 'Piston ring' }, { description: 'Gasket set' }], packages: [{ quantity: 1, length_cm: 10, width_cm: 10, height_cm: 10, weight_kg: 5, actual_weight_kg: 6 }] })
    expect(b.lines[0].gross_kg).toBe('6')
    expect(b.cargo[0].value).toBe('Piston ring, Gasket set')
  })
  it('eksik veride uyarır, uydurmaz', () => {
    const b = modaltransBooking({ ...base, shipment: { ...base.shipment, stackable: null, cargo_type: 'dg' }, packages: [{ quantity: 1, weight_kg: 10 }] })
    expect(b.lines[0]).toMatchObject({ length: '', volume_m3: '', stackable: '', gross_kg: '10' })
    expect(b.warnings.length).toBe(2)
    expect(modaltransBooking({ ...base, packages: [] }).warnings[0]).toMatch(/paket satırı yok/)
  })
})

describe('normalizePml', () => {
  it('biçimi denetler', () => {
    expect(normalizePml(' pml26 2831 ')).toBe('PML262831')
    for (const v of ['PML2628', 'PML2628310', 'XYZ262831', '', null, 262831]) expect(normalizePml(v)).toBeNull()
  })
})
