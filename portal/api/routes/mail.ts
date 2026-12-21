/**
 * /api/mail — e-posta kutusu bağlantısı (Microsoft Graph) ve okunan mailler.
 *
 * - Bağlantı ayarını ve bağlamayı yalnız yönetici yapar. İstemci anahtarı ve yenileme belirteci şifreli saklanır,
 *   hiçbir yanıtta dönmez.
 * - Yalnız ayarlanan klasör okunur. Mail içeriği güvenilmeyen dış veridir: saklanır ve gösterilir, komut olarak yorumlanmaz.
 * - Bu dosyada mail GÖNDEREN bir uç yoktur; gönderme onay akışıyla ayrı eklenecek.
 * - LLM: yalnız kullanıcının seçtiği tek mail, yalnız o istekte dış servise gider; yanıt formu doldurur, kendiliğinden kayıt açmaz.
 */
import { Router, type Request, type Response } from 'express'
import { jwtSecret } from '../lib/auth.js'
import { query, queryOne } from '../lib/db.js'
import { HttpError, requireUser, type AuthedUser } from '../lib/requireUser.js'
import { open, seal, signState, verifyState } from '../lib/secretBox.js'
import { DEFAULT_LLM_MODEL, buildExtractRequest, draftFromExtraction, DEFAULT_MONTHLY_BUDGET_USD, KNOWN_PRICES, budgetAllows, costUsd, worstCaseCostUsd, looksLikeOpenAIKey, parsePrice, usageFrom, validModelName, type LlmPrices } from '../lib/logistics/mailExtract.js'
import { buildReply, guessLang, textToHtml, validateReply, type ReplyLang } from '../lib/logistics/mailReply.js'
import { loadShipment } from './logistics.js'
import { afterQuoteChange, contextOf, shipmentOf } from './logisticsCommercial.js'
import { renderCostRequest } from '../lib/logistics/offer.js'
import { airportForPort, contactEmails, countryKey } from '../lib/logistics/geo.js'
import { buildCostRequest, costFromExtraction, matchQuoteSender, type CostSuggestion } from '../lib/logistics/costExtract.js'
import { bookingPdf, bookingPdfName, type BookingPdfInput } from '../lib/bookingPdf.js'
import { GUID_RE, MAIL_SCOPES, MS_AUTHORITY, buildAuthUrl, matchMessage, normalizeGraphMessage, type MailRow } from '../lib/logistics/mailMatch.js'

const router = Router()
type Row = Record<string, unknown>
const GRAPH = 'https://graph.microsoft.com/v1.0'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[89ab0-9a-f]{12}$/i

const apiBase = () => (process.env.API_PUBLIC_URL ?? `http://localhost:${process.env.PORT ?? 3001}`).replace(/\/$/, '')
const appBase = () => (process.env.LOGISTICS_APP_URL ?? 'http://localhost:5180').replace(/\/$/, '')
const redirectUri = () => `${apiBase()}/api/mail/callback`

type Handler = (ctx: { user: AuthedUser; req: Request; res: Response }) => Promise<unknown>
function handle(fn: Handler, opts: { admin?: boolean } = {}) {
  return async (req: Request, res: Response) => {
    try {
      const user = await requireUser(req)
      if (user.mustChangePassword) throw new HttpError(403, 'Önce şifrenizi değiştirin')
      if (opts.admin && user.role !== 'admin') throw new HttpError(403, 'Bu işlem için yönetici yetkisi gerekir')
      const out = await fn({ user, req, res })
      if (!res.headersSent) res.json(out ?? { ok: true })
    } catch (e) {
      if (e instanceof HttpError) { res.status(e.status).json({ error: e.message, details: e.details }); return }
      console.error('[mail]', req.method, req.path, e instanceof Error ? e.message : e)
      res.status(500).json({ error: 'Beklenmeyen bir hata oluştu' })
    }
  }
}

type Account = { id: string; org_id: string; client_id: string; client_secret_enc: string; folder_name: string; folder_id: string | null
  email: string | null; refresh_token_enc: string | null; connected_at: Date | null; last_sync_at: Date | null; last_error: string | null; sync_interval_minutes: number; removed_retention_days: number | null }
const accountOf = (orgId: string) => queryOne<Account>('SELECT * FROM lg_mail_accounts WHERE org_id = $1', [orgId])

/** İstemciye giden görünüm: sırlar yok, yalnız var/yok bilgisi. */
function publicView(a: Account | null) {
  return {
    configured: !!a, client_id: a?.client_id ?? null, has_secret: !!a?.client_secret_enc, folder_name: a?.folder_name ?? null,
    connected: !!a?.refresh_token_enc, email: a?.email ?? null, folder_found: !!a?.folder_id,
    connected_at: a?.connected_at ?? null, last_sync_at: a?.last_sync_at ?? null, last_error: a?.last_error ?? null, redirect_uri: redirectUri(), auto_sync_minutes: a?.sync_interval_minutes ?? 5, removed_retention_days: a ? a.removed_retention_days : 30,
  }
}

router.get('/settings', handle(async ({ user }) => ({ ...publicView(await accountOf(user.orgId)), can_manage: user.role === 'admin' })))

router.put('/settings', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const cur = await accountOf(user.orgId)
  const client_id = typeof b.client_id === 'string' ? b.client_id.trim() : ''
  const secret = typeof b.client_secret === 'string' ? b.client_secret.trim() : ''
  const folder_name = typeof b.folder_name === 'string' ? b.folder_name.trim().slice(0, 120) : ''
  const errors: string[] = []
  if (!GUID_RE.test(client_id)) errors.push('Uygulama (client) ID biçimi geçersiz; Azure\'daki Overview sayfasından kopyalayın')
  if (!folder_name) errors.push('Klasör adı zorunlu')
  if (!secret && !cur) errors.push('Gizli anahtar (client secret Value) zorunlu')
  if (secret && (secret.length < 16 || secret.length > 512 || /\s/.test(secret))) errors.push('Gizli anahtar geçersiz görünüyor; "Value" sütunundaki değeri kopyalayın')
  if (secret && GUID_RE.test(secret)) errors.push('Bu değer "Secret ID" gibi görünüyor; "Value" sütunundaki değer gerekli')
  if (errors.length) throw new HttpError(400, 'Girdi geçersiz', errors)
  const enc = secret ? seal(secret, jwtSecret()) : cur!.client_secret_enc
  // Uygulama kimliği veya anahtarı değişirse eski bağlantı geçersizdir: yeniden bağlanmak gerekir.
  const credsChanged = !!cur && (cur.client_id !== client_id || !!secret)
  const folderChanged = !!cur && cur.folder_name !== folder_name
  await query(
    `INSERT INTO lg_mail_accounts (org_id, client_id, client_secret_enc, folder_name) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id) DO UPDATE SET client_id = EXCLUDED.client_id, client_secret_enc = EXCLUDED.client_secret_enc, folder_name = EXCLUDED.folder_name,
       folder_id = CASE WHEN $5 OR $6 THEN NULL ELSE lg_mail_accounts.folder_id END,
       refresh_token_enc = CASE WHEN $5 THEN NULL ELSE lg_mail_accounts.refresh_token_enc END,
       email = CASE WHEN $5 THEN NULL ELSE lg_mail_accounts.email END,
       connected_at = CASE WHEN $5 THEN NULL ELSE lg_mail_accounts.connected_at END, last_error = NULL`,
    [user.orgId, client_id, enc, folder_name, credsChanged, folderChanged])
  console.log('[mail] ayar kaydedildi; yapan', user.userId)
  return publicView(await accountOf(user.orgId))
}, { admin: true }))

