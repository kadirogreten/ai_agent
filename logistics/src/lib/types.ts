import type { InfoCheck, Stage } from '@shared/shipment'
import type { DocKind, DocStatus, MilestoneKind } from '@shared/ops'
import type { Currency, OfferStatus, OfferStepInput, QuoteKind, QuoteStatus } from '@shared/offer'
import type { WeightResult } from '@shared/calc'
import type { CostSuggestion } from '@shared/costExtract'
import type { OfferReply } from '@shared/offerReply'

export type WaitingOn = 'you' | 'agent' | 'external' | 'none'

export type ShipmentListRow = {
  id: string
  reference: string
  vessel_name: string | null
  service_type: string
  delivery_mode: 'airport' | 'vessel'
  origin_country: string | null
  dest_port: string | null
  dest_airport: string | null
  vessel_eta: string | null
  deadline: string | null
  stage: Stage
  waiting_on: WaitingOn
  blocked: boolean
  next_step: string | null
  updated_at: string
  customer: { id: string; name: string } | null
}

export type DashboardData = {
  counts: { you: number; agent: number; external: number; blocked: number; closed_this_week: number }
  waiting_on_you: ShipmentListRow[]
  in_progress: ShipmentListRow[]
}

export type Party = {
  id: string
  name: string
  roles: string[]
  country: string | null
  city: string | null
  coverage: string | null
  language: 'tr' | 'en'
  notes: string | null
  contacts: PartyContact[]
  consignee_block: string | null
  is_active: boolean
  margin_pct: number | null
}
export type PartyContact = { name: string | null; title: string | null; email: string | null; phone: string | null }
export type PartyBody = Partial<Omit<Party, 'id' | 'contacts'>> & { contacts?: Partial<PartyContact>[] }

export type PortAirport = { id: string; org_id: string | null; port_name: string; country: string | null; airports: string[]; reason: string | null }

export type ShipmentDetail = {
  shipment: ShipmentListRow & {
    customer_ref: string | null; cargo_type: string; notes: string | null; consignee_block: string | null
    stackable: boolean | null; flight_preference: string | null
    customer: { id: string; name: string; margin_pct?: number | null } | null
  }
  pickups: Array<{ id: string; seq: number; company: string | null; address: string | null; city: string | null; country: string | null
    contact_name: string | null; contact_phone: string | null; ready_now: boolean; ready_date: string | null; city_limits_only: boolean }>
  packages: Array<{ id: string; seq: number; quantity: number; length_cm: number | null; width_cm: number | null; height_cm: number | null
    weight_kg: number | null; actual_weight_kg: number | null; packaging: string | null; dims_assumed: boolean }>
  items: Array<{ id: string; po_number: string | null; description: string; quantity: number | null; unit: string | null; origin_country: string | null }>
  checklist: InfoCheck[]
  weight: WeightResult
}

export type CostQuote = {
  id: string; shipment_id: string; party_id: string; party: { id: string; name: string; language: 'tr' | 'en' }
  kind: QuoteKind; status: QuoteStatus; selected: boolean; currency: Currency; amount: number | null; rate_per_kg: number | null; chargeable_kg: number | null
  carrier: string | null; routing: string | null; transit_time: string | null; valid_until: string | null; notes: string | null
  requested_at: string; received_at: string | null
  /** Bu sorguya gelen son forwarder yanıtı (mail) ve varsa yapay zekânın okuduğu öneri. */
  reply?: { message_id: string; received_at: string | null; from_email: string | null; read: boolean; suggestion: CostSuggestion | null } | null
}

export type Offer = {
  id: string; shipment_id: string; version: number; status: OfferStatus; currency: Currency; language: 'tr' | 'en'
  addressee: string | null; intro: string | null; steps: OfferStepInput[]; total: number; has_at_cost: boolean; body_text: string
  valid_until: string | null; revision_reason: string | null; created_by_name: string | null; approved_by_name: string | null
  created_at: string; submitted_at: string | null; approved_at: string | null; sent_at: string | null; decided_at: string | null
  /** Müşterinin bu teklife son yanıtı (mail) ve varsa yapay zekânın okuduğu karar. */
  customer_reply?: { message_id: string; received_at: string | null; from_email: string | null; preview: string | null; read: boolean; reply: OfferReply | null; ack_sent_at: string | null } | null
}

export type Approval = {
  id: string; version: number; currency: Currency; total: number; has_at_cost: boolean; submitted_at: string | null; revision_reason: string | null
  created_by_name: string | null
  shipment: { id: string; reference: string; vessel_name: string | null; origin_country: string | null; dest_port: string | null; dest_airport: string | null
    deadline: string | null; vessel_eta: string | null; customer: string | null }
}

export type PartyActivity = {
  party_id: string
  last_shipment: { id: string; reference: string } | null
  last_quote: { kind: QuoteKind; amount: number; currency: Currency; received_at: string | null; transit_time: string | null; carrier: string | null
    notes: string | null; reference: string; shipment_id: string } | null
}

export type Booking = {
  mode: 'air' | 'courier'; forwarder_party_id: string | null; dest_agent_party_id: string | null
  forwarder: { id: string; name: string } | null; dest_agent: { id: string; name: string; consignee_block: string | null } | null
  mawb: string | null; hawb: string | null; carrier: string | null; flight_no: string | null; flight_date: string | null; routing: string | null
  warehouse: string | null; cutoff_at: string | null; tracking_no: string | null; delivery_place: string | null
  booked_pieces: number | null; booked_weight_kg: number | null; weighed_pieces: number | null; weighed_gross_kg: number | null; weighed_chargeable_kg: number | null
  notes: string | null
}

export type OpsData = {
  can_operate: boolean
  assignee_user_id: string | null
  booking: Booking | null
  milestones: Array<{ id: string; kind: MilestoneKind; occurred_at: string; note: string | null; created_by_name: string | null }>
  documents: Array<{ kind: DocKind; status: DocStatus; reference: string | null; note: string | null; updated_at: string | null }>
  pickups: Array<{ id: string; seq: number; company: string | null; address: string | null; city: string | null; country: string | null
    pickup_at: string | null; vehicle_plate: string | null; driver_name: string | null; driver_phone: string | null }>
  users: Array<{ id: string; full_name: string }>
  accepted_offer: { id: string; version: number; currency: Currency; total: number; has_at_cost: boolean } | null
  declared: { pieces: number; gross_kg: number; chargeable_kg: number }
}
