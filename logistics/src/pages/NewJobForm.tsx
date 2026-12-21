import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { AlertCircle, Check, Plus, Route as RouteIcon, Trash2 } from 'lucide-react'
import { assumedDimsFor, chargeableWeight } from '@shared/calc'
import { infoChecklist, parseShipmentPayload, type ShipmentPayload } from '@shared/shipment'
import type { JobDraft, LlmUsage } from '@shared/mailExtract'
import { ApiError, api, mailApi } from '@/lib/api'
import { useAsync } from '@/lib/useAsync'
import { fmtKg } from '@/lib/format'
import type { PortAirport, ShipmentDetail } from '@/lib/types'
import { Button, Card, ErrorState, PageHeader, SectionTitle, StatusPill } from '@/design/ui'

type PickupForm = { company: string; address: string; city: string; country: string; contact_name: string; contact_phone: string
  ready: 'now' | 'date' | ''; ready_date: string; city_limits_only: boolean }
type PackageForm = { quantity: string; length_cm: string; width_cm: string; height_cm: string; weight_kg: string; packaging: string; dims_assumed: boolean }

const emptyPickup = (): PickupForm => ({ company: '', address: '', city: '', country: '', contact_name: '', contact_phone: '', ready: '', ready_date: '', city_limits_only: false })
const emptyPackage = (): PackageForm => ({ quantity: '1', length_cm: '', width_cm: '', height_cm: '', weight_kg: '', packaging: '', dims_assumed: false })

function Section({ n, title, desc, children }: { n: number; title: string; desc: string; children: ReactNode }) {
  return (
    <Card>
      <section className="flex flex-col gap-4" aria-labelledby={`sec-${n}`}>
        <div className="flex items-start gap-3">
          <span aria-hidden className="flex h-[26px] w-[26px] flex-none items-center justify-center rounded-full bg-neutral-bg text-xs font-bold text-ink-2">{n}</span>
          <div className="flex flex-col gap-0.5">
            <h2 id={`sec-${n}`} className="m-0 text-base font-semibold">{title}</h2>
            <span className="text-[13px] text-ink-2">{desc}</span>
          </div>
        </div>
        {children}
      </section>
    </Card>
  )
}

function Field({ id, label, hint, children, className = '' }: { id: string; label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="label">{label}</label>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </div>
  )
}

function Choice({ name, value, current, onChange, title, desc }: { name: string; value: string; current: string; onChange: (v: string) => void; title: string; desc: string }) {
  const on = value === current
  return (
    <label className={`flex flex-[1_1_200px] cursor-pointer items-start gap-2.5 rounded-[10px] px-3.5 py-3 ${on ? 'border-2 border-brand bg-brand-50' : 'border border-line-strong bg-surface'}`}>
      <input type="radio" name={name} checked={on} onChange={() => onChange(value)} className="mt-[3px] accent-[#1F4FD8]" />
      <span className="flex flex-col gap-0.5"><span className="text-sm font-semibold">{title}</span><span className="text-xs text-ink-2">{desc}</span></span>
    </label>
  )
}

const numStr = (n: number | null) => (n == null ? '' : String(n))