/** Microsoft'un onay ekranının adresi. Tarayıcı bu adrese gider; dönüş /callback'e gelir. */
router.get('/connect', handle(async ({ user }) => {
  const a = await accountOf(user.orgId)
  if (!a) throw new HttpError(409, 'Önce uygulama kimliğini ve gizli anahtarı kaydedin')
  return { url: buildAuthUrl(a.client_id, redirectUri(), signState({ org: user.orgId, user: user.userId }, jwtSecret())) }
}, { admin: true }))

async function tokenRequest(a: Account, params: Record<string, string>): Promise<{ access_token: string; refresh_token?: string }> {
  const secret = open(a.client_secret_enc, jwtSecret())
  if (!secret) throw new HttpError(409, 'Kayıtlı gizli anahtar okunamadı; ayarlardan yeniden girin')
  const res = await fetch(`${MS_AUTHORITY}/token`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: a.client_id, client_secret: secret, scope: MAIL_SCOPES, redirect_uri: redirectUri(), ...params }).toString(),
  })
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string }
  if (!res.ok || !j.access_token) {
    // Microsoft'un hata metni kullanıcıya yardımcı olur; içinde sır bulunmaz.
    throw new HttpError(502, 'Microsoft bağlantıyı reddetti', [String(j.error ?? res.status), String(j.error_description ?? '').split('\r\n')[0].slice(0, 300)].filter(Boolean))
  }
  return { access_token: j.access_token, refresh_token: j.refresh_token }
}

async function graph<T>(token: string, path: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path.startsWith('http') ? path : `${GRAPH}${path}`, { headers: { Authorization: `Bearer ${token}`, ...headers } })
  const j = (await res.json().catch(() => ({}))) as T & { error?: { code?: string; message?: string } }
  if (!res.ok) throw new HttpError(502, 'Microsoft Graph isteği başarısız', [String(j.error?.code ?? res.status), String(j.error?.message ?? '').slice(0, 300)].filter(Boolean))
  return j
}

/** Klasörü adından bulur: önce en üst düzey, sonra Gelen Kutusu'nun alt klasörleri. Ad tek tırnak içerirse kaçışlanır. */
async function findFolder(token: string, name: string): Promise<string | null> {
  const f = encodeURIComponent(`displayName eq '${name.replace(/'/g, "''")}'`)
  for (const base of ['/me/mailFolders', '/me/mailFolders/inbox/childFolders']) {
    const r = await graph<{ value?: { id?: string }[] }>(token, `${base}?$filter=${f}&$select=id,displayName&$top=5`)
    const id = r.value?.[0]?.id
    if (id) return id
  }
  return null
}

/**
 * Microsoft'tan dönüş. Bu istekte oturum başlığı olmaz (tarayıcı yönlendirmesi); kimliği imzalı "state" taşır.
 * Sonuç her durumda uygulamadaki E-posta sayfasına yönlendirilir; hata ayrıntısı adres çubuğuna yazılmaz.
 */
router.get('/callback', async (req: Request, res: Response) => {
  const back = (status: string) => res.redirect(`${appBase()}/eposta?baglanti=${status}`)
  try {
    const st = verifyState(req.query.state, jwtSecret())
    if (!st) { back('gecersiz'); return }
    if (typeof req.query.error === 'string') { back(req.query.error === 'access_denied' ? 'reddedildi' : 'hata'); return }
    const code = typeof req.query.code === 'string' ? req.query.code : ''
    if (!code || code.length > 4096) { back('hata'); return }
    // Bağlantıyı başlatan kişi hâlâ etkin bir yönetici olmalı.
    if (!(await queryOne(`SELECT 1 AS x FROM users WHERE id = $1 AND org_id = $2 AND is_active AND role = 'admin'`, [st.user, st.org]))) { back('gecersiz'); return }
    const a = await accountOf(st.org)
    if (!a) { back('hata'); return }
    const t = await tokenRequest(a, { grant_type: 'authorization_code', code })
    if (!t.refresh_token) { back('hata'); return }
    const me = await graph<{ mail?: string; userPrincipalName?: string }>(t.access_token, '/me?$select=mail,userPrincipalName')
    const folderId = await findFolder(t.access_token, a.folder_name)
    await query(
      `UPDATE lg_mail_accounts SET refresh_token_enc = $2, email = $3, folder_id = $4, connected_at = now(), connected_by = $5, last_error = $6 WHERE id = $1`,
      [a.id, seal(t.refresh_token, jwtSecret()), (me.mail ?? me.userPrincipalName ?? null)?.toLowerCase() ?? null, folderId, st.user,
        folderId ? null : `"${a.folder_name}" klasörü bulunamadı`])
    console.log('[mail] kutu bağlandı; yapan', st.user)
    back(folderId ? 'tamam' : 'klasor-yok')
  } catch (e) {
    console.error('[mail] callback', e instanceof HttpError ? [e.message, ...(e.details ?? [])].join(' | ') : e instanceof Error ? e.message : e)
    back('hata')
  }
})

router.delete('/connection', handle(async ({ user }) => {
  await query('UPDATE lg_mail_accounts SET refresh_token_enc = NULL, email = NULL, folder_id = NULL, connected_at = NULL, last_error = NULL WHERE org_id = $1', [user.orgId])
  console.log('[mail] bağlantı kesildi; yapan', user.userId)
  return publicView(await accountOf(user.orgId))
}, { admin: true }))

const SELECT = 'id,internetMessageId,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,body,hasAttachments'

const syncing = new Set<string>()
const MAX_ID_PAGES = 25

/** Klasördeki tüm mail kimlikleri. Liste eksiksiz alınamazsa null döner; o durumda silinme tespiti yapılmaz. */
async function folderMessageIds(token: string, folderId: string): Promise<string[] | null> {
  const ids: string[] = []
  let url: string | undefined = `/me/mailFolders/${encodeURIComponent(folderId)}/messages?$select=id&$top=200`
  for (let page = 0; url; page += 1) {
    if (page >= MAX_ID_PAGES) return null
    const r: { value?: { id?: string }[]; '@odata.nextLink'?: string } = await graph(token, url)
    for (const v of r.value ?? []) if (typeof v.id === 'string') ids.push(v.id)
    // Sonraki sayfa adresi yalnız Graph'a aitse izlenir.
    const next = r['@odata.nextLink']
    url = typeof next === 'string' && next.startsWith(`${GRAPH}/`) ? next : undefined
  }
  return ids
}

/**
 * Klasördeki son mailleri okur, kaydeder ve işlere eşler; klasörde artık bulunmayanları "silindi" diye işaretler.
 * Daha önce okunmuş mailin eşleşmesine dokunmaz. Aynı kuruluş için aynı anda tek eşitleme çalışır.
 */
export async function syncOrg(orgId: string): Promise<{ read: number; added: number; matched: number; unmatched: number; removed: number; restored: number }> {
  if (syncing.has(orgId)) throw new HttpError(409, 'Eşitleme zaten sürüyor; birkaç saniye sonra yeniden deneyin')
  syncing.add(orgId)
  try { return await syncOrgInner(orgId) } finally { syncing.delete(orgId) }
}

