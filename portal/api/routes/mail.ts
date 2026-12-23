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
import { buildFlightInfo, buildOfferAck, buildReply, guessLang, replySubject, textToHtml, validateReply, type ReplyLang } from '../lib/logistics/mailReply.js'
import { loadShipment } from './logistics.js'
import { afterQuoteChange, applyOfferTransition, contextOf, shipmentOf } from './logisticsCommercial.js'
import { syncFlow } from './logisticsOps.js'
import { offerPdf, offerPdfName, type OfferPdfInput } from '../lib/offerPdf.js'
import { CURRENCY_SYMBOL } from '../lib/logistics/offer.js'
import { bouncedAddresses, buildOpsUpdateRequest, opsFromExtraction, type OpsUpdate } from '../lib/logistics/opsUpdate.js'
import { DOC_KINDS, MILESTONE_LABEL } from '../lib/logistics/ops.js'
import { renderCostRequest } from '../lib/logistics/offer.js'
import { airportForPort, contactEmails, contactList, countryKey, personalizeGreeting } from '../lib/logistics/geo.js'
import { renderBookingRequest, renderScheduleConfirm } from '../lib/logistics/bookingRequest.js'
import { bookingFromExtraction, bookingPatch, buildBookingConfirmRequest, type BookingConfirm, type BookingFields } from '../lib/logistics/bookingConfirm.js'
import { buildOfferReplyRequest, isOfferRecipient, offerReplyFromExtraction, type OfferReply } from '../lib/logistics/offerReply.js'
import { FEE_BASES, buildCostRequest, costFromExtraction, matchQuoteSender, unitKey, type CostSuggestion, type FeeBasis, type FeeRules } from '../lib/logistics/costExtract.js'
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
 * Sonuç her durumda uygulamadaki Ayarlar sayfasına yönlendirilir; hata ayrıntısı adres çubuğuna yazılmaz.
 */
