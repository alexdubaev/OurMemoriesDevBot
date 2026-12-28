import type { Context, MiddlewareHandler } from 'hono'

import type { DbClient } from '../../db'
import type { IdempotencyExecutor, PrismaTransactionClient } from '../../idempotency'
import type { AuthHttpEnv } from '../auth'
import type { FamilyAccess } from '../families'
import { GiftService } from './application/gift-service'
import { PrismaGiftSharing } from './infrastructure/prisma-gift-sharing'
import { PrismaGiftEvents } from './infrastructure/prisma-gift-events'
import { lockFreeList } from './infrastructure/wishlist-store'
import { PrismaGiftRepository } from './infrastructure/prisma-gift-repository'
import { createGiftRoutes } from './transport/routes'
import { familyEventRoutes } from './transport/events'
import { createGiftMetadataProvider, thumbnail } from './infrastructure/gift-metadata'
import { freeWishlistRoutes as createFreeRoutes } from './transport/free-wishlist'
import type { GiftMetadataProvider } from './application/ports'
export { giftPrivacyMiddleware } from './transport/routes'
export { GiftService } from './application/gift-service'
export type { GiftRepository } from './application/ports'
export { insertBotGift } from './infrastructure/prisma-gift-repository'
export { createGiftMetadataProvider, giftProductShop, giftPreviewPhoto, giftPlaceholder } from './infrastructure/gift-metadata'
export { GiftFailure } from './domain/errors'
export type { GiftMetadataProvider } from './application/ports'

export function createGiftsModule({
  wishlistEventsEnabled = false,
  db,
  familyAccess,
  storage,
  idempotencyExecutor,
  idempotencySecret,
  requireAuth,
  metadataProvider = createGiftMetadataProvider(),
  now,
}: {
  wishlistEventsEnabled?: boolean
  db: DbClient
  storage: import('../../storage').PrivateStorage
  familyAccess: FamilyAccess
  idempotencyExecutor: IdempotencyExecutor<PrismaTransactionClient>
  /** Domain-separated signing of re-openable event invitation links. */
  idempotencySecret?: string
  requireAuth: MiddlewareHandler<AuthHttpEnv>
  metadataProvider?: GiftMetadataProvider
  now?: () => Date
}) {
  const service = new GiftService(familyAccess, new PrismaGiftRepository(db, idempotencyExecutor), metadataProvider, now)
  const routes = createGiftRoutes({ wishlistEventsEnabled, requireAuth, service, sharing: new PrismaGiftSharing(db, familyAccess, storage, wishlistEventsEnabled, idempotencySecret, now) })
  if (wishlistEventsEnabled && idempotencySecret) routes.route('/', familyEventRoutes(new PrismaGiftEvents(db), familyAccess, requireAuth, idempotencySecret))
  return { routes }
}

export function freeWishlistRoutes(db: DbClient, origin: string, metadata: GiftMetadataProvider, clientKey: (c: Context) => string) {
  return createFreeRoutes(db, origin, metadata, clientKey, thumbnail, new PrismaGiftEvents(db), lockFreeList)
}