async function syncOrgInner(orgId: string) {
  const a = await accountOf(orgId)
  const refresh = a ? open(a.refresh_token_enc, jwtSecret()) : null
  if (!a || !refresh) throw new HttpError(409, 'Posta kutusu bağlı değil')
  try {
    const t = await tokenRequest(a, { grant_type: 'refresh_token', refresh_token: refresh })
    // Microsoft yenileme belirtecini değiştirebilir; yenisi saklanır.
    if (t.refresh_token && t.refresh_token !== refresh) await query('UPDATE lg_mail_accounts SET refresh_token_enc = $2 WHERE id = $1', [a.id, seal(t.refresh_token, jwtSecret())])
    const folderId = a.folder_id ?? await findFolder(t.access_token, a.folder_name)
    if (!folderId) throw new HttpError(409, `"${a.folder_name}" klasörü posta kutusunda bulunamadı`)
    const r = await graph<{ value?: unknown[] }>(t.access_token,
      `/me/mailFolders/${encodeURIComponent(folderId)}/messages?$top=50&$orderby=receivedDateTime desc&$select=${SELECT}`,
      { Prefer: 'outlook.body-content-type="text"' })
    const rows = (r.value ?? []).map(normalizeGraphMessage).filter((m): m is MailRow => m !== null)

    const refs = new Map((await query<{ id: string; reference: string }>('SELECT id, reference FROM lg_shipments WHERE org_id = $1', [orgId])).map((s) => [s.reference.toUpperCase(), s.id]))
    const convs = new Map((await query<{ conversation_id: string; shipment_id: string }>(
      `SELECT DISTINCT ON (conversation_id) conversation_id, shipment_id FROM lg_mail_messages
        WHERE account_id = $1 AND shipment_id IS NOT NULL AND conversation_id IS NOT NULL ORDER BY conversation_id, received_at`, [a.id])).map((c) => [c.conversation_id, c.shipment_id]))
    let added = 0, matched = 0, restored = 0
    // Eskiden yeniye: zincirin ilk maili bağlanınca sonrakiler aynı turda zincirden eşleşir.
    for (const m of rows.reverse()) {
      // Klasörden çıkarılıp geri konan mail Microsoft'ta yeni kimlik alır; eski kayıt (eşleşmesiyle birlikte) geri getirilir.
      if (m.internet_message_id) {
        const back = await queryOne<{ id: string }>(
          `UPDATE lg_mail_messages SET provider_message_id = $3, removed_at = NULL, purged_at = NULL
            WHERE id = (SELECT id FROM lg_mail_messages x WHERE x.account_id = $1 AND x.internet_message_id = $2 AND x.removed_at IS NOT NULL
                          AND NOT EXISTS (SELECT 1 FROM lg_mail_messages y WHERE y.account_id = $1 AND y.provider_message_id = $3) LIMIT 1)
            RETURNING id`, [a.id, m.internet_message_id, m.provider_message_id])
        if (back) { restored += 1; continue }
      }
      const hit = matchMessage(m, (ref) => refs.get(ref), (c) => convs.get(c))
      const ins = await queryOne<{ id: string }>(
        `INSERT INTO lg_mail_messages (org_id, account_id, provider_message_id, internet_message_id, conversation_id, subject, from_name, from_email, to_emails, cc_emails,
                                       received_at, body_preview, body_text, has_attachments, shipment_id, match_kind, match_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $17, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (account_id, provider_message_id) DO NOTHING RETURNING id`,
        [orgId, a.id, m.provider_message_id, m.internet_message_id, m.conversation_id, m.subject, m.from_name, m.from_email, m.to_emails,
          m.received_at, m.body_preview, m.body_text, m.has_attachments, hit?.shipment_id ?? null, hit ? 'auto' : 'none', hit?.reason ?? null, m.cc_emails])
      // Daha önce okunmuş mailin bilgi (CC) alıcıları eksikse tamamlanır; eşleşmesine dokunulmaz.
      if (!ins && m.cc_emails.length) await query(`UPDATE lg_mail_messages SET cc_emails = $3 WHERE account_id = $1 AND provider_message_id = $2 AND cc_emails = '{}'`, [a.id, m.provider_message_id, m.cc_emails])
      if (ins) { added += 1; if (hit) { matched += 1; if (m.conversation_id) convs.set(m.conversation_id, hit.shipment_id) } }
    }
    // Silinme tespiti: yalnız klasörün tam listesi alınabildiyse yapılır; yarım listeyle hiçbir mail silinmiş sayılmaz.
    let removed = 0
    const ids = await folderMessageIds(t.access_token, folderId).catch(() => null)
    if (ids) {
      removed = (await query<{ id: string }>(
        `UPDATE lg_mail_messages SET removed_at = now() WHERE account_id = $1 AND removed_at IS NULL AND NOT (provider_message_id = ANY($2::text[])) RETURNING id`, [a.id, ids])).length
      restored += (await query<{ id: string }>(
        `UPDATE lg_mail_messages SET removed_at = NULL, purged_at = NULL WHERE account_id = $1 AND removed_at IS NOT NULL AND provider_message_id = ANY($2::text[]) RETURNING id`, [a.id, ids])).length
    }
    // Saklama süresi dolan silinmiş mailler listelerden kalkar (kayıt durur). İşe bağlı mail işin geçmişidir; dokunulmaz.
    if (a.removed_retention_days != null) {
      await query(
        `UPDATE lg_mail_messages SET purged_at = now() WHERE account_id = $1 AND purged_at IS NULL AND removed_at IS NOT NULL AND shipment_id IS NULL
            AND removed_at <= now() - make_interval(days => $2)`, [a.id, a.removed_retention_days])
    }
    await query('UPDATE lg_mail_accounts SET last_sync_at = now(), last_error = NULL, folder_id = $2 WHERE id = $1', [a.id, folderId])
    // Forwarder yanıtlarını eşle (ve ayar açıksa oku). Buradaki hata eşitlemeyi başarısız saymaz.
    await afterSyncCosts(orgId).catch((e) => console.warn('[mail] maliyet yanıtı adımı atlandı:', e instanceof Error ? e.message : e))
    return { read: rows.length, added, matched, unmatched: added - matched, removed, restored }
  } catch (e) {
    const msg = e instanceof HttpError ? [e.message, ...(e.details ?? [])].join(' · ').slice(0, 500) : 'Eşitleme başarısız'
    await query('UPDATE lg_mail_accounts SET last_error = $2 WHERE id = $1', [a.id, msg]).catch(() => undefined)
    throw e
  }
}

router.post('/sync', handle(async ({ user }) => syncOrg(user.orgId)))

const TICK_MS = 30_000
const lastAttempt = new Map<string, number>()
/**
 * Bağlı kutuları her kutunun kendi aralığıyla (panelden ayarlanır) eşitler. Hata olursa kutunun "son hata" alanına yazılır;
 * hatalı kutu da aralığını bekler, art arda denenmez.
 */
export function startMailAutoSync(): void {
  const tick = async () => {
    try {
      const due = await query<{ org_id: string; sync_interval_minutes: number }>(
        `SELECT org_id, sync_interval_minutes FROM lg_mail_accounts
          WHERE refresh_token_enc IS NOT NULL AND (last_sync_at IS NULL OR last_sync_at <= now() - make_interval(mins => sync_interval_minutes) + interval '5 seconds')`)
      for (const o of due) {
        if (Date.now() - (lastAttempt.get(o.org_id) ?? 0) < o.sync_interval_minutes * 60_000 - 5_000) continue
        lastAttempt.set(o.org_id, Date.now())
        try { const r = await syncOrg(o.org_id); if (r.added || r.removed || r.restored) console.log('[mail] otomatik eşitleme', o.org_id, JSON.stringify(r)) }
        catch (e) { console.warn('[mail] otomatik eşitleme başarısız', o.org_id, e instanceof Error ? e.message : e) }
      }
    } catch (e) { console.warn('[mail] otomatik eşitleme atlandı:', e instanceof Error ? e.message : e) }
  }
  setInterval(tick, TICK_MS).unref()
  console.log('[mail] otomatik eşitleme açık (aralık kutu ayarından)')
}

