import { Hono, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { giftEventActionSchema, giftInvitationActionSchema, giftsParamsSchema } from '@web-app-demo/contracts'
import { createFixedWindowRateLimit } from '../../../http/security'
import type { AuthHttpEnv } from '../../auth'
import type { FamilyAccess } from '../../families'
import type { GiftEvents } from '../application/ports'
import { executeGift } from './errors'
import { wishSession } from './wish-session'

const editLimit = bodyLimit({ maxSize: 2 * 1024 * 1024 })

export function publicEventRoutes(events: GiftEvents) {
  const routes = new Hono()
  routes.post('/events', editLimit, async c => {
    const input = giftEventActionSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success || input.data.childId) return c.body(null, 422)
    const session = wishSession(c, false)
    if (!session) return c.body(null, 404)
    return c.json(await executeGift(() => events.manage({ session }, input.data)))
  })
  routes.post('/invitation', bodyLimit({ maxSize: 4096 }), async c => {
    const input = giftInvitationActionSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.body(null, 422)
    const session = wishSession(c, input.data.action === 'open')
    if (!session) return c.body(null, 403)
    return c.json(await executeGift(() => events.visit(session, input.data)))
  })
  return routes
}

export function familyEventRoutes(events: GiftEvents, access: FamilyAccess, requireAuth: MiddlewareHandler<AuthHttpEnv>, secret: string) {
  const routes = new Hono<AuthHttpEnv>()
  const rate = createFixedWindowRateLimit<AuthHttpEnv>({
    key: c => c.var.user.id, max: 180, windowSeconds: 60, errorMessage: 'Попробуйте позже',
  })
  routes.post('/gift-events/:familyId', requireAuth, rate, editLimit, async c => {
    c.header('Cache-Control', 'private, no-store')
    const params = giftsParamsSchema.safeParse(c.req.param())
    const input = giftEventActionSchema.safeParse(await c.req.json().catch(() => null))
    if (!params.success || !input.success || !input.data.childId) return c.body(null, 422)
    const { id: userId, sessionId } = c.var.user
    const scope = { familyId: params.data.familyId, principal: { userId, sessionId } }
    return c.json(await executeGift(() => events.manage({ scope, access, secret }, input.data)))
  })
  return routes
}