router.get('/callback', async (req: Request, res: Response) => {
  const back = (status: string) => res.redirect(`${appBase()}/ayarlar?baglanti=${status}`)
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
  SELECT m.id, m.subject, m.from_name, m.from_email, m.to_emails, m.cc_emails, m.received_at, m.body_preview, m.has_attachments, m.shipment_id, m.match_kind, m.match_reason, m.removed_at, m.replied_at, m.quote_id, m.offer_id, m.booking_reply,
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
  if (sid == null) await query('UPDATE lg_mail_messages SET quote_id = NULL, offer_id = NULL WHERE id = $1', [row.id])
  else { await detectCostReplies(user.orgId).catch(() => undefined); await detectOfferReplies(user.orgId).catch(() => undefined); await detectBookingReplies(user.orgId).catch(() => undefined) }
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

/** Bu maile, bu türden bir yanıt daha önce gönderildiyse zamanı (yoksa null). Arayüz "yeniden gönder" uyarısını buna göre gösterir. */
async function sentAt(mailId: string, kind: string): Promise<Date | null> {
  const r = await queryOne<{ sent_at: Date }>('SELECT sent_at FROM lg_mail_outbox WHERE reply_to_id = $1 AND kind = $2 ORDER BY sent_at DESC LIMIT 1', [mailId, kind])
  return r?.sent_at ?? null
}

/** Yanıt taslağı: işin eksik bilgi listesinden kalıpla üretilir (yapay zekâ kullanılmaz, ücret doğmaz). */
router.get('/messages/:id/reply-draft', handle(async ({ user, req }) => {
  const m = await replySource(user.orgId, req.params.id)
  const d = await loadShipment(user.orgId, m.shipment_id)
  const who = await queryOne<{ full_name: string; org_name: string }>('SELECT u.full_name, o.name AS org_name FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1', [user.userId])
  const q = req.query.lang
  const lang: ReplyLang = q === 'tr' || q === 'en' ? q : guessLang(`${m.subject ?? ''} ${m.body_preview ?? ''}`)
  const common = { reference: String(d.shipment.reference), vessel_name: (d.shipment.vessel_name as string | null) ?? null, to_name: m.from_name, original_subject: m.subject, sender_name: who?.full_name ?? '', org_name: who?.org_name ?? '', lang }
  if (req.query.kind === 'flight_info') {
    const bk = await queryOne<{ mawb: string | null; carrier: string | null; flight_no: string | null; flight_date: string | null; routing: string | null }>(
      'SELECT mawb, carrier, flight_no, flight_date::text AS flight_date, routing FROM lg_bookings WHERE shipment_id = $1', [m.shipment_id])
    const cf = await queryOne<{ booking_confirm: { etd?: string | null; eta?: string | null } | null }>(
      `SELECT booking_confirm FROM lg_mail_messages WHERE shipment_id = $1 AND booking_reply AND booking_confirm IS NOT NULL ORDER BY received_at DESC NULLS LAST LIMIT 1`, [m.shipment_id])
    if (!bk?.flight_no && !bk?.flight_date) throw new HttpError(409, 'Rezervasyon kaydında uçuş bilgisi yok; önce forwarder teyidini işleyin ya da Operasyon sekmesinden girin')
    return { draft: buildFlightInfo({ ...common, dest_airport: (d.shipment.dest_airport as string | null) ?? null, dest_port: (d.shipment.dest_port as string | null) ?? null, delivery_mode: d.shipment.delivery_mode as string,
      carrier: bk.carrier, flight_no: bk.flight_no, flight_date: bk.flight_date, routing: bk.routing, mawb: bk.mawb, etd: cf?.booking_confirm?.etd ?? null, eta: cf?.booking_confirm?.eta ?? null }),
      to: { name: m.from_name, email: m.from_email }, cc: m.cc_emails ?? [], replied_at: await sentAt(m.id, 'flight_info'), removed: !!m.removed_at }
  }
  if (req.query.kind === 'offer_ack') {
    const booked = await queryOne(`SELECT 1 AS x FROM lg_mail_outbox WHERE shipment_id = $1 AND kind = 'booking_request' LIMIT 1`, [m.shipment_id])
    return { draft: buildOfferAck({ ...common, booking_sent: !!booked }), to: { name: m.from_name, email: m.from_email }, cc: m.cc_emails ?? [], replied_at: await sentAt(m.id, 'offer_ack'), removed: !!m.removed_at }
  }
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

/**
 * Giden maili kaydeder. Mail çoktan gitmiş olduğu için kayıt hiçbir koşulda isteği başarısız saymamalı:
 * tür veritabanında henüz tanımlı değilse (göç çalıştırılmamış) "other" olarak yazılır.
 */
async function recordOutbox(o: { orgId: string; accountId: string; shipmentId: string | null; replyToId?: string | null; partyId?: string | null; kind: string; to: string | null; subject: string; body: string; userId: string; attachment?: string | null }): Promise<void> {
  const run = (kind: string) => query(
    `INSERT INTO lg_mail_outbox (org_id, account_id, shipment_id, reply_to_id, party_id, kind, to_email, subject, body_text, sent_by, attachment_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [o.orgId, o.accountId, o.shipmentId, o.replyToId ?? null, o.partyId ?? null, kind, o.to, o.subject, o.body, o.userId, o.attachment ?? null])
  try { await run(o.kind) } catch (e) {
    try { await run('other') } catch (e2) { console.error('[mail] giden kaydı yazılamadı', o.kind, e2 instanceof Error ? e2.message : e2) }
    console.warn('[mail] giden türü kaydedilemedi, "other" yazıldı:', o.kind, e instanceof Error ? e.message : e)
  }
}

/** Onaylanan yanıtı, özgün mailin yanıtı olarak bağlı kutudan gönderir. */
router.post('/messages/:id/reply', handle(async ({ user, req }) => {
  const m = await replySource(user.orgId, req.params.id)
  const b = (req.body ?? {}) as Row
  const v = validateReply(b)
  if (v.ok === false) throw new HttpError(400, 'Girdi geçersiz', v.errors)
  // Çift gönderim koruması yalnız ilk yanıt türleri için (eksik bilgi / iş açıldı). Ara yanıt ve uçuş bilgisi aynı zincire
  // sonradan eklenen, beklenen yanıtlardır; aynı türden ikincisi gönderilmek istenirse sorulur.
  const followUp = v.kind === 'offer_ack' || v.kind === 'flight_info'
  const sameKind = followUp ? await queryOne(`SELECT 1 AS x FROM lg_mail_outbox WHERE reply_to_id = $1 AND kind = $2 LIMIT 1`, [m.id, v.kind]) : null
  if ((followUp ? !!sameKind : !!m.replied_at) && b.again !== true) throw new HttpError(409, followUp ? 'Bu bilgi müşteriye daha önce gönderildi; yeniden göndermek için onaylayın' : 'Bu maile daha önce yanıt gönderildi', ['again'])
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
  await recordOutbox({ orgId: user.orgId, accountId: account.id, shipmentId: m.shipment_id, replyToId: m.id, kind: v.kind, to: replyAll ? [m.from_email, ...m.cc_emails].join(', ') : m.from_email, subject: v.subject, body: v.body, userId: user.userId, attachment: pdf?.name ?? null })
  await query('UPDATE lg_mail_messages SET replied_at = now() WHERE id = $1', [m.id])
  console.log('[mail] yanıt gönderildi', m.id, v.kind, 'yapan', user.userId)
  return { sent: true, to: m.from_email, attachment: pdf?.name ?? null }
}))

router.get('/outbox', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  return { rows: await query<Row>(
    `SELECT o.id, o.kind, o.to_email, o.subject, o.body_text, o.sent_at, o.attachment_name, o.offer_id, u.full_name AS sent_by_name
       FROM lg_mail_outbox o LEFT JOIN users u ON u.id = o.sent_by WHERE o.org_id = $1 AND o.shipment_id = $2 ORDER BY o.sent_at DESC LIMIT 100`, [user.orgId, sid]) }
}))

// ── Maliyet sorgusu gönderme ────────────────────────────────────────────────
// Kalkış ülkesindeki forwarder'lara SOP kalıbıyla sorgu. Her forwarder'a AYRI mail gider (birbirlerini görmezler).

type Candidate = { id: string; name: string; country: string | null; city: string | null; emails: string[]; contacts: { name: string | null; email: string }[]; already_asked: boolean; in_origin: boolean }
type AskKind = 'airfreight' | 'dob'
const askKind = (v: unknown): AskKind => (v === 'dob' ? 'dob' : 'airfreight')
async function costCandidates(orgId: string, shipment: Row, kind: AskKind = 'airfreight'): Promise<Candidate[]> {
  if (kind === 'dob') {
    // Varış tarafı: yalnız DOB yapan varış acentaları (bot acentası ayrı sorulmaz; karar 23.12).
    const rows = await query<{ id: string; name: string; country: string | null; city: string | null; contacts: unknown; asked: boolean }>(
      `SELECT p.id, p.name, p.country, p.city, p.contacts,
              EXISTS (SELECT 1 FROM lg_cost_quotes q WHERE q.shipment_id = $2 AND q.party_id = p.id AND q.kind = 'dob') AS asked
         FROM lg_parties p WHERE p.org_id = $1 AND p.is_active AND 'destination_agent' = ANY(p.roles) ORDER BY p.name`, [orgId, shipment.id])
    const dest = countryKey(shipment.dest_country as string | null)
    return rows.map((p) => ({ id: p.id, name: p.name, country: p.country, city: p.city, emails: contactEmails(p.contacts), contacts: contactList(p.contacts), already_asked: p.asked,
      in_origin: !!dest && dest === countryKey(p.country) }))
  }
  const rows = await query<{ id: string; name: string; country: string | null; city: string | null; contacts: unknown; asked: boolean }>(
    `SELECT p.id, p.name, p.country, p.city, p.contacts,
            EXISTS (SELECT 1 FROM lg_cost_quotes q WHERE q.shipment_id = $2 AND q.party_id = p.id AND q.kind = 'airfreight') AS asked
       FROM lg_parties p WHERE p.org_id = $1 AND p.is_active AND 'forwarder' = ANY(p.roles) ORDER BY p.name`, [orgId, shipment.id])
  const pickups = await query<{ country: string | null }>('SELECT country FROM lg_pickups WHERE shipment_id = $1', [shipment.id])
  const origins = new Set([shipment.origin_country as string | null, ...pickups.map((p) => p.country)].map(countryKey).filter(Boolean))
  return rows.map((p) => ({ id: p.id, name: p.name, country: p.country, city: p.city, emails: contactEmails(p.contacts), contacts: contactList(p.contacts), already_asked: p.asked,
    in_origin: origins.size > 0 && origins.has(countryKey(p.country)) }))
}

router.get('/cost-request/candidates', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  const s = await shipmentOf(user.orgId, sid)
  const who = await queryOne<{ full_name: string; org_name: string }>('SELECT u.full_name, o.name AS org_name FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1', [user.userId])
  const kind = askKind(req.query.kind)
  const text = renderCostRequest(kind, await contextOf(s))
  const a = await accountOf(user.orgId)
  return { candidates: await costCandidates(user.orgId, s, kind), origin_country: ((kind === 'dob' ? s.dest_country : s.origin_country) as string | null) ?? null, mailbox_connected: !!a?.refresh_token_enc,
    subject: text.subject, body: `${text.body}\n${who?.full_name ?? ''}\n${who?.org_name ?? ''}`.trim() }
}))

router.post('/cost-request/send', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const sid = typeof b.shipment_id === 'string' ? b.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  const ids = Array.isArray(b.party_ids) ? [...new Set(b.party_ids.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))] : []
  const kind = askKind(b.kind)
  if (ids.length === 0 || ids.length > 20) throw new HttpError(400, 'Girdi geçersiz', ['1–20 arası taraf seçin'])
  const v = validateReply({ subject: b.subject, body: b.body })
  if (v.ok === false) throw new HttpError(400, 'Girdi geçersiz', v.errors)
  const s = await shipmentOf(user.orgId, sid)
  const all = await costCandidates(user.orgId, s, kind)
  const chosen = ids.map((id) => all.find((c) => c.id === id))
  if (chosen.some((c) => !c)) throw new HttpError(400, kind === 'dob' ? 'Seçilen taraflardan biri bulunamadı ya da varış acentası değil' : 'Seçilen taraflardan biri bulunamadı ya da forwarder değil')
  const { token, account } = await accessTokenFor(user.orgId)
  const results: { party_id: string; name: string; ok: boolean; to: string[]; error?: string }[] = []
  for (const c of chosen as Candidate[]) {
    if (c.emails.length === 0) { results.push({ party_id: c.id, name: c.name, ok: false, to: [], error: 'E-posta adresi yok' }); continue }
    try {
      await graphWrite(token, 'POST', '/me/sendMail', { saveToSentItems: true, message: { subject: v.subject, body: { contentType: 'html', content: textToHtml(personalizeGreeting(v.body, c.contacts)) },
        toRecipients: c.emails.map((address) => ({ emailAddress: { address } })) } })
      // Aynı iş + taraf için bekleyen sorgu kaydı yoksa açılır; yanıt gelince tutar bu kayda girilir.
      await query(
        `INSERT INTO lg_cost_quotes (shipment_id, party_id, kind, status, created_by)
         SELECT $1, $2, $4, 'requested', $3 WHERE NOT EXISTS (SELECT 1 FROM lg_cost_quotes WHERE shipment_id = $1 AND party_id = $2 AND kind = $4)`, [s.id, c.id, user.userId, kind])
      await query(`INSERT INTO lg_mail_outbox (org_id, account_id, shipment_id, party_id, kind, to_email, subject, body_text, sent_by) VALUES ($1,$2,$3,$4,$9,$5,$6,$7,$8)`,
        [user.orgId, account.id, s.id, c.id, c.contacts.map((x) => (x.name ? `${x.name} <${x.email}>` : x.email)).join(', '), v.subject, personalizeGreeting(v.body, c.contacts), user.userId, kind === 'dob' ? 'dob_request' : 'cost_request'])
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
  if (!l || !key) throw new HttpError(409, 'OpenAI bağlantısı ayarlanmamış; Ayarlar sayfasından API anahtarını girin')

  // Aylık bütçe: bu ayki harcama + bu çağrının olabilecek en yüksek tutarı sınırı aşacaksa OpenAI'ye hiç gidilmez.
  const budgetUsd = Number(l.monthly_budget_usd)
  const spent = (await llmSpend(user.orgId)).month_cost
  const allow = budgetAllows(spent, worstCaseCostUsd(m, pricesOf(l)), budgetUsd)
  if (allow.ok === false) throw new HttpError(409, allow.reason === 'no_price'
    ? 'Model için birim fiyat girilmemiş; bütçe korunamayacağı için okuma yapılmadı. Ayarlar sayfasından fiyatı girin'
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
  const pending = await query<{ quote_id: string; shipment_id: string; requested_at: Date; contacts: unknown; kind: string }>(
    `SELECT q.id AS quote_id, q.shipment_id, q.requested_at, p.contacts, q.kind FROM lg_cost_quotes q JOIN lg_parties p ON p.id = q.party_id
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
    const who = pending.find((p) => p.quote_id === hit)?.kind === 'dob' ? 'Varış acentası (DOB)' : 'Forwarder'
    await query(`UPDATE lg_shipments SET waiting_on = 'you', next_step = $2 WHERE id = $1 AND stage = 'maliyet'`, [m.shipment_id, `${who} yanıtı geldi; Maliyet sekmesinden inceleyin`])
    n += 1
  }
  return n
}

/** Ham okumadan öneri: işin ücrete esas ağırlığı, toplama adresi sayısı ve kuruluşun öğrettiği kurallarla kodda hesaplanır. */
async function feeRulesOf(orgId: string): Promise<FeeRules> {
  const rows = await query<{ unit_key: string; basis: FeeBasis }>('SELECT unit_key, basis FROM lg_fee_rules WHERE org_id = $1', [orgId])
  return Object.fromEntries(rows.map((r) => [r.unit_key, r.basis]))
}
async function suggestionFor(orgId: string, shipmentId: string, raw: unknown, rules?: FeeRules): Promise<CostSuggestion> {
  const d = await loadShipment(orgId, shipmentId)
  return costFromExtraction(raw, { chargeableKg: d.weight.chargeable_kg > 0 ? d.weight.chargeable_kg : null, suppliers: Math.max(1, d.pickups.length), rules: rules ?? await feeRulesOf(orgId) })
}

router.get('/fee-rules', handle(async ({ user }) => ({ rules: await feeRulesOf(user.orgId) })))

/**
 * "Öğretme": bir birim metninin neye göre çarpılacağını kaydeder ve bekleyen tüm önerileri ham okumadan yeniden hesaplar.
 * Yeniden okuma yapılmaz; token harcanmaz.
 */
router.put('/fee-rules', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  if (typeof b.unit !== 'string' || b.unit.length > 60) throw new HttpError(400, 'Girdi geçersiz', ['Birim metni gerekli'])
  const key = unitKey(b.unit)
  const basis = b.basis
  if (typeof basis !== 'string' || !(FEE_BASES as readonly string[]).includes(basis)) throw new HttpError(400, 'Girdi geçersiz', ['Dayanak geçersiz'])
  // "belirsiz" seçmek öğretilen kuralı kaldırır; yerleşik kural geri gelir.
  if (basis === 'unknown') await query('DELETE FROM lg_fee_rules WHERE org_id = $1 AND unit_key = $2', [user.orgId, key])
  else await query(`INSERT INTO lg_fee_rules (org_id, unit_key, basis, updated_by) VALUES ($1, $2, $3, $4)
                    ON CONFLICT (org_id, unit_key) DO UPDATE SET basis = EXCLUDED.basis, updated_by = EXCLUDED.updated_by, updated_at = now()`, [user.orgId, key, basis, user.userId])
  const rules = await feeRulesOf(user.orgId)
  const open_ = await query<{ id: string; shipment_id: string; cost_raw: unknown }>(
    `SELECT m.id, m.shipment_id, m.cost_raw FROM lg_mail_messages m JOIN lg_cost_quotes q ON q.id = m.quote_id
      WHERE m.org_id = $1 AND m.cost_raw IS NOT NULL AND m.shipment_id IS NOT NULL AND q.status = 'requested'`, [user.orgId])
  for (const m of open_) await query('UPDATE lg_mail_messages SET cost_suggestion = $2::jsonb WHERE id = $1', [m.id, JSON.stringify(await suggestionFor(user.orgId, m.shipment_id, m.cost_raw, rules))])
  console.log('[mail] ücret kuralı', JSON.stringify(key), '→', basis, 'yapan', user.userId, 'yeniden hesaplanan', open_.length)
  return { rules, recomputed: open_.length }
}))

/** Maliyet yanıtını OpenAI'ye okutur, öneriyi mailin üzerine yazar. Bütçe sınırı ve harcama kaydı iş taslağıyla aynıdır. */
async function readCost(orgId: string, userId: string | null, messageId: string): Promise<{ suggestion: CostSuggestion; usage: ReturnType<typeof usageFrom>; cost_usd: number | null }> {
  const m = await queryOne<{ id: string; subject: string | null; from_email: string | null; body_text: string | null; shipment_id: string | null; quote_id: string | null }>(
    'SELECT id, subject, from_email, body_text, shipment_id, quote_id FROM lg_mail_messages WHERE id = $1 AND org_id = $2', [messageId, orgId])
  if (!m) throw new HttpError(404, 'Mail bulunamadı')
  if (!m.quote_id || !m.shipment_id) throw new HttpError(409, 'Bu mail bir maliyet sorgusunun yanıtı olarak eşleşmedi')
  if (!m.body_text) throw new HttpError(409, 'Mailin okunabilir içeriği yok')
  const l = await llmOf(orgId)
  const key = l ? open(l.api_key_enc, jwtSecret()) : null
  if (!l || !key) throw new HttpError(409, 'OpenAI bağlantısı ayarlanmamış; Ayarlar sayfasından API anahtarını girin')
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
  const suggestion = await suggestionFor(orgId, m.shipment_id, parsed)
  await query('UPDATE lg_mail_messages SET cost_raw = $4::jsonb, cost_suggestion = $2::jsonb, cost_read_at = now(), extracted_at = now(), extracted_by = $3 WHERE id = $1', [m.id, JSON.stringify(suggestion), userId, JSON.stringify(parsed)])
  console.log('[mail] maliyet yanıtı okundu', m.id, JSON.stringify(usage), userId ? `yapan ${userId}` : 'otomatik')
  return { suggestion, usage, cost_usd: cost }
}

router.post('/messages/:id/read-cost', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  return readCost(user.orgId, user.userId, req.params.id)
}))

/** Varış acentasının yanıtında yazdığı consignee bloğunu, kullanıcı isteyince o acentanın kaydına işler (AWB ve program onayı buradan beslenir). */
router.post('/messages/:id/apply-consignee', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  const m = await queryOne<{ cost_suggestion: CostSuggestion | null; party_id: string | null; name: string | null; consignee_block: string | null }>(
    `SELECT m.cost_suggestion, q.party_id, p.name, p.consignee_block FROM lg_mail_messages m JOIN lg_cost_quotes q ON q.id = m.quote_id JOIN lg_parties p ON p.id = q.party_id
      WHERE m.id = $1 AND m.org_id = $2 AND p.org_id = $2`, [req.params.id, user.orgId])
  if (!m?.party_id) throw new HttpError(404, 'Mail ya da acenta bulunamadı')
  const block = m.cost_suggestion?.consignee
  if (!block) throw new HttpError(409, 'Bu yanıtta consignee bilgisi okunmadı')
  const overwrite = (req.body as Row | undefined)?.overwrite === true
  if (m.consignee_block?.trim() && m.consignee_block.trim() !== block && !overwrite) throw new HttpError(409, 'Acentada kayıtlı bir consignee bloğu var', ['Üzerine yazmak için onaylayın'])
  await query('UPDATE lg_parties SET consignee_block = $2 WHERE id = $1', [m.party_id, block])
  console.log('[mail] consignee acentaya işlendi', m.party_id, 'yapan', user.userId)
  return { saved: true, party: m.name, consignee_block: block }
}))