/** Eşitleme aralığı ve silinenlerin saklama süresi. Sır içermez; bağlantıyı etkilemez. */
router.put('/preferences', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const cur = await accountOf(user.orgId)
  if (!cur) throw new HttpError(409, 'Önce posta kutusu ayarlarını kaydedin')
  const errors: string[] = []
  const mins = Number(b.sync_interval_minutes)
  if (!Number.isInteger(mins) || mins < 1 || mins > 120) errors.push('Eşitleme aralığı 1–120 dakika arasında tam sayı olmalı')
  const rawDays = b.removed_retention_days
  const days = rawDays == null || rawDays === '' ? null : Number(rawDays)
  if (days != null && (!Number.isInteger(days) || days < 0 || days > 3650)) errors.push('Saklama süresi 0–3650 gün arasında tam sayı olmalı (boş = süresiz)')
  if (errors.length) throw new HttpError(400, 'Girdi geçersiz', errors)
  await query('UPDATE lg_mail_accounts SET sync_interval_minutes = $2, removed_retention_days = $3 WHERE id = $1', [cur.id, mins, days])
  lastAttempt.delete(user.orgId)
  return { ...publicView(await accountOf(user.orgId)), can_manage: true }
}, { admin: true }))

const MSG_SQL = `
  SELECT m.id, m.subject, m.from_name, m.from_email, m.to_emails, m.cc_emails, m.received_at, m.body_preview, m.has_attachments, m.shipment_id, m.match_kind, m.match_reason, m.removed_at, m.replied_at, m.quote_id,
         CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object('id', s.id, 'reference', s.reference, 'vessel_name', s.vessel_name) END AS shipment
    FROM lg_mail_messages m LEFT JOIN lg_shipments s ON s.id = m.shipment_id`

router.get('/messages', handle(async ({ user, req }) => {
  const scope = typeof req.query.scope === 'string' ? req.query.scope : 'all'
  const where = ['m.org_id = $1']
  const params: unknown[] = [user.orgId]
  if (scope === 'unmatched') where.push('m.shipment_id IS NULL AND m.removed_at IS NULL AND m.purged_at IS NULL')
  else if (scope === 'all') where.push('m.removed_at IS NULL AND m.purged_at IS NULL')
  else if (scope === 'removed') where.push('m.removed_at IS NOT NULL AND m.purged_at IS NULL')
  else if (scope === 'shipment') {
    const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
    if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
    params.push(sid); where.push(`m.shipment_id = $${params.length}`)
  } else throw new HttpError(400, 'Geçersiz filtre')
  return { messages: await query<Row>(`${MSG_SQL} WHERE ${where.join(' AND ')} ORDER BY m.received_at DESC NULLS LAST LIMIT 200`, params) }
}))

router.get('/messages/:id', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  const m = await queryOne<Row>(`${MSG_SQL.replace('m.body_preview,', 'm.body_preview, m.body_text,')} WHERE m.id = $1 AND m.org_id = $2`, [req.params.id, user.orgId])
  if (!m) throw new HttpError(404, 'Mail bulunamadı')
  return { message: m }
}))

/** Maili elle bir işe bağlar veya bağını kaldırır. İş aynı organizasyonda olmalı. */
router.put('/messages/:id/link', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  const sid = (req.body as Row | null)?.shipment_id
  if (sid != null && (typeof sid !== 'string' || !UUID_RE.test(sid))) throw new HttpError(400, 'İş geçersiz')
  if (sid != null && !(await queryOne('SELECT 1 AS x FROM lg_shipments WHERE id = $1 AND org_id = $2', [sid, user.orgId]))) throw new HttpError(400, 'İş bulunamadı')
  const row = await queryOne<{ id: string }>(
    `UPDATE lg_mail_messages SET shipment_id = $3, match_kind = CASE WHEN $3::uuid IS NULL THEN 'none' ELSE 'manual' END,
            match_reason = CASE WHEN $3::uuid IS NULL THEN NULL ELSE 'Elle bağlandı' END
      WHERE id = $1 AND org_id = $2 RETURNING id`, [req.params.id, user.orgId, sid ?? null])
  if (!row) throw new HttpError(404, 'Mail bulunamadı')
  // Elle bağlanan mail bir forwarder yanıtıysa hemen maliyet kaydına eşlenir; bağ kaldırıldıysa eşleşme de kalkar.
  if (sid == null) await query('UPDATE lg_mail_messages SET quote_id = NULL WHERE id = $1', [row.id])
  else await detectCostReplies(user.orgId).catch(() => undefined)
  return { ok: true }
}))

// ── Yanıt gönderme ──────────────────────────────────────────────────────────
// Sistem yalnız bir kullanıcı "Gönder"e bastığında ve yalnız o kullanıcının gördüğü metni gönderir. Kendiliğinden mail atmaz.

/** Bağlı kutu için erişim belirteci; Microsoft yenileme belirtecini değiştirirse yenisi saklanır. */
async function accessTokenFor(orgId: string): Promise<{ token: string; account: Account }> {
  const a = await accountOf(orgId)
  const refresh = a ? open(a.refresh_token_enc, jwtSecret()) : null
  if (!a || !refresh) throw new HttpError(409, 'Posta kutusu bağlı değil')
  const t = await tokenRequest(a, { grant_type: 'refresh_token', refresh_token: refresh })
  if (t.refresh_token && t.refresh_token !== refresh) await query('UPDATE lg_mail_accounts SET refresh_token_enc = $2 WHERE id = $1', [a.id, seal(t.refresh_token, jwtSecret())])
  return { token: t.access_token, account: a }
}

async function graphWrite<T>(token: string, method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${GRAPH}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const j = (await res.json().catch(() => ({}))) as T & { error?: { code?: string; message?: string } }
  if (!res.ok) {
    throw new HttpError(502, res.status === 404 ? 'Özgün mail posta kutusunda bulunamadı (silinmiş ya da taşınmış olabilir)' : res.status === 403 ? 'Posta kutusunda gönderme izni yok; Microsoft bağlantısını yenileyin' : 'Mail gönderilemedi',
      [String(j.error?.code ?? res.status), String(j.error?.message ?? '').slice(0, 300)].filter(Boolean))
  }
  return j
}

type ReplySource = { id: string; subject: string | null; from_name: string | null; from_email: string | null; body_preview: string | null; body_text: string | null; received_at: Date | null; cc_emails: string[]; provider_message_id: string; shipment_id: string | null; replied_at: Date | null; removed_at: Date | null }
async function replySource(orgId: string, id: string | undefined): Promise<ReplySource & { shipment_id: string }> {
  if (!UUID_RE.test(id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  const m = await queryOne<ReplySource>(
    'SELECT id, subject, from_name, from_email, body_preview, body_text, received_at, cc_emails, provider_message_id, shipment_id, replied_at, removed_at FROM lg_mail_messages WHERE id = $1 AND org_id = $2', [id, orgId])
  if (!m) throw new HttpError(404, 'Mail bulunamadı')
  if (!m.shipment_id) throw new HttpError(409, 'Mail bir işe bağlı değil; önce işe bağlayın')
  return m as ReplySource & { shipment_id: string }
}

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
function quoteHeader(m: ReplySource): string {
  const when = m.received_at ? new Date(m.received_at).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'medium', timeStyle: 'short' }) : ''
  return [`<b>From:</b> ${escHtml(`${m.from_name ?? ''} <${m.from_email ?? ''}>`.trim())}`, when ? `<b>Sent:</b> ${escHtml(when)}` : '', `<b>Subject:</b> ${escHtml(m.subject ?? '')}`].filter(Boolean).join('<br>')
}

/** Yanıt taslağı: işin eksik bilgi listesinden kalıpla üretilir (yapay zekâ kullanılmaz, ücret doğmaz). */
router.get('/messages/:id/reply-draft', handle(async ({ user, req }) => {
  const m = await replySource(user.orgId, req.params.id)
  const d = await loadShipment(user.orgId, m.shipment_id)
  const who = await queryOne<{ full_name: string; org_name: string }>('SELECT u.full_name, o.name AS org_name FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1', [user.userId])
  const q = req.query.lang
  const lang: ReplyLang = q === 'tr' || q === 'en' ? q : guessLang(`${m.subject ?? ''} ${m.body_preview ?? ''}`)
  const draft = buildReply({ reference: String(d.shipment.reference), vessel_name: (d.shipment.vessel_name as string | null) ?? null, checklist: d.checklist,
    to_name: m.from_name, original_subject: m.subject, sender_name: who?.full_name ?? '', org_name: who?.org_name ?? '', lang })
  return { draft, to: { name: m.from_name, email: m.from_email }, cc: m.cc_emails ?? [], replied_at: m.replied_at, removed: !!m.removed_at }
}))

