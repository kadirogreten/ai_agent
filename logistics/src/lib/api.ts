import { getSession, setSession, type SessionUser } from './session'
import type { InfoCheck, ShipmentPayload } from '@shared/shipment'
import type { WeightResult } from '@shared/calc'
import type { OfferAction, OfferInput, QuoteKind } from '@shared/offer'
import type { DocKind } from '@shared/ops'
import type { JobDraft, LlmPrices, LlmUsage } from '@shared/mailExtract'
import type { ReplyDraft } from '@shared/mailReply'
import type { CostSuggestion } from '@shared/costExtract'
import type { OpsUpdate } from '@shared/opsUpdate'
import type { BookingConfirm } from '@shared/bookingConfirm'
import type { OpsData } from './types'
import type { Approval, CostQuote, DashboardData, Offer, Party, PartyActivity, PartyBody, PortAirport, ShipmentDetail, ShipmentListRow } from './types'

export class ApiError extends Error {
  constructor(public status: number, message: string, public details: string[] = []) { super(message) }
}

async function send<T>(method: string, url: string, body: unknown, token: string | null): Promise<T> {
  let res: Response
  try {
    res = await fetch(url, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(0, 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.')
  }
  const text = await res.text()
  let json: unknown = null
  try { json = text ? JSON.parse(text) : null } catch { /* JSON değil */ }
  if (!res.ok) {
    const j = (json ?? {}) as { error?: string; details?: string[] }
    throw new ApiError(res.status, j.error ?? `İstek başarısız (${res.status})`, Array.isArray(j.details) ? j.details : [])
  }
  return json as T
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const s = getSession()
  if (!s) throw new ApiError(401, 'Oturum gerekli')
  try {
    return await send<T>(method, `/api/logistics${path}`, body, s.token)
  } catch (e) {
    // Oturum düşmüşse giriş ekranına dön
    if (e instanceof ApiError && e.status === 401) setSession(null)
    throw e
  }
}

export async function login(email: string, password: string): Promise<void> {
  const r = await send<{ token: string; expires_in: number; user: SessionUser }>('POST', '/api/auth/login', { email, password }, null)
  setSession({ token: r.token, expiresAt: Date.now() + r.expires_in * 1000, user: r.user })
}

/** Lojistik dışındaki oturumlu uçlar (/api/auth, /api/users). */
async function authed<T>(method: string, url: string, body?: unknown): Promise<T> {
  const s = getSession()
  if (!s) throw new ApiError(401, 'Oturum gerekli')
  try {
    return await send<T>(method, url, body, s.token)
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) setSession(null)
    throw e
  }
}

/** Şifre değişince sunucu yeni oturum belirteci verir; diğer oturumlar düşer. */
export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  const s = getSession()
  if (!s) throw new ApiError(401, 'Oturum gerekli')
  // 401 burada "oturum düştü" değil "istek reddedildi" olabilir; oturumu silmeden hatayı göster.
  const r = await send<{ token: string; expires_in: number; user: SessionUser }>('POST', '/api/auth/change-password', { current_password: currentPassword, new_password: newPassword }, s.token)
  setSession({ token: r.token, expiresAt: Date.now() + r.expires_in * 1000, user: r.user })
}

export type OrgUser = { id: string; email: string; full_name: string; role: 'admin' | 'member'; is_active: boolean; must_change_password: boolean; last_login_at: string | null; created_at: string }
export const usersApi = {
  list: () => authed<{ users: OrgUser[]; me: string }>('GET', '/api/users'),
  create: (p: { email: string; full_name: string; role: 'admin' | 'member' }) => authed<{ user: OrgUser; temp_password: string }>('POST', '/api/users', p),
  update: (id: string, p: Partial<Pick<OrgUser, 'full_name' | 'role' | 'is_active'>>) => authed<{ user: OrgUser }>('PATCH', `/api/users/${id}`, p),
  resetPassword: (id: string) => authed<{ user: OrgUser; temp_password: string }>('POST', `/api/users/${id}/reset-password`),
  remove: (id: string) => authed<{ deleted: boolean }>('DELETE', `/api/users/${id}`),
}

