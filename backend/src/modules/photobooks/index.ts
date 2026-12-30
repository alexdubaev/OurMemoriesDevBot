import type { MiddlewareHandler } from 'hono'
import type { DbClient } from '../../db'
import type { IdempotencyExecutor, PrismaTransactionClient } from '../../idempotency'
import type { BackendRuntime } from '../../runtime'
import type { TaskHandlerContext } from '../../outbox/types'
import type { PrivateStorage } from '../../storage'
import type { AuthHttpEnv } from '../auth'
import { createPhotoBookService } from './application/books'
import { createPrismaPhotoBookRepository } from './infrastructure/prisma-photo-book-repository'
import { createPhotoBookStorage } from './infrastructure/files'
import { createPhotoBookRoutes } from './transport/routes'

export { deletePhotoBookTasks } from './infrastructure/jobs'
export { cleanupTask, reconcilePhotoBooks } from './infrastructure/cleanup'

export function photoBookRoutes(deps: {
  db: DbClient
  storage: PrivateStorage
  idempotencyExecutor: IdempotencyExecutor<PrismaTransactionClient>
  idempotencySecret: string
  requireAuth: MiddlewareHandler<AuthHttpEnv>
}) {
  const repository = createPrismaPhotoBookRepository(deps.db, deps.idempotencyExecutor, deps.idempotencySecret)
  const service = createPhotoBookService(repository, createPhotoBookStorage(deps.storage))
  return createPhotoBookRoutes(deps.requireAuth, service)
}

export async function renderTask(context: TaskHandlerContext, runtime: BackendRuntime) {
  const worker = await import('./infrastructure/worker')
  return worker.renderTask(context, runtime)
}
