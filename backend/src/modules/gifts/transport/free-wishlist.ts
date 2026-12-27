import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { freeWishlistActionSchema, freeWishlistSchema, giftMetadataRequestSchema, type FreeList } from '@web-app-demo/contracts'
import type { DbClient } from '../../../db'
import { createFixedWindowRateLimit } from '../../../http/security'
import { AppError } from '../../../http/errors'
import type { GiftMetadataProvider } from '../application/ports'
import { normalizeImage } from '../infrastructure/gift-metadata'
import sharp from 'sharp'

const digest = (s: string) => createHash('sha256').update(s).digest('base64url')
const cookie = '__Host-wish'
const unavailable = () => new AppError(404, 'NOT_FOUND', 'Список недоступен')
const conflict = () => new AppError(409, 'CONFLICT', 'Список изменился. Обновите его.')
type Item = Omit<FreeList['items'][number], 'status'> & { holder: string | null }

async function thumbnail(value: string) {
  const clean = await normalizeImage(Buffer.from(value, 'base64'))
  const bytes = await sharp(clean).resize(360, 360, { fit: 'inside' }).webp({ quality: 72 }).toBuffer()
  if (bytes.length > 130_000) throw Error('Large image')
  return bytes.toString('base64')
}

/** Separate, short-lived lists. No member, family, media key or MAX identity is accepted here. */
export function freeWishlistRoutes(db: DbClient, origin: string, metadata: GiftMetadataProvider) {
  const routes = new Hono()
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    if (c.req.header('Origin') !== origin || !c.req.header('Content-Type')?.startsWith('application/json')) return c.body(null, 403)
    await next()
  })
  routes.use('*', bodyLimit({ maxSize: 190_000 }))
  routes.use('*', createFixedWindowRateLimit({ key: () => 'preview', max: 180, windowSeconds: 60, errorMessage: 'Попробуйте позже' }))
  routes.post('/metadata', createFixedWindowRateLimit({ key: () => 'shops', max: 12, windowSeconds: 60, errorMessage: 'Попробуйте позже' }), async c => {
    const input = giftMetadataRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 422)
    const result = await metadata.resolve(input.data.url)
    if (result.photo) result.photo.dataBase64 = await thumbnail(result.photo.dataBase64)
    return c.json(result)
  })
  routes.post('/list', async c => {
    const input = freeWishlistActionSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 422)
    const action = input.data
    const saved = c.req.header('Cookie')?.split(/;\s*/).find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1)
    const session = saved && /^[a-zA-Z0-9_-]{43}$/.test(saved) ? saved : randomBytes(32).toString('base64url')
    if (saved !== session) {
      if (action.action !== 'open') return c.body(null, 403)
      c.header('Set-Cookie', cookie + '=' + session + '; Path=/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax')
    }
    const ownerHash = digest('owner:' + session)
    const linkFor = (end: Date) => digest('read:' + session + ':' + end.toISOString())
    const link = 'link' in action ? action.link : undefined
    const now = new Date()
    if (action.action === 'add' && action.item.photo) {
      try { action.item.photo = await thumbnail(action.item.photo) } catch { return c.body(null, 422) }
    }
    const result = await db.$transaction(async tx => {
      const lists = tx.freeWishlist
      if (action.action === 'create') {
        await lists.deleteMany({ where: { expiresAt: { lte: now } } })
        const expiresAt = new Date(now.getTime() + 30 * 86400_000)
        const inserted = await lists.createMany({ data: [{ ownerHash, title: action.title, items: [],
          expiresAt, linkHash: digest(linkFor(expiresAt)) }], skipDuplicates: true })
        if (!inserted.count) throw conflict()
      }
      const row = await lists.findUnique({ where: link ? { linkHash: digest(link) } : { ownerHash } })
      if (!row || row.expiresAt <= now) {
        if (!link && action.action === 'open') return null
        throw unavailable()
      }
      const items = row.items as unknown as Item[]
      const holder = digest('guest:' + session + ':' + row.linkHash)
      if ('version' in action) {
        if (row.version !== action.version) throw conflict()
        const where = { ownerHash: row.ownerHash, version: row.version, linkHash: row.linkHash }
        if (action.action === 'close') {
          if (!(await lists.deleteMany({ where })).count) throw conflict()
          return null
        }
        if (action.action === 'add') {
          if (items.length >= 20 || items.some(i => i.url === action.item.url)) throw conflict()
          items.push({ ...action.item, id: randomUUID(), holder: null })
        } else {
          const index = items.findIndex(i => i.id === action.id)
          const item = items[index]
          if (!item) throw unavailable()
          if (action.action === 'remove') items.splice(index, 1)
          else {
            if (row.ownerHash === ownerHash || (action.action === 'reserve' ? item.holder !== null : item.holder !== holder)) throw conflict()
            item.holder = action.action === 'reserve' ? holder : null
          }
        }
        if (!(await lists.updateMany({ where, data: { items, version: { increment: 1 } } })).count) throw conflict()
        row.version++
      }
      return freeWishlistSchema.parse({
        title: row.title, expiresAt: row.expiresAt.toISOString(), version: row.version,
        ...(link ? {} : { link: linkFor(row.expiresAt) }),
        items: items.map(({ holder: by, ...item }) => ({ ...item, status: !by ? 'free' : by === holder ? 'mine' : 'taken' })),
      })
    })
    return c.json(result)
  })
  return routes
}
