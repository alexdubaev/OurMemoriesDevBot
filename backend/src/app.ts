// Must run before imports that construct schemas. Keep the auto-compile side effect backend-only:
// browser runtimes should not invoke eval-like code generation.
import 'zod/compile'

import { OpenAPIHono } from '@hono/zod-openapi'
import type { Context } from 'hono'
import { cors } from 'hono/cors'
import { secureHeaders } from 'hono/secure-headers'

import { createBackgroundTasks, type TaskDeferrer } from './background-tasks'
import type { DbClient } from './db'
import { disabledEmailDelivery, type EmailDelivery } from './email'
import type { AppEnv } from './env'
import { createPrismaIdempotencyExecutor } from './idempotency'
import {
  createRequestContext,
  errorResponse,
  handleError,
  requestIdFrom,
  validationErrorHook,
} from './http/errors'
import { createReadinessProbe } from './http/readiness'
import { clientAddress, createAuthSecurity, createFixedWindowRateLimit } from './http/security'
import { createAuthModule, type AuthHttpEnv } from './modules/auth'
import { createFamiliesModule } from './modules/families'
import { introductionRoutes, questionRoutes } from './modules/max'
import { freeWishlistRoutes, createGiftMetadataProvider, createGiftsModule, giftPrivacyMiddleware, type GiftMetadataProvider } from './modules/gifts'
import { photoBookRoutes } from './modules/photobooks'
import { createAlbumsModule } from './modules/albums'
import { commentPrivacyMiddleware, createMediaMemoryCatalog, createMemoriesModule } from './modules/memories'
import { createMediaModule, type MaxVideoPlayback } from './modules/media'
import { createUploadsModule } from './modules/uploads'
import { createUsersModule } from './modules/users'
import { createControlModule } from './modules/control'
import {
  apiCorsAllowedHeaders,
  browserUploadExposedHeaders,
  createPrivateStorage,
  type PrivateStorageRuntime,
} from './storage'

type CreateAppOptions = {
  previewTools?: boolean
  backgroundTasks?: TaskDeferrer
  emailDelivery?: EmailDelivery
  env: AppEnv
  prisma: DbClient
  /**
   * Storage is never absent: the filesystem driver always works. Injectable so tests can point
   * it at a temporary directory instead of the configured root.
   */
  privateStorage?: PrivateStorageRuntime
  /** Test-only compatibility for legacy auth regression suites; production rejects it. */
  legacyPasswordAuthForTests?: boolean
  telegramRoutes?: import('hono').Hono | null
  maxRoutes?: import('hono').Hono | null
  maxVideoPlayback?: MaxVideoPlayback
  giftMetadataProvider?: GiftMetadataProvider
}

