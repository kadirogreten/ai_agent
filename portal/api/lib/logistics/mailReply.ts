/**
 * Talep mailine verilecek yanıtın metni (yan etkisiz, LLM kullanmaz): eksik bilgi varsa onları ister, yoksa işin açıldığını bildirir.
 * Metin kalıptan üretilir; kullanıcı göndermeden önce görür ve düzeltebilir.
 */
import type { InfoCheck } from './shipment.js'

export type ReplyLang = 'tr' | 'en'
export type ReplyKind = 'missing_info' | 'job_created'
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
  const kind = b.kind === 'missing_info' || b.kind === 'job_created' ? b.kind : 'other'
  return errors.length ? { ok: false, errors } : { ok: true, subject, body, kind }
}