/** Eşitleme sonrası: yanıtları eşle; ayar açıksa okunmamış yanıtları (tur başına en çok 5) kendiliğinden okut. */
async function afterSyncCosts(orgId: string): Promise<void> {
  await detectCostReplies(orgId)
  await detectOfferReplies(orgId)
  await detectBookingReplies(orgId)
  // Yeni adımlar (göç 0024): biri başarısız olursa diğerleri ve eski akış etkilenmez.
  const step = async (name: string, fn: () => Promise<unknown>) => { try { await fn() } catch (e) { console.warn(`[mail] ${name} adımı atlandı:`, e instanceof Error ? e.message : e) } }
  await step('teslim hatası', () => noteBounces(orgId))
  await step('ek indirme', () => fetchAttachments(orgId))
  await step('durum maili eşleme', () => detectOpsUpdates(orgId))
  const l = await queryOne<{ auto_read_costs: boolean }>('SELECT auto_read_costs FROM lg_llm_settings WHERE org_id = $1', [orgId])
  if (!l?.auto_read_costs) return
  await step('durum maili okuma', async () => {
    const ups = await query<{ id: string }>(`SELECT id FROM lg_mail_messages WHERE org_id = $1 AND ops_update AND ops_read_at IS NULL AND removed_at IS NULL ORDER BY received_at LIMIT 5`, [orgId])
    for (const u of ups) await readOpsUpdate(orgId, null, u.id)
  })
  // Rezervasyon teyitleri (tur başına en çok 5): okunur ve rezervasyon kaydına işlenir.
  const confirms = await query<{ id: string }>(
    `SELECT id FROM lg_mail_messages WHERE org_id = $1 AND booking_reply AND booking_read_at IS NULL AND removed_at IS NULL ORDER BY received_at LIMIT 5`, [orgId])
  for (const t of confirms) {
    try { await readBookingConfirm(orgId, null, t.id) }
    catch (e) { console.warn('[mail] otomatik rezervasyon teyidi okuma başarısız', t.id, e instanceof Error ? e.message : e); if (e instanceof HttpError && e.status === 409) break }
  }
  // Müşterinin teklif yanıtları (tur başına en çok 5).
  const replies = await query<{ id: string }>(
    `SELECT id FROM lg_mail_messages WHERE org_id = $1 AND offer_id IS NOT NULL AND offer_reply_read_at IS NULL AND removed_at IS NULL ORDER BY received_at LIMIT 5`, [orgId])
  for (const t of replies) {
    try { await readOfferReply(orgId, null, t.id) }
    catch (e) { console.warn('[mail] otomatik teklif yanıtı okuma başarısız', t.id, e instanceof Error ? e.message : e); if (e instanceof HttpError && e.status === 409) break }
  }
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

// ── Onaylanan teklifi müşteriye gönderme ────────────────────────────────────
// Teklif yalnız "onaylandı" durumundayken ve bir kullanıcı gönder dediğinde gider; talep mailinin yanıtı olarak, aynı zincirde.

type OfferRow = { id: string; shipment_id: string; status: string; version: number; body_text: string; reference: string; language: 'tr' | 'en'; currency: string; steps: OfferPdfInput['steps']; total: string; has_at_cost: boolean; valid_until: string | null; addressee: string | null; sent_at: Date | null; vessel_name: string | null; origin_country: string | null; dest_port: string | null; dest_airport: string | null }
async function offerForSend(orgId: string, id: string | undefined): Promise<OfferRow> {
  if (!UUID_RE.test(id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  const o = await queryOne<OfferRow>(
    `SELECT o.id, o.shipment_id, o.status, o.version, o.body_text, s.reference, o.language, o.currency, o.steps, o.total, o.has_at_cost, o.valid_until::text AS valid_until, o.addressee, o.sent_at,
            s.vessel_name, s.origin_country, s.dest_port, s.dest_airport FROM lg_offers o JOIN lg_shipments s ON s.id = o.shipment_id WHERE o.id = $1 AND s.org_id = $2`, [id, orgId])
  if (!o) throw new HttpError(404, 'Teklif bulunamadı')
  return o
}
/** Müşterinin talep maili: işe bağlı, forwarder yanıtı olmayan, kutuda duran en eski mail. Teklif buna yanıt olarak gider. */
async function requestMailOf(orgId: string, shipmentId: string): Promise<(ReplySource & { shipment_id: string }) | null> {
  const m = await queryOne<ReplySource>(
    `SELECT id, subject, from_name, from_email, body_preview, body_text, received_at, cc_emails, provider_message_id, shipment_id, replied_at, removed_at
       FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND quote_id IS NULL AND removed_at IS NULL AND from_email IS NOT NULL
      ORDER BY received_at ASC NULLS LAST LIMIT 1`, [orgId, shipmentId])
  return m as (ReplySource & { shipment_id: string }) | null
}

router.get('/offers/:id/send-preview', handle(async ({ user, req }) => {
  const o = await offerForSend(user.orgId, req.params.id)
  const m = await requestMailOf(user.orgId, o.shipment_id)
  const a = await accountOf(user.orgId)
  const reason = !a?.refresh_token_enc ? 'Posta kutusu bağlı değil' : !m ? 'Bu işe bağlı bir müşteri maili yok; teklifi kendi postanızdan gönderin' : null
  return { can_send: !reason, reason, to: m ? { name: m.from_name, email: m.from_email } : null, cc: m?.cc_emails ?? [], subject: m ? replySubject(m.subject, o.reference) : null }
}))

router.post('/offers/:id/send', handle(async ({ user, req }) => {
  const o = await offerForSend(user.orgId, req.params.id)
  if (o.status !== 'approved') throw new HttpError(409, 'Yalnız onaylanmış teklif gönderilebilir; sayfayı yenileyin')
  if (!o.body_text.trim()) throw new HttpError(409, 'Teklif metni boş')
  const m = await requestMailOf(user.orgId, o.shipment_id)
  if (!m) throw new HttpError(409, 'Bu işe bağlı bir müşteri maili yok; teklifi kendi postanızdan gönderin')
  const replyAll = (req.body as Row | undefined)?.reply_all === true && (m.cc_emails ?? []).length > 0
  const subject = replySubject(m.subject, o.reference)
  // Teklif PDF'i gönderimden önce üretilir: üretilemezse mail hiç gitmez.
  let pdf: { name: string; data: Buffer } | null = null
  if ((req.body as Row | undefined)?.attach_pdf === true) {
    const org = await queryOne<{ name: string }>('SELECT name FROM organizations WHERE id = $1', [user.orgId])
    const lang = o.language === 'en' ? 'en' : 'tr'
    const data = await offerPdf({
      reference: o.reference, version: o.version, language: lang, currency: o.currency, symbol: (CURRENCY_SYMBOL as Record<string, string>)[o.currency] ?? `${o.currency} `,
      vessel_name: o.vessel_name, route: [o.origin_country, o.dest_port ?? o.dest_airport].filter(Boolean).join(' → ') || null, addressee: o.addressee, valid_until: o.valid_until,
      steps: Array.isArray(o.steps) ? o.steps : [], total: Number(o.total), has_at_cost: o.has_at_cost, package_line: null,
    }, { orgName: org?.name ?? '' })
    pdf = { name: offerPdfName(o.reference, o.version, lang), data }
  }
  const { token, account } = await accessTokenFor(user.orgId)
  const quoted = m.body_text ? `<br><hr><div style="font-family:Calibri,Arial,sans-serif;font-size:10pt;color:#555">${quoteHeader(m)}</div>${textToHtml(m.body_text.slice(0, 20_000))}` : ''
  await graphWrite(token, 'POST', `/me/messages/${encodeURIComponent(m.provider_message_id)}/${replyAll ? 'replyAll' : 'reply'}`, {
    message: { subject, body: { contentType: 'html', content: `${textToHtml(o.body_text)}${quoted}` },
      ...(pdf ? { attachments: [{ '@odata.type': '#microsoft.graph.fileAttachment', name: pdf.name, contentType: 'application/pdf', contentBytes: pdf.data.toString('base64') }] } : {}) },
  })
  const to = replyAll ? [m.from_email, ...m.cc_emails].join(', ') : m.from_email
  await query(`INSERT INTO lg_mail_outbox (org_id, account_id, shipment_id, reply_to_id, offer_id, kind, to_email, subject, body_text, sent_by, attachment_name) VALUES ($1,$2,$3,$4,$5,'offer',$6,$7,$8,$9,$10)`,
    [user.orgId, account.id, o.shipment_id, m.id, o.id, to, subject, o.body_text, user.userId, pdf?.name ?? null])
  // Mail gitti; teklif "gönderildi" durumuna alınır. Bu adım başarısız olursa mail geri alınamaz, kullanıcıya söylenir.
  let marked = true
  try { await applyOfferTransition(user, o.id, 'mark_sent', null) } catch (e) { marked = false; console.error('[mail] teklif gönderildi ama durum güncellenemedi', o.id, e instanceof Error ? e.message : e) }
  console.log('[mail] teklif gönderildi', o.reference, `v${o.version}`, 'yapan', user.userId)
  return { sent: true, to, marked }
}))

// ── Müşterinin teklife yanıtı ───────────────────────────────────────────────

/**
 * Gönderilmiş tekliflere gelen müşteri yanıtlarını eşler (yapay zekâsız): mail işe bağlı, teklif gönderildikten sonra gelmiş
 * ve göndereni teklifin alıcısı (ya da ilk talep mailinin göndereni) ise o teklife bağlanır.
 */
async function detectOfferReplies(orgId: string): Promise<number> {
  const sent = await query<{ id: string; shipment_id: string; sent_at: Date | null; to_email: string | null; requester: string | null }>(
    `SELECT o.id, o.shipment_id, o.sent_at,
            (SELECT string_agg(x.to_email, ',') FROM lg_mail_outbox x WHERE x.offer_id = o.id) AS to_email,
            (SELECT m.from_email FROM lg_mail_messages m WHERE m.shipment_id = o.shipment_id AND m.quote_id IS NULL AND m.removed_at IS NULL ORDER BY m.received_at ASC NULLS LAST LIMIT 1) AS requester
       FROM lg_offers o JOIN lg_shipments s ON s.id = o.shipment_id WHERE s.org_id = $1 AND o.status = 'sent'`, [orgId])
  let n = 0
  for (const o of sent) {
    if (!o.sent_at) continue
    const mails = await query<{ id: string; from_email: string | null }>(
      `SELECT id, from_email FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND offer_id IS NULL AND quote_id IS NULL AND removed_at IS NULL AND received_at > $3`,
      [orgId, o.shipment_id, o.sent_at])
    for (const m of mails) {
      if (!isOfferRecipient(m.from_email, [o.to_email, o.requester])) continue
      await query('UPDATE lg_mail_messages SET offer_id = $2 WHERE id = $1', [m.id, o.id])
      await query(`UPDATE lg_shipments SET waiting_on = 'you', next_step = 'Müşteri teklife yanıt verdi; Teklif sekmesinden inceleyin' WHERE id = $1`, [o.shipment_id])
      n += 1
    }
  }
  return n
}

/** Ortak OpenAI çağrısı: bütçe denetimi, akıl yürütme alanı desteklenmiyorsa yeniden deneme, harcama kaydı. Ayrıştırılmış JSON döner. */
async function llmJson(orgId: string, userId: string | null, mail: { id: string; subject: string | null; body_text: string | null }, purpose: string,
  build: (model: string, opts: { reasoningEffort: boolean }) => unknown): Promise<{ parsed: unknown; usage: ReturnType<typeof usageFrom>; cost_usd: number | null }> {
  const l = await llmOf(orgId)
  const key = l ? open(l.api_key_enc, jwtSecret()) : null
  if (!l || !key) throw new HttpError(409, 'OpenAI bağlantısı ayarlanmamış; Ayarlar sayfasından API anahtarını girin')
  const budgetUsd = Number(l.monthly_budget_usd)
  const spent = (await llmSpend(orgId)).month_cost
  const allow = budgetAllows(spent, worstCaseCostUsd(mail, pricesOf(l)), budgetUsd)
  if (allow.ok === false) throw new HttpError(409, allow.reason === 'no_price' ? 'Model için birim fiyat girilmemiş; okuma yapılmadı' : `Aylık yapay zekâ bütçesi doldu (${spent.toFixed(2)} $ / ${budgetUsd.toFixed(2)} $)`)
  type Reply = { choices?: { message?: { content?: string; refusal?: string }; finish_reason?: string }[]; usage?: unknown; error?: { message?: string; code?: string; param?: string } }
  async function call(reasoningEffort: boolean): Promise<{ res: globalThis.Response; j: Reply }> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 60_000)
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', signal: ctrl.signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(build(l!.model, { reasoningEffort })) })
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
    `INSERT INTO lg_llm_usage (org_id, user_id, mail_message_id, purpose, model, input_tokens, cached_tokens, output_tokens, reasoning_tokens, cost_usd) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [orgId, userId, mail.id, purpose, l.model, usage.input, usage.cached, usage.output, usage.reasoning, cost])
  const choice = j.choices?.[0]
  if (choice?.finish_reason === 'length') throw new HttpError(502, 'Model yanıtı çıktı sınırına takıldı')
  if (choice?.message?.refusal) throw new HttpError(502, 'Model bu maili işlemeyi reddetti')
  try { return { parsed: JSON.parse(choice?.message?.content ?? ''), usage, cost_usd: cost } } catch { throw new HttpError(502, 'Modelin yanıtı okunamadı; yeniden deneyin') }
}

/** Müşteri yanıtını OpenAI'ye okutur; kararı öneri olarak mailin üzerine yazar. Teklifin durumuna dokunmaz. */
async function readOfferReply(orgId: string, userId: string | null, messageId: string): Promise<{ reply: OfferReply; cost_usd: number | null }> {
  const m = await queryOne<{ id: string; subject: string | null; from_email: string | null; body_text: string | null; offer_id: string | null }>(
    'SELECT id, subject, from_email, body_text, offer_id FROM lg_mail_messages WHERE id = $1 AND org_id = $2', [messageId, orgId])
  if (!m) throw new HttpError(404, 'Mail bulunamadı')
  if (!m.offer_id) throw new HttpError(409, 'Bu mail bir teklifin yanıtı olarak eşleşmedi')
  if (!m.body_text) throw new HttpError(409, 'Mailin okunabilir içeriği yok')
  const o = await queryOne<{ total: string; currency: string; has_at_cost: boolean }>('SELECT total, currency, has_at_cost FROM lg_offers WHERE id = $1', [m.offer_id])
  if (!o) throw new HttpError(404, 'Teklif bulunamadı')
  const offer = { total: Number(o.total), currency: o.currency, has_at_cost: o.has_at_cost }
  const r = await llmJson(orgId, userId, m, 'offer_reply', (model, opts) => buildOfferReplyRequest(model, m, offer, opts))
  const reply = offerReplyFromExtraction(r.parsed, offer)
  await query('UPDATE lg_mail_messages SET offer_reply = $2::jsonb, offer_reply_read_at = now(), extracted_at = now(), extracted_by = $3 WHERE id = $1', [m.id, JSON.stringify(reply), userId])
  console.log('[mail] teklif yanıtı okundu', m.id, reply.decision, JSON.stringify(r.usage), userId ? `yapan ${userId}` : 'otomatik')
  return { reply, cost_usd: r.cost_usd }
}

router.post('/messages/:id/read-offer-reply', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  return readOfferReply(user.orgId, user.userId, req.params.id)
}))

// ── Rezervasyon talebi ──────────────────────────────────────────────────────
// Müşteri teklifi onayladıktan sonra, seçilen havayolu maliyetinin forwarder'ına gider; forwarder'ın fiyat mailine yanıt olarak (aynı zincir).

async function bookingDraft(orgId: string, userId: string, shipmentId: string) {
  const s = await shipmentOf(orgId, shipmentId)
  const accepted = await queryOne<{ id: string }>(`SELECT id FROM lg_offers WHERE shipment_id = $1 AND status = 'accepted' LIMIT 1`, [s.id])
  const q = await queryOne<{ id: string; party_id: string; party_name: string; contacts: unknown; carrier: string | null; routing: string | null; transit_time: string | null; rate_per_kg: string | null; amount: string | null; currency: string; chargeable_kg: string | null }>(
    `SELECT q.id, q.party_id, p.name AS party_name, p.contacts, q.carrier, q.routing, q.transit_time, q.rate_per_kg, q.amount, q.currency, q.chargeable_kg
       FROM lg_cost_quotes q JOIN lg_parties p ON p.id = q.party_id WHERE q.shipment_id = $1 AND q.kind = 'airfreight' AND q.selected AND q.status = 'received' LIMIT 1`, [s.id])
  const a = await accountOf(orgId)
  const sentBefore = await queryOne<{ sent_at: Date }>(`SELECT sent_at FROM lg_mail_outbox WHERE shipment_id = $1 AND kind = 'booking_request' ORDER BY sent_at DESC LIMIT 1`, [s.id])
  const reason = !a?.refresh_token_enc ? 'Posta kutusu bağlı değil' : !accepted ? 'Müşteri teklifi henüz onaylamadı' : !q ? 'Seçili bir havayolu maliyeti yok' : null
  if (!q) return { can_send: false, reason, quote: null, mail: null, contacts: [], subject: null, body: null, party: null, already_sent_at: sentBefore?.sent_at ?? null, shipment: s }
  // Forwarder'ın fiyat maili: yanıt bunun zincirine eklenir ve ağırlık kademesi bilgisi buradan okunur.
  const mail = await queryOne<{ id: string; subject: string | null; provider_message_id: string; cost_suggestion: { weight_break?: string | null } | null; body_text: string | null; from_name: string | null; from_email: string | null; received_at: Date | null }>(
    `SELECT id, subject, provider_message_id, cost_suggestion, body_text, from_name, from_email, received_at FROM lg_mail_messages
      WHERE quote_id = $1 AND removed_at IS NULL ORDER BY received_at DESC NULLS LAST LIMIT 1`, [q.id])
  const contacts = contactList(q.contacts)
  const who = await queryOne<{ full_name: string; org_name: string }>('SELECT u.full_name, o.name AS org_name FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1', [userId])
  const c = await contextOf(s)
  const body = renderBookingRequest({
    reference: c.reference, contact_name: contacts.length === 1 ? contacts[0].name : null, carrier: q.carrier, routing: q.routing, transit_time: q.transit_time,
    rate_per_kg: q.rate_per_kg == null ? null : Number(q.rate_per_kg), amount: q.amount == null ? null : Number(q.amount), currency: q.currency,
    chargeable_kg: q.chargeable_kg == null ? c.chargeable_kg : Number(q.chargeable_kg), package_lines: c.package_lines, pickup_lines: c.pickup_lines, ready_line: c.ready_line,
    deadline: c.deadline ?? c.vessel_eta, dest_airport: c.dest_airport, weight_break: mail?.cost_suggestion?.weight_break ?? null, sender_name: who?.full_name ?? '', org_name: who?.org_name ?? '',
  })
  const subject = mail ? replySubject(mail.subject, c.reference) : `${c.reference} // Booking request // ${c.origin ?? ''} - ${c.dest_airport ?? ''}`.trim()
  return { can_send: !reason && contacts.length > 0, reason: reason ?? (contacts.length === 0 ? 'Forwarder\'ın e-posta adresi yok; Taraflar sayfasından ekleyin' : null),
    quote: q, mail, contacts, subject, body, party: { id: q.party_id, name: q.party_name }, already_sent_at: sentBefore?.sent_at ?? null, shipment: s }
}

router.get('/booking-request/preview', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  const d = await bookingDraft(user.orgId, user.userId, sid)
  return { can_send: d.can_send, reason: d.reason, party: d.party, contacts: d.contacts, subject: d.subject, body: d.body, already_sent_at: d.already_sent_at, in_thread: !!d.mail }
}))

