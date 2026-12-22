/**
 * Müşteri teklifi onayladıktan sonra seçilen forwarder'a gidecek rezervasyon talebi (yan etkisiz, yapay zekâsız).
 * Metin işteki ve seçilen maliyet kaydındaki bilgilerden kalıpla üretilir; kullanıcı göndermeden önce görür ve düzeltebilir.
 * Gemi adı yazılmaz (maliyet sorgusundaki kuralla aynı).
 */
export type BookingRequestInput = {
  reference: string
  contact_name: string | null
  carrier: string | null; routing: string | null; transit_time: string | null
  rate_per_kg: number | null; amount: number | null; currency: string
  chargeable_kg: number | null
  package_lines: string[]; pickup_lines: string[]; ready_line: string | null; deadline: string | null; dest_airport: string | null
  /** Forwarder fiyatı bir ağırlık kademesi için yazdıysa (ör. "+300") ve kargo o kademenin altındaysa teyit istenir. */
  weight_break: string | null
  sender_name: string; org_name: string
}

const dmy = (iso: string | null) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10).split('-').reverse().join('.') : iso)
const one = (v: string | null | undefined) => (v ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()

export function weightBreakAbove(weightBreak: string | null, kg: number | null): boolean {
  if (!weightBreak || kg == null) return false
  const n = Number((/(\d+(?:[.,]\d+)?)/.exec(weightBreak)?.[1] ?? '').replace(',', '.'))
  return Number.isFinite(n) && n > kg
}

export function renderBookingRequest(p: BookingRequestInput): string {
  const name = one(p.contact_name).slice(0, 80)
  const option = [p.carrier, p.routing].map(one).filter(Boolean).join(' / ')
  const price = [p.rate_per_kg != null ? `${p.currency} ${p.rate_per_kg}/kg` : null, p.amount != null ? `total ${p.currency} ${p.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null].filter(Boolean).join(', ')
  const L = [
    name ? `Dear ${name},` : 'Dear Sir/Madam,', '',
    `Thank you for your quotation. We are pleased to confirm this shipment; please proceed with the booking as below.`, '',
    `Our reference: ${p.reference}`,
    ...(option ? [`Selected option: ${option}${p.transit_time ? ` (${one(p.transit_time)})` : ''}`] : []),
    ...(price ? [`As per your offer: ${price}`] : []),
    `Packing details: ${p.package_lines.length ? p.package_lines.join(' + ') : '…'}`,
    ...(p.chargeable_kg != null ? [`Chargeable weight: ${p.chargeable_kg} kg`] : []),
    `Pick up address: ${p.pickup_lines.length ? p.pickup_lines.join(' / ') : '…'}`,
    ...(p.ready_line ? [`Cargo readiness: ${one(p.ready_line)}`] : []),
    ...(p.dest_airport ? [`Destination airport: ${one(p.dest_airport)}`] : []),
    ...(p.deadline ? [`Deadline at destination: ${dmy(p.deadline)}`] : []), '',
    'Kindly confirm:',
    '- Pickup date',
    '- Earliest available flight (flight no, ETD, ETA)',
    '- MAWB number once issued',
    ...(weightBreakAbove(p.weight_break, p.chargeable_kg) ? [`- That the quoted rate (${one(p.weight_break)} kg bracket) is valid for our chargeable weight of ${p.chargeable_kg} kg`] : []),
    ...(p.dest_airport && p.routing && !one(p.routing).toUpperCase().includes(one(p.dest_airport).toUpperCase()) ? [`- That the routing covers carriage up to ${one(p.dest_airport)} (your offer shows ${one(p.routing)})`] : []),
    '', 'Best regards,', p.sender_name, p.org_name,
  ]
  return L.join('\n').trim()
}
