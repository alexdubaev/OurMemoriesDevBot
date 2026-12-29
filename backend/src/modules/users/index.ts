import type { MiddlewareHandler } from 'hono'

import type { DbClient } from '../../db'
import type { PrivateStorage } from '../../storage'
import { createAccountAccents } from './infrastructure/account-accents'
import type { AuthHttpEnv } from '../auth'
import { UsersService } from './application/users-service'
import { createPrismaUsersRepository } from './infrastructure/users-repository'
import { createUsersRoutes } from './transport/routes'

type CreateUsersModuleOptions = {
  adminUsersReadRateLimit: MiddlewareHandler<AuthHttpEnv>
  db: DbClient
  storage: PrivateStorage
  diagnosticsOwners: readonly string[]
  requireAdmin: MiddlewareHandler<AuthHttpEnv>
  requireAuth: MiddlewareHandler<AuthHttpEnv>
}

export function createUsersModule(options: CreateUsersModuleOptions) {
  const repository = createPrismaUsersRepository(options.db)
  const service = new UsersService({
    adminDashboardReader: repository,
    adminUsersReader: repository,
    clock: { now: () => new Date() },
    profileWriter: repository,
    userRoleUpdater: repository,
    welcomeClaimer: repository,
  })
  return createUsersRoutes({
    accents: createAccountAccents(options.db, options.storage),
    diagnosticsOwner: options.diagnosticsOwners.length === 1 ? options.diagnosticsOwners[0] : undefined,
    adminUsersReadRateLimit: options.adminUsersReadRateLimit,
    requireAdmin: options.requireAdmin,
    requireAuth: options.requireAuth,
    service,
  })
}