router.post('/booking-request/send', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const sid = typeof b.shipment_id === 'string' ? b.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  const v = validateReply({ subject: b.subject, body: b.body })
  if (v.ok === false) throw new HttpError(400, 'Girdi geçersiz', v.errors)
  const d = await bookingDraft(user.orgId, user.userId, sid)
  if (!d.can_send || !d.quote) throw new HttpError(409, d.reason ?? 'Rezervasyon talebi gönderilemez')
  if (d.already_sent_at && b.again !== true) throw new HttpError(409, 'Bu iş için rezervasyon talebi daha önce gönderildi')
  const { token, account } = await accessTokenFor(user.orgId)
  const to = d.contacts.map((x) => x.email)
  if (d.mail) {
    const quoted = d.mail.body_text ? `<br><hr><div style="font-family:Calibri,Arial,sans-serif;font-size:10pt;color:#555">${quoteHeader({ ...d.mail, cc_emails: [] } as unknown as ReplySource)}</div>${textToHtml(d.mail.body_text.slice(0, 20_000))}` : ''
    await graphWrite(token, 'POST', `/me/messages/${encodeURIComponent(d.mail.provider_message_id)}/reply`, { message: { subject: v.subject, body: { contentType: 'html', content: `${textToHtml(v.body)}${quoted}` } } })
  } else {
    await graphWrite(token, 'POST', '/me/sendMail', { saveToSentItems: true, message: { subject: v.subject, body: { contentType: 'html', content: textToHtml(v.body) }, toRecipients: to.map((address) => ({ emailAddress: { address } })) } })
  }
  const toText = d.mail?.from_email ?? to.join(', ')
  await query(`INSERT INTO lg_mail_outbox (org_id, account_id, shipment_id, party_id, reply_to_id, kind, to_email, subject, body_text, sent_by) VALUES ($1,$2,$3,$4,$5,'booking_request',$6,$7,$8,$9)`,
    [user.orgId, account.id, d.shipment.id, d.quote.party_id, d.mail?.id ?? null, toText, v.subject, v.body, user.userId])
  await query(`UPDATE lg_shipments SET waiting_on = 'external', next_step = 'Forwarder''dan rezervasyon teyidi bekleniyor (uçuş, toplama tarihi, MAWB)' WHERE id = $1 AND stage = 'rezervasyon'`, [d.shipment.id])
  console.log('[mail] rezervasyon talebi gönderildi', d.shipment.reference, d.party?.name, 'yapan', user.userId)
  return { sent: true, to: toText }
}))

