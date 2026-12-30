import { createHmac } from 'node:crypto'
import { z } from 'zod'
import type { DbClient } from '../../../db'
import type { IdempotencyExecutor, PrismaTransactionClient as Tx } from '../../../idempotency'
import { AppError } from '../../../http/errors'
import type { FamilyScope } from '../../families'
import type { Access } from '../application/access'
import type { PhotoBookRepository } from '../application/ports'
import { authorize } from './access'
import { create, getBook, shelf, update, remove, share, edition } from './books'
import { getJob, requestJob } from './jobs'
import { artifact, photoSource } from './files'
import { selectionPage } from './selections'

export function createPrismaPhotoBookRepository(db: DbClient, executor: IdempotencyExecutor<Tx>, secret: string): PhotoBookRepository {
  const run = <T>(scope: FamilyScope, action: (tx: Tx, access: Access) => Promise<T>, full = true) =>
    db.$transaction(async tx => action(tx, await authorize(tx, scope, full)), { timeout: 15_000 })

  async function once(actor: FamilyScope, key: string, operation: string, value: unknown, action: (tx: Tx, access: Access) => Promise<string>) {
    await run(actor, async () => undefined)
    return executor.run({
      actorUserId: actor.principal.userId, key, operation: 'photo-books:' + operation, now: new Date(),
      payloadHash: createHmac('sha256', secret).update(JSON.stringify([actor.familyId, value])).digest('hex'),
      execute: async tx => {
        const resourceId = await action(tx, await authorize(tx, actor))
        return { resourceId, response: resourceId, responseSnapshot: { resourceId } }
      },
      restore: snapshot => z.object({ resourceId: z.uuid() }).parse(snapshot).resourceId,
      payloadConflict: () => new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Изменились параметры запроса'),
    })
  }

  return {
    select: (scope, source, query) => run(scope, (tx, access) => selectionPage(tx, access, source, query)),
    shelf: (scope, albumId) => run(scope, (tx, access) => shelf(tx, access, albumId), false),
    book: (scope, id, editionId) => run(scope, (tx, access) => getBook(tx, access, id, editionId), false),
    create: (scope, input, key) => once(scope, key, 'create', input, (tx, access) => create(tx, access, input)),
    update: (scope, id, input) => run(scope, async (tx, access) => {
      await update(tx, access, id, input)
      return getBook(tx, access, id)
    }),
    start: (scope, id, input, key) => once(scope, key, 'job', [id, input], (tx, access) => requestJob(tx, access, id, input)),
    job: (scope, id, jobId, cancel) => run(scope, (tx, access) => getJob(tx, access, id, jobId, cancel)),
    edition: (scope, id, revision) => run(scope, (tx, access) => edition(tx, access, id, revision)),
    share: (scope, id, editionId) => run(scope, async (tx, access) => {
      await share(tx, access, id, editionId)
      return getBook(tx, access, id)
    }),
    remove: (scope, id) => run(scope, (tx, access) => remove(tx, access, id)),
    photo: (scope, id, revision) => run(scope, (tx, access) => photoSource(tx, access, id, revision)),
    artifact: (scope, id, fileId) => run(scope, (tx, access) => artifact(tx, access, id, fileId), false),
  }
}