export function createApp({
  previewTools = false,
  backgroundTasks = createBackgroundTasks(),
  emailDelivery = disabledEmailDelivery,
  env,
  prisma,
  privateStorage,
  legacyPasswordAuthForTests = false,
  telegramRoutes = null,
  maxRoutes = null,
  maxVideoPlayback,
  giftMetadataProvider,
}: CreateAppOptions) {
  if (legacyPasswordAuthForTests && env.NODE_ENV === 'production') {
    throw new Error('Legacy password auth test routes cannot be mounted in production')
  }
  // Product endpoints use the configured deployment identity, never request headers
  // or an auth shortcut. The TEST harness remains opt-in and refuses a live runtime.
  if (previewTools && (env.NODE_ENV !== 'test' || env.MAX_ENABLED || env.WEBAPP_ORIGIN !== 'https://test.memoly.ru')) {
    throw Error('Expected isolated TEST')
  }
  const liveApp = (env.NODE_ENV === 'production' || env.NODE_ENV === 'staging') &&
    env.COOKIE_SECURE && env.MAX_ENABLED && env.WEBAPP_ORIGIN === 'https://app.memoly.ru' &&
    env.CORS_ORIGINS.includes(env.WEBAPP_ORIGIN)
  if (liveApp && legacyPasswordAuthForTests) throw Error('Test login is unavailable on the live app')
  const productOrigin = liveApp || previewTools ? env.WEBAPP_ORIGIN : undefined
  const storage = privateStorage ?? createPrivateStorage(env)
  const idempotencyExecutor = createPrismaIdempotencyExecutor(prisma)
  const auth = createAuthModule({ db: prisma, emailDelivery, env, legacyPasswordAuthForTests })
  const families = createFamiliesModule({
    introductionEnabled: Boolean(productOrigin),
    db: prisma,
    idempotencyExecutor,
    idempotencySecret: env.JWT_SECRET,
    familyQuotaBytes: env.MEDIA_FAMILY_QUOTA_BYTES,
    multiFamilyActivation: env.MULTI_FAMILY_ACTIVATION,
    requireAuth: auth.requireAuth,
  })
  const media = createMediaModule({ db: prisma, env, familyAccess: families.access,
    authenticateMediaAccess: auth.authenticateMediaAccess, requireAuth: auth.requireAuth, storage: storage.storage, maxVideoPlayback })
  const memories = createMemoriesModule({
    db: prisma,
    idempotencyExecutor,
    familyAccess: families.access,
    idempotencySecret: env.JWT_SECRET,
    requireAuth: auth.requireAuth,
    mediaCatalog: createMediaMemoryCatalog((scope, ids) => media.service.assertReadyForMemory(scope, ids)),
    telegramBotUsername: env.TELEGRAM_BOT_EXPECTED_USERNAME,
    notificationPilot: env,
  })
  const gifts = createGiftsModule({
    wishlistEventsEnabled: Boolean(productOrigin),
    storage: storage.storage,
    db: prisma,
    familyAccess: families.access,
    idempotencyExecutor,
    idempotencySecret: env.JWT_SECRET,
    requireAuth: auth.requireAuth,
    ...(giftMetadataProvider ? { metadataProvider: giftMetadataProvider } : {}),
  })
  const albums = createAlbumsModule({ db: prisma, idempotencyExecutor, idempotencySecret: env.JWT_SECRET, requireAuth: auth.requireAuth, notificationPilot: env })
  const adminUsersReadRateLimit = createFixedWindowRateLimit<AuthHttpEnv>({
    errorMessage: 'Слишком много запросов. Попробуйте позже',
    key: (c) => c.var.user.id,
    max: env.ADMIN_USERS_READ_RATE_LIMIT_MAX,
    windowSeconds: env.ADMIN_USERS_READ_RATE_LIMIT_WINDOW_SECONDS,
  })
  const users = createUsersModule({
    adminUsersReadRateLimit,
    db: prisma,
    requireAdmin: auth.requireAdmin,
    requireAuth: auth.requireAuth,
  })
  const control = createControlModule({ db: prisma, env, storage: storage.storage, requireAuth: auth.requireAuth, ownerReadRateLimit: adminUsersReadRateLimit })
  const uploads = createUploadsModule({
    backgroundTasks,
    db: prisma,
    requireAuth: auth.requireAuth,
    storage: storage.storage,
  })
  const app = new OpenAPIHono<AuthHttpEnv>({
    defaultHook: validationErrorHook,
  })
  app.openAPIRegistry.registerComponent('securitySchemes', 'BearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  })

  app.use('*', createRequestContext())
  app.use('*', commentPrivacyMiddleware)
  app.use('*', giftPrivacyMiddleware)
  app.use(secureHeaders())
  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return env.CORS_ORIGINS[0] ?? null
        return env.CORS_ORIGINS.includes(origin) ? origin : null
      },
      // One global CORS layer, because hono answers a preflight in the first middleware that
      // matches: a second, route-scoped cors() registered later would never see an OPTIONS.
      // The upload headers therefore have to live here. They come from the same constant the
      // local S3 bucket's CORS rule uses, so both drivers allow exactly the same upload request.
      allowHeaders: apiCorsAllowedHeaders,
      exposeHeaders: browserUploadExposedHeaders,
      allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      credentials: true,
      maxAge: 600,
    }),
  )
  for (const middleware of createAuthSecurity({
    bodyLimitBytes: env.AUTH_BODY_LIMIT_BYTES,
    rateLimitMax: env.AUTH_RATE_LIMIT_MAX,
    rateLimitWindowSeconds: env.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    trustProxy: env.TRUST_PROXY,
    trustedProxyClientIpHeader: env.TRUSTED_PROXY_CLIENT_IP_HEADER,
    trustedProxyClientIpPosition: env.TRUSTED_PROXY_CLIENT_IP_POSITION,
  })) {
    app.use('/api/v1/auth/*', middleware)
    if (legacyPasswordAuthForTests) app.use('/api/auth/*', middleware)
  }
  for (const middleware of createAuthSecurity({
    bodyLimitBytes: env.AUTH_BODY_LIMIT_BYTES,
    rateLimitMax: env.AUTH_RATE_LIMIT_MAX,
    rateLimitWindowSeconds: env.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    trustProxy: env.TRUST_PROXY,
    trustedProxyClientIpHeader: env.TRUSTED_PROXY_CLIENT_IP_HEADER,
    trustedProxyClientIpPosition: env.TRUSTED_PROXY_CLIENT_IP_POSITION,
  })) {
    app.use('/api/v1/activity', middleware)
  }
  for (const middleware of createAuthSecurity({
    bodyLimitBytes: env.AUTH_BODY_LIMIT_BYTES,
    bodyLimitExemptions: [{ method: 'POST', path: '/api/uploads/avatar/preview' }],
    rateLimitMax: env.AUTH_RATE_LIMIT_MAX,
    rateLimitWindowSeconds: env.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    trustProxy: env.TRUST_PROXY,
    trustedProxyClientIpHeader: env.TRUSTED_PROXY_CLIENT_IP_HEADER,
    trustedProxyClientIpPosition: env.TRUSTED_PROXY_CLIENT_IP_POSITION,
  })) {
    app.use('/api/users/*', middleware)
    app.use('/api/admin/*', middleware)
    app.use('/api/uploads/*', middleware)
    app.use('/api/v1/families/*', middleware)
    app.use('/api/v1/invites/*', middleware)
    app.use('/api/v1/gift-guest/*', middleware)
    if (productOrigin) app.use('/api/v1/max/intro', middleware)
  }
  app.get('/', (c) => {
    return c.json({
      name: 'web_app_demo backend',
      status: 'ok',
    })
  })

  app.get('/health', (c) => {
    return c.json({
      status: 'ok',
    })
  })

  app.get('/health/live', (c) => {
    return c.json({
      status: 'ok',
    })
  })

  // Readiness is the one database-backed route that no limiter covers, so it answers from one
  // probe per second rather than one query per request. One second is invisible to the platform
  // checks that poll every 10 s, and it caps what an unauthenticated GET flood can cost the pool.
  const databaseReady = createReadinessProbe({
    check: () => prisma.$queryRaw`SELECT 1`,
    windowMs: 1_000,
  })
  app.get('/health/ready', async (c) => {
    return (await databaseReady())
      ? c.json({ status: 'ok' }, 200)
      : c.json({ status: 'unavailable' }, 503)
  })

  app.route('/api/v1', auth.routes)
  app.route('/api/v1', control.routes)
  if (auth.legacyTestRoutes) app.route('/api/auth', auth.legacyTestRoutes)
  app.route('/api/v1', families.routes)
  app.route('/api/v1', media.routes)
  app.route('/api/v1', memories.routes)
  app.route('/api/v1', gifts.routes)
  if (productOrigin) {
    const clientKey = (c: Context) => clientAddress(c, {
      trustProxy: env.TRUST_PROXY,
      trustedProxyClientIpHeader: env.TRUSTED_PROXY_CLIENT_IP_HEADER,
      trustedProxyClientIpPosition: env.TRUSTED_PROXY_CLIENT_IP_POSITION,
    })
    app.route('/api/v1/free-wishlist', freeWishlistRoutes(prisma, productOrigin, giftMetadataProvider ?? createGiftMetadataProvider(), clientKey))
    app.route('/api/v1', questionRoutes(prisma, families.access, auth.requireAuth, !!liveApp))
    app.route('/api/v1', introductionRoutes(prisma, families.access, auth.requireAuth, auth.requireAdmin, productOrigin, storage.storage, clientKey))
  }
  app.route('/api/v1', albums.routes)
  app.route('/api/v1', photoBookRoutes({ db: prisma, storage: storage.storage, requireAuth: auth.requireAuth,
    idempotencyExecutor, idempotencySecret: env.JWT_SECRET }))
  app.route('/api/users', users.userRoutes)
  app.route('/api/v1', users.v1UserRoutes)
  app.route('/api/admin', users.adminRoutes)
  app.route('/api/uploads', uploads.routes)
  if (telegramRoutes) app.route('/', telegramRoutes)
  if (maxRoutes) app.route('/', maxRoutes)

  // Only the filesystem driver needs the backend to serve the URLs it signs. With an S3 driver
  // the browser uploads straight to the bucket and there is nothing to mount here.
  if (storage.httpRoutes) {
    app.route('/storage', storage.httpRoutes)
  }

  app.doc('/openapi.json', {
    openapi: '3.0.0',
    info: {
      title: 'web_app_demo API',
      version: '1.0.0',
    },
  })

  app.notFound((c) => c.json(errorResponse(
    'NOT_FOUND',
    'Маршрут не найден',
    requestIdFrom(c),
  ), 404))
  app.onError(handleError)

  return app
}

export type AppType = ReturnType<typeof createApp>