export type MailSettings = {
  configured: boolean; client_id: string | null; has_secret: boolean; folder_name: string | null; connected: boolean; email: string | null; folder_found: boolean
  connected_at: string | null; last_sync_at: string | null; last_error: string | null; redirect_uri: string; can_manage: boolean; auto_sync_minutes: number; removed_retention_days: number | null
}
export type MailMessage = {
  id: string; subject: string | null; from_name: string | null; from_email: string | null; to_emails: string[]; cc_emails: string[]; received_at: string | null
  body_preview: string | null; body_text?: string | null; has_attachments: boolean; shipment_id: string | null; match_kind: 'auto' | 'manual' | 'none'; match_reason: string | null; removed_at: string | null; replied_at: string | null; quote_id: string | null; offer_id: string | null; booking_reply: boolean
  shipment: { id: string; reference: string; vessel_name: string | null } | null
}
export type CostCandidate = { id: string; name: string; country: string | null; city: string | null; emails: string[]; contacts: { name: string | null; email: string }[]; already_asked: boolean; in_origin: boolean }
export type MailAttachment = { id: string; name: string; content_type: string | null; size_bytes: number; doc_kind: string | null; skipped_reason: string | null; available: boolean; subject: string | null; from_name: string | null; from_email: string | null; received_at: string | null }
export type OpsUpdateRow = { message_id: string; from_name: string | null; from_email: string | null; subject: string | null; received_at: string | null; preview: string | null; read: boolean; update: OpsUpdate | null; applied: string[]; has_attachments: boolean }
/** Eki oturum anahtarıyla indirir ve tarayıcının indirme penceresini açar (adres çubuğuna anahtar yazılmaz). */
async function downloadAttachment(id: string, name: string): Promise<void> {
  const s = getSession()
  if (!s) throw new ApiError(401, 'Oturum gerekli')
  const res = await fetch(`/api/mail/attachments/${id}/download`, { headers: { Authorization: `Bearer ${s.token}` } }).catch(() => null)
  if (!res) throw new ApiError(0, 'Sunucuya ulaşılamadı')
  if (!res.ok) { const j = await res.json().catch(() => ({})) as { error?: string }; throw new ApiError(res.status, j.error ?? 'Dosya indirilemedi') }
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
type MarginStat = { n: number; avg: number; min: number; max: number } | null
export type MarginHint = { customer: MarginStat; route: MarginStat; all: MarginStat }
export type SearchHit = { id: string; reference: string; vessel_name: string | null; stage: string; customer: string | null; mawb: string | null; matched: string }
export type OpsMailTarget = 'customer' | 'dest_agent' | 'forwarder'
export type OpsMailKind = 'status_update' | 'pre_alert' | 'pod_request'
export type OpsMailInfo = { lang: 'tr' | 'en'; can_send: boolean; reason: string | null; name: string | null; to: string[]; cc: string[]; mode: 'reply' | 'new'; reply_subject: string | null; sent: { kind: string; subject: string; to_email: string | null; sent_at: string }[] }
export type Analytics = {
  days: number
  funnel: { stage: string; n: number }[]
  period: { jobs_opened: number; jobs_closed: number; offers_sent: number; offers_accepted: number; offers_rejected: number; days_to_offer: number | null; days_to_accept: number | null }
  money: { currency: string; jobs: number; revenue: number; cost: number; jobs_with_other_currency: number }[]
  upcoming: { id: string; reference: string; vessel_name: string | null; carrier: string | null; flight_no: string | null; flight_date: string; routing: string | null; mawb: string | null }[]
  risky: { id: string; reference: string; vessel_name: string | null; stage: string; next_step: string | null; waiting_on: string; due: string; days_left: number }[]
  waiting: { id: string; shipment_id: string; reference: string; party: string; kind: string; requested_at: string; days_waiting: number }[]
  llm: { month_cost: number; month_calls: number; budget: number | null } | null
}
export type OutboxRow = { id: string; kind: string; to_email: string | null; subject: string; body_text: string; sent_at: string; sent_by_name: string | null; attachment_name: string | null }
export type LlmSpend = { calls: number; cost: number; unpriced: number; month_calls: number; month_cost: number; month_tokens: number }
export type LlmUsageRow = { id: string; created_at: string; model: string; input_tokens: number; cached_tokens: number; output_tokens: number; reasoning_tokens: number; cost_usd: number | null; mail_subject: string | null; user_name: string | null }
export type LlmSettings = { configured: boolean; has_key: boolean; model: string; default_model: string; can_manage: boolean; prices: LlmPrices; known_prices: Record<string, { in: number; cached: number; out: number }>; spend: LlmSpend; monthly_budget_usd: number; auto_read_costs: boolean }
export const mailApi = {
  llm: () => authed<LlmSettings>('GET', '/api/mail/llm'),
  llmUsage: () => authed<{ rows: LlmUsageRow[] }>('GET', '/api/mail/llm/usage'),
  saveLlm: (p: { api_key: string; model: string; price_in: string; price_cached: string; price_out: string; monthly_budget_usd: string; auto_read_costs: boolean }) => authed<LlmSettings>('PUT', '/api/mail/llm', p),
  removeLlm: () => authed<LlmSettings>('DELETE', '/api/mail/llm'),
  extract: (id: string) => authed<{ draft: JobDraft; model: string; usage: LlmUsage; cost_usd: number | null; mail: { id: string; subject: string | null } }>('POST', `/api/mail/messages/${id}/extract`),
  settings: () => authed<MailSettings>('GET', '/api/mail/settings'),
  replyDraft: (id: string, lang?: 'tr' | 'en', kind?: 'offer_ack' | 'flight_info') => authed<{ draft: ReplyDraft; to: { name: string | null; email: string | null }; cc: string[]; replied_at: string | null; removed: boolean }>('GET', `/api/mail/messages/${id}/reply-draft?${new URLSearchParams({ ...(lang ? { lang } : {}), ...(kind ? { kind } : {}) }).toString()}`),
  reply: (id: string, p: { subject: string; body: string; kind: string; again: boolean; attach_pdf: boolean; lang: 'tr' | 'en'; reply_all: boolean }) => authed<{ sent: boolean; to: string; attachment: string | null }>('POST', `/api/mail/messages/${id}/reply`, p),
  /** Booking özeti PDF'i (önizleme). Oturum başlığı gerektiği için dosya olarak indirilir. */
  bookingPdf: async (id: string, lang: 'tr' | 'en'): Promise<Blob> => {
    const s = getSession()
    if (!s) throw new ApiError(401, 'Oturum gerekli')
    const res = await fetch(`/api/mail/messages/${id}/booking-pdf?lang=${lang}`, { headers: { Authorization: `Bearer ${s.token}` } })
    if (!res.ok) { const j = await res.json().catch(() => ({})) as { error?: string }; throw new ApiError(res.status, j.error ?? 'PDF alınamadı') }
    return res.blob()
  },
  offerSendPreview: (offerId: string) => authed<{ can_send: boolean; reason: string | null; to: { name: string | null; email: string | null } | null; cc: string[]; subject: string | null }>('GET', `/api/mail/offers/${offerId}/send-preview`),
  sendOffer: (offerId: string, replyAll: boolean, attachPdf = false) => authed<{ sent: boolean; to: string; marked: boolean }>('POST', `/api/mail/offers/${offerId}/send`, { reply_all: replyAll, attach_pdf: attachPdf }),
  reminder: (p: { quote_id?: string; offer_id?: string; dry?: boolean }) => authed<{ sent: boolean; to: string[]; name: string | null; subject: string; body: string; last_sent_at: string | null }>('POST', '/api/mail/reminder', p),
  readOfferReply: (id: string) => authed<{ cost_usd: number | null }>('POST', `/api/mail/messages/${id}/read-offer-reply`),
  bookingPreview: (shipmentId: string) => authed<{ can_send: boolean; reason: string | null; party: { id: string; name: string } | null; contacts: { name: string | null; email: string }[]; subject: string | null; body: string | null; already_sent_at: string | null; in_thread: boolean }>('GET', `/api/mail/booking-request/preview?shipment_id=${shipmentId}`),
  sendBooking: (p: { shipment_id: string; subject: string; body: string; again: boolean }) => authed<{ sent: boolean; to: string }>('POST', '/api/mail/booking-request/send', p),
  bookingConfirm: (shipmentId: string) => authed<{ reply: { message_id: string; from_email: string | null; received_at: string | null; preview: string | null; read: boolean; confirm: BookingConfirm | null; applied: string[] } | null; requested_at: string | null; customer_mail_id: string | null; schedule_confirmed_at: string | null; flight_info_sent_at: string | null; flight_info_to: string | null }>('GET', `/api/mail/booking-confirm?shipment_id=${shipmentId}`),
  schedulePreview: (shipmentId: string) => authed<{ can_send: boolean; reason: string | null; to: string | null; subject: string | null; body: string | null; has_consignee: boolean; already_sent_at: string | null }>('GET', `/api/mail/schedule-confirm/preview?shipment_id=${shipmentId}`),
  sendSchedule: (p: { shipment_id: string; subject: string; body: string; again: boolean }) => authed<{ sent: boolean; to: string | null }>('POST', '/api/mail/schedule-confirm/send', p),
  readBooking: (id: string) => authed<{ applied: string[] }>('POST', `/api/mail/messages/${id}/read-booking`),
  setFeeRule: (unit: string, basis: string) => authed<{ recomputed: number }>('PUT', '/api/mail/fee-rules', { unit, basis }),
  attachments: (shipmentId: string) => authed<{ attachments: MailAttachment[]; pending_mails: number }>('GET', `/api/mail/attachments?shipment_id=${shipmentId}`),
  setAttachmentKind: (id: string, doc_kind: string | null) => authed<{ ok: boolean }>('PUT', `/api/mail/attachments/${id}`, { doc_kind }),
  downloadAttachment,
  opsUpdates: (shipmentId: string) => authed<{ updates: OpsUpdateRow[] }>('GET', `/api/mail/ops-updates?shipment_id=${shipmentId}`),
  readOps: (id: string) => authed<{ applied: string[] }>('POST', `/api/mail/messages/${id}/read-ops`),
  opsMail: (shipmentId: string, target: OpsMailTarget) => authed<OpsMailInfo>('GET', `/api/mail/ops-mail?shipment_id=${shipmentId}&target=${target}`),
  sendOpsMail: (p: { shipment_id: string; target: OpsMailTarget; kind: OpsMailKind; subject: string; body: string; reply_all?: boolean; again?: boolean; attachment_ids?: string[] }) => authed<{ sent: boolean; to: string }>('POST', '/api/mail/ops-mail/send', p),
  applyConsignee: (id: string, overwrite = false) => authed<{ saved: boolean; party: string | null; consignee_block: string }>('POST', `/api/mail/messages/${id}/apply-consignee`, { overwrite }),
  readCost: (id: string) => authed<{ suggestion: CostSuggestion; usage: LlmUsage; cost_usd: number | null }>('POST', `/api/mail/messages/${id}/read-cost`),
  costCandidates: (shipmentId: string, kind: 'airfreight' | 'dob' = 'airfreight') => authed<{ candidates: CostCandidate[]; origin_country: string | null; mailbox_connected: boolean; subject: string; body: string }>('GET', `/api/mail/cost-request/candidates?shipment_id=${shipmentId}&kind=${kind}`),
  sendCostRequest: (p: { shipment_id: string; party_ids: string[]; subject: string; body: string; kind?: 'airfreight' | 'dob' }) =>
    authed<{ results: { party_id: string; name: string; ok: boolean; to: string[]; error?: string }[] }>('POST', '/api/mail/cost-request/send', p),
  outbox: (shipmentId: string) => authed<{ rows: OutboxRow[] }>('GET', `/api/mail/outbox?shipment_id=${shipmentId}`),
  savePrefs: (p: { sync_interval_minutes: number; removed_retention_days: number | null }) => authed<MailSettings>('PUT', '/api/mail/preferences', p),
  saveSettings: (p: { client_id: string; client_secret: string; folder_name: string }) => authed<MailSettings>('PUT', '/api/mail/settings', p),
  connectUrl: () => authed<{ url: string }>('GET', '/api/mail/connect'),
  disconnect: () => authed<MailSettings>('DELETE', '/api/mail/connection'),
  sync: () => authed<{ read: number; added: number; matched: number; unmatched: number; removed: number; restored: number }>('POST', '/api/mail/sync'),
  messages: (scope: 'all' | 'unmatched' | 'removed' | 'shipment', shipmentId?: string) =>
    authed<{ messages: MailMessage[] }>('GET', `/api/mail/messages?scope=${scope}${shipmentId ? `&shipment_id=${shipmentId}` : ''}`),
  message: (id: string) => authed<{ message: MailMessage }>('GET', `/api/mail/messages/${id}`),
  link: (id: string, shipmentId: string | null) => authed<{ ok: boolean }>('PUT', `/api/mail/messages/${id}/link`, { shipment_id: shipmentId }),
}

export function logout(): void {
  setSession(null)
}

export const api = {
  dashboard: () => request<DashboardData>('GET', '/dashboard'),
  fxRates: () => request<{ rates: { currency: string; per_usd: number; updated_at: string; updated_by_name: string | null }[] }>('GET', '/fx-rates'),
  setFxRate: (currency: string, per_usd: number | null) => request<{ ok: boolean }>('PUT', '/fx-rates', { currency, per_usd }),
  marginHint: (shipmentId: string) => request<MarginHint>('GET', `/shipments/${shipmentId}/margin-hint`),
  search: (q: string) => request<{ results: SearchHit[] }>('GET', `/search?q=${encodeURIComponent(q)}`),
  analytics: (days: 30 | 90 | 365) => request<Analytics>('GET', `/analytics?days=${days}`),
  shipments: (scope: 'open' | 'you' | 'closed' | 'all', q = '') =>
    request<{ shipments: ShipmentListRow[] }>('GET', `/shipments?scope=${scope}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  shipment: (id: string) => request<ShipmentDetail>('GET', `/shipments/${id}`),
  createShipment: (p: ShipmentPayload) =>
    request<{ shipment: { id: string; reference: string }; checklist: InfoCheck[] }>('POST', '/shipments', p),
  updateShipment: (id: string, p: ShipmentPayload) => request<ShipmentDetail>('PUT', `/shipments/${id}`, p),
  setReference: (id: string, reference: string) => request<{ id: string; reference: string; previous: string }>('PUT', `/shipments/${id}/reference`, { reference }),
  deleteShipment: (id: string) => request<{ deleted: boolean; reference: string }>('DELETE', `/shipments/${id}`),
  parties: (role?: string) => request<{ parties: Party[] }>('GET', `/parties${role ? `?role=${role}` : ''}`),
  createParty: (p: PartyBody) => request<{ party: Party }>('POST', '/parties', p),
  updateParty: (id: string, p: PartyBody) => request<{ party: Party }>('PUT', `/parties/${id}`, p),
  portAirports: () => request<{ port_airports: PortAirport[] }>('GET', '/port-airports'),
  createPortAirport: (p: { port_name: string; country: string; airports: string[]; reason: string }) =>
    request<{ port_airport: PortAirport }>('POST', '/port-airports', p),
  deleteParty: (id: string) => request<{ deleted: boolean }>('DELETE', `/parties/${id}`),
  partyActivity: () => request<{ activity: PartyActivity[] }>('GET', '/parties/activity'),
  updatePortAirport: (id: string, p: { port_name: string; country: string; airports: string[]; reason: string }) =>
    request<{ port_airport: PortAirport }>('PUT', `/port-airports/${id}`, p),
  deletePortAirport: (id: string) => request<{ deleted: boolean }>('DELETE', `/port-airports/${id}`),
  quotes: (shipmentId: string) => request<{ quotes: CostQuote[] }>('GET', `/shipments/${shipmentId}/quotes`),
  costRequest: (shipmentId: string, kind: QuoteKind) => request<{ subject: string; body: string }>('GET', `/shipments/${shipmentId}/cost-request?kind=${kind}`),
  createQuote: (shipmentId: string, p: unknown) => request<{ quote: CostQuote }>('POST', `/shipments/${shipmentId}/quotes`, p),
  updateQuote: (id: string, p: unknown) => request<{ quote: CostQuote }>('PUT', `/quotes/${id}`, p),
  deleteQuote: (id: string) => request<{ deleted: boolean }>('DELETE', `/quotes/${id}`),
  offers: (shipmentId: string) => request<{ offers: Offer[]; can_approve: boolean }>('GET', `/shipments/${shipmentId}/offers`),
  createOffer: (shipmentId: string, p: OfferInput) => request<{ offer: Offer }>('POST', `/shipments/${shipmentId}/offers`, p),
  updateOffer: (id: string, p: OfferInput) => request<{ offer: Offer }>('PUT', `/offers/${id}`, p),
  offerTransition: (id: string, action: OfferAction, note?: string) => request<{ offer: Offer }>('POST', `/offers/${id}/transition`, { action, note }),
  approvals: () => request<{ approvals: Approval[]; can_approve: boolean }>('GET', '/approvals'),
  ops: (shipmentId: string) => request<OpsData>('GET', `/shipments/${shipmentId}/ops`),
  saveBooking: (shipmentId: string, p: unknown) => request<{ ok: boolean }>('PUT', `/shipments/${shipmentId}/booking`, p),
  saveDispatch: (pickupId: string, p: unknown) => request<{ ok: boolean }>('PUT', `/pickups/${pickupId}/dispatch`, p),
  addMilestone: (shipmentId: string, p: { kind: string; occurred_at: string; note: string }) => request<{ milestone: { id: string } }>('POST', `/shipments/${shipmentId}/milestones`, p),
  deleteMilestone: (id: string) => request<{ deleted: boolean }>('DELETE', `/milestones/${id}`),
  saveDocument: (shipmentId: string, kind: DocKind, p: unknown) => request<{ ok: boolean }>('PUT', `/shipments/${shipmentId}/documents/${kind}`, p),
  setAssignee: (shipmentId: string, userId: string | null) => request<{ ok: boolean }>('PUT', `/shipments/${shipmentId}/assignee`, { user_id: userId }),
  suggestAirport: (port: string) =>
    request<{ suggestion: PortAirport | null }>('GET', `/port-airports/suggest?port=${encodeURIComponent(port)}`),
}

export type { WeightResult }
