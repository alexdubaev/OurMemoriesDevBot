import { randomUUID } from 'node:crypto'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { introActionSchema, introDraftSchema, wishlistMetricSchema } from '@web-app-demo/contracts'
import type { DbClient } from '../../../db'
import { createFixedWindowRateLimit } from '../../../http/security'
import type { PrivateStorage } from '../../../storage'
import type { AuthHttpEnv } from '../../auth'
import type { FamilyAccess } from '../../families'
import { executeMemory } from '../../memories'
import { introduction } from '../application/introduction'
import { introductionReport, metric } from '../application/intro-metrics'

export function introductionRoutes(db: DbClient, access: FamilyAccess, auth: MiddlewareHandler<AuthHttpEnv>,
  admin: MiddlewareHandler<AuthHttpEnv>, origin: string, storage: PrivateStorage, clientKey: (c: Context) => string) {
  const routes = new Hono<AuthHttpEnv>()
  const respond = introduction(db, access)
  routes.post('/max/intro', auth, async c => {
    c.header('Cache-Control', 'private, no-store')
    const user = c.var.user
    if (user.externalIdentity?.provider !== 'max' || c.req.header('Origin') !== origin) return c.body(null, 403)
    const input = introActionSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 422)
    return c.json(await executeMemory(() => respond({ userId: user.id, sessionId: user.sessionId }, input.data)))
  })
  // A pending upload has no family-readable URL. Only this uploader's current review turn can fetch it.
  routes.get('/max/intro/attachment', auth, async c => {
    c.header('Cache-Control', 'private, no-store')
    const userId = c.var.user.id
    if (c.var.user.externalIdentity?.provider !== 'max') return c.body(null, 403)
    const row = await db.maxIntroduction.findUnique({ where: { userId } })
    if (!row || row.turn !== c.req.header('If-Match')) return c.body(null, 404)
    const draft = introDraftSchema.strip().parse(row.draft)
    if (draft.phase !== 'review' || !draft.attachment || !draft.familyId || !draft.epoch || !draft.childId) return c.body(null, 404)
    const media = await db.mediaAsset.findFirst({ where: {
      id: draft.attachment.mediaId, familyId: draft.familyId, uploaderId: userId, mediaKind: draft.attachment.kind,
      purpose: 'memory', sourceKind: 'upload', originalStatus: 'stored', deletedAt: null, memories: { none: {} }, albumPhoto: { is: null },
      family: { status: 'active', children: { some: { id: draft.childId, deletedAt: null } },
        members: { some: { userId, revokedAt: null, role: 'full', membershipEpoch: draft.epoch } } },
    }, select: { originalKey: true, verifiedMime: true } })
    if (!media?.verifiedMime || !/^(image\/(png|webp|jpeg)|audio\/(ogg|opus|webm|mp4))$/.test(media.verifiedMime)) return c.body(null, 404)
    const object = await storage.readObject({ key: media.originalKey })
    if (!object) return c.body(null, 404)
    c.header('Content-Type', media.verifiedMime)
    c.header('Cross-Origin-Resource-Policy', 'same-origin')
    return c.body(object.body)
  })
  routes.get('/max/intro/report', auth, admin, async c => {
    c.header('Cache-Control', 'private, no-store')
    return c.json(await introductionReport(db))
  })
  routes.post('/free-wishlist/metrics', bodyLimit({ maxSize: 128 }),
    createFixedWindowRateLimit({ key: clientKey, max: 180, windowSeconds: 60, errorMessage: 'Попробуйте позже' }), async c => {
      c.header('Cache-Control', 'private, no-store')
      if (c.req.header('Origin') !== origin || c.req.header('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return c.body(null, 403)
      const input = wishlistMetricSchema.safeParse(await c.req.json().catch(() => null))
      if (!input.success) return c.body(null, 422)
      const id = c.req.header('Cookie')?.match(/(?:^|;\s*)__Host-metric=([a-f0-9-]{36})(?:;|$)/)?.[1]
      const actor = id ?? randomUUID()
      if (!id) c.header('Set-Cookie', '__Host-metric=' + actor + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=2678400')
      await metric(db, 'visitor:' + actor, input.data)
      return c.body(null, 204)
    })
  return routes
}
