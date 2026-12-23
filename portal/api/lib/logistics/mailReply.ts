/**
 * Talep mailine verilecek yanıtın metni (yan etkisiz, LLM kullanmaz): eksik bilgi varsa onları ister, yoksa işin açıldığını bildirir.
 * Metin kalıptan üretilir; kullanıcı göndermeden önce görür ve düzeltebilir.
 */
import type { InfoCheck } from './shipment.js'

export type ReplyLang = 'tr' | 'en'
export type ReplyKind = 'missing_info' | 'job_created' | 'offer_ack' | 'flight_info'
export type ReplyDraft = { kind: ReplyKind; lang: ReplyLang; subject: string; body: string; missing: string[] }

const ASK: Record<string, Record<ReplyLang, string>> = {
  pickup: { tr: 'Toplama adresi ve ülkesi (firma adı, açık adres, irtibat kişisi ve telefonu)', en: 'Pickup address and country (company name, full address, contact person and phone)' },
  packages: { tr: 'Paket adedi, ölçüleri (U × G × Y, cm) ve ağırlıkları (kg)', en: 'Number of packages, dimensions (L × W × H, cm) and weights (kg)' },
  cargo_type: { tr: 'Kargonun genel kargo mu, tehlikeli madde mi olduğu (tehlikeli madde ise MSDS belgesi)', en: 'Whether the cargo is general cargo or dangerous goods (MSDS if dangerous goods)' },
  ready: { tr: 'Kargonun toplamaya hazır olacağı tarih', en: 'Date the cargo will be ready for collection' },
  destination: { tr: 'Teslim yeri: varış havalimanı ya da gemi adı ve yanaşacağı liman', en: 'Delivery point: destination airport, or vessel name and port of call' },
  deadline: { tr: 'Geminin limana varış tarihi (ETA) ya da en geç teslim tarihi', en: 'Vessel ETA or latest delivery date' },
}

/** Mail Türkçe mi? Türkçe harf ya da sık geçen kelime varsa Türkçe, yoksa İngilizce yanıt önerilir. */
export function guessLang(text: string | null | undefined): ReplyLang {
  const t = text ?? ''
  return /[ğşıİĞŞ]/.test(t) || /\b(merhaba|talep|talebi|rica|teşekkür|saygılar|iyi çalışmalar|gemi|yedek parça)\b/i.test(t) ? 'tr' : 'en'
}

