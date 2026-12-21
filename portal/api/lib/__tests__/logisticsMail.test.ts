import { describe, expect, it } from 'vitest'
import { open, seal, signState, verifyState } from '../secretBox'
import { buildAuthUrl, matchMessage, normalizeGraphMessage } from '../logistics/mailMatch'

const SECRET = 'x'.repeat(40)

describe('sır saklama', () => {
  it('şifrele → çöz; her şifreleme farklı; düz metin çıktıda görünmez', () => {
    const a = seal('çok-gizli~Anahtar_123', SECRET)
    const b = seal('çok-gizli~Anahtar_123', SECRET)
    expect(a).not.toBe(b)
    expect(a).not.toContain('gizli')
    expect(open(a, SECRET)).toBe('çok-gizli~Anahtar_123')
    expect(open(b, SECRET)).toBe('çok-gizli~Anahtar_123')
  })
  it('başka anahtar, değiştirilmiş veya bozuk değer null döner', () => {
    const a = seal('deger', SECRET)
    expect(open(a, 'y'.repeat(40))).toBeNull()
    const p = a.split('.')
    expect(open([p[0], p[1], p[2], p[3].slice(0, -2) + 'AA'].join('.'), SECRET)).toBeNull()
    expect(open('v1.a.b', SECRET)).toBeNull()
    expect(open('', SECRET)).toBeNull()
    expect(open(null, SECRET)).toBeNull()
    expect(open('v2.' + p.slice(1).join('.'), SECRET)).toBeNull()
  })
})

describe('OAuth state', () => {
  it('imzala → doğrula; süresi dolan, değiştirilen ve başka anahtarla imzalanan reddedilir', () => {
    const now = 1_800_000_000_000
    const s = signState({ org: 'o1', user: 'u1' }, SECRET, 600, now)
    expect(verifyState(s, SECRET, now + 1000)).toMatchObject({ org: 'o1', user: 'u1' })
    expect(verifyState(s, SECRET, now + 601_000)).toBeNull()
    expect(verifyState(s, 'y'.repeat(40), now)).toBeNull()
    const [body, sig] = s.split('.')
    const forged = Buffer.from(JSON.stringify({ org: 'o2', user: 'u1', exp: 9_999_999_999, nonce: 'x' })).toString('base64url')
    expect(verifyState(`${forged}.${sig}`, SECRET, now)).toBeNull()
    expect(verifyState(`${body}.${sig}.x`, SECRET, now)).toBeNull()
    expect(verifyState(undefined, SECRET, now)).toBeNull()
    expect(verifyState(['a'], SECRET, now)).toBeNull()
    expect(signState({ org: 'o1', user: 'u1' }, SECRET, 600, now)).not.toBe(s)
  })
  it('bağlantı adresi kişisel hesap uç noktasına gider ve gereken izinleri ister', () => {
    const u = new URL(buildAuthUrl('8af195c2-0000-4000-8000-000000000000', 'http://localhost:3001/api/mail/callback', 'STATE'))
    expect(u.origin + u.pathname).toBe('https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize')
    expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:3001/api/mail/callback')
    expect(u.searchParams.get('scope')).toBe('offline_access User.Read Mail.Read Mail.Send')
    expect(u.searchParams.get('state')).toBe('STATE')
    expect(u.searchParams.get('response_type')).toBe('code')
  })
})

describe('mail sadeleştirme', () => {
  it('Graph mesajından alanlar; eksik alan null, kimliksiz mesaj atılır', () => {
    const m = normalizeGraphMessage({
      id: 'AAA', internetMessageId: '<x@y>', conversationId: 'C1', subject: '  PML262331 // DENEME  ', receivedDateTime: '2026-12-20T20:00:00Z',
      from: { emailAddress: { name: 'Acenta', address: 'Ops@Agent.COM' } }, toRecipients: [{ emailAddress: { address: 'kadir@x.com' } }, { bozuk: 1 }],
      bodyPreview: 'özet', body: { contentType: 'text', content: 'Merhaba\r\n\r\n\r\n\r\nFiyat 700 USD\r\n' }, hasAttachments: true,
    })!
    expect(m).toMatchObject({ provider_message_id: 'AAA', subject: 'PML262331 // DENEME', from_email: 'ops@agent.com', to_emails: ['kadir@x.com'], has_attachments: true, received_at: '2026-12-20T20:00:00.000Z' })
    expect(m.body_text).toBe('Merhaba\n\nFiyat 700 USD')
    expect(normalizeGraphMessage({ subject: 'kimliksiz' })).toBeNull()
    expect(normalizeGraphMessage(null)).toBeNull()
    expect(normalizeGraphMessage({ id: 'B', receivedDateTime: 'dün', body: { content: 'x'.repeat(30_000) } })).toMatchObject({ received_at: null, subject: null, from_email: null })
    expect(normalizeGraphMessage({ id: 'B', body: { content: 'x'.repeat(30_000) } })!.body_text).toHaveLength(20_000)
  })
})

describe('maili işe eşleme', () => {
  const refs = new Map([['PML262331', 's1'], ['PML262104', 's2']])
  const convs = new Map([['C9', 's2']])
  const run = (m: { subject?: string | null; body_text?: string | null; conversation_id?: string | null }) =>
    matchMessage({ subject: m.subject ?? null, body_text: m.body_text ?? null, conversation_id: m.conversation_id ?? null }, (r) => refs.get(r), (c) => convs.get(c))
  it('konudaki PML en güçlü işarettir; küçük harf ve FW: öneki engel değil', () => {
    expect(run({ subject: 'FW: pml262331 // DENEME GEMİSİ // IST-DSS' })).toEqual({ shipment_id: 's1', reason: 'Konuda PML262331' })
    expect(run({ subject: 'RE: PML262331', conversation_id: 'C9' })?.shipment_id).toBe('s1')
  })
  it('PML yoksa yanıt zinciri; o da yoksa gövdedeki tek PML', () => {
    expect(run({ subject: 'RE: fiyat', conversation_id: 'C9' })).toEqual({ shipment_id: 's2', reason: 'Aynı yazışma zinciri' })
    expect(run({ subject: 'Merhaba', body_text: 'Ref: PML262104 için kargo hazır' })).toEqual({ shipment_id: 's2', reason: 'Gövdede PML262104' })
  })
  it('emin değilse bağlamaz: bilinmeyen PML, konuda iki PML, gövdede iki PML, hiç işaret yok', () => {
    expect(run({ subject: 'PML269999 // X' })).toBeNull()
    expect(run({ subject: 'PML262331 ve PML262104' })).toBeNull()
    expect(run({ subject: 'Merhaba', body_text: 'PML262331 ... önceki yazışma: PML262104' })).toBeNull()
    expect(run({ subject: 'Yeni talep: yedek parça', body_text: 'Dakar için fiyat rica ederiz' })).toBeNull()
    expect(run({ subject: 'PML269999', conversation_id: 'C9' })).toBeNull()
  })
})