// ── Forwarder'ın rezervasyon teyidi ─────────────────────────────────────────

/** Rezervasyon talebi gönderilmiş işlerde, talebin gittiği forwarder'dan sonradan gelen mailleri işaretler (yapay zekâsız). */
async function detectBookingReplies(orgId: string): Promise<number> {
  const reqs = await query<{ shipment_id: string; sent_at: Date; contacts: unknown; to_email: string | null }>(
    `SELECT DISTINCT ON (o.shipment_id) o.shipment_id, o.sent_at, p.contacts, o.to_email
       FROM lg_mail_outbox o LEFT JOIN lg_parties p ON p.id = o.party_id WHERE o.org_id = $1 AND o.kind = 'booking_request' AND o.shipment_id IS NOT NULL ORDER BY o.shipment_id, o.sent_at ASC`, [orgId])
  let n = 0
  for (const r of reqs) {
    const emails = [...new Set([...contactEmails(r.contacts), ...(r.to_email ?? '').split(',').map((x) => x.trim().toLowerCase()).filter((x) => x.includes('@'))])]
    const mails = await query<{ id: string; from_email: string | null }>(
      `SELECT id, from_email FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND NOT booking_reply AND offer_id IS NULL AND removed_at IS NULL AND received_at > $3
          AND received_at < COALESCE((SELECT min(x.sent_at) FROM lg_mail_outbox x WHERE x.shipment_id = $2 AND x.kind = 'schedule_confirm'), 'infinity')`, [orgId, r.shipment_id, r.sent_at])
    for (const m of mails) {
      if (!matchQuoteSender(m.from_email, [{ quote_id: 'x', emails }])) continue
      await query('UPDATE lg_mail_messages SET booking_reply = true WHERE id = $1', [m.id])
      await query(`UPDATE lg_shipments SET waiting_on = 'you', next_step = 'Forwarder rezervasyon talebine yanıt verdi; Operasyon sekmesinden inceleyin' WHERE id = $1 AND stage = 'rezervasyon'`, [r.shipment_id])
      n += 1
    }
  }
  return n
}

/**
 * Teyidi OpenAI'ye okutur ve rezervasyon kaydındaki BOŞ alanlara yazar (elle girilmiş değerin üzerine yazmaz).
 * Aşama değiştirmez: "Rezervasyon alındı" adımını kullanıcı ekler.
 */
async function readBookingConfirm(orgId: string, userId: string | null, messageId: string): Promise<{ confirm: BookingConfirm; applied: string[]; cost_usd: number | null }> {
  const m = await queryOne<{ id: string; subject: string | null; from_email: string | null; body_text: string | null; shipment_id: string | null; booking_reply: boolean; received_at: Date | null }>(
    'SELECT id, subject, from_email, body_text, shipment_id, booking_reply, received_at FROM lg_mail_messages WHERE id = $1 AND org_id = $2', [messageId, orgId])
  if (!m) throw new HttpError(404, 'Mail bulunamadı')
  if (!m.booking_reply || !m.shipment_id) throw new HttpError(409, 'Bu mail bir rezervasyon talebinin yanıtı olarak eşleşmedi')
  if (!m.body_text) throw new HttpError(409, 'Mailin okunabilir içeriği yok')
  const r = await llmJson(orgId, userId, m, 'booking_confirm', (model, opts) => buildBookingConfirmRequest(model, { ...m, received_at: m.received_at ? new Date(m.received_at).toISOString() : null }, opts))
  const confirm = bookingFromExtraction(r.parsed)
  const cur = await queryOne<BookingFields>('SELECT mawb, hawb, carrier, flight_no, flight_date::text AS flight_date, routing, notes FROM lg_bookings WHERE shipment_id = $1', [m.shipment_id])
  const patch = bookingPatch(confirm, cur)
  const fwd = await queryOne<{ party_id: string | null }>(`SELECT party_id FROM lg_mail_outbox WHERE shipment_id = $1 AND kind = 'booking_request' ORDER BY sent_at DESC LIMIT 1`, [m.shipment_id])
  if (patch.filled.length > 0 || !cur) {
    const v = patch.values
    await query(
      `INSERT INTO lg_bookings (shipment_id, mode, forwarder_party_id, mawb, hawb, carrier, flight_no, flight_date, routing, notes, created_by)
       VALUES ($1, 'air', $2, $3, $4, $5, $6, $7::date, $8, $9, $10)
       ON CONFLICT (shipment_id) DO UPDATE SET forwarder_party_id = COALESCE(lg_bookings.forwarder_party_id, EXCLUDED.forwarder_party_id),
         mawb = EXCLUDED.mawb, hawb = EXCLUDED.hawb, carrier = EXCLUDED.carrier, flight_no = EXCLUDED.flight_no, flight_date = EXCLUDED.flight_date, routing = EXCLUDED.routing, notes = EXCLUDED.notes`,
      [m.shipment_id, fwd?.party_id ?? null, v.mawb, v.hawb, v.carrier, v.flight_no, v.flight_date, v.routing, v.notes, userId])
  }
  await query('UPDATE lg_mail_messages SET booking_confirm = $2::jsonb, booking_read_at = now(), booking_applied = $3, extracted_at = now(), extracted_by = $4 WHERE id = $1', [m.id, JSON.stringify(confirm), patch.filled, userId])
  await query(`UPDATE lg_shipments SET waiting_on = 'you', next_step = $2 WHERE id = $1 AND stage = 'rezervasyon'`,
    [m.shipment_id, confirm.declined ? 'Forwarder rezervasyon yapamadığını bildirdi; başka seçenek değerlendirin' : confirm.confirmed ? 'Rezervasyon teyidi Operasyon\'a işlendi; kontrol edip "Rezervasyon alındı" adımını ekleyin' : 'Forwarder yanıtladı ama rezervasyon henüz kesin değil; Operasyon sekmesinden inceleyin'])
  console.log('[mail] rezervasyon teyidi okundu', m.id, JSON.stringify(patch.filled), userId ? `yapan ${userId}` : 'otomatik')
  return { confirm, applied: patch.filled, cost_usd: r.cost_usd }
}

router.post('/messages/:id/read-booking', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  return readBookingConfirm(user.orgId, user.userId, req.params.id)
}))

router.get('/booking-confirm', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  await shipmentOf(user.orgId, sid)
  const reply = await queryOne<Row>(
    `SELECT id AS message_id, from_email, received_at, body_preview AS preview, booking_read_at IS NOT NULL AS read, booking_confirm AS confirm, booking_applied AS applied
       FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND booking_reply AND removed_at IS NULL ORDER BY received_at DESC NULLS LAST LIMIT 1`, [user.orgId, sid])
  const requested = await queryOne<{ sent_at: Date }>(`SELECT sent_at FROM lg_mail_outbox WHERE shipment_id = $1 AND kind = 'booking_request' ORDER BY sent_at DESC LIMIT 1`, [sid])
  // Müşteriye uçuş bilgisi, onun son mailine yanıt olarak gider.
  const customer = await queryOne<{ id: string }>(
    `SELECT id FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND quote_id IS NULL AND NOT booking_reply AND removed_at IS NULL AND COALESCE(from_email, '') !~* '^(postmaster|mailer-daemon)@' ORDER BY (offer_id IS NOT NULL) DESC, received_at DESC NULLS LAST LIMIT 1`, [user.orgId, sid])
  const sched = await queryOne<{ sent_at: Date }>(`SELECT sent_at FROM lg_mail_outbox WHERE shipment_id = $1 AND kind = 'schedule_confirm' ORDER BY sent_at DESC LIMIT 1`, [sid])
  const info = await queryOne<{ sent_at: Date; to_email: string | null }>(`SELECT sent_at, to_email FROM lg_mail_outbox WHERE shipment_id = $1 AND kind = 'flight_info' ORDER BY sent_at DESC LIMIT 1`, [sid])
  return { reply: reply ?? null, requested_at: requested?.sent_at ?? null, customer_mail_id: customer?.id ?? null, schedule_confirmed_at: sched?.sent_at ?? null, flight_info_sent_at: info?.sent_at ?? null, flight_info_to: info?.to_email ?? null }
}))

// ── Forwarder'a uçuş programı onayı + consignee ─────────────────────────────

async function scheduleDraft(orgId: string, userId: string, shipmentId: string) {
  const s = await shipmentOf(orgId, shipmentId)
  const m = await queryOne<{ id: string; subject: string | null; provider_message_id: string; from_name: string | null; from_email: string | null; body_text: string | null; received_at: Date | null; booking_confirm: BookingConfirm | null }>(
    `SELECT id, subject, provider_message_id, from_name, from_email, body_text, received_at, booking_confirm FROM lg_mail_messages
      WHERE org_id = $1 AND shipment_id = $2 AND booking_reply AND removed_at IS NULL ORDER BY received_at DESC NULLS LAST LIMIT 1`, [orgId, s.id])
  const sent = await queryOne<{ sent_at: Date }>(`SELECT sent_at FROM lg_mail_outbox WHERE shipment_id = $1 AND kind = 'schedule_confirm' ORDER BY sent_at DESC LIMIT 1`, [s.id])
  const c = m?.booking_confirm ?? null
  if (!m || !c) return { can_send: false, reason: null as string | null, mail: m, subject: null, body: null, has_consignee: false, already_sent_at: sent?.sent_at ?? null, shipment: s, to: null as string | null }
  const bk = await queryOne<{ forwarder_party_id: string | null; consignee_block: string | null; dest_agent: string | null }>(
    `SELECT b.forwarder_party_id, a.consignee_block, a.name AS dest_agent FROM lg_bookings b LEFT JOIN lg_parties a ON a.id = COALESCE(b.dest_agent_party_id,
       (SELECT q.party_id FROM lg_cost_quotes q WHERE q.shipment_id = b.shipment_id AND q.kind IN ('dob','customs') AND q.selected ORDER BY q.updated_at DESC LIMIT 1)) WHERE b.shipment_id = $1`, [s.id])
  // Consignee: işte özel olarak yazılmışsa o, yoksa rezervasyonda seçili varış acentasının kayıtlı bilgisi.
  const consignee = ((s.consignee_block as string | null) ?? '').trim() || (bk?.consignee_block ?? '').trim() || null
  const fwd = bk?.forwarder_party_id ? await queryOne<{ contacts: unknown }>('SELECT contacts FROM lg_parties WHERE id = $1 AND org_id = $2', [bk.forwarder_party_id, orgId]) : null
  const contacts = contactList(fwd?.contacts)
  const quoteMail = await queryOne<{ cost_suggestion: { weight_break?: string | null } | null }>(
    `SELECT m.cost_suggestion FROM lg_mail_messages m JOIN lg_cost_quotes q ON q.id = m.quote_id WHERE q.shipment_id = $1 AND q.selected AND q.kind = 'airfreight' ORDER BY m.received_at DESC NULLS LAST LIMIT 1`, [s.id])
  const who = await queryOne<{ full_name: string; org_name: string }>('SELECT u.full_name, o.name AS org_name FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1', [userId])
  const ctx = await contextOf(s)
  const a = await accountOf(orgId)
  const body = renderScheduleConfirm({
    reference: ctx.reference, contact_name: contacts.length === 1 ? contacts[0].name : (m.from_name ?? null), carrier: c.carrier, flight_no: c.flight_no, flight_date: c.flight_date, etd: c.etd, eta: c.eta, routing: c.routing,
    mawb: c.mawb, pickup_date: c.pickup_date, consignee_block: consignee, ask_rate: c.rate_confirmed === 'not_addressed', weight_break: quoteMail?.cost_suggestion?.weight_break ?? null,
    chargeable_kg: ctx.chargeable_kg, sender_name: who?.full_name ?? '', org_name: who?.org_name ?? '',
  })
  const reason = !a?.refresh_token_enc ? 'Posta kutusu bağlı değil' : c.declined ? 'Forwarder rezervasyon yapamadığını bildirdi' : null
  return { can_send: !reason, reason, mail: m, subject: replySubject(m.subject, ctx.reference), body, has_consignee: !!consignee, already_sent_at: sent?.sent_at ?? null, shipment: s, to: m.from_email }
}