async function bookingPdfFor(orgId: string, shipmentId: string, lang: ReplyLang): Promise<{ name: string; data: Buffer }> {
  const d = await loadShipment(orgId, shipmentId)
  const org = await queryOne<{ name: string }>('SELECT name FROM organizations WHERE id = $1', [orgId])
  return { name: bookingPdfName(String(d.shipment.reference)), data: await bookingPdf(d as unknown as BookingPdfInput, { lang, orgName: org?.name ?? '' }) }
}

/** Yanıta eklenecek booking özeti PDF'inin önizlemesi. */
router.get('/messages/:id/booking-pdf', async (req: Request, res: Response) => {
  try {
    const user = await requireUser(req)
    if (user.mustChangePassword) throw new HttpError(403, 'Önce şifrenizi değiştirin')
    const m = await replySource(user.orgId, req.params.id)
    const pdf = await bookingPdfFor(user.orgId, m.shipment_id, req.query.lang === 'en' ? 'en' : 'tr')
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${pdf.name}"`)
    res.setHeader('Cache-Control', 'no-store')
    res.send(pdf.data)
  } catch (e) {
    if (e instanceof HttpError) { res.status(e.status).json({ error: e.message, details: e.details ?? [] }); return }
    console.error('[mail] booking-pdf', e instanceof Error ? e.message : e)
    res.status(500).json({ error: 'PDF üretilemedi' })
  }
})

