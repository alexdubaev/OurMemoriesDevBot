import { z } from 'zod'
import type { BackendRuntime } from '../../../runtime'
import type { TaskHandlerContext } from '../../../outbox/types'
import { AppError } from '../../../http/errors'
import { invalidate } from './jobs'
import { keyOf, locked, verified, version } from './revisions'
import { membership } from './access'

type Runtime = Pick<BackendRuntime, 'prisma'|'privateStorage'>

async function retire(runtime: Runtime, id: string, now: Date) {
  const { prisma, privateStorage: { storage } } = runtime
  const eligible = { id, OR: [{ jobId: null }, { expiresAt: { lte: now } }] }
  const file = await prisma.photoBookArtifact.findFirst({ where: eligible })
  if (!file) return
  // Temporary keys may still have an in-flight writer. Both shipped drivers
  // support the durable barrier used by family and account erasure.
  if (!file.ready && storage.retireObject) await storage.retireObject(file.objectKey)
  else await storage.deleteObject(file.objectKey)
  await prisma.$transaction(async tx => {
    const deleted = await tx.photoBookArtifact.deleteMany({ where: eligible })
    if (deleted.count) await tx.family.update({ where: { id: file.familyId }, data: { storageUsedBytes: { decrement: file.byteSize } } })
  })
}

export async function cleanupTask({ payload, signal }: TaskHandlerContext, runtime: Runtime) {
  const { ids } = z.object({ ids: z.array(z.uuid()) }).strict().parse(payload)
  for (const id of ids) {
    signal.throwIfAborted()
    try { await retire(runtime, id, new Date()) } catch { throw new Error('Photo book retirement unavailable') }
  }
}

export async function reconcilePhotoBooks(runtime: Runtime, now: Date) {
  const { prisma } = runtime
  await prisma.photoBookSelection.deleteMany({ where: { expiresAt: { lte: now } } })
  const rows = await prisma.photoBookRevision.findMany({
    where: { stale: false, checkedAt: { lt: new Date(+now - 60 * 60_000) } }, orderBy: { checkedAt: 'asc' }, take: 100,
    select: { familyId: true, bookId: true, revision: true, book: { select: { authorId: true } } },
  })
  for (const candidate of rows) {
    await prisma.$transaction(async tx => {
      const access = await membership(tx, candidate.familyId, candidate.book.authorId)
      if (!access?.full) {
        await tx.photoBookRevision.updateMany({ where: keyOf(candidate), data: { checkedAt: now } })
        return
      }
      try {
        const book = await locked(tx, access, candidate.bookId)
        const row = await version(tx, book, candidate.revision)
        await tx.photoBookRevision.updateMany({ where: keyOf(candidate), data: { checkedAt: now } })
        try { await verified(tx, access, row) } catch (error) {
          if (!(error instanceof AppError)) throw error
          await invalidate(tx, row)
        }
      } catch (error) {
        if (!(error instanceof AppError && error.status === 404)) throw error
      }
    }, { timeout: 15_000 })
  }
  const files = await prisma.photoBookArtifact.findMany({
    where: { OR: [{ jobId: null }, { expiresAt: { lte: now } }] }, take: 500, select: { id: true },
  })
  for (const file of files) await retire(runtime, file.id, now)
}