router.get('/schedule-confirm/preview', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  const d = await scheduleDraft(user.orgId, user.userId, sid)
  return { can_send: d.can_send, reason: d.reason, to: d.to, subject: d.subject, body: d.body, has_consignee: d.has_consignee, already_sent_at: d.already_sent_at }
}))

router.post('/schedule-confirm/send', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const sid = typeof b.shipment_id === 'string' ? b.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  const v = validateReply({ subject: b.subject, body: b.body })
  if (v.ok === false) throw new HttpError(400, 'Girdi geçersiz', v.errors)
  const d = await scheduleDraft(user.orgId, user.userId, sid)
  if (!d.can_send || !d.mail) throw new HttpError(409, d.reason ?? 'Onaylanacak bir uçuş programı yok')
  if (d.already_sent_at && b.again !== true) throw new HttpError(409, 'Bu iş için uçuş programı onayı daha önce gönderildi')
  const { token, account } = await accessTokenFor(user.orgId)
  const quoted = d.mail.body_text ? `<br><hr><div style="font-family:Calibri,Arial,sans-serif;font-size:10pt;color:#555">${quoteHeader({ ...d.mail, cc_emails: [] } as unknown as ReplySource)}</div>${textToHtml(d.mail.body_text.slice(0, 20_000))}` : ''
  await graphWrite(token, 'POST', `/me/messages/${encodeURIComponent(d.mail.provider_message_id)}/reply`, { message: { subject: v.subject, body: { contentType: 'html', content: `${textToHtml(v.body)}${quoted}` } } })
  await recordOutbox({ orgId: user.orgId, accountId: account.id, shipmentId: d.shipment.id as string, replyToId: d.mail.id, kind: 'schedule_confirm', to: d.to, subject: v.subject, body: v.body, userId: user.userId })
  // Consignee bilgisi gönderilmediyse top bizde kalır: forwarder AWB'yi kesmek için bunu bekler.
  if (d.has_consignee) await query(`UPDATE lg_shipments SET waiting_on = 'external', next_step = 'Uçuş programı onaylandı; forwarder''dan toplama ve AWB kopyası bekleniyor' WHERE id = $1 AND stage = 'rezervasyon'`, [d.shipment.id])
  else await query(`UPDATE lg_shipments SET waiting_on = 'you', next_step = 'Uçuş programı onaylandı ama consignee bilgisi gönderilmedi; varış acentasını seçip forwarder''a iletin' WHERE id = $1 AND stage = 'rezervasyon'`, [d.shipment.id])
  console.log('[mail] uçuş programı onayı gönderildi', d.shipment.reference, 'yapan', user.userId)
  return { sent: true, to: d.to }
}))

// ── Teslim edilemedi bildirimleri ───────────────────────────────────────────
/** İşe bağlı "teslim edilemedi" bildirimi gelince iş "sizi bekliyor"a alınır ve hangi adrese ulaşılamadığı yazılır. */
async function noteBounces(orgId: string): Promise<number> {
  const rows = await query<{ id: string; shipment_id: string; body_text: string | null; own: string | null }>(
    `SELECT m.id, m.shipment_id, m.body_text, a.email AS own FROM lg_mail_messages m LEFT JOIN lg_mail_accounts a ON a.id = m.account_id
      WHERE m.org_id = $1 AND m.shipment_id IS NOT NULL AND m.bounce_noted_at IS NULL AND m.removed_at IS NULL AND m.from_email ~* '^(postmaster|mailer-daemon)@' LIMIT 20`, [orgId])
  for (const m of rows) {
    const addrs = bouncedAddresses(m.body_text, m.own ? [m.own] : [])
    await query(`UPDATE lg_shipments SET waiting_on = 'you', next_step = $2 WHERE id = $1 AND stage NOT IN ('kapandi','iptal')`,
      [m.shipment_id, `Bir mail teslim edilemedi${addrs.length ? `: ${addrs.join(', ')}` : ''}. Adresi kontrol edin; yanıtlarda bu alıcıyı çıkarın (Yazışmalar)`])
    await query('UPDATE lg_mail_messages SET bounce_noted_at = now() WHERE id = $1', [m.id])
  }
  return rows.length
}

// ── Mail ekleri ─────────────────────────────────────────────────────────────
const ATTACH_MAX_BYTES = 8 * 1024 * 1024
/** İşe bağlı maillerin eklerini indirir (tur başına en çok 5 mail). Gömülü resimler (imza logoları) alınmaz. */
async function fetchAttachments(orgId: string): Promise<number> {
  const mails = await query<{ id: string; provider_message_id: string }>(
    `SELECT id, provider_message_id FROM lg_mail_messages WHERE org_id = $1 AND has_attachments AND shipment_id IS NOT NULL AND attachments_fetched_at IS NULL AND removed_at IS NULL
      ORDER BY received_at DESC NULLS LAST LIMIT 5`, [orgId])
  if (mails.length === 0) return 0
  const { token } = await accessTokenFor(orgId)
  let n = 0
  for (const m of mails) {
    const base = `/me/messages/${encodeURIComponent(m.provider_message_id)}/attachments`
    const list = await graph<{ value?: { id: string; name?: string; contentType?: string; size?: number; isInline?: boolean; '@odata.type'?: string }[] }>(token, `${base}?$select=id,name,contentType,size,isInline&$top=20`)
    for (const a of list.value ?? []) {
      if (a.isInline || !a.id) continue
      const size = Number(a.size ?? 0)
      const isFile = (a['@odata.type'] ?? '#microsoft.graph.fileAttachment').endsWith('fileAttachment')
      let content: Buffer | null = null
      let skipped: string | null = !isFile ? 'Dosya değil (iletilmiş mail ya da bağlantı)' : size > ATTACH_MAX_BYTES ? 'Dosya 8 MB sınırını aşıyor' : null
      if (!skipped) {
        const full = await graph<{ contentBytes?: string }>(token, `${base}/${encodeURIComponent(a.id)}`)
        if (full.contentBytes) content = Buffer.from(full.contentBytes, 'base64'); else skipped = 'İçerik alınamadı'
      }
      await query(
        `INSERT INTO lg_mail_attachments (org_id, message_id, provider_attachment_id, name, content_type, size_bytes, content, skipped_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (message_id, provider_attachment_id) DO NOTHING`,
        [orgId, m.id, a.id, (a.name ?? 'adsız').slice(0, 200), (a.contentType ?? '').slice(0, 120) || null, content ? content.length : size, content, skipped])
      n += 1
    }
    await query('UPDATE lg_mail_messages SET attachments_fetched_at = now() WHERE id = $1', [m.id])
  }
  return n
}

router.get('/attachments', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  await shipmentOf(user.orgId, sid)
  const rows = await query<Row>(
    `SELECT a.id, a.name, a.content_type, a.size_bytes, a.doc_kind, a.skipped_reason, a.content IS NOT NULL AS available, m.subject, m.from_name, m.from_email, m.received_at
       FROM lg_mail_attachments a JOIN lg_mail_messages m ON m.id = a.message_id WHERE a.org_id = $1 AND m.shipment_id = $2 ORDER BY m.received_at DESC NULLS LAST, a.name LIMIT 200`, [user.orgId, sid])
  const pending = await queryOne<{ n: number }>(
    `SELECT count(*)::int AS n FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND has_attachments AND attachments_fetched_at IS NULL AND removed_at IS NULL`, [user.orgId, sid])
  return { attachments: rows, pending_mails: pending?.n ?? 0 }
}))