/** Onaylanan yanıtı, özgün mailin yanıtı olarak bağlı kutudan gönderir. */
router.post('/messages/:id/reply', handle(async ({ user, req }) => {
  const m = await replySource(user.orgId, req.params.id)
  const b = (req.body ?? {}) as Row
  const v = validateReply(b)
  if (v.ok === false) throw new HttpError(400, 'Girdi geçersiz', v.errors)
  if (m.replied_at && b.again !== true) throw new HttpError(409, 'Bu maile daha önce yanıt gönderildi')
  if (m.removed_at) throw new HttpError(409, 'Mail posta kutusundaki klasörde artık yok; yanıtı kendi postanızdan gönderin')
  if (!m.from_email) throw new HttpError(409, 'Gönderenin adresi bilinmiyor')
  // Ek, gönderimden önce üretilir: PDF üretilemezse mail hiç gitmez.
  const pdf = b.attach_pdf === true ? await bookingPdfFor(user.orgId, m.shipment_id, b.lang === 'en' ? 'en' : 'tr') : null
  const { token, account } = await accessTokenFor(user.orgId)
  // Tek çağrıyla yanıtlanır (yalnız Mail.Send izni gerekir). Alıcıyı Microsoft özgün mailden belirler; gövdeyi biz verdiğimiz için
  // özgün metin alıntı olarak altına eklenir.
  const quoted = m.body_text ? `<br><hr><div style="font-family:Calibri,Arial,sans-serif;font-size:10pt;color:#555">${quoteHeader(m)}</div>${textToHtml(m.body_text.slice(0, 20_000))}` : ''
  // "Tümünü yanıtla" seçildiyse bilgi (CC) alıcıları da alır; alıcı listesini Microsoft özgün mailden kurar.
  const replyAll = b.reply_all === true && (m.cc_emails ?? []).length > 0
  await graphWrite(token, 'POST', `/me/messages/${encodeURIComponent(m.provider_message_id)}/${replyAll ? 'replyAll' : 'reply'}`, {
    message: {
      subject: v.subject,
      body: { contentType: 'html', content: `${textToHtml(v.body)}${quoted}` },
      ...(pdf ? { attachments: [{ '@odata.type': '#microsoft.graph.fileAttachment', name: pdf.name, contentType: 'application/pdf', contentBytes: pdf.data.toString('base64') }] } : {}),
    },
  })
  await query(`INSERT INTO lg_mail_outbox (org_id, account_id, shipment_id, reply_to_id, kind, to_email, subject, body_text, sent_by, attachment_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [user.orgId, account.id, m.shipment_id, m.id, v.kind, replyAll ? [m.from_email, ...m.cc_emails].join(', ') : m.from_email, v.subject, v.body, user.userId, pdf?.name ?? null])
  await query('UPDATE lg_mail_messages SET replied_at = now() WHERE id = $1', [m.id])
  console.log('[mail] yanıt gönderildi', m.id, v.kind, 'yapan', user.userId)
  return { sent: true, to: m.from_email, attachment: pdf?.name ?? null }
}))

router.get('/outbox', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  return { rows: await query<Row>(
    `SELECT o.id, o.kind, o.to_email, o.subject, o.body_text, o.sent_at, o.attachment_name, u.full_name AS sent_by_name
       FROM lg_mail_outbox o LEFT JOIN users u ON u.id = o.sent_by WHERE o.org_id = $1 AND o.shipment_id = $2 ORDER BY o.sent_at DESC LIMIT 100`, [user.orgId, sid]) }
}))

// ── Maliyet sorgusu gönderme ────────────────────────────────────────────────
// Kalkış ülkesindeki forwarder'lara SOP kalıbıyla sorgu. Her forwarder'a AYRI mail gider (birbirlerini görmezler).

type Candidate = { id: string; name: string; country: string | null; city: string | null; emails: string[]; already_asked: boolean; in_origin: boolean }
async function costCandidates(orgId: string, shipment: Row): Promise<Candidate[]> {
  const rows = await query<{ id: string; name: string; country: string | null; city: string | null; contacts: unknown; asked: boolean }>(
    `SELECT p.id, p.name, p.country, p.city, p.contacts,
            EXISTS (SELECT 1 FROM lg_cost_quotes q WHERE q.shipment_id = $2 AND q.party_id = p.id AND q.kind = 'airfreight') AS asked
       FROM lg_parties p WHERE p.org_id = $1 AND p.is_active AND 'forwarder' = ANY(p.roles) ORDER BY p.name`, [orgId, shipment.id])
  const pickups = await query<{ country: string | null }>('SELECT country FROM lg_pickups WHERE shipment_id = $1', [shipment.id])
  const origins = new Set([shipment.origin_country as string | null, ...pickups.map((p) => p.country)].map(countryKey).filter(Boolean))
  return rows.map((p) => ({ id: p.id, name: p.name, country: p.country, city: p.city, emails: contactEmails(p.contacts), already_asked: p.asked,
    in_origin: origins.size > 0 && origins.has(countryKey(p.country)) }))
}

router.get('/cost-request/candidates', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  const s = await shipmentOf(user.orgId, sid)
  const who = await queryOne<{ full_name: string; org_name: string }>('SELECT u.full_name, o.name AS org_name FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1', [user.userId])
  const text = renderCostRequest('airfreight', await contextOf(s))
  const a = await accountOf(user.orgId)
  return { candidates: await costCandidates(user.orgId, s), origin_country: (s.origin_country as string | null) ?? null, mailbox_connected: !!a?.refresh_token_enc,
    subject: text.subject, body: `${text.body}\n${who?.full_name ?? ''}\n${who?.org_name ?? ''}`.trim() }
}))

router.post('/cost-request/send', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const sid = typeof b.shipment_id === 'string' ? b.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  const ids = Array.isArray(b.party_ids) ? [...new Set(b.party_ids.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))] : []
  if (ids.length === 0 || ids.length > 20) throw new HttpError(400, 'Girdi geçersiz', ['1–20 arası forwarder seçin'])
  const v = validateReply({ subject: b.subject, body: b.body })
  if (v.ok === false) throw new HttpError(400, 'Girdi geçersiz', v.errors)
  const s = await shipmentOf(user.orgId, sid)
  const all = await costCandidates(user.orgId, s)
  const chosen = ids.map((id) => all.find((c) => c.id === id))
  if (chosen.some((c) => !c)) throw new HttpError(400, 'Seçilen taraflardan biri bulunamadı ya da forwarder değil')
  const { token, account } = await accessTokenFor(user.orgId)
  const results: { party_id: string; name: string; ok: boolean; to: string[]; error?: string }[] = []
  for (const c of chosen as Candidate[]) {
    if (c.emails.length === 0) { results.push({ party_id: c.id, name: c.name, ok: false, to: [], error: 'E-posta adresi yok' }); continue }
    try {
      await graphWrite(token, 'POST', '/me/sendMail', { saveToSentItems: true, message: { subject: v.subject, body: { contentType: 'html', content: textToHtml(v.body) },
        toRecipients: c.emails.map((address) => ({ emailAddress: { address } })) } })
      // Aynı iş + taraf için bekleyen sorgu kaydı yoksa açılır; yanıt gelince tutar bu kayda girilir.
      await query(
        `INSERT INTO lg_cost_quotes (shipment_id, party_id, kind, status, created_by)
         SELECT $1, $2, 'airfreight', 'requested', $3 WHERE NOT EXISTS (SELECT 1 FROM lg_cost_quotes WHERE shipment_id = $1 AND party_id = $2 AND kind = 'airfreight')`, [s.id, c.id, user.userId])
      await query(`INSERT INTO lg_mail_outbox (org_id, account_id, shipment_id, party_id, kind, to_email, subject, body_text, sent_by) VALUES ($1,$2,$3,$4,'cost_request',$5,$6,$7,$8)`,
        [user.orgId, account.id, s.id, c.id, c.emails.join(', '), v.subject, v.body, user.userId])
      results.push({ party_id: c.id, name: c.name, ok: true, to: c.emails })
    } catch (e) {
      results.push({ party_id: c.id, name: c.name, ok: false, to: c.emails, error: e instanceof HttpError ? [e.message, ...(e.details ?? [])].join(' · ').slice(0, 300) : 'Gönderilemedi' })
    }
  }
  if (results.some((r) => r.ok)) await afterQuoteChange(s.id as string)
  console.log('[mail] maliyet sorgusu', s.reference, results.map((r) => `${r.name}:${r.ok ? 'ok' : 'hata'}`).join(', '), 'yapan', user.userId)
  return { results }
}))

// ── LLM: mailden iş taslağı ─────────────────────────────────────────────────
type Llm = { api_key_enc: string; model: string; price_in: string | null; price_cached: string | null; price_out: string | null; monthly_budget_usd: string; auto_read_costs: boolean }
const llmOf = (orgId: string) => queryOne<Llm>('SELECT api_key_enc, model, price_in, price_cached, price_out, monthly_budget_usd, auto_read_costs FROM lg_llm_settings WHERE org_id = $1', [orgId])
const num = (v: string | null | undefined) => (v == null ? null : Number(v))
const pricesOf = (l: Llm | null): LlmPrices => ({ in: num(l?.price_in), cached: num(l?.price_cached), out: num(l?.price_out) })
const llmView = (l: Llm | null) => ({ configured: !!l, has_key: !!l, model: l?.model ?? DEFAULT_LLM_MODEL, default_model: DEFAULT_LLM_MODEL, prices: pricesOf(l), known_prices: KNOWN_PRICES, monthly_budget_usd: l ? Number(l.monthly_budget_usd) : DEFAULT_MONTHLY_BUDGET_USD, auto_read_costs: !!l?.auto_read_costs })

// Ay sınırı İstanbul saatine göre.
const MONTH_START = `date_trunc('month', now() AT TIME ZONE 'Europe/Istanbul') AT TIME ZONE 'Europe/Istanbul'`
async function llmSpend(orgId: string) {
  const r = await queryOne<{ calls: number; cost: number; unpriced: number; month_calls: number; month_cost: number; month_tokens: number }>(
    `SELECT count(*)::int AS calls, COALESCE(sum(cost_usd), 0)::float AS cost, (count(*) FILTER (WHERE cost_usd IS NULL))::int AS unpriced,
            (count(*) FILTER (WHERE created_at >= ${MONTH_START}))::int AS month_calls,
            COALESCE(sum(cost_usd) FILTER (WHERE created_at >= ${MONTH_START}), 0)::float AS month_cost,
            COALESCE(sum(input_tokens + output_tokens) FILTER (WHERE created_at >= ${MONTH_START}), 0)::int AS month_tokens
       FROM lg_llm_usage WHERE org_id = $1`, [orgId])
  return r ?? { calls: 0, cost: 0, unpriced: 0, month_calls: 0, month_cost: 0, month_tokens: 0 }
}

router.get('/llm', handle(async ({ user }) => ({ ...llmView(await llmOf(user.orgId)), spend: await llmSpend(user.orgId), can_manage: user.role === 'admin' })))

router.get('/llm/usage', handle(async ({ user }) => ({
  rows: await query(
    `SELECT u.id, u.created_at, u.model, u.input_tokens, u.cached_tokens, u.output_tokens, u.reasoning_tokens, u.cost_usd::float AS cost_usd,
            m.subject AS mail_subject, us.full_name AS user_name
       FROM lg_llm_usage u LEFT JOIN lg_mail_messages m ON m.id = u.mail_message_id LEFT JOIN users us ON us.id = u.user_id
      WHERE u.org_id = $1 ORDER BY u.created_at DESC LIMIT 50`, [user.orgId]),
})))

router.put('/llm', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const cur = await llmOf(user.orgId)
  const key = typeof b.api_key === 'string' ? b.api_key.trim() : ''
  const model = typeof b.model === 'string' && b.model.trim() ? b.model.trim() : DEFAULT_LLM_MODEL
  const errors: string[] = []
  if (!key && !cur) errors.push('API anahtarı zorunlu')
  if (key && !looksLikeOpenAIKey(key)) errors.push('API anahtarı "sk-" ile başlamalı; OpenAI Platform → API keys sayfasından kopyalayın')
  if (!validModelName(model)) errors.push('Model adı geçersiz')
  // Fiyat alanları gönderilmediyse modelin bilinen liste fiyatı kullanılır; bilinmiyorsa boş kalır (tutar hesaplanmaz).
  const known = KNOWN_PRICES[model]
  const price = (k: 'in' | 'cached' | 'out') => {
    const v = b[`price_${k}`] === undefined ? (known?.[k] ?? null) : parsePrice(b[`price_${k}`])
    if (v === undefined) errors.push('Fiyat 0 veya daha büyük bir sayı olmalı')
    return v ?? null
  }
  const pi = price('in'), pc = price('cached'), po = price('out')
  const budget = b.monthly_budget_usd === undefined ? (cur ? Number(cur.monthly_budget_usd) : DEFAULT_MONTHLY_BUDGET_USD) : parsePrice(b.monthly_budget_usd)
  if (budget == null) errors.push('Aylık bütçe zorunlu (USD)')
  else if (budget > 100_000) errors.push('Aylık bütçe çok yüksek')
  if (budget != null && (pi == null || po == null)) errors.push('Bütçenin korunabilmesi için giriş ve çıkış fiyatı girilmeli')
  if (errors.length) throw new HttpError(400, 'Girdi geçersiz', [...new Set(errors)])
  await query(
    `INSERT INTO lg_llm_settings (org_id, api_key_enc, model, updated_by, price_in, price_cached, price_out, monthly_budget_usd, auto_read_costs) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (org_id) DO UPDATE SET api_key_enc = EXCLUDED.api_key_enc, model = EXCLUDED.model, updated_by = EXCLUDED.updated_by,
       price_in = EXCLUDED.price_in, price_cached = EXCLUDED.price_cached, price_out = EXCLUDED.price_out, monthly_budget_usd = EXCLUDED.monthly_budget_usd, auto_read_costs = EXCLUDED.auto_read_costs`,
    [user.orgId, key ? seal(key, jwtSecret()) : cur!.api_key_enc, model, user.userId, pi, pc, po, budget, typeof b.auto_read_costs === 'boolean' ? b.auto_read_costs : !!cur?.auto_read_costs])
  console.log('[mail] LLM ayarı kaydedildi; yapan', user.userId)
  return { ...llmView(await llmOf(user.orgId)), spend: await llmSpend(user.orgId), can_manage: true }
}, { admin: true }))

router.delete('/llm', handle(async ({ user }) => {
  await query('DELETE FROM lg_llm_settings WHERE org_id = $1', [user.orgId])
  return { ...llmView(null), spend: await llmSpend(user.orgId), can_manage: true }
}, { admin: true }))

/**
 * Tek bir mailin içeriğini OpenAI'ye gönderir ve iş taslağı döner. Yalnız kullanıcı bu maili seçip istediğinde çalışır;
 * hiçbir mail kendiliğinden gönderilmez. Yanıt kaydedilmez: taslak formu doldurur, işi kullanıcı oluşturur.
 */
router.post('/messages/:id/extract', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  const m = await queryOne<{ id: string; subject: string | null; from_name: string | null; from_email: string | null; received_at: Date | null; body_text: string | null }>(
    'SELECT id, subject, from_name, from_email, received_at, body_text FROM lg_mail_messages WHERE id = $1 AND org_id = $2', [req.params.id, user.orgId])
  if (!m) throw new HttpError(404, 'Mail bulunamadı')
  if (!m.body_text && !m.subject) throw new HttpError(409, 'Mailin okunabilir içeriği yok')
  const l = await llmOf(user.orgId)
  const key = l ? open(l.api_key_enc, jwtSecret()) : null
  if (!l || !key) throw new HttpError(409, 'OpenAI bağlantısı ayarlanmamış; E-posta sayfasından API anahtarını girin')

  // Aylık bütçe: bu ayki harcama + bu çağrının olabilecek en yüksek tutarı sınırı aşacaksa OpenAI'ye hiç gidilmez.
  const budgetUsd = Number(l.monthly_budget_usd)
  const spent = (await llmSpend(user.orgId)).month_cost
  const allow = budgetAllows(spent, worstCaseCostUsd(m, pricesOf(l)), budgetUsd)
  if (allow.ok === false) throw new HttpError(409, allow.reason === 'no_price'
    ? 'Model için birim fiyat girilmemiş; bütçe korunamayacağı için okuma yapılmadı. E-posta sayfasından fiyatı girin'
    : `Aylık yapay zekâ bütçesi doldu (${spent.toFixed(2)} $ / ${budgetUsd.toFixed(2)} $). İşi elle oluşturun ya da yönetici bütçeyi artırsın`)

  type Reply = { choices?: { message?: { content?: string; refusal?: string }; finish_reason?: string }[]; usage?: unknown; error?: { message?: string; code?: string; param?: string } }
  const mailIn = { ...m, received_at: m.received_at ? new Date(m.received_at).toISOString() : null }
  async function call(reasoningEffort: boolean): Promise<{ res: globalThis.Response; j: Reply }> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 60_000)
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST', signal: ctrl.signal, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(buildExtractRequest(l!.model, mailIn, { reasoningEffort })),
      })
      return { res, j: (await res.json().catch(() => ({}))) as Reply }
    } catch (e) {
      throw new HttpError(502, (e as Error)?.name === 'AbortError' ? 'OpenAI 60 saniyede yanıt vermedi' : 'OpenAI\'ye ulaşılamadı')
    } finally { clearTimeout(timer) }
  }
  let { res, j } = await call(true)
  // Akıl yürütme düzeyini tanımayan modeller isteği 400 ile reddeder (ücret alınmaz); o alan olmadan bir kez daha denenir.
  if (res.status === 400 && /reasoning_effort/.test(`${j.error?.param ?? ''} ${j.error?.message ?? ''}`)) ({ res, j } = await call(false))
  if (!res.ok) {
    // OpenAI'nin hata metni anahtarın bir kısmını içerebilir; maskelenir.
    const msg = String(j.error?.message ?? '').replace(/sk-[A-Za-z0-9_\-*]+/g, 'sk-…').slice(0, 300)
    throw new HttpError(502, res.status === 401 ? 'OpenAI anahtarı reddetti' : res.status === 429 ? 'OpenAI kotası veya hız sınırı aşıldı' : 'OpenAI isteği başarısız', [String(j.error?.code ?? res.status), msg].filter(Boolean))
  }
  const usage = usageFrom(j.usage)
  // Ücret yanıt geldiği anda doğmuştur: yanıt sonradan okunamasa bile harcama kaydedilir.
  const cost = costUsd(usage, pricesOf(l))
  await query(
    `INSERT INTO lg_llm_usage (org_id, user_id, mail_message_id, model, input_tokens, cached_tokens, output_tokens, reasoning_tokens, cost_usd) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [user.orgId, user.userId, m.id, l.model, usage.input, usage.cached, usage.output, usage.reasoning, cost])
  console.log('[mail] LLM kullanımı', m.id, l.model, JSON.stringify(usage))
  const choice = j.choices?.[0]
  if (choice?.finish_reason === 'length') throw new HttpError(502, 'Model yanıtı çıktı sınırına takıldı; mail çok uzun olabilir. İşi elle oluşturun')
  if (choice?.message?.refusal) throw new HttpError(502, 'Model bu maili işlemeyi reddetti')
  let parsed: unknown
  try { parsed = JSON.parse(choice?.message?.content ?? '') } catch { throw new HttpError(502, 'Modelin yanıtı okunamadı; yeniden deneyin') }
  await query('UPDATE lg_mail_messages SET extracted_at = now(), extracted_by = $2 WHERE id = $1', [m.id, user.userId])
  console.log('[mail] mail içeriği LLM\'e gönderildi', m.id, 'yapan', user.userId)
  const draft = draftFromExtraction(parsed)
  // Mail havalimanı kodunu yazmamışsa model tahmin etmez; liman–havalimanı rehberinden önerilir.
  if (!draft.dest_airport && draft.dest_port) {
    const guide = await query<{ port_name: string; airports: string[] }>('SELECT port_name, airports FROM lg_port_airports WHERE org_id = $1 OR org_id IS NULL ORDER BY org_id NULLS LAST', [user.orgId])
    const hit = airportForPort(draft.dest_port, guide)
    if (hit) { draft.dest_airport = hit.code; draft.uncertain.unshift(`Varış havalimanı mailde yazmıyor; rehberden ${hit.code} önerildi${hit.others.length ? ` (diğer seçenek: ${hit.others.join(', ')})` : ''}.`) }
    else draft.uncertain.unshift(`Varış havalimanı mailde yazmıyor ve "${draft.dest_port}" limanı rehberde tanımlı değil; elle girin, rehbere de ekleyin.`)
  }
  return { draft, model: l.model, usage, cost_usd: cost, mail: { id: m.id, subject: m.subject } }
}))

