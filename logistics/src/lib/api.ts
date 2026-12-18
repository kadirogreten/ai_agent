import { getSession, setSession, type SessionUser } from './session'
import type { InfoCheck, ShipmentPayload } from '@shared/shipment'
import type { WeightResult } from '@shared/calc'
import type { OfferAction, OfferInput, QuoteKind } from '@shared/offer'
import type { DocKind } from '@shared/ops'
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

export function logout(): void {
  setSession(null)
}

export const api = {
  dashboard: () => request<DashboardData>('GET', '/dashboard'),
  shipments: (scope: 'open' | 'you' | 'closed' | 'all', q = '') =>
    request<{ shipments: ShipmentListRow[] }>('GET', `/shipments?scope=${scope}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  shipment: (id: string) => request<ShipmentDetail>('GET', `/shipments/${id}`),
  createShipment: (p: ShipmentPayload) =>
    request<{ shipment: { id: string; reference: string }; checklist: InfoCheck[] }>('POST', '/shipments', p),
  updateShipment: (id: string, p: ShipmentPayload) => request<ShipmentDetail>('PUT', `/shipments/${id}`, p),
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
