/** Ülke ve liman adlarını karşılaştırmak için sadeleştirme (yan etkisiz). Serbest metin girildiği için yazım farkları eşlenir. */
const fold = (v: string | null | undefined): string =>
  (v ?? '').toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

const COUNTRY_GROUPS: string[][] = [
  ['kr', 'south korea', 'korea', 's korea', 'republic of korea', 'korea republic of', 'guney kore', 'kore', 'rok'],
  ['tr', 'turkey', 'turkiye'], ['cn', 'china', 'cin', 'prc', 'p r china'], ['jp', 'japan', 'japonya'], ['sg', 'singapore', 'singapur'],
  ['de', 'germany', 'almanya', 'deutschland'], ['nl', 'netherlands', 'the netherlands', 'holland', 'hollanda'], ['be', 'belgium', 'belcika'],
  ['gb', 'uk', 'united kingdom', 'england', 'great britain', 'ingiltere', 'birlesik krallik'], ['us', 'usa', 'united states', 'united states of america', 'abd', 'amerika'],
  ['ae', 'uae', 'united arab emirates', 'bae', 'birlesik arap emirlikleri'], ['gr', 'greece', 'yunanistan'], ['it', 'italy', 'italya'], ['es', 'spain', 'ispanya'],
  ['fr', 'france', 'fransa'], ['ma', 'morocco', 'fas'], ['eg', 'egypt', 'misir'], ['in', 'india', 'hindistan'], ['no', 'norway', 'norvec'], ['dk', 'denmark', 'danimarka'],
]
const COUNTRY = new Map(COUNTRY_GROUPS.flatMap((g) => g.map((n) => [n, g[0]] as const)))

/** Aynı ülkenin farklı yazımları aynı anahtarı verir ("Güney Kore", "South Korea", "S. KOREA" → "kr"). Bilinmeyen ad sadeleşmiş hâliyle döner. */
export function countryKey(v: string | null | undefined): string | null {
  const f = fold(v)
  return f ? (COUNTRY.get(f) ?? f) : null
}

const PORT_ALIASES: string[][] = [['casablanca', 'kazablanka'], ['istanbul', 'stanbul'], ['piraeus', 'pire'], ['singapore', 'singapur'], ['algeciras', 'algesiras']]
const PORT = new Map(PORT_ALIASES.flatMap((g) => g.map((n) => [n, g[0]] as const)))
/** Liman adı anahtarı: "Port of Casablanca", "KAZABLANKA" → "casablanca". */
export function portKey(v: string | null | undefined): string | null {
  const f = fold(v).replace(/\b(port of|port|limani|liman)\b/g, ' ').replace(/\s+/g, ' ').trim()
  return f ? (PORT.get(f) ?? f) : null
}

/** Rehberden havalimanı önerisi: liman adı eşleşen ilk kayıt. Mail havalimanını yazmadığında kullanılır; model tahmin etmez. */
export function airportForPort(port: string | null | undefined, guide: { port_name: string; airports: string[] }[]): { code: string; others: string[] } | null {
  const k = portKey(port)
  if (!k) return null
  const hit = guide.find((g) => portKey(g.port_name) === k && g.airports.length > 0)
  return hit ? { code: hit.airports[0], others: hit.airports.slice(1) } : null
}

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i
/** Taraf kaydındaki irtibatlardan geçerli, tekrarsız e-posta adresleri. */
export function contactEmails(contacts: unknown): string[] {
  const out: string[] = []
  for (const c of Array.isArray(contacts) ? contacts : []) {
    const e = typeof (c as { email?: unknown })?.email === 'string' ? (c as { email: string }).email.trim().toLowerCase() : ''
    if (e && e.length <= 254 && EMAIL_RE.test(e) && !out.includes(e)) out.push(e)
  }
  return out.slice(0, 10)
}

/** İrtibat kişileri: geçerli adresi olanlar, adlarıyla. Aynı adres bir kez. */
export function contactList(contacts: unknown): { name: string | null; email: string }[] {
  const out: { name: string | null; email: string }[] = []
  for (const c of Array.isArray(contacts) ? contacts : []) {
    const [email] = contactEmails([c])
    if (!email || out.some((x) => x.email === email)) continue
    const n = typeof (c as { name?: unknown })?.name === 'string' ? (c as { name: string }).name.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) : ''
    out.push({ name: n || null, email })
  }
  return out.slice(0, 10)
}

/** Sorgu metnindeki genel hitabı, tek ve adı bilinen irtibat kişisi varsa adıyla değiştirir; aksi halde metne dokunmaz. */
export function personalizeGreeting(body: string, contacts: { name: string | null }[]): string {
  const name = contacts.length === 1 ? contacts[0].name : null
  return name ? body.replace(/^Dear Sir\/Madam,/, `Dear ${name},`) : body
}
