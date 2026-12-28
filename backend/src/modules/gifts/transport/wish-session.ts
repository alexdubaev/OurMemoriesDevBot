import { randomBytes } from 'node:crypto'
import type { Context } from 'hono'
import { ownerKey } from '../application/wishlist-items'

const cookie = '__Host-wish'

function readSession(c: Context) {
  const saved = c.req.header('Cookie')?.split(/;\s*/).find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1)
  return saved && /^[a-zA-Z0-9_-]{43}$/.test(saved) ? saved : undefined
}

export function ownerFromCookie(c: Context) {
  const session = readSession(c)
  return session && ownerKey(session)
}

export function wishSession(c: Context, create: boolean) {
  const session = readSession(c) ?? (create ? randomBytes(32).toString('base64url') : undefined)
  if (session) c.header('Set-Cookie', cookie + '=' + session + '; Path=/; Max-Age=34560000; Secure; HttpOnly; SameSite=Lax')
  return session
}
