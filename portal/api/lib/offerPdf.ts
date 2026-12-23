// Teklif PDF'i: müşteriye giden teklif mailine eklenir. İçerik saklanan tekliften gelir; burada hesap yapılmaz (toplam tekliftekidir).
import PDFDocument from 'pdfkit'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const FONTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts')
const C = { ink: '#0B1220', t2: '#475467', t3: '#5F6B7A', line: '#E3E6EB', brand: '#1F4FD8', soft: '#F5F6F8' }
export type OfferPdfInput = {
  reference: string; version: number; language: 'tr' | 'en'; currency: string; symbol: string
  vessel_name: string | null; route: string | null; addressee: string | null; valid_until: string | null
  steps: { title: string; transit: string | null; lines: { label: string; amount: number | null; at_cost: boolean }[] }[]
  total: number; has_at_cost: boolean; package_line: string | null
}
const T = {
  tr: { title: 'TEKLİF', ref: 'Referans', date: 'Tarih', valid: 'Geçerlilik', vessel: 'Gemi', route: 'Rota', cargo: 'Kargo', to: 'Sayın', item: 'Kalem', amount: 'Tutar', total: 'TOPLAM', atCost: 'maliyetine', transit: 'Süre',
    plus: '+ maliyetine faturalanacak kalemler', foot: 'Bu belge, aynı e-postadaki teklifimizin özetidir. Koşullar e-posta metninde yer alır.' },
  en: { title: 'QUOTATION', ref: 'Reference', date: 'Date', valid: 'Valid until', vessel: 'Vessel', route: 'Route', cargo: 'Cargo', to: 'Attn.', item: 'Item', amount: 'Amount', total: 'TOTAL', atCost: 'at cost', transit: 'Transit',
    plus: '+ items invoiced at cost', foot: 'This document summarises the quotation in the accompanying e-mail. Terms are stated in the e-mail text.' },
}
const dmy = (iso: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : null)
export const offerPdfName = (reference: string, version: number, lang: 'tr' | 'en') => `${lang === 'tr' ? 'Teklif' : 'Quotation'}-${reference.replace(/[^A-Za-z0-9_-]/g, '')}-v${version}.pdf`

export function offerPdf(d: OfferPdfInput, opts: { orgName: string; now?: Date }): Promise<Buffer> {
  const t = T[d.language]
  const loc = d.language === 'tr' ? 'tr-TR' : 'en-GB'
  const money = (n: number) => `${d.symbol}${n.toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `${t.title} ${d.reference}`, Author: opts.orgName } })
  const chunks: Buffer[] = []
  doc.on('data', (c: Buffer) => chunks.push(c))
  const done = new Promise<Buffer>((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject) })
  doc.registerFont('r', join(FONTS, 'Inter-Regular.otf'))
  doc.registerFont('b', join(FONTS, 'Inter-SemiBold.otf'))
  const L = 48, W = 595.28 - 96, R = L + W

  doc.font('b').fontSize(15).fillColor(C.ink).text(opts.orgName, L, 48, { width: W * 0.6 })
  doc.font('b').fontSize(15).fillColor(C.brand).text(t.title, L, 48, { width: W, align: 'right' })
  doc.font('r').fontSize(9.5).fillColor(C.t2).text(`${d.reference} · v${d.version}`, L, 68, { width: W, align: 'right' })
  doc.moveTo(L, 92).lineTo(R, 92).lineWidth(1).strokeColor(C.ink).stroke()

  let y = 108
  const meta: [string, string | null][] = [[t.date, dmy((opts.now ?? new Date()).toISOString())], [t.valid, dmy(d.valid_until)], [t.to, d.addressee], [t.vessel, d.vessel_name], [t.route, d.route], [t.cargo, d.package_line]]
  for (const [k, v] of meta) {
    if (!v) continue
    doc.font('r').fontSize(9.5).fillColor(C.t2).text(k, L, y, { width: 110 })
    doc.font('r').fontSize(9.5).fillColor(C.ink).text(v, L + 110, y, { width: W - 110 })
    y = doc.y + 5
  }
  y += 10
  for (const s of d.steps) {
    if (y > 700) { doc.addPage(); y = 48 }
    doc.rect(L, y, W, 22).fill(C.soft)
    doc.font('b').fontSize(10).fillColor(C.ink).text(s.title, L + 8, y + 6, { width: W - 16 })
    y += 28
    if (s.transit) { doc.font('r').fontSize(9).fillColor(C.t3).text(`${t.transit}: ${s.transit}`, L + 8, y, { width: W - 16 }); y = doc.y + 4 }
    for (const l of s.lines) {
      if (l.amount == null && !l.at_cost) continue
      if (y > 760) { doc.addPage(); y = 48 }
      const val = l.at_cost ? t.atCost : money(l.amount ?? 0)
      doc.font('r').fontSize(9.5).fillColor(C.ink).text(l.label, L + 8, y, { width: W - 150 })
      const bottom = doc.y
      doc.font('r').fontSize(9.5).fillColor(l.at_cost ? C.t2 : C.ink).text(val, R - 140, y, { width: 132, align: 'right' })
      y = Math.max(bottom, doc.y) + 4
      doc.moveTo(L + 8, y).lineTo(R - 8, y).lineWidth(0.5).strokeColor(C.line).stroke()
      y += 5
    }
    y += 10
  }
  if (y > 740) { doc.addPage(); y = 48 }
  doc.moveTo(L, y).lineTo(R, y).lineWidth(1).strokeColor(C.ink).stroke()
  y += 8
  doc.font('b').fontSize(12).fillColor(C.ink).text(t.total, L + 8, y, { width: W - 160 })
  doc.font('b').fontSize(12).fillColor(C.ink).text(money(d.total), R - 160, y, { width: 152, align: 'right' })
  y = doc.y + 4
  if (d.has_at_cost) { doc.font('r').fontSize(9).fillColor(C.t2).text(t.plus, L + 8, y, { width: W - 16, align: 'right' }); y = doc.y + 4 }
  doc.font('r').fontSize(8.5).fillColor(C.t3).text(t.foot, L, Math.max(y + 24, 770), { width: W })
  doc.end()
  return done
}
