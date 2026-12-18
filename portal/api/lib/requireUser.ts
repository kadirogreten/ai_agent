import type { Request } from 'express'
import { jwtSecret, verifyToken } from './auth.js'
import { queryOne } from './db.js'

export class HttpError extends Error {
  constructor(public status: number, message: string, public details?: string[]) { super(message) }
}

export type AuthedUser = { userId: string; orgId: string; role: 'admin' | 'member'; email: string; fullName: string }

/**
 * Authorization: Bearer <token> başlığını doğrular.
 * Token geçerli olsa bile kullanıcı her istekte veritabanından okunur:
 * devre dışı bırakılan kullanıcı token süresi dolmadan da erişemez.
 */
export async function requireUser(req: Request): Promise<AuthedUser> {
  const auth = req.headers.authorization
  if (!auth?.startsWith('Bearer ')) throw new HttpError(401, 'Oturum gerekli')
  const claims = verifyToken(auth.slice(7), jwtSecret())
  if (!claims) throw new HttpError(401, 'Oturum geçersiz veya süresi dolmuş')
  const u = await queryOne<{ id: string; org_id: string; role: 'admin' | 'member'; email: string; full_name: string }>(
    'SELECT id, org_id, role, email, full_name FROM users WHERE id = $1 AND is_active', [claims.sub])
  if (!u) throw new HttpError(401, 'Oturum geçersiz veya süresi dolmuş')
  return { userId: u.id, orgId: u.org_id, role: u.role, email: u.email, fullName: u.full_name }
}