// ── Forwarder yanıtı: maliyet okuma ─────────────────────────────────────────

/**
 * İşe bağlı mailleri, o iş için yanıt beklenen maliyet sorgularıyla eşler (yapay zekâsız): gönderen, sorgu gönderilen tarafın
 * adresi ya da şirket alan adıysa mail o maliyet kaydına bağlanır. Sorgudan önce gelmiş mailler sayılmaz.
 */
async function detectCostReplies(orgId: string): Promise<number> {
  const pending = await query<{ quote_id: string; shipment_id: string; requested_at: Date; contacts: unknown }>(
    `SELECT q.id AS quote_id, q.shipment_id, q.requested_at, p.contacts FROM lg_cost_quotes q JOIN lg_parties p ON p.id = q.party_id
      JOIN lg_shipments s ON s.id = q.shipment_id WHERE s.org_id = $1 AND q.status = 'requested'`, [orgId])
  if (pending.length === 0) return 0
  const mails = await query<{ id: string; shipment_id: string; from_email: string | null; received_at: Date | null }>(
    `SELECT id, shipment_id, from_email, received_at FROM lg_mail_messages
      WHERE org_id = $1 AND quote_id IS NULL AND removed_at IS NULL AND shipment_id = ANY($2::uuid[])`, [orgId, [...new Set(pending.map((p) => p.shipment_id))]])
  let n = 0
  for (const m of mails) {
    const cands = pending.filter((p) => p.shipment_id === m.shipment_id && (!m.received_at || new Date(m.received_at).getTime() >= new Date(p.requested_at).getTime() - 60_000))
      .map((p) => ({ quote_id: p.quote_id, emails: contactEmails(p.contacts) }))
    const hit = matchQuoteSender(m.from_email, cands)
    if (!hit) continue
    await query('UPDATE lg_mail_messages SET quote_id = $2 WHERE id = $1', [m.id, hit])
    await query(`UPDATE lg_shipments SET waiting_on = 'you', next_step = 'Forwarder yanıtı geldi; Maliyet sekmesinden inceleyin' WHERE id = $1 AND stage = 'maliyet'`, [m.shipment_id])
    n += 1
  }
  return n
}