export default function NewJobForm({ initial }: { initial?: ShipmentDetail }) {
  const nav = useNavigate()
  const s0 = initial?.shipment
  const editing = !!initial
  // E-posta sayfasından "Bu mailden iş oluştur" ile gelindiyse: LLM'in çıkardığı taslak. Yalnız formu doldurur; kullanıcı kontrol edip kaydeder.
  const fromMail = useLocation().state as { draft?: JobDraft; mailId?: string; mailSubject?: string | null; usage?: LlmUsage; model?: string; costUsd?: number | null } | null
  const draft = editing ? undefined : fromMail?.draft
  const n2 = (n: number | null) => (n == null ? '' : String(n))
  const customers = useAsync(() => api.parties('customer'), [])

  const [customerId, setCustomerId] = useState(s0?.customer?.id ?? '')
  const [newCustomer, setNewCustomer] = useState(draft?.customer_name ?? '')
  const [addingCustomer, setAddingCustomer] = useState(false)
  const [reference, setReference] = useState('')
  const [customerRef, setCustomerRef] = useState(s0?.customer_ref ?? draft?.customer_ref ?? '')
  const [originCountry, setOriginCountry] = useState(s0?.origin_country ?? draft?.origin_country ?? '')
  const [pickups, setPickups] = useState<PickupForm[]>(() => initial?.pickups.length
    ? initial.pickups.map((p) => ({ company: p.company ?? '', address: p.address ?? '', city: p.city ?? '', country: p.country ?? '',
        contact_name: p.contact_name ?? '', contact_phone: p.contact_phone ?? '', ready: p.ready_now ? 'now' : p.ready_date ? 'date' : '',
        ready_date: p.ready_date?.slice(0, 10) ?? '', city_limits_only: p.city_limits_only }))
    : draft?.pickups.length
      ? draft.pickups.map((p) => ({ company: p.company ?? '', address: p.address ?? '', city: p.city ?? '', country: p.country ?? '', contact_name: p.contact_name ?? '',
          contact_phone: p.contact_phone ?? '', ready: p.ready, ready_date: p.ready_date ?? '', city_limits_only: false }))
      : [emptyPickup()])
  const [packages, setPackages] = useState<PackageForm[]>(() => initial?.packages.length
    ? initial.packages.map((p) => ({ quantity: String(p.quantity), length_cm: numStr(p.length_cm), width_cm: numStr(p.width_cm), height_cm: numStr(p.height_cm),
        weight_kg: numStr(p.weight_kg), packaging: p.packaging ?? '', dims_assumed: p.dims_assumed }))
    : draft?.packages.length
      ? draft.packages.map((p) => ({ quantity: String(p.quantity), length_cm: n2(p.length_cm), width_cm: n2(p.width_cm), height_cm: n2(p.height_cm), weight_kg: n2(p.weight_kg), packaging: p.packaging ?? '', dims_assumed: false }))
      : [emptyPackage()])
  const [cargoType, setCargoType] = useState<string>(s0?.cargo_type ?? draft?.cargo_type ?? 'unknown')
  const [stackable, setStackable] = useState(s0?.stackable !== false)
  const [deliveryMode, setDeliveryMode] = useState<string>(s0?.delivery_mode ?? draft?.delivery_mode ?? 'airport')
  const [destAirport, setDestAirport] = useState(s0?.dest_airport ?? draft?.dest_airport ?? '')
  const [vesselName, setVesselName] = useState(s0?.vessel_name ?? draft?.vessel_name ?? '')
  const [destPort, setDestPort] = useState(s0?.dest_port ?? draft?.dest_port ?? '')
  const [vesselEta, setVesselEta] = useState(s0?.vessel_eta?.slice(0, 10) ?? draft?.vessel_eta ?? '')
  const [deadline, setDeadline] = useState(s0?.deadline?.slice(0, 10) ?? draft?.deadline ?? '')
  const [flightPref, setFlightPref] = useState(s0?.flight_preference ?? '')
  const [notes, setNotes] = useState(s0?.notes ?? draft?.notes ?? '')

  const [suggestion, setSuggestion] = useState<PortAirport | null>(null)
  const [saving, setSaving] = useState(false)
  const [submitError, setSubmitError] = useState<ApiError | null>(null)
  const [customerError, setCustomerError] = useState<string | null>(null)

  const setPickup = (i: number, patch: Partial<PickupForm>) => setPickups((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)))
  const setPackage = (i: number, patch: Partial<PackageForm>) => setPackages((xs) => xs.map((x, k) => (k === i ? { ...x, ...patch } : x)))

  // Liman → havalimanı önerisi (rehberden)
  useEffect(() => {
    if (deliveryMode !== 'vessel' || destPort.trim().length < 2) { setSuggestion(null); return }
    let alive = true
    const t = setTimeout(() => {
      api.suggestAirport(destPort).then((r) => { if (alive) setSuggestion(r.suggestion) }, () => { if (alive) setSuggestion(null) })
    }, 400)
    return () => { alive = false; clearTimeout(t) }
  }, [destPort, deliveryMode])

  const raw = useMemo(() => ({
    shipment: {
      ...(editing ? {} : { reference }), customer_party_id: customerId || null, customer_ref: customerRef, origin_country: originCountry,
      delivery_mode: deliveryMode, dest_airport: destAirport, vessel_name: deliveryMode === 'vessel' ? vesselName : '',
      dest_port: deliveryMode === 'vessel' ? destPort : '', vessel_eta: deliveryMode === 'vessel' ? vesselEta : '',
      deadline, cargo_type: cargoType, stackable, flight_preference: flightPref || null, notes, source: draft ? 'mail' : 'form',
    },
    pickups: pickups.map((p) => ({
      company: p.company, address: p.city_limits_only ? '' : p.address, city: p.city, country: p.country || originCountry,
      contact_name: p.contact_name, contact_phone: p.contact_phone,
      ready_now: p.ready === 'now', ready_date: p.ready === 'date' ? p.ready_date : '', city_limits_only: p.city_limits_only,
    })),
    packages: packages
      .filter((p) => p.weight_kg || p.length_cm || p.width_cm || p.height_cm)
      .map((p) => ({ ...p, quantity: p.quantity === '' ? 1 : Number(p.quantity), stackable, pickup_index: pickups.length === 1 ? 0 : null })),
    items: [],
  }), [editing, reference, customerId, customerRef, originCountry, deliveryMode, destAirport, vesselName, destPort, vesselEta, deadline, cargoType, stackable, flightPref, notes, pickups, packages])

  // Aynı doğrulama ve hesap kodu API'de de çalışır (@shared); burada yalnız anlık geri bildirim içindir.
  const parsed = useMemo(() => parseShipmentPayload(raw), [raw])
  const payload: ShipmentPayload | null = parsed.ok ? parsed.value : null
  const checklist = useMemo(() => (payload ? infoChecklist(payload) : []), [payload])
  const weight = useMemo(() => chargeableWeight(payload?.packages ?? []), [payload])
  const doneCount = checklist.filter((c) => c.ok).length

  async function addCustomer() {
    const name = newCustomer.trim()
    if (!name) return
    setAddingCustomer(true); setCustomerError(null)
    try {
      const { party } = await api.createParty({ name, roles: ['customer'], language: 'tr' })
      customers.reload()
      setCustomerId(party.id); setNewCustomer('')
    } catch (e) {
      setCustomerError(e instanceof ApiError ? [e.message, ...e.details].join(' · ') : 'Müşteri eklenemedi')
    } finally { setAddingCustomer(false) }
  }

  function applyAssumed(i: number) {
    const w = Number(packages[i].weight_kg.replace(',', '.'))
    const d = assumedDimsFor(w)
    if (d) setPackage(i, { length_cm: String(d.length_cm), width_cm: String(d.width_cm), height_cm: String(d.height_cm), dims_assumed: true })
  }

  async function submit() {
    if (!payload) return
    setSaving(true); setSubmitError(null)
    try {
      if (initial) {
        await api.updateShipment(initial.shipment.id, payload)
        nav(`/isler/${initial.shipment.id}`)
      } else {
        const r = await api.createShipment(payload)
        // Taslağın geldiği mail yeni işe bağlanır; bağlanamazsa iş yine oluşmuştur, mail E-posta sayfasından elle bağlanır.
        // Bağlama başarılıysa iş, gönderene yanıt taslağı açık olarak Yazışmalar sekmesinde açılır.
        const linked = fromMail?.mailId ? await mailApi.link(fromMail.mailId, r.shipment.id).then(() => true, () => false) : false
        nav(linked ? `/isler/${r.shipment.id}?sekme=yazismalar&yanit=${fromMail!.mailId}` : `/isler/${r.shipment.id}`)
      }
    } catch (e) {
      setSubmitError(e instanceof ApiError ? e : new ApiError(0, editing ? 'Değişiklikler kaydedilemedi' : 'İş oluşturulamadı'))
      setSaving(false)
    }
  }

  const customerList = customers.data?.parties ?? []
  // Maildeki müşteri adı kayıtlı bir müşteriyle aynıysa onu seç; değilse ad "yeni müşteri" kutusunda bekler.
  useEffect(() => {
    if (!draft?.customer_name || customerId) return
    const hit = customerList.find((c) => c.name.trim().toLocaleLowerCase('tr') === draft.customer_name!.trim().toLocaleLowerCase('tr'))
    if (hit) { setCustomerId(hit.id); setNewCustomer('') }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customers.data])

  return (
    <>
      <PageHeader eyebrow="Lojistik operasyon" title={editing ? `${s0!.reference} · Düzenle` : 'Yeni iş'}
        desc={editing ? 'Talep bilgilerini güncelleyin. Referans numarası değişmez.' : 'Talebi adım adım girin. Eksik bilgi olsa da başlatabilirsiniz; sistem neyin eksik olduğunu işaretler.'} />
      {draft && (
        <div role="status" className="flex flex-col gap-2 rounded-xl border border-warn-line bg-warn-bg p-4 text-sm">
          <span className="font-semibold">Bu form maildeki bilgilerle dolduruldu{fromMail?.mailSubject ? `: ${fromMail.mailSubject}` : ''}</span>
          <span className="text-ink-2">Bilgileri yapay zekâ çıkardı; yanlış veya eksik olabilir. Kaydetmeden önce her alanı maille karşılaştırın. Ağırlık hesabı ve eksik bilgi kontrolü her zamanki gibi sistem tarafından yapılır.</span>
          {!draft.is_request && <span className="font-medium text-warn">Model bu mailin bir fiyat ya da sevkiyat talebi olduğundan emin değil.</span>}
          {draft.uncertain.length > 0 && (
            <ul className="m-0 list-disc pl-5 text-ink-2">{draft.uncertain.map((u) => <li key={u}>{u}</li>)}</ul>
          )}
          {fromMail?.usage && <span className="text-[12.5px] text-ink-3">Bu okuma: {fromMail.usage.input} giriş + {fromMail.usage.output} çıkış token{fromMail.usage.reasoning ? ` (${fromMail.usage.reasoning} akıl yürütme)` : ''} · {fromMail.model}{fromMail.costUsd != null ? ` · yaklaşık ${fromMail.costUsd.toLocaleString('tr-TR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })} $` : ''}</span>}
          {draft.customer_name && !customerId && <span className="text-ink-2">Müşteri "{draft.customer_name}" kayıtlı değil; adı "yeni müşteri" kutusuna yazıldı, <strong>Ekle</strong>'ye basarak ekleyin.</span>}
        </div>
      )}

      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-4">

          <Section n={1} title="Müşteri" desc="Teklif kime gidecek?">
            <div className="grid gap-3.5 md:grid-cols-2">
              <Field id="cust" label="Müşteri" hint={customers.status === 'error' ? 'Müşteri listesi yüklenemedi.' : undefined}>
                <select id="cust" className="field" value={customerId} onChange={(e) => setCustomerId(e.target.value)} disabled={customers.status === 'loading' && !customers.data}>
                  <option value="">{customers.status === 'loading' && !customers.data ? 'Yükleniyor…' : 'Seçin'}</option>
                  {customerList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
              <Field id="cref" label="Müşteri referansı" hint="İsteğe bağlı">
                <input id="cref" className="field" value={customerRef} onChange={(e) => setCustomerRef(e.target.value)} />
              </Field>
            </div>
            <div className="flex flex-wrap items-end gap-2.5">
              <Field id="newc" label="Listede yoksa yeni müşteri" className="flex-1">
                <input id="newc" className="field" value={newCustomer} onChange={(e) => setNewCustomer(e.target.value)} placeholder="Firma adı" />
              </Field>
              <Button variant="secondary" onClick={addCustomer} disabled={addingCustomer || !newCustomer.trim()}><Plus size={16} aria-hidden /> Ekle</Button>
            </div>
            {customerError && <p role="alert" className="m-0 text-sm text-bad">{customerError}</p>}
            {!editing && (
              <Field id="pmlref" label="PML referansı" hint="Numarayı kendi sisteminizden aldıysanız yazın (örn. PML262345). Boş bırakırsanız sıradaki numara verilir." className="max-w-xs">
                <input id="pmlref" className="field uppercase" maxLength={32} value={reference} onChange={(e) => setReference(e.target.value.toUpperCase())} placeholder="Otomatik" />
              </Field>
            )}
          </Section>

          <Section n={2} title="Toplama" desc="Kargo nereden ve ne zaman alınacak?">
            <Field id="octry" label="Toplama ülkesi" className="max-w-xs">
              <input id="octry" className="field" value={originCountry} onChange={(e) => setOriginCountry(e.target.value)} placeholder="Örn. Türkiye" />
            </Field>
            {pickups.map((p, i) => (
              <fieldset key={i} className="m-0 flex flex-col gap-3 rounded-[10px] border border-line bg-subtle p-4">
                <legend className="px-1 text-[13px] font-semibold">Adres {i + 1}</legend>
                <div className="grid gap-3.5 md:grid-cols-2">
                  <Field id={`pc-${i}`} label="Firma"><input id={`pc-${i}`} className="field" value={p.company} onChange={(e) => setPickup(i, { company: e.target.value })} /></Field>
                  <Field id={`pci-${i}`} label="Şehir"><input id={`pci-${i}`} className="field" value={p.city} onChange={(e) => setPickup(i, { city: e.target.value })} /></Field>
                  <Field id={`pa-${i}`} label="Açık adres" className="md:col-span-2">
                    <textarea id={`pa-${i}`} rows={2} className="field py-2.5" disabled={p.city_limits_only} value={p.city_limits_only ? '' : p.address} onChange={(e) => setPickup(i, { address: e.target.value })} />
                  </Field>
                  <Field id={`pn-${i}`} label="Kontak kişi"><input id={`pn-${i}`} className="field" value={p.contact_name} onChange={(e) => setPickup(i, { contact_name: e.target.value })} /></Field>
                  <Field id={`pp-${i}`} label="Telefon"><input id={`pp-${i}`} className="field" inputMode="tel" value={p.contact_phone} onChange={(e) => setPickup(i, { contact_phone: e.target.value })} /></Field>
                  <Field id={`pr-${i}`} label="Hazır olma">
                    <select id={`pr-${i}`} className="field" value={p.ready} onChange={(e) => setPickup(i, { ready: e.target.value as PickupForm['ready'] })}>
                      <option value="">Bilinmiyor</option><option value="now">Hazır</option><option value="date">Belirli bir tarihte</option>
                    </select>
                  </Field>
                  {p.ready === 'date' && (
                    <Field id={`pd-${i}`} label="Hazır tarihi"><input id={`pd-${i}`} type="date" className="field" value={p.ready_date} onChange={(e) => setPickup(i, { ready_date: e.target.value })} /></Field>
                  )}
                </div>
                <label className="flex cursor-pointer items-start gap-2 text-[13px]">
                  <input type="checkbox" checked={p.city_limits_only} onChange={(e) => setPickup(i, { city_limits_only: e.target.checked })} className="mt-0.5 accent-[#1F4FD8]" />
                  Açık adres yok — acentadan şehir sınırları için fiyat iste
                </label>
                {pickups.length > 1 && (
                  <div><Button variant="ghost" onClick={() => setPickups((xs) => xs.filter((_, k) => k !== i))}><Trash2 size={15} aria-hidden /> Adresi kaldır</Button></div>
                )}
              </fieldset>
            ))}
            <div><Button variant="secondary" onClick={() => setPickups((xs) => [...xs, emptyPickup()])} disabled={pickups.length >= 10}><Plus size={16} aria-hidden /> Adres ekle</Button></div>
          </Section>

          <Section n={3} title="Paketler" desc="Ölçü ve ağırlık. Ücrete esas ağırlığı sistem hesaplar.">
            <div className="overflow-x-auto rounded-[10px] border border-line">
              <table className="w-full min-w-[640px] border-collapse">
                <thead className="bg-subtle">
                  <tr className="text-left text-xs font-semibold text-ink-3">
                    <th scope="col" className="px-2.5 py-2">Adet</th><th scope="col" className="px-2.5 py-2">Boy (cm)</th><th scope="col" className="px-2.5 py-2">En (cm)</th>
                    <th scope="col" className="px-2.5 py-2">Yükseklik (cm)</th><th scope="col" className="px-2.5 py-2">Ağırlık / adet (kg)</th><th scope="col" className="px-2.5 py-2">Ambalaj</th><th scope="col" className="px-2.5 py-2"><span className="sr-only">İşlem</span></th>
                  </tr>
                </thead>
                <tbody>
                  {packages.map((p, i) => {
                    const num = (key: 'quantity' | 'length_cm' | 'width_cm' | 'height_cm' | 'weight_kg', label: string, w: string) => (
                      <td className="px-2.5 py-1.5">
                        <input aria-label={`Paket ${i + 1} ${label}`} inputMode="decimal" className={`field text-right ${w}`} value={p[key]}
                          onChange={(e) => setPackage(i, { [key]: e.target.value, ...(key === 'quantity' || key === 'weight_kg' ? {} : { dims_assumed: false }) })} />
                      </td>
                    )
                    const w = Number(p.weight_kg.replace(',', '.'))
                    const noDims = !p.length_cm && !p.width_cm && !p.height_cm
                    const assumed = noDims && w > 0 ? assumedDimsFor(w) : null
                    return (
                      <tr key={i} className="border-t border-line align-top">
                        {num('quantity', 'adet', 'w-[64px]')}{num('length_cm', 'boy', 'w-[76px]')}{num('width_cm', 'en', 'w-[76px]')}{num('height_cm', 'yükseklik', 'w-[76px]')}{num('weight_kg', 'ağırlık', 'w-[96px]')}
                        <td className="px-2.5 py-1.5">
                          <input aria-label={`Paket ${i + 1} ambalaj`} className="field min-w-[120px]" value={p.packaging} onChange={(e) => setPackage(i, { packaging: e.target.value })} placeholder="Örn. ahşap sandık" />
                          {assumed && <button type="button" onClick={() => applyAssumed(i)} className="mt-1 text-left text-xs font-semibold text-brand underline">Ölçü yok: {assumed.label} uygula</button>}
                          {noDims && w > 0 && !assumed && <span className="mt-1 block text-xs text-ink-3">Bu ağırlık için SOP'de varsayılan ölçü yok; ölçü girin.</span>}
                          {p.dims_assumed && <span className="mt-1 block text-xs text-ink-3">Ölçü varsayımdır; teklifte belirtilir.</span>}
                        </td>
                        <td className="px-2.5 py-1.5">
                          <button type="button" aria-label={`Paket ${i + 1} satırını sil`} disabled={packages.length === 1}
                            onClick={() => setPackages((xs) => xs.filter((_, k) => k !== i))}
                            className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-3 hover:bg-neutral-bg disabled:opacity-40"><Trash2 size={16} aria-hidden /></button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div><Button variant="secondary" onClick={() => setPackages((xs) => [...xs, emptyPackage()])}><Plus size={16} aria-hidden /> Paket ekle</Button></div>
            <div className="grid gap-3 sm:grid-cols-3" aria-live="polite">
              {[['Toplam brüt', fmtKg(weight.gross_kg)], ['Hacimsel (÷6000)', fmtKg(weight.volumetric_kg)], ['Ücrete esas', fmtKg(weight.chargeable_kg)]].map(([a, b]) => (
                <div key={a} className="flex flex-col gap-0.5 rounded-lg bg-subtle px-3 py-2.5"><span className="text-xs text-ink-3">{a}</span><span className="text-base font-bold">{b}</span></div>
              ))}
            </div>
          </Section>

          <Section n={4} title="Kargo türü" desc="Tehlikeli madde varsa iş uzman onayına yönlendirilir.">
            <div role="radiogroup" aria-label="Kargo türü" className="flex flex-wrap gap-2.5">
              <Choice name="cargo" value="general" current={cargoType} onChange={setCargoType} title="Genel kargo" desc="Tehlikesiz" />
              <Choice name="cargo" value="dg" current={cargoType} onChange={setCargoType} title="Tehlikeli madde (DG)" desc="MSDS gerekir" />
              <Choice name="cargo" value="unknown" current={cargoType} onChange={setCargoType} title="Bilinmiyor" desc="Müşteriye sorulacak" />
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-[13px]">
              <input type="checkbox" checked={stackable} onChange={(e) => setStackable(e.target.checked)} className="accent-[#1F4FD8]" /> İstiflenebilir
            </label>
          </Section>

          <Section n={5} title="Teslim" desc="Havalimanında mı, gemide mi teslim edilecek?">
            <div role="radiogroup" aria-label="Teslim şekli" className="flex flex-wrap gap-2.5">
              <Choice name="dm" value="airport" current={deliveryMode} onChange={setDeliveryMode} title="Havalimanı teslim" desc="Sadece havayolu maliyeti" />
              <Choice name="dm" value="vessel" current={deliveryMode} onChange={setDeliveryMode} title="Gemiye teslim (DOB)" desc="Havayolu + DOB acentası maliyeti" />
            </div>
            {deliveryMode === 'vessel' && (
              <div className="flex flex-col gap-3.5 rounded-[10px] border border-line bg-subtle p-4">
                <div className="grid gap-3.5 md:grid-cols-3">
                  <Field id="vsl" label="Gemi adı"><input id="vsl" className="field" value={vesselName} onChange={(e) => setVesselName(e.target.value)} /></Field>
                  <Field id="port" label="Yanaşacağı liman"><input id="port" className="field" value={destPort} onChange={(e) => setDestPort(e.target.value)} /></Field>
                  <Field id="veta" label="Limana varış (ETA)"><input id="veta" type="date" className="field" value={vesselEta} onChange={(e) => setVesselEta(e.target.value)} /></Field>
                </div>
                {suggestion ? (
                  <div className="flex items-start gap-3 rounded-lg border border-line bg-surface p-3">
                    <RouteIcon size={20} aria-hidden className="flex-none text-brand" />
                    <div className="flex flex-1 flex-col gap-1.5">
                      <span className="text-sm font-semibold">Rehberdeki öneri: {suggestion.airports.join(' veya ')}</span>
                      {suggestion.reason && <span className="text-[13px] text-ink-2">{suggestion.reason}</span>}
                      <div className="flex flex-wrap gap-2">
                        {suggestion.airports.map((a) => <Button key={a} variant="secondary" onClick={() => setDestAirport(a)}>{a} kullan</Button>)}
                      </div>
                    </div>
                  </div>
                ) : destPort.trim().length >= 2 && (
                  <span className="hint">Bu liman rehberde yok. Havalimanını elle girin veya boş bırakın; DOB acentasına sorulur.</span>
                )}
              </div>
            )}
            <Field id="apt" label="Varış havalimanı" hint="3 harfli kod, örn. IST" className="max-w-xs">
              <input id="apt" className="field uppercase" maxLength={3} value={destAirport} onChange={(e) => setDestAirport(e.target.value.toUpperCase())} />
            </Field>
          </Section>

          <Section n={6} title="Süre" desc="Kargo en geç ne zaman teslim edilmeli?">
            <div className="grid gap-3.5 md:grid-cols-2">
              <Field id="dl" label="Deadline"><input id="dl" type="date" className="field" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></Field>
              <Field id="fp" label="Uçuş tercihi">
                <select id="fp" className="field" value={flightPref} onChange={(e) => setFlightPref(e.target.value)}>
                  <option value="">Belirtilmedi</option><option value="cheapest">En uygun fiyat</option><option value="fastest">En hızlı</option><option value="direct">Direkt uçuş</option>
                </select>
              </Field>
              <Field id="nt" label="Not" hint="İsteğe bağlı" className="md:col-span-2">
                <textarea id="nt" rows={2} className="field py-2.5" value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </div>
          </Section>
        </div>

        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-4 lg:sticky lg:top-4">
          <Card>
            <div className="flex flex-col gap-4">
              <SectionTitle right={payload && <StatusPill kind={doneCount === checklist.length ? 'done' : 'you'}>{doneCount} / {checklist.length} tamam</StatusPill>}>Talep özeti</SectionTitle>
              {!parsed.ok ? (
                <ErrorState message="Düzeltilmesi gerekenler" details={parsed.errors} />
              ) : (
                <ul className="m-0 list-none p-0">
                  {checklist.map((c) => (
                    <li key={c.key} className="flex items-start gap-2.5 border-t border-line py-2 text-sm first:border-t-0">
                      {c.ok ? <Check size={17} aria-hidden className="mt-0.5 flex-none text-ok" /> : <AlertCircle size={17} aria-hidden className="mt-0.5 flex-none text-warn" />}
                      <span>{c.label}{c.detail && <span className="block text-[13px] text-ink-2">{c.detail}</span>}</span>
                    </li>
                  ))}
                </ul>
              )}
              {submitError && <ErrorState message={submitError.message} details={submitError.details} />}
              <Button lg className="w-full" onClick={submit} disabled={!payload || saving}>{editing ? (saving ? 'Kaydediliyor…' : 'Değişiklikleri kaydet') : (saving ? 'Oluşturuluyor…' : 'İşi oluştur')}</Button>
              {editing
                ? <Button variant="secondary" className="w-full" onClick={() => nav(`/isler/${s0!.id}`)} disabled={saving}>Vazgeç</Button>
                : <span className="hint text-center">Eksik bilgiyle de oluşturabilirsiniz; iş "Talep" aşamasında bekler.</span>}
            </div>
          </Card>
        </div>
      </div>
    </>
  )
}
