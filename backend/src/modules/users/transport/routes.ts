import {
  accountAccentSchema,
  diagnosticsAccessSchema,
  adminDashboardResponseSchema,
  adminUserParamsSchema,
  adminUsersQuerySchema,
  adminUsersResponseSchema,
  apiErrorSchema,
  updateProfileRequestSchema,
  updateProfileResponseSchema,
  updateUserRoleRequestSchema,
  updateUserRoleResponseSchema,
  welcomeClaimResponseSchema,
} from '@web-app-demo/contracts'
import { createRoute, OpenAPIHono } from '@hono/zod-openapi'
import type { MiddlewareHandler } from 'hono'

import { validationErrorHook } from '../../../http/errors'
import type { AuthHttpEnv } from '../../auth'
import type { UsersService } from '../application/users-service'
import type { createAccountAccents } from '../infrastructure/account-accents'
import { executeUsers } from './errors'

const errorContent = {
  'application/json': {
    schema: apiErrorSchema,
  },
}

const bearerSecurity = [{ BearerAuth: [] }]

const accentRoute = {
  path: '/me/accent',
  security: bearerSecurity,
  responses: {
    200: { content: { 'application/json': { schema: accountAccentSchema } }, description: 'Personal interface accent' },
    401: { content: errorContent, description: 'Authentication required' },
    422: { content: errorContent, description: 'Invalid accent' },
  },
} as const

const updateProfileRoute = createRoute({
  method: 'patch',
  path: '/me',
  security: bearerSecurity,
  request: {
    body: {
      content: {
        'application/json': {
          schema: updateProfileRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: updateProfileResponseSchema } },
      description: 'Updated current user profile',
    },
    422: { content: errorContent, description: 'Invalid payload' },
    401: { content: errorContent, description: 'Authentication required' },
    413: { content: errorContent, description: 'Request body is too large' },
    429: { content: errorContent, description: 'Too many requests' },
  },
})

const welcomeClaimRoute = createRoute({
  method: 'post',
  path: '/me/welcome/claim',
  security: bearerSecurity,
  responses: {
    200: {
      content: { 'application/json': { schema: welcomeClaimResponseSchema } },
      description: 'Atomically claim the current account welcome',
    },
    401: { content: errorContent, description: 'Authentication required' },
  },
})

const dashboardRoute = createRoute({
  method: 'get',
  path: '/dashboard',
  security: bearerSecurity,
  responses: {
    200: {
      content: { 'application/json': { schema: adminDashboardResponseSchema } },
      description: 'Administrator dashboard metrics',
    },
    401: { content: errorContent, description: 'Authentication required' },
    403: { content: errorContent, description: 'Administrator access required' },
  },
})

const listUsersRoute = createRoute({
  method: 'get',
  path: '/users',
  security: bearerSecurity,
  request: {
    query: adminUsersQuerySchema,
  },
  responses: {
    200: {
      content: { 'application/json': { schema: adminUsersResponseSchema } },
      description: 'Paginated users',
    },
    422: { content: errorContent, description: 'Invalid query' },
    401: { content: errorContent, description: 'Authentication required' },
    403: { content: errorContent, description: 'Administrator access required' },
    429: { content: errorContent, description: 'Too many requests' },
  },
})

const updateRoleRoute = createRoute({
  method: 'patch',
  path: '/users/{userId}/role',
  security: bearerSecurity,
  request: {
    params: adminUserParamsSchema,
    body: {
      content: {
        'application/json': {
          schema: updateUserRoleRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: updateUserRoleResponseSchema } },
      description: 'Updated user role',
    },
    422: { content: errorContent, description: 'Invalid payload' },
    401: { content: errorContent, description: 'Authentication required' },
    403: { content: errorContent, description: 'Administrator access required' },
    404: { content: errorContent, description: 'User not found' },
    409: { content: errorContent, description: 'Role update conflict' },
    413: { content: errorContent, description: 'Request body is too large' },
    429: { content: errorContent, description: 'Too many requests' },
  },
})

type CreateUsersRoutesOptions = {
  accents: ReturnType<typeof createAccountAccents>
  diagnosticsOwner: string | undefined
  adminUsersReadRateLimit: MiddlewareHandler<AuthHttpEnv>
  requireAdmin: MiddlewareHandler<AuthHttpEnv>
  requireAuth: MiddlewareHandler<AuthHttpEnv>
  service: UsersService
}

export function createUsersRoutes({
  accents,
  diagnosticsOwner,
  adminUsersReadRateLimit,
  requireAdmin,
  requireAuth,
  service,
}: CreateUsersRoutesOptions) {
  const userRoutes = new OpenAPIHono<AuthHttpEnv>({ defaultHook: validationErrorHook })
  const v1UserRoutes = new OpenAPIHono<AuthHttpEnv>({ defaultHook: validationErrorHook })
  const adminRoutes = new OpenAPIHono<AuthHttpEnv>({ defaultHook: validationErrorHook })

  userRoutes.use('*', requireAuth)
  userRoutes.openapi(createRoute({
    method: 'get',
    path: '/me/diagnostics',
    security: bearerSecurity,
    responses: {
      200: { content: { 'application/json': { schema: diagnosticsAccessSchema } }, description: 'Personal diagnostics permission' },
      401: { content: errorContent, description: 'Authentication required' },
    },
  }), (c) => {
    c.header('Cache-Control', 'private, no-store')
    return c.json({ userId: c.var.user.id, allowed: diagnosticsOwner === c.var.user.id }, 200)
  })
  userRoutes.openapi(createRoute({ ...accentRoute, method: 'get' }), async (c) => {
    c.header('Cache-Control', 'private, no-store')
    return c.json(await accents.read(c.var.user.id), 200)
  })
  userRoutes.openapi(createRoute({
    ...accentRoute,
    method: 'patch',
    request: { body: { required: true, content: { 'application/json': { schema: accountAccentSchema } } } },
  }), async (c) => {
    c.header('Cache-Control', 'private, no-store')
    return c.json(await accents.save(c.var.user.id, c.req.valid('json').accent), 200)
  })
  userRoutes.openapi(updateProfileRoute, async (c) => {
    const result = await executeUsers(() =>
      service.updateProfile(c.var.user, c.req.valid('json')),
    )
    return c.json(result, 200)
  })

  v1UserRoutes.use('/me/welcome/claim', requireAuth)
  v1UserRoutes.openapi(welcomeClaimRoute, async (c) => {
    return c.json(await service.claimWelcome(c.var.user), 200)
  })

  adminRoutes.use('*', requireAuth)
  adminRoutes.use('*', requireAdmin)
  adminRoutes.use('/users', adminUsersReadRateLimit)
  adminRoutes.openapi(dashboardRoute, async (c) => c.json(await service.dashboard(), 200))
  adminRoutes.openapi(listUsersRoute, async (c) => {
    return c.json(await service.listUsers(c.req.valid('query')), 200)
  })
  adminRoutes.openapi(updateRoleRoute, async (c) => {
    const result = await executeUsers(() =>
      service.updateRole(
        c.var.user,
        c.req.valid('param').userId,
        c.req.valid('json'),
      ),
    )
    return c.json(result, 200)
  })

  return { adminRoutes, userRoutes, v1UserRoutes }
}
