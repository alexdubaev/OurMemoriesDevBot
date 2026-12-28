import { randomUUID } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { freeWishlistActionSchema, freeWishlistSchema, giftMetadataRequestSchema } from '@web-app-demo/contracts'
import type { DbClient } from '../../../db'
import { createFixedWindowRateLimit } from '../../../http/security'
import { AppError } from '../../../http/errors'
import type { PrismaTransactionClient } from '../../../idempotency'
import type { GiftEvents, GiftMetadataProvider } from '../application/ports'
import { digest, freeItems, ownerKey } from '../application/wishlist-items'
import { wishSession } from './wish-session'
import { publicEventRoutes } from './events'

const unavailable = () => new AppError(404, 'NOT_FOUND', 'Список недоступен')
const conflict = () => new AppError(409, 'CONFLICT', 'Список изменился. Обновите его.')

/** Separate lists. No member, family, media key or MAX identity is accepted here. */
export function freeWishlistRoutes(db: DbClient, origin: string, metadata: GiftMetadataProvider,
  clientKey: (c: Context) => string, thumbnail: (data: string) => Promise<string>, events: GiftEvents,
  lockFreeList: (tx: PrismaTransactionClient, ownerHash: string) => Promise<{
    ownerHash: string; linkHash: string; title: string; version: number; items: unknown; legacySeed: Date | null; expiresAt: Date
  } | null>) {
  const routes = new Hono()
  routes.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('X-Robots-Tag', 'noindex, nofollow')
    c.header('Referrer-Policy', 'no-referrer')
    if (c.req.header('Origin') !== origin || c.req.header('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return c.body(null, 403)
    await next()
  })
  routes.use('*', createFixedWindowRateLimit({ key: clientKey, max: 180, windowSeconds: 60, errorMessage: 'Попробуйте позже' }))
  routes.route('/', publicEventRoutes(events))
  routes.use('*', bodyLimit({ maxSize: 190_000 }))
  let activeMetadataRequests = 0
  routes.post('/metadata', createFixedWindowRateLimit({ key: clientKey, max: 12, windowSeconds: 60, errorMessage: 'Попробуйте позже' }), async c => {
    const input = giftMetadataRequestSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 422)
    if (activeMetadataRequests >= 2) return c.body(null, 429)
    activeMetadataRequests++
    try {
      const result = await metadata.resolve(input.data.url)
      if (result.photo) result.photo.dataBase64 = await thumbnail(result.photo.dataBase64)
      return c.json(result)
    } finally { activeMetadataRequests-- }
  })
  routes.post('/list', async c => {
    const input = freeWishlistActionSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 422)
    const action = input.data
    const session = wishSession(c, action.action === 'open')
    if (!session) return c.body(null, 403)
    const ownerHash = ownerKey(session)
    const linkFor = (end: Date) => digest('read:' + session + ':' + end.toISOString())
    const link = 'link' in action ? action.link : undefined
    if (action.action === 'add' && action.item.photo) {
      try { action.item.photo = await thumbnail(action.item.photo) } catch { return c.body(null, 422) }
    }
    const result = await db.$transaction(async tx => {
      const lists = tx.freeWishlist
      if (action.action === 'create') {
        // Distant compatibility date, also the immutable seed legacy clients use.
        const expiresAt = new Date()
        expiresAt.setUTCFullYear(expiresAt.getUTCFullYear() + 7000)
        const inserted = await lists.createMany({ data: [{ ownerHash, title: action.title, items: [],
          expiresAt, linkHash: digest(linkFor(expiresAt)) }], skipDuplicates: true })
        if (!inserted.count) throw conflict()
      }
      const target = link ? (await lists.findUnique({ where: { linkHash: digest(link) }, select: { ownerHash: true } }))?.ownerHash : ownerHash
      const row = target && await lockFreeList(tx, target)
      if (!row || (link && row.linkHash !== digest(link))) {
        if (!link && action.action === 'open') return null
        throw unavailable()
      }
      if (!link && row.linkHash.startsWith('expired:')) {
        row.legacySeed = new Date()
        row.linkHash = digest(linkFor(row.legacySeed))
        await lists.update({ where: { ownerHash }, data: { legacySeed: row.legacySeed, linkHash: row.linkHash } })
      }
      const items = freeItems(row)
      const occupied = new Set((await tx.giftPlan.findMany({
        where: { ownerHash: row.ownerHash, OR: [{ pledges: { some: {} } }, { purchasedAt: { not: null } }] },
        select: { giftId: true },
      })).map(p => p.giftId))
      const holder = digest('guest:' + session + ':' + row.linkHash)
      if ('version' in action) {
        if (row.version !== action.version) throw conflict()
        const where = { ownerHash: row.ownerHash, version: row.version, linkHash: row.linkHash }
        if (action.action === 'close') {
          if (occupied.size || items.some(item => item.holder)) {
            throw new AppError(409, 'CONFLICT', 'Сначала завершите договорённости по подаркам.')
          }
          if (!(await lists.deleteMany({ where })).count) throw conflict()
          return null
        }
        if (action.action === 'add') {
          if (items.some(i => i.url === action.item.url)) throw conflict()
          items.push({ ...action.item, id: randomUUID(), holder: null })
        } else {
          const index = items.findIndex(i => i.id === action.id)
          const item = items[index]
          if (!item) throw unavailable()
          if (occupied.has(item.id)) throw conflict()
          if (action.action === 'remove') {
            if (item.holder) throw conflict()
            await tx.giftPlan.deleteMany({ where: { giftId: item.id, ownerHash } })
            items.splice(index, 1)
          } else if (action.action === 'reserve') {
            if (row.ownerHash === ownerHash || item.holder !== null) throw conflict()
            item.holder = holder
          } else {
            // A guest may lose the original cookie or link. The list owner can
            // then release this booking explicitly, never as part of closing.
            if (!item.holder || (item.holder !== holder && row.ownerHash !== ownerHash)) throw conflict()
            item.holder = null
          }
        }
        if (!(await lists.updateMany({ where, data: { items, version: { increment: 1 } } })).count) throw conflict()
        row.version++
      }
      const paged = action.action === 'open' && (action.cursor || action.limit)
      const start = action.action === 'open' && action.cursor ? items.findIndex(i => i.id === action.cursor) + 1 : 0
      if (action.action === 'open' && action.cursor && !start) throw conflict()
      const page = paged && action.action === 'open' ? items.slice(start, start + (action.limit ?? 30)) : items
      return freeWishlistSchema.parse({
        title: row.title, expiresAt: row.expiresAt.toISOString(), version: row.version,
        ...(!link || (action.action === 'cancel' && row.ownerHash === ownerHash)
          ? { link: linkFor(row.legacySeed ?? row.expiresAt) } : {}),
        ...(paged ? { nextCursor: start + page.length < items.length ? page.at(-1)?.id : null } : {}),
        items: page.map(({ holder: by, priority, ...item }) => ({
          ...item, ...(paged ? { priority: priority ?? 'normal' } : {}),
          status: occupied.has(item.id) ? 'taken' : !by ? 'free' : by === holder ? 'mine' : 'taken',
        })),
      })
    })
    return c.json(result)
  })
  return routes
}