const firstLine = (s: string | null | undefined) => (s ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()

/** Gemi adındaki "MV", "M/V", "M.V.", "MT" öneki atılır; metne öneki biz ekleriz ("MV MV X" olmasın). */
export function bareVesselName(v: string | null | undefined): string {
  return firstLine(v).replace(/^(m\s*[./]?\s*[vt]\.?)\s+/i, '')
}

/** Yanıt konusu: özgün konu korunur, PML yoksa sona eklenir ki sonraki yanıtlar işe kendiliğinden bağlansın. */
export function replySubject(original: string | null, reference: string): string {
  const base = firstLine(original).replace(/^((re|ynt|yanıt|fw|fwd|ilt)\s*:\s*)+/i, '')
  const withRef = base.toUpperCase().includes(reference.toUpperCase()) ? base : `${base || 'Talebiniz'} [${reference}]`
  return `RE: ${withRef}`.slice(0, 250)
}

export function buildReply(p: {
  reference: string; vessel_name: string | null; checklist: Pick<InfoCheck, 'key' | 'ok'>[]
  to_name: string | null; original_subject: string | null; sender_name: string; org_name: string; lang: ReplyLang
}): ReplyDraft {
  const { lang } = p
  const missing = p.checklist.filter((c) => !c.ok).map((c) => ASK[c.key]?.[lang]).filter((x): x is string => !!x)
  const kind: ReplyKind = missing.length ? 'missing_info' : 'job_created'
  const name = firstLine(p.to_name).slice(0, 80)
  const vessel = bareVesselName(p.vessel_name)
  const L: string[] = []
  if (lang === 'tr') {
    L.push(name ? `Merhaba ${name},` : 'Merhaba,', '')
    L.push(`Talebiniz için teşekkür ederiz. ${vessel ? `MV ${vessel} için kaydınızı` : 'Kaydınızı'} ${p.reference} referansıyla açtık.`, '')
    if (missing.length) {
      L.push('Fiyat çalışmasına başlayabilmemiz için aşağıdaki bilgilere ihtiyacımız var:', '', ...missing.map((m) => `- ${m}`), '')
      L.push('Bu bilgileri bu maili yanıtlayarak iletebilirsiniz.')
    } else {
      L.push('İhtiyacımız olan bilgilerin tamamı elimizde. Fiyat çalışmasına başladık; teklifimizi hazır olur olmaz ileteceğiz.')
    }
    L.push(`Yazışmalarda ${p.reference} referansını konu satırında bırakmanız takibi kolaylaştırır.`, '', 'Saygılarımızla,', p.sender_name, p.org_name)
  } else {
    L.push(name ? `Dear ${name},` : 'Dear Sir/Madam,', '')
    L.push(`Thank you for your request. We have opened ${vessel ? `your file for MV ${vessel}` : 'your file'} under our reference ${p.reference}.`, '')
    if (missing.length) {
      L.push('To start working on the quotation, we kindly need the following information:', '', ...missing.map((m) => `- ${m}`), '')
      L.push('You can simply reply to this email with the details.')
    } else {
      L.push('We have all the information we need and have started working on the quotation. We will send our offer as soon as it is ready.')
    }
    L.push(`Please keep ${p.reference} in the subject line of further correspondence.`, '', 'Best regards,', p.sender_name, p.org_name)
  }
  return { kind, lang, subject: replySubject(p.original_subject, p.reference), body: L.join('\n'), missing }
}

/**
 * Müşteri teklifi onayladıktan sonraki ara yanıt: onay için teşekkür + rezervasyonun durumu + uçuş/teslim bilgisinin
 * teyit gelince paylaşılacağı. Tarih ya da uçuş sözü vermez; o bilgi forwarder teyidinden gelir.
 */
export function buildOfferAck(p: { reference: string; vessel_name: string | null; to_name: string | null; original_subject: string | null; sender_name: string; org_name: string; lang: ReplyLang; booking_sent: boolean }): ReplyDraft {
  const name = firstLine(p.to_name).slice(0, 80)
  const vessel = bareVesselName(p.vessel_name)
  const L = p.lang === 'tr' ? [
    name ? `Merhaba ${name},` : 'Merhaba,', '',
    `Onayınız için teşekkür ederiz. ${vessel ? `MV ${vessel} sevkiyatı` : 'Sevkiyat'} (${p.reference}) için ${p.booking_sent ? 'rezervasyon talebimizi acentamıza ilettik' : 'rezervasyon sürecini başlatıyoruz'}.`, '',
    'İlk uygun uçuşu ve gemiye tahmini teslim tarihini, acentamızdan teyit gelir gelmez sizinle paylaşacağız.', '',
    'Saygılarımızla,', p.sender_name, p.org_name,
  ] : [
    name ? `Dear ${name},` : 'Dear Sir/Madam,', '',
    `Thank you for your confirmation. ${p.booking_sent ? 'We have placed the booking request with our agent' : 'We are now arranging the booking'} for ${vessel ? `the MV ${vessel} shipment` : 'the shipment'} (${p.reference}).`, '',
    'We will share the first available flight and the estimated delivery date on board as soon as our agent confirms.', '',
    'Best regards,', p.sender_name, p.org_name,
  ]
  return { kind: 'offer_ack', lang: p.lang, subject: replySubject(p.original_subject, p.reference), body: L.join('\n'), missing: [] }
}

/**
 * Rezervasyon teyidi geldikten sonra müşteriye uçuş bilgisi. Yalnız rezervasyon kaydında olan bilgiler yazılır;
 * gemiye teslim tarihi için söz verilmez (varış ve gümrük sonrası teyit edilir).
 */
export function buildFlightInfo(p: { reference: string; vessel_name: string | null; to_name: string | null; original_subject: string | null; sender_name: string; org_name: string; lang: ReplyLang
  carrier: string | null; flight_no: string | null; flight_date: string | null; routing: string | null; mawb: string | null; etd: string | null; eta: string | null
  dest_airport: string | null; dest_port: string | null; delivery_mode: string }): ReplyDraft {
  const tr = p.lang === 'tr'
  const name = firstLine(p.to_name).slice(0, 80)
  const vessel = bareVesselName(p.vessel_name)
  const d = p.flight_date && /^\d{4}-\d{2}-\d{2}/.test(p.flight_date) ? p.flight_date.slice(0, 10).split('-').reverse().join('.') : null
  // Uçuş numarası havayolu koduyla başlıyorsa (KE955) havayolu ayrıca yazılmaz: "KE KE955" olmasın.
  const fno = firstLine(p.flight_no), car = firstLine(p.carrier)
  const flight = fno && car && fno.toUpperCase().startsWith(car.toUpperCase()) ? fno : [car, fno].filter(Boolean).join(' ')
  // ETD/ETA forwarder'ın yazdığı gibi gelir ("28 13:55", "28.DEC.2026 / 20:05"); tarih zaten ayrı yazıldığı için yalnız saat alınır.
  const hhmm = (v: string | null) => /\b([01]?\d|2[0-3]):[0-5]\d\b/.exec(firstLine(v))?.[0] ?? null
  const etdTime = hhmm(p.etd)
  const rows: [string, string, string | null][] = [
    ['Uçuş', 'Flight', flight || null], ['Uçuş tarihi', 'Flight date', d ? `${d}${etdTime ? ` (ETD ${etdTime})` : ''}` : firstLine(p.etd) || null],
    ['Tahmini varış', 'Estimated arrival', firstLine(p.eta) ? `${firstLine(p.eta)}${p.dest_airport ? ` · ${firstLine(p.dest_airport)}` : ''}` : null],
    ['Rota', 'Routing', firstLine(p.routing) || null], ['MAWB', 'MAWB', firstLine(p.mawb) || null],
  ]
  const lines = rows.filter(([, , v]) => v).map(([t, e, v]) => `- ${tr ? t : e}: ${v}`)
  const onboard = p.delivery_mode === 'vessel'
  const L = tr ? [
    name ? `Merhaba ${name},` : 'Merhaba,', '',
    `${vessel ? `MV ${vessel} sevkiyatı` : 'Sevkiyat'} (${p.reference}) için rezervasyon teyidi alınmıştır:`, '', ...lines, '',
    onboard ? `Gemiye teslim tarihini, kargo varış havalimanına ulaşıp gümrük işlemleri tamamlandığında${p.dest_port ? ` (${firstLine(p.dest_port)})` : ''} ayrıca teyit edeceğiz.` : 'Kargo varış havalimanına ulaştığında ayrıca bilgi vereceğiz.', '',
    'Saygılarımızla,', p.sender_name, p.org_name,
  ] : [
    name ? `Dear ${name},` : 'Dear Sir/Madam,', '',
    `The booking for ${vessel ? `the MV ${vessel} shipment` : 'the shipment'} (${p.reference}) has been confirmed:`, '', ...lines, '',
    onboard ? `We will confirm the delivery date on board${p.dest_port ? ` at ${firstLine(p.dest_port)}` : ''} once the cargo has arrived and customs clearance is completed.` : 'We will update you once the cargo has arrived at the destination airport.', '',
    'Best regards,', p.sender_name, p.org_name,
  ]
  return { kind: 'flight_info', lang: p.lang, subject: replySubject(p.original_subject, p.reference), body: L.join('\n'), missing: [] }
}

/** Düz metni güvenli HTML'e çevirir (mail gövdesi için). Kullanıcı metni hiçbir zaman HTML olarak yorumlanmaz. */
export function textToHtml(text: string): string {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  return `<div style="font-family:Calibri,Arial,sans-serif;font-size:11pt">${esc.replace(/\r\n?|\n/g, '<br>')}</div>`
}

/** Gönderilecek yanıtın denetimi. */
export function validateReply(b: { subject?: unknown; body?: unknown; kind?: unknown }): { ok: true; subject: string; body: string; kind: ReplyKind | 'other' } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const subject = typeof b.subject === 'string' ? b.subject.trim() : ''
  const body = typeof b.body === 'string' ? b.body.replace(/\r\n?/g, '\n').trim() : ''
  if (!subject || subject.length > 250 || /[\r\n]/.test(subject)) errors.push('Konu 1–250 karakter, tek satır olmalı')
  if (body.length < 10 || body.length > 5000) errors.push('Mail metni 10–5000 karakter olmalı')
  const kind = b.kind === 'missing_info' || b.kind === 'job_created' || b.kind === 'offer_ack' || b.kind === 'flight_info' ? b.kind : 'other'
  return errors.length ? { ok: false, errors } : { ok: true, subject, body, kind }
}