router.get('/attachments/:id/download', handle(async ({ user, req, res }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  const a = await queryOne<{ name: string; content_type: string | null; content: Buffer | null }>('SELECT name, content_type, content FROM lg_mail_attachments WHERE id = $1 AND org_id = $2', [req.params.id, user.orgId])
  if (!a) throw new HttpError(404, 'Dosya bulunamadı')
  if (!a.content) throw new HttpError(409, 'Bu dosyanın içeriği saklanmadı; özgün mailden açın')
  // Tarayıcıda çalıştırılmasın diye her zaman indirme olarak ve genel türle sunulur.
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(a.name)}`)
  res.send(a.content)
}))

router.put('/attachments/:id', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  const kind = (req.body as Row | undefined)?.doc_kind
  if (kind !== null && !(typeof kind === 'string' && (DOC_KINDS as readonly string[]).includes(kind))) throw new HttpError(400, 'Belge türü geçersiz')
  const a = await queryOne<{ name: string; shipment_id: string | null }>(
    `UPDATE lg_mail_attachments a SET doc_kind = $3 FROM lg_mail_messages m WHERE a.id = $1 AND a.org_id = $2 AND m.id = a.message_id RETURNING a.name, m.shipment_id`, [req.params.id, user.orgId, kind])
  if (!a) throw new HttpError(404, 'Dosya bulunamadı')
  // Tür işaretlenince Belgeler listesindeki satır "Alındı" olur ve dosya adı referans yazılır.
  if (kind && a.shipment_id) await query(
    `INSERT INTO lg_documents (shipment_id, kind, status, reference, updated_by) VALUES ($1, $2, 'received', $3, $4)
     ON CONFLICT (shipment_id, kind) DO UPDATE SET status = CASE WHEN lg_documents.status = 'sent' THEN 'sent' ELSE 'received' END, reference = EXCLUDED.reference, updated_by = EXCLUDED.updated_by`,
    [a.shipment_id, kind, a.name.slice(0, 200), user.userId])
  return { ok: true }
}))

// ── Forwarder / varış acentasından gelen durum mailleri ─────────────────────
const OPS_MAIL_STAGES = ['rezervasyon', 'toplama', 'ambar_gumruk', 'yolda', 'varis_gumruk', 'teslim', 'pod']
/** Program onayından sonra forwarder'dan, ya da operasyon aşamasında varış acentasından gelen mailleri "durum maili" olarak işaretler (yapay zekâsız). */
async function detectOpsUpdates(orgId: string): Promise<number> {
  const ships = await query<{ id: string; fwd: unknown; agent: unknown; since: Date | null }>(
    `SELECT s.id, f.contacts AS fwd, a.contacts AS agent, (SELECT min(x.sent_at) FROM lg_mail_outbox x WHERE x.shipment_id = s.id AND x.kind = 'schedule_confirm') AS since
       FROM lg_shipments s JOIN lg_bookings b ON b.shipment_id = s.id LEFT JOIN lg_parties f ON f.id = b.forwarder_party_id
       LEFT JOIN lg_parties a ON a.id = COALESCE(b.dest_agent_party_id, (SELECT q.party_id FROM lg_cost_quotes q WHERE q.shipment_id = s.id AND q.kind IN ('dob','customs') AND q.selected ORDER BY q.updated_at DESC LIMIT 1))
      WHERE s.org_id = $1 AND s.stage = ANY($2::text[])`, [orgId, OPS_MAIL_STAGES])
  let n = 0
  for (const s of ships) {
    if (!s.since) continue
    const emails = [...new Set([...contactEmails(s.fwd), ...contactEmails(s.agent)])]
    if (emails.length === 0) continue
    const mails = await query<{ id: string; from_email: string | null }>(
      `SELECT id, from_email FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND NOT ops_update AND NOT booking_reply AND offer_id IS NULL AND removed_at IS NULL AND received_at > $3
          AND (quote_id IS NULL OR cost_read_at IS NULL)`, [orgId, s.id, s.since])
    for (const m of mails) {
      if (!matchQuoteSender(m.from_email, [{ quote_id: 'x', emails }])) continue
      await query('UPDATE lg_mail_messages SET ops_update = true WHERE id = $1', [m.id])
      await query(`UPDATE lg_shipments SET waiting_on = 'you', next_step = 'Forwarder / acentadan durum maili geldi; Operasyon sekmesinden inceleyin' WHERE id = $1`, [s.id])
      n += 1
    }
  }
  return n
}

/**
 * Durum mailini OpenAI'ye okutur; mailde "oldu" denen adımları (henüz yoksa) zaman çizelgesine, tartı ve AWB numarasını boş alanlara işler.
 * Her adım "Mailden okundu" notuyla girer ve Operasyon'dan silinebilir. Müşteriye bildirim kendiliğinden gitmez.
 */
async function readOpsUpdate(orgId: string, userId: string | null, messageId: string): Promise<{ update: OpsUpdate; applied: string[]; cost_usd: number | null }> {
  const m = await queryOne<{ id: string; subject: string | null; from_email: string | null; body_text: string | null; shipment_id: string | null; ops_update: boolean; received_at: Date | null }>(
    'SELECT id, subject, from_email, body_text, shipment_id, ops_update, received_at FROM lg_mail_messages WHERE id = $1 AND org_id = $2', [messageId, orgId])
  if (!m) throw new HttpError(404, 'Mail bulunamadı')
  if (!m.ops_update || !m.shipment_id) throw new HttpError(409, 'Bu mail bir durum maili olarak eşleşmedi')
  if (!m.body_text) throw new HttpError(409, 'Mailin okunabilir içeriği yok')
  const received = m.received_at ? new Date(m.received_at) : new Date()
  const r = await llmJson(orgId, userId, m, 'ops_update', (model, opts) => buildOpsUpdateRequest(model, { ...m, received_at: received.toISOString() }, opts))
  const up = opsFromExtraction(r.parsed)
  const applied: string[] = []
  const have = new Set((await query<{ kind: string }>('SELECT kind FROM lg_milestones WHERE shipment_id = $1', [m.shipment_id])).map((x) => x.kind))
  for (const e of up.events) {
    if (have.has(e.kind)) continue
    await query('INSERT INTO lg_milestones (shipment_id, kind, occurred_at, note, created_by) VALUES ($1, $2, $3::timestamptz, $4, $5)',
      [m.shipment_id, e.kind, e.occurred_at ?? received.toISOString(), `Mailden okundu${e.note ? `: ${e.note}` : ''}`.slice(0, 300), userId])
    applied.push(e.kind)
  }
  // Tartı ve AWB numaraları yalnız boş alanlara yazılır.
  const b = await queryOne<{ mawb: string | null; hawb: string | null; weighed_pieces: number | null; weighed_gross_kg: string | null; weighed_chargeable_kg: string | null }>(
    'SELECT mawb, hawb, weighed_pieces, weighed_gross_kg, weighed_chargeable_kg FROM lg_bookings WHERE shipment_id = $1', [m.shipment_id])
  if (b) {
    const set: Record<string, unknown> = {}
    if (!b.mawb && up.mawb) set.mawb = up.mawb
    if (!b.hawb && up.hawb) set.hawb = up.hawb
    if (b.weighed_pieces == null && up.weighed_pieces != null) set.weighed_pieces = up.weighed_pieces
    if (b.weighed_gross_kg == null && up.weighed_gross_kg != null) set.weighed_gross_kg = up.weighed_gross_kg
    if (b.weighed_chargeable_kg == null && up.weighed_chargeable_kg != null) set.weighed_chargeable_kg = up.weighed_chargeable_kg
    const keys = Object.keys(set)
    if (keys.length) {
      await query(`UPDATE lg_bookings SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE shipment_id = $1`, [m.shipment_id, ...keys.map((k) => set[k])])
      applied.push(...keys)
    }
  }
  if (applied.some((k) => have.has(k) === false && (MILESTONE_LABEL as Record<string, string>)[k])) await syncFlow(m.shipment_id)
  await query('UPDATE lg_mail_messages SET ops_read = $2::jsonb, ops_read_at = now(), ops_applied = $3, extracted_at = now(), extracted_by = $4 WHERE id = $1', [m.id, JSON.stringify(up), applied, userId])
  const steps = applied.map((k) => (MILESTONE_LABEL as Record<string, string>)[k]).filter(Boolean)
  const next = up.question ? `Forwarder / acenta soruyor: ${up.question}`
    : steps.length ? `Mailden işlendi: ${steps.join(', ')}. Müşteriye durum bildirimi gönderin (Operasyon)`
    : `Durum maili okundu${up.summary ? `: ${up.summary}` : ''}`
  await query(`UPDATE lg_shipments SET waiting_on = 'you', next_step = $2 WHERE id = $1 AND stage NOT IN ('kapandi','iptal')`, [m.shipment_id, next.slice(0, 400)])
  console.log('[mail] durum maili okundu', m.id, JSON.stringify(applied), userId ? `yapan ${userId}` : 'otomatik')
  return { update: up, applied, cost_usd: r.cost_usd }
}

router.post('/messages/:id/read-ops', handle(async ({ user, req }) => {
  if (!UUID_RE.test(req.params.id ?? '')) throw new HttpError(400, 'Geçersiz kimlik')
  return readOpsUpdate(user.orgId, user.userId, req.params.id)
}))

router.get('/ops-updates', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  if (!UUID_RE.test(sid)) throw new HttpError(400, 'Geçersiz kimlik')
  await shipmentOf(user.orgId, sid)
  return { updates: await query<Row>(
    `SELECT id AS message_id, from_name, from_email, subject, received_at, body_preview AS preview, ops_read_at IS NOT NULL AS read, ops_read AS update, ops_applied AS applied, has_attachments
       FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND ops_update AND removed_at IS NULL ORDER BY received_at DESC NULLS LAST LIMIT 30`, [user.orgId, sid]) }
}))

// ── Hatırlatmalar: yanıt vermeyen forwarder / acentaya ya da teklife dönmeyen müşteriye ──
// Metin kısa ve sabittir; alıcıyı sunucu belirler. dry=true iken yalnız önizleme döner, mail gitmez.
async function reminderDraft(orgId: string, userId: string, b: Row) {
  const who = await queryOne<{ full_name: string; org_name: string }>('SELECT u.full_name, o.name AS org_name FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = $1', [userId])
  const sign = [who?.full_name, who?.org_name].filter(Boolean).join('\n')
  if (typeof b.quote_id === 'string' && UUID_RE.test(b.quote_id)) {
    const q = await queryOne<{ shipment_id: string; party_id: string; status: string; name: string; contacts: unknown; reference: string }>(
      `SELECT q.shipment_id, q.party_id, q.status, p.name, p.contacts, s.reference FROM lg_cost_quotes q JOIN lg_shipments s ON s.id = q.shipment_id JOIN lg_parties p ON p.id = q.party_id WHERE q.id = $1 AND s.org_id = $2`, [b.quote_id, orgId])
    if (!q) throw new HttpError(404, 'Maliyet kaydı bulunamadı')
    if (q.status !== 'requested') throw new HttpError(409, 'Bu sorgu artık yanıt beklemiyor')
    const orig = await queryOne<{ subject: string; body_text: string; sent_at: Date }>(
      `SELECT subject, body_text, sent_at FROM lg_mail_outbox WHERE org_id = $1 AND shipment_id = $2 AND party_id = $3 AND kind IN ('cost_request','dob_request') ORDER BY sent_at ASC LIMIT 1`, [orgId, q.shipment_id, q.party_id])
    if (!orig) throw new HttpError(409, 'Bu tarafa sistemden gönderilmiş bir sorgu yok; hatırlatma gönderilemiyor')
    const contacts = contactList(q.contacts)
    const emails = contactEmails(q.contacts)
    if (emails.length === 0) throw new HttpError(409, `${q.name} kaydında e-posta adresi yok`)
    const sent = new Date(orig.sent_at).toISOString().slice(0, 10).split('-').reverse().join('.')
    const body = personalizeGreeting(['Dear Sir/Madam,', '', `Kindly be reminded of our inquiry below, sent on ${sent}. We would appreciate your quotation at your earliest convenience.`, '', 'Best regards,', sign].join('\n'), contacts)
    return { kind: 'quote' as const, shipmentId: q.shipment_id, partyId: q.party_id, replyTo: null as (ReplySource | null), to: emails, name: q.name, subject: /^re:/i.test(orig.subject) ? orig.subject : `RE: ${orig.subject}`, body, quoted: orig.body_text }
  }
  if (typeof b.offer_id === 'string' && UUID_RE.test(b.offer_id)) {
    const o = await offerForSend(orgId, b.offer_id)
    if (o.status !== 'sent') throw new HttpError(409, 'Yalnız gönderilmiş ve yanıt bekleyen teklif için hatırlatma yapılır')
    const m = await requestMailOf(orgId, o.shipment_id)
    if (!m?.from_email) throw new HttpError(409, 'Bu işe bağlı bir müşteri maili yok')
    const sent = o.sent_at ? new Date(o.sent_at).toISOString().slice(0, 10).split('-').reverse().join('.') : ''
    const body = o.language === 'en'
      ? ['Dear Sir/Madam,', '', `Kindly be reminded of our quotation${sent ? ` sent on ${sent}` : ''} for ${o.reference}. We would appreciate your confirmation or comments so that we can proceed with the booking.`, '', 'Best regards,', sign].join('\n')
      : ['Merhaba,', '', `${o.reference} için${sent ? ` ${sent} tarihinde` : ''} ilettiğimiz teklifimizle ilgili dönüşünüzü rica ederiz. Onayınızla birlikte rezervasyonu başlatacağız.`, '', 'Saygılarımızla,', sign].join('\n')
    return { kind: 'offer' as const, shipmentId: o.shipment_id, partyId: null as string | null, replyTo: m as ReplySource, to: [m.from_email], name: m.from_name, subject: replySubject(m.subject, o.reference), body, quoted: null as string | null }
  }
  throw new HttpError(400, 'Girdi geçersiz')
}

router.post('/reminder', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const d = await reminderDraft(user.orgId, user.userId, b)
  const last = await queryOne<{ sent_at: Date }>(`SELECT sent_at FROM lg_mail_outbox WHERE org_id = $1 AND shipment_id = $2 AND kind = 'reminder' AND subject = $3 ORDER BY sent_at DESC LIMIT 1`, [user.orgId, d.shipmentId, d.subject])
  if (b.dry === true) return { sent: false, to: d.to, name: d.name, subject: d.subject, body: d.body, last_sent_at: last?.sent_at ?? null }
  const { token, account } = await accessTokenFor(user.orgId)
  if (d.replyTo) {
    const quoted = d.replyTo.body_text ? `<br><hr><div style="font-family:Calibri,Arial,sans-serif;font-size:10pt;color:#555">${quoteHeader(d.replyTo)}</div>${textToHtml(d.replyTo.body_text.slice(0, 20_000))}` : ''
    await graphWrite(token, 'POST', `/me/messages/${encodeURIComponent(d.replyTo.provider_message_id)}/reply`, { message: { subject: d.subject, body: { contentType: 'html', content: `${textToHtml(d.body)}${quoted}` } } })
  } else {
    const quoted = d.quoted ? `<br><hr>${textToHtml(d.quoted.slice(0, 10_000))}` : ''
    await graphWrite(token, 'POST', '/me/sendMail', { saveToSentItems: true, message: { subject: d.subject, body: { contentType: 'html', content: `${textToHtml(d.body)}${quoted}` }, toRecipients: d.to.map((address) => ({ emailAddress: { address } })) } })
  }
  await recordOutbox({ orgId: user.orgId, accountId: account.id, shipmentId: d.shipmentId, replyToId: d.replyTo?.id ?? null, partyId: d.partyId, kind: 'reminder', to: d.to.join(', '), subject: d.subject, body: d.body, userId: user.userId })
  console.log('[mail] hatırlatma gönderildi', d.kind, d.shipmentId, 'yapan', user.userId)
  return { sent: true, to: d.to, name: d.name, subject: d.subject, body: d.body, last_sent_at: new Date() }
}))

// ── Operasyon mailleri: durum bildirimi, toplama bildirimi, pre-alert, POD talebi ─────────────────────────────
// Metin ortak şablondan arayüzde üretilir, kullanıcı görür/düzeltir; alıcıyı HER ZAMAN sunucu belirler (istemciden adres alınmaz).
// Müşteriye gidenler talep zincirine yanıt olarak; acentaya/forwarder'a gidenler varsa onların son mailine yanıt, yoksa yeni mail olarak gider.

const OPS_KINDS = ['status_update', 'pre_alert', 'pod_request'] as const
type OpsKind = typeof OPS_KINDS[number]
type OpsTarget = 'customer' | 'dest_agent' | 'forwarder'
const opsTargetOf = (v: unknown): OpsTarget | null => (v === 'customer' || v === 'dest_agent' || v === 'forwarder' ? v : null)
const REPLY_COLS = 'id, subject, from_name, from_email, body_preview, body_text, received_at, cc_emails, provider_message_id, shipment_id, replied_at, removed_at'

async function opsRoute(orgId: string, shipmentId: string, target: OpsTarget) {
  const s = await shipmentOf(orgId, shipmentId)
  const a = await accountOf(orgId)
  const connected = !!a?.refresh_token_enc
  if (target === 'customer') {
    const m = await queryOne<ReplySource>(
      `SELECT ${REPLY_COLS} FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND quote_id IS NULL AND NOT booking_reply AND removed_at IS NULL
          AND COALESCE(from_email, '') !~* '^(postmaster|mailer-daemon)@' ORDER BY (offer_id IS NOT NULL) DESC, received_at DESC NULLS LAST LIMIT 1`, [orgId, s.id])
    const reason = !connected ? 'Posta kutusu bağlı değil' : !m?.from_email ? 'Bu işe bağlı bir müşteri maili yok; bildirim yanıt olarak gönderilemiyor' : null
    return { s, mail: m ?? null, party: null as { id: string; name: string; contacts: unknown } | null, name: m?.from_name ?? null, to: m?.from_email ? [m.from_email] : [], cc: m?.cc_emails ?? [], mode: 'reply' as 'reply' | 'new', reason, lang: guessLang(`${m?.subject ?? ''} ${m?.body_preview ?? ''}`) }
  }
  const party = await queryOne<{ id: string; name: string; contacts: unknown }>(
    target === 'dest_agent'
      ? `SELECT p.id, p.name, p.contacts FROM lg_parties p WHERE p.org_id = $1 AND p.id = COALESCE((SELECT dest_agent_party_id FROM lg_bookings WHERE shipment_id = $2),
           (SELECT party_id FROM lg_cost_quotes WHERE shipment_id = $2 AND kind IN ('dob','customs') AND selected ORDER BY updated_at DESC LIMIT 1))`
      : `SELECT p.id, p.name, p.contacts FROM lg_parties p WHERE p.org_id = $1 AND p.id = COALESCE((SELECT forwarder_party_id FROM lg_bookings WHERE shipment_id = $2),
           (SELECT party_id FROM lg_cost_quotes WHERE shipment_id = $2 AND kind = 'airfreight' AND selected ORDER BY updated_at DESC LIMIT 1))`, [orgId, s.id])
  const label = target === 'dest_agent' ? 'Varış acentası' : 'Forwarder'
  if (!party) return { s, mail: null, party: null, name: null, to: [] as string[], cc: [] as string[], mode: 'new' as 'reply' | 'new', reason: `${label} seçilmedi; Operasyon → Rezervasyon'dan seçin` }
  const emails = contactEmails(party.contacts)
  // Bu taraftan bu işe gelmiş son mail varsa aynı zincirde yanıtlanır.
  const m = emails.length ? await queryOne<ReplySource>(
    `SELECT ${REPLY_COLS} FROM lg_mail_messages WHERE org_id = $1 AND shipment_id = $2 AND removed_at IS NULL AND lower(from_email) = ANY($3::text[]) ORDER BY received_at DESC NULLS LAST LIMIT 1`, [orgId, s.id, emails]) : null
  const reason = !connected ? 'Posta kutusu bağlı değil' : emails.length === 0 ? `${party.name} kaydında e-posta adresi yok` : null
  return { s, mail: m ?? null, party, name: party.name, to: m?.from_email ? [m.from_email] : emails, cc: [] as string[], mode: (m ? 'reply' : 'new') as 'reply' | 'new', reason }
}

router.get('/ops-mail', handle(async ({ user, req }) => {
  const sid = typeof req.query.shipment_id === 'string' ? req.query.shipment_id : ''
  const target = opsTargetOf(req.query.target)
  if (!UUID_RE.test(sid) || !target) throw new HttpError(400, 'Girdi geçersiz')
  const r = await opsRoute(user.orgId, sid, target)
  const sent = await query<Row>(`SELECT kind, subject, to_email, sent_at FROM lg_mail_outbox WHERE org_id = $1 AND shipment_id = $2 AND kind = ANY($3::text[]) ORDER BY sent_at DESC LIMIT 30`, [user.orgId, sid, [...OPS_KINDS]])
  return { can_send: !r.reason, reason: r.reason, name: r.name, to: r.to, cc: r.cc, mode: r.mode, lang: 'lang' in r ? r.lang : 'en', reply_subject: r.mail ? replySubject(r.mail.subject, r.s.reference as string) : null, sent }
}))

router.post('/ops-mail/send', handle(async ({ user, req }) => {
  const b = (req.body ?? {}) as Row
  const sid = typeof b.shipment_id === 'string' ? b.shipment_id : ''
  const target = opsTargetOf(b.target)
  const kind = (OPS_KINDS as readonly string[]).includes(b.kind as string) ? b.kind as OpsKind : null
  if (!UUID_RE.test(sid) || !target || !kind) throw new HttpError(400, 'Girdi geçersiz')
  const v = validateReply({ subject: b.subject, body: b.body })
  if (v.ok === false) throw new HttpError(400, 'Girdi geçersiz', v.errors)
  const r = await opsRoute(user.orgId, sid, target)
  if (r.reason) throw new HttpError(409, r.reason)
  // Aynı bildirim ikinci kez gitmesin: aynı tür + aynı konu daha önce gönderildiyse sorulur.
  const dup = await queryOne(`SELECT 1 AS x FROM lg_mail_outbox WHERE org_id = $1 AND shipment_id = $2 AND kind = $3 AND subject = $4 LIMIT 1`, [user.orgId, sid, kind, v.subject])
  if (dup && b.again !== true) throw new HttpError(409, 'Bu bildirim daha önce gönderildi; yeniden göndermek için onaylayın', ['again'])
  // Ekler: yalnız bu işin maillerinden indirilmiş dosyalar; toplam 3 MB (Microsoft'un tek istekte kabul ettiği sınır).
  const attIds = Array.isArray(b.attachment_ids) ? [...new Set(b.attachment_ids.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))].slice(0, 8) : []
  const files = attIds.length ? await query<{ id: string; name: string; content_type: string | null; content: Buffer | null }>(
    `SELECT a.id, a.name, a.content_type, a.content FROM lg_mail_attachments a JOIN lg_mail_messages m ON m.id = a.message_id WHERE a.org_id = $1 AND m.shipment_id = $2 AND a.id = ANY($3::uuid[])`, [user.orgId, sid, attIds]) : []
  if (files.length !== attIds.length || files.some((f) => !f.content)) throw new HttpError(400, 'Seçilen dosyalardan biri bulunamadı ya da içeriği saklanmamış')
  if (files.reduce((s, f) => s + f.content!.length, 0) > 3 * 1024 * 1024) throw new HttpError(400, 'Eklerin toplamı 3 MB sınırını aşıyor', ['Daha az dosya seçin ya da büyük dosyayı kendi postanızdan gönderin'])
  const attachments = files.map((f) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: f.name, contentType: f.content_type ?? 'application/octet-stream', contentBytes: f.content!.toString('base64') }))
  const { token, account } = await accessTokenFor(user.orgId)
  let to = r.to.join(', ')
  let body = v.body
  if (r.mail) {
    const quoted = r.mail.body_text ? `<br><hr><div style="font-family:Calibri,Arial,sans-serif;font-size:10pt;color:#555">${quoteHeader(r.mail)}</div>${textToHtml(r.mail.body_text.slice(0, 20_000))}` : ''
    const replyAll = target === 'customer' && b.reply_all === true && r.cc.length > 0
    await graphWrite(token, 'POST', `/me/messages/${encodeURIComponent(r.mail.provider_message_id)}/${replyAll ? 'replyAll' : 'reply'}`, { message: { subject: v.subject, body: { contentType: 'html', content: `${textToHtml(body)}${quoted}` }, ...(attachments.length ? { attachments } : {}) } })
    if (replyAll) to = [...r.to, ...r.cc].join(', ')
  } else {
    body = personalizeGreeting(v.body, contactList(r.party!.contacts))
    await graphWrite(token, 'POST', '/me/sendMail', { saveToSentItems: true, message: { subject: v.subject, body: { contentType: 'html', content: textToHtml(body) }, toRecipients: r.to.map((address) => ({ emailAddress: { address } })), ...(attachments.length ? { attachments } : {}) } })
  }
  await recordOutbox({ orgId: user.orgId, accountId: account.id, shipmentId: sid, replyToId: r.mail?.id ?? null, partyId: r.party?.id ?? null, kind, to, subject: v.subject, body, userId: user.userId, attachment: files.length ? files.map((f) => f.name).join(', ').slice(0, 300) : null })
  console.log('[mail] operasyon maili gönderildi', r.s.reference, kind, target, 'yapan', user.userId)
  return { sent: true, to }
}))

export default router
