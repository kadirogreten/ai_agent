/**
 * Gelen maili işe eşleme ve Graph yanıtını sadeleştirme. Yan etkisiz.
 * Kural: yalnız güçlü işaretle kendiliğinden bağla (PML numarası, yanıt zinciri); emin değilsen bağlama.
 */
import { findReference } from './calc.js'

export const MAIL_SCOPES = 'offline_access User.Read Mail.Read Mail.Send'
/** "Personal accounts only" uygulama kaydı için Microsoft kimlik uç noktası. */
export const MS_AUTHORITY = 'https://login.microsoftonline.com/consumers/oauth2/v2.0'
export const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_BODY = 20_000

export function buildAuthUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: MAIL_SCOPES, state, prompt: 'select_account' })
  return `${MS_AUTHORITY}/authorize?${q.toString()}`
}

export type MailRow = {
  provider_message_id: string; internet_message_id: string | null; conversation_id: string | null; subject: string | null
  from_name: string | null; from_email: string | null; to_emails: string[]; cc_emails: string[]; received_at: string | null
  body_preview: string | null; body_text: string | null; has_attachments: boolean
}

const s = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const addr = (v: unknown): { name: string | null; address: string | null } => {
  const e = (v as { emailAddress?: { name?: unknown; address?: unknown } } | null)?.emailAddress
  return { name: s(e?.name, 200), address: s(e?.address, 254)?.toLowerCase() ?? null }
}

/** Graph "message" nesnesinden saklanacak alanlar. Bilinmeyen/bozuk alanlar atılır; kimliği olmayan mail null döner. */
export function normalizeGraphMessage(m: unknown): MailRow | null {
  const o = (m ?? {}) as Record<string, unknown>
  const id = s(o.id, 512)
  if (!id) return null
  const from = addr(o.from)
  const body = (o.body as { content?: unknown } | null)?.content
  const d = typeof o.receivedDateTime === 'string' ? new Date(o.receivedDateTime) : null
  return {
    provider_message_id: id, internet_message_id: s(o.internetMessageId, 512), conversation_id: s(o.conversationId, 512), subject: s(o.subject, 500),
    from_name: from.name, from_email: from.address,
    to_emails: (Array.isArray(o.toRecipients) ? o.toRecipients : []).map((r) => addr(r).address).filter((x): x is string => !!x).slice(0, 50),
    cc_emails: (Array.isArray(o.ccRecipients) ? o.ccRecipients : []).map((r) => addr(r).address).filter((x): x is string => !!x).slice(0, 50),
    received_at: d && !Number.isNaN(d.getTime()) ? d.toISOString() : null,
    body_preview: s(o.bodyPreview, 500),
    // Ardışık boş satırlar sadeleşir; içerik düz metindir ve arayüzde de düz metin olarak gösterilir.
    body_text: typeof body === 'string' ? body.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_BODY) || null : null,
    has_attachments: o.hasAttachments === true,
  }
}

export type MatchInput = { subject: string | null; body_text: string | null; conversation_id: string | null }
export type Match = { shipment_id: string; reason: string } | null

/**
 * Sıra: (1) konudaki PML numarası, (2) aynı yanıt zincirinde daha önce bağlanmış mail, (3) gövdedeki PML numarası.
 * Gövde en sonda: alıntılanmış eski yazışmalarda başka işlerin numarası geçebilir.
 * Konuda veya gövdede birden fazla farklı PML varsa, ya da konudaki PML sistemde yoksa kendiliğinden bağlanmaz.
 */
export function matchMessage(m: MatchInput, byReference: (ref: string) => string | undefined, byConversation: (conv: string) => string | undefined): Match {
  const refs = (text: string | null): string[] => {
    if (!text) return []
    const out = new Set<string>()
    for (const x of text.toUpperCase().matchAll(/PML\d{6,}/g)) out.add(x[0])
    return [...out]
  }
  const inSubject = refs(m.subject)
  // Konu bir PML numarası söylüyorsa o belirleyicidir: sistemde yoksa (başka bir iş) zincire bakıp yanlış işe bağlama.
  if (inSubject.length === 1) { const id = byReference(inSubject[0]); return id ? { shipment_id: id, reason: `Konuda ${inSubject[0]}` } : null }
  if (inSubject.length > 1) return null
  if (m.conversation_id) { const id = byConversation(m.conversation_id); if (id) return { shipment_id: id, reason: 'Aynı yazışma zinciri' } }
  const inBody = refs(m.body_text)
  if (inBody.length === 1) { const id = byReference(inBody[0]); if (id) return { shipment_id: id, reason: `Gövdede ${inBody[0]}` } }
  return null
}

export { findReference }
