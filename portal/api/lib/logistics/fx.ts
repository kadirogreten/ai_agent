// Kur çevirisi: kuruluşun elle girdiği kurlarla (1 USD = per_usd birim). Kur yoksa çeviri yapılmaz (null); tahmin edilmez.
export type FxRates = Record<string, number>

const perUsd = (cur: string, rates: FxRates): number | null => (cur === 'USD' ? 1 : rates[cur] > 0 ? rates[cur] : null)

/** amount (from) → to. Aynı para birimiyse olduğu gibi döner; kurlardan biri eksikse null. Sonuç 2 haneye yuvarlanır. */
export function convert(amount: number, from: string, to: string, rates: FxRates): number | null {
  if (!Number.isFinite(amount)) return null
  if (from === to) return amount
  const a = perUsd(from, rates), b = perUsd(to, rates)
  if (a == null || b == null) return null
  return Math.round(((amount / a) * b + Number.EPSILON) * 100) / 100
}

export function parseRate(body: unknown): { ok: true; currency: string; per_usd: number | null } | { ok: false; errors: string[] } {
  const o = (body ?? {}) as Record<string, unknown>
  const cur = typeof o.currency === 'string' ? o.currency.trim().toUpperCase() : ''
  if (!/^[A-Z]{3}$/.test(cur) || cur === 'USD') return { ok: false, errors: ['Para birimi 3 harfli olmalı ve USD olmamalı'] }
  if (o.per_usd === null || o.per_usd === '') return { ok: true, currency: cur, per_usd: null }
  const n = typeof o.per_usd === 'number' ? o.per_usd : Number(String(o.per_usd ?? '').replace(',', '.'))
  if (!Number.isFinite(n) || n <= 0 || n > 10_000_000) return { ok: false, errors: ['Kur sıfırdan büyük bir sayı olmalı'] }
  return { ok: true, currency: cur, per_usd: Math.round(n * 1e6) / 1e6 }
}