/** Maliyet yanıtını OpenAI'ye okutur, öneriyi mailin üzerine yazar. Bütçe sınırı ve harcama kaydı iş taslağıyla aynıdır. */
async function readCost(orgId: string, userId: string | null, messageId: string): Promise<{ suggestion: CostSuggestion; usage: ReturnType<typeof usageFrom>; cost_usd: number | null }> {
  const m = await queryOne<{ id: string; subject: string | null; from_email: string | null; body_text: string | null; shipment_id: string | null; quote_id: string | null }>(
    'SELECT id, subject, from_email, body_text, shipment_id, quote_id FROM lg_mail_messages WHERE id = $1 AND org_id = $2', [messageId, orgId])
  if (!m) throw new HttpError(404, 'Mail bulunamadı')
  if (!m.quote_id || !m.shipment_id) throw new HttpError(409, 'Bu mail bir maliyet sorgusunun yanıtı olarak eşleşmedi')
  if (!m.body_text) throw new HttpError(409, 'Mailin okunabilir içeriği yok')
  const l = await llmOf(orgId)
  const key = l ? open(l.api_key_enc, jwtSecret()) : null
  if (!l || !key) throw new HttpError(409, 'OpenAI bağlantısı ayarlanmamış; E-posta sayfasından API anahtarını girin')
  const budgetUsd = Number(l.monthly_budget_usd)
  const spent = (await llmSpend(orgId)).month_cost
  const allow = budgetAllows(spent, worstCaseCostUsd(m, pricesOf(l)), budgetUsd)
  if (allow.ok === false) throw new HttpError(409, allow.reason === 'no_price' ? 'Model için birim fiyat girilmemiş; okuma yapılmadı' : `Aylık yapay zekâ bütçesi doldu (${spent.toFixed(2)} $ / ${budgetUsd.toFixed(2)} $). Tutarı elle girin`)

  type Reply = { choices?: { message?: { content?: string; refusal?: string }; finish_reason?: string }[]; usage?: unknown; error?: { message?: string; code?: string; param?: string } }
  async function call(reasoningEffort: boolean): Promise<{ res: globalThis.Response; j: Reply }> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 60_000)
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', signal: ctrl.signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(buildCostRequest(l!.model, m!, { reasoningEffort })) })
      return { res, j: (await res.json().catch(() => ({}))) as Reply }
    } catch (e) {
      throw new HttpError(502, (e as Error)?.name === 'AbortError' ? 'OpenAI 60 saniyede yanıt vermedi' : 'OpenAI\'ye ulaşılamadı')
    } finally { clearTimeout(timer) }
  }
  let { res, j } = await call(true)
  if (res.status === 400 && /reasoning_effort/.test(`${j.error?.param ?? ''} ${j.error?.message ?? ''}`)) ({ res, j } = await call(false))
  if (!res.ok) {
    const msg = String(j.error?.message ?? '').replace(/sk-[A-Za-z0-9_\-*]+/g, 'sk-…').slice(0, 300)
    throw new HttpError(502, res.status === 401 ? 'OpenAI anahtarı reddetti' : res.status === 429 ? 'OpenAI kotası veya hız sınırı aşıldı' : 'OpenAI isteği başarısız', [String(j.error?.code ?? res.status), msg].filter(Boolean))
  }
  const usage = usageFrom(j.usage)
  const cost = costUsd(usage, pricesOf(l))
  await query(
    `INSERT INTO lg_llm_usage (org_id, user_id, mail_message_id, purpose, model, input_tokens, cached_tokens, output_tokens, reasoning_tokens, cost_usd) VALUES ($1,$2,$3,'cost_extract',$4,$5,$6,$7,$8,$9)`,
    [orgId, userId, m.id, l.model, usage.input, usage.cached, usage.output, usage.reasoning, cost])
  const choice = j.choices?.[0]
  if (choice?.finish_reason === 'length') throw new HttpError(502, 'Model yanıtı çıktı sınırına takıldı; tutarı elle girin')
  if (choice?.message?.refusal) throw new HttpError(502, 'Model bu maili işlemeyi reddetti')
  let parsed: unknown
  try { parsed = JSON.parse(choice?.message?.content ?? '') } catch { throw new HttpError(502, 'Modelin yanıtı okunamadı; yeniden deneyin') }
  const d = await loadShipment(orgId, m.shipment_id)
  const suggestion = costFromExtraction(parsed, d.weight.chargeable_kg > 0 ? d.weight.chargeable_kg : null)
  await query('UPDATE lg_mail_messages SET cost_suggestion = $2::jsonb, cost_read_at = now(), extracted_at = now(), extracted_by = $3 WHERE id = $1', [m.id, JSON.stringify(suggestion), userId])
  console.log('[mail] maliyet yanıtı okundu', m.id, JSON.stringify(usage), userId ? `yapan ${userId}` : 'otomatik')
  return { suggestion, usage, cost_usd: cost }
}

router.post('/messages/:id/read-cost', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  return readCost(user.orgId, user.userId, req.params.id)
}))

/** Eşitleme sonrası: yanıtları eşle; ayar açıksa okunmamış yanıtları (tur başına en çok 5) kendiliğinden okut. */
async function afterSyncCosts(orgId: string): Promise<void> {
  await detectCostReplies(orgId)
  const l = await queryOne<{ auto_read_costs: boolean }>('SELECT auto_read_costs FROM lg_llm_settings WHERE org_id = $1', [orgId])
  if (!l?.auto_read_costs) return
  const todo = await query<{ id: string }>(
    `SELECT id FROM lg_mail_messages WHERE org_id = $1 AND quote_id IS NOT NULL AND cost_read_at IS NULL AND removed_at IS NULL ORDER BY received_at LIMIT 5`, [orgId])
  for (const t of todo) {
    try { await readCost(orgId, null, t.id) }
    catch (e) {
      console.warn('[mail] otomatik maliyet okuma başarısız', t.id, e instanceof Error ? e.message : e)
      // Bütçe/anahtar sorunu hepsini etkiler; aynı turda yeniden denenmez.
      if (e instanceof HttpError && e.status === 409) break
    }
  }
}

export default router
