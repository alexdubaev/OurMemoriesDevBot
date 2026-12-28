import { createRoute, OpenAPIHono } from '@hono/zod-openapi'
import type { MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import {
  apiErrorSchema,
  giftShareCreatedSchema,
  giftSharesResponseSchema,
  guestGiftsResponseSchema,
  guestReservationRequestSchema,
  createGiftRequestSchema,
  deleteGiftHeadersSchema,
  giftListResponseSchema,
  giftMetadataRequestSchema,
  giftMetadataResponseSchema,
  giftMutationResponseSchema,
  giftParamsSchema,
  giftsParamsSchema,
  giftVersionRequestSchema,
  idempotencyKeyHeadersSchema,
  updateGiftRequestSchema,
} from '@web-app-demo/contracts'
import { z, type ZodType } from 'zod'
import type { GiftSharing } from '../application/ports'
import { AppError, errorResponse, requestIdFrom, validationErrorHook } from '../../../http/errors'
import { createFixedWindowRateLimit } from '../../../http/security'
import type { AuthHttpEnv } from '../../auth'
import type { GiftService } from '../application/gift-service'
import { executeGift } from './errors'
import { ownerFromCookie } from './wish-session'

const json = <Schema extends ZodType>(schema: Schema) => ({ 'application/json': { schema } })
const errors = {
  401: { content: json(apiErrorSchema), description: 'Session required' },
  403: { content: json(apiErrorSchema), description: 'Family role does not allow this action' },
  404: { content: json(apiErrorSchema), description: 'Family or gift is unavailable' },
  409: { content: json(apiErrorSchema), description: 'Reservation, version or idempotency conflict' },
  413: { content: json(apiErrorSchema), description: 'Body too large' },
  422: { content: json(apiErrorSchema), description: 'Invalid input or unusable photo' },
  429: { content: json(apiErrorSchema), description: 'Rate limit' },
} as const
const security = [{ BearerAuth: [] }]
const listPath = '/families/{familyId}/gifts'
const giftPath = `${listPath}/{giftId}`
const metadataPath = `${listPath}/metadata`
const mutation = { content: json(giftMutationResponseSchema), description: 'Fresh gift' }
const versionBody = { body: { content: json(giftVersionRequestSchema), required: true } }

const list = createRoute({
  method: 'get', path: listPath, security,
  request: { params: giftsParamsSchema },
  responses: { ...errors, 200: { content: json(giftListResponseSchema), description: 'Family gift list' } },
})
const metadata = createRoute({
  method: 'post', path: metadataPath, security,
  request: { params: giftsParamsSchema, body: { content: json(giftMetadataRequestSchema), required: true } },
  responses: { ...errors, 200: { content: json(giftMetadataResponseSchema), description: 'Bounded product metadata' } },
})
const create = createRoute({
  method: 'post', path: listPath, security,
  request: {
    params: giftsParamsSchema,
    headers: idempotencyKeyHeadersSchema,
    body: { content: json(createGiftRequestSchema), required: true },
  },
  responses: { ...errors, 200: { ...mutation, description: 'Idempotent replay' }, 201: { ...mutation, description: 'Created gift' } },
})
const update = createRoute({
  method: 'patch', path: giftPath, security,
  request: { params: giftParamsSchema, body: { content: json(updateGiftRequestSchema), required: true } },
  responses: { ...errors, 200: mutation },
})
const remove = createRoute({
  method: 'delete', path: giftPath, security,
  request: { params: giftParamsSchema, headers: deleteGiftHeadersSchema },
  responses: { ...errors, 204: { description: 'Gift, its reservation and its photo are removed' } },
})
const reserve = createRoute({
  method: 'post', path: `${giftPath}/reservation`, security,
  request: { params: giftParamsSchema, ...versionBody },
  responses: { ...errors, 200: mutation },
})
const cancelReservation = createRoute({
  method: 'delete', path: `${giftPath}/reservation`, security,
  request: { params: giftParamsSchema, ...versionBody },
  responses: { ...errors, 200: mutation },
})
const markBought = createRoute({
  method: 'post', path: `${giftPath}/purchase`, security,
  request: { params: giftParamsSchema, ...versionBody },
  responses: { ...errors, 200: mutation },
})
const unmarkBought = createRoute({
  method: 'delete', path: `${giftPath}/purchase`, security,
  request: { params: giftParamsSchema, ...versionBody },
  responses: { ...errors, 200: mutation },
})

/** Gift lists and their reservations are family-private; no shared cache may keep them. */
export const giftPrivacyMiddleware: MiddlewareHandler = async (c, next) => {
  if (/^\/api\/v1\/(?:families\/[^/]+\/gifts|gift-guest)(?:\/|$)/.test(c.req.path))
    c.header('Cache-Control', 'private, no-store')
  await next()
}

export function createGiftRoutes({
  wishlistEventsEnabled = false,
  requireAuth,
  service,
  sharing,
  metadataRateLimitMax = 12,
}: {
  requireAuth: MiddlewareHandler<AuthHttpEnv>
  wishlistEventsEnabled?: boolean
  sharing: GiftSharing
  service: GiftService
  metadataRateLimitMax?: number
}) {
  const routes = new OpenAPIHono<AuthHttpEnv>({ defaultHook: validationErrorHook })
  const limit = bodyLimit({
    maxSize: 16 * 1024,
    onError: (c) => c.json(errorResponse('BAD_REQUEST', 'Слишком большой запрос', requestIdFrom(c)), 413),
  })
  for (const path of ['/gift-guest/*', '/families/:familyId/gifts', '/families/:familyId/gifts/*']) {
    routes.use(path, requireAuth)
    routes.use(path, limit)
  }
  const metadataRateLimit = createFixedWindowRateLimit<AuthHttpEnv>({
    errorMessage: 'Слишком много запросов к данным магазина. Попробуйте позже',
    key: (c) => c.var.user.id,
    max: metadataRateLimitMax,
    windowSeconds: 300,
  })
  let activeMetadataRequests = 0
  routes.use('/families/:familyId/gifts/metadata', metadataRateLimit)
  routes.use('/families/:familyId/gifts/metadata', async (c, next) => {
    if (activeMetadataRequests >= 2) {
      return c.json(errorResponse('RATE_LIMITED', 'Слишком много запросов к данным магазина. Попробуйте позже', requestIdFrom(c)), 429)
    }
    activeMetadataRequests += 1
    try { await next() } finally { activeMetadataRequests -= 1 }
  })
  const scope = (user: AuthHttpEnv['Variables']['user'], familyId: string) => ({
    principal: { userId: user.id, sessionId: user.sessionId },
    familyId,
  })

  const shareChild = z.object({ childId: z.uuid().optional() }).strict()
  const sharePath = '/families/{familyId}/gifts/shares'
  routes.openapi(createRoute({
    method: 'get', path: sharePath, security, request: { params: giftsParamsSchema, query: shareChild },
    responses: { ...errors, 200: { content: json(giftSharesResponseSchema), description: 'Owner access list' } },
  }), async (c) => c.json(await executeGift(() => sharing.list(scope(c.var.user, c.req.valid('param').familyId), c.req.valid('query').childId)), 200))
  routes.openapi(createRoute({
    method: 'post', path: sharePath, security,
    request: { params: giftsParamsSchema, body: { content: json(shareChild.extend({ group: z.boolean().optional() })), required: true } },
    responses: { ...errors, 201: { content: json(giftShareCreatedSchema), description: 'Personal or group invitation' } },
  }), async (c) => c.json(await executeGift(() => sharing.create(scope(c.var.user, c.req.valid('param').familyId), c.req.valid('json').childId, c.req.valid('json').group)), 201))
  routes.openapi(createRoute({
    method: 'delete', path: '/families/{familyId}/gifts/shares/{shareId}', security,
    request: { params: giftsParamsSchema.extend({ shareId: z.uuid() }) },
    responses: { ...errors, 204: { description: 'Access revoked' } },
  }), async (c) => {
    const { familyId, shareId } = c.req.valid('param')
    await executeGift(() => sharing.revoke(scope(c.var.user, familyId), shareId))
    return c.body(null, 204)
  })

  const maxIdentity = (user: AuthHttpEnv['Variables']['user']) => {
    if (user.externalIdentity?.provider !== 'max') throw new AppError(403, 'ROLE_FORBIDDEN', 'Откройте ссылку в MAX')
    return user.externalIdentity.id
  }
  if (wishlistEventsEnabled) routes.openapi(createRoute({
    method: 'post', path: '/gift-guest/preview', security,
    request: { body: { content: json(giftShareCreatedSchema.extend({ giftId: z.uuid() })), required: true } },
    responses: { ...errors, 200: { description: 'Gift preview only', content: { 'image/webp': { schema: z.string() } } } },
  }), async (c) => {
    const { token, giftId } = c.req.valid('json')
    const body = await executeGift(() => sharing.preview(maxIdentity(c.var.user), token, giftId))
    return c.body(body, 200, { 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-store' })
  })
  const guestResponses = { ...errors, 200: { content: json(guestGiftsResponseSchema), description: 'Guest list' } }
  routes.openapi(createRoute({
    method: 'post', path: '/gift-guest/open', security, responses: guestResponses,
    request: { body: { content: json(giftShareCreatedSchema), required: true } },
  }), async (c) => c.json(await executeGift(() => sharing.visit(maxIdentity(c.var.user), c.req.valid('json').token)), 200))
  for (const action of ['reserve', 'cancel'] as const) {
    routes.openapi(createRoute({
      method: 'post', path: `/gift-guest/${action}`, security, responses: guestResponses,
      request: { body: { content: json(guestReservationRequestSchema), required: true } },
    }), async (c) => {
      const { token, giftId, expectedVersion } = c.req.valid('json')
      return c.json(await executeGift(() => sharing.visit(maxIdentity(c.var.user), token, { action, giftId, expectedVersion })), 200)
    })
  }

  routes.openapi(list, async (c) =>
    c.json(await executeGift(() => service.list(scope(c.var.user, c.req.valid('param').familyId))), 200))
  routes.openapi(metadata, async (c) => {
    const p = c.req.valid('param')
    const result = await executeGift(() => service.metadata(scope(c.var.user, p.familyId), c.req.valid('json').url))
    return c.json(result, 200)
  })
  routes.openapi(create, async (c) => {
    const result = await executeGift(() => service.create(
      scope(c.var.user, c.req.valid('param').familyId),
      c.req.valid('json'),
      c.req.valid('header')['idempotency-key'],
      wishlistEventsEnabled ? ownerFromCookie(c) : undefined,
    ))
    return c.json({ gift: result.gift }, result.replayed ? 200 : 201)
  })
  routes.openapi(update, async (c) => {
    const p = c.req.valid('param')
    const gift = await executeGift(() => service.update(scope(c.var.user, p.familyId), p.giftId, c.req.valid('json')))
    return c.json({ gift }, 200)
  })
  routes.openapi(remove, async (c) => {
    const p = c.req.valid('param')
    await executeGift(() => service.remove(scope(c.var.user, p.familyId), p.giftId, c.req.valid('header')['if-match']))
    return c.body(null, 204)
  })
  routes.openapi(reserve, async (c) => {
    const p = c.req.valid('param')
    const gift = await executeGift(() => service.reserve(scope(c.var.user, p.familyId), p.giftId, c.req.valid('json').expectedVersion))
    return c.json({ gift }, 200)
  })
  routes.openapi(cancelReservation, async (c) => {
    const p = c.req.valid('param')
    const gift = await executeGift(() =>
      service.cancelReservation(scope(c.var.user, p.familyId), p.giftId, c.req.valid('json').expectedVersion))
    return c.json({ gift }, 200)
  })
  routes.openapi(markBought, async (c) => {
    const p = c.req.valid('param')
    const gift = await executeGift(() => service.markBought(scope(c.var.user, p.familyId), p.giftId, c.req.valid('json').expectedVersion))
    return c.json({ gift }, 200)
  })
  routes.openapi(unmarkBought, async (c) => {
    const p = c.req.valid('param')
    const gift = await executeGift(() => service.unmarkBought(scope(c.var.user, p.familyId), p.giftId, c.req.valid('json').expectedVersion))
    return c.json({ gift }, 200)
  })
  return routes
}
