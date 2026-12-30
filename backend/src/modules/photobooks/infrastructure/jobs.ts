import {
  type PhotoBookJob, type PhotoBookJobKind, type CreatePhotoBookJobRequest,
} from '@web-app-demo/contracts'
import { Prisma, type PhotoBookJob as Job, type PhotoBookRevision } from '../../../generated/prisma/client'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import { AppError } from '../../../http/errors'
import { insertTask } from '../../../outbox/store'
import { changed, conflict, missing, type Access } from '../application/access'
import { describeJob } from '../application/jobs'
import { keyOf, locked, saveEdition, verified, version, type Identity } from './revisions'

export const task = 'photobooks:render'
const cleanupTask = 'photobooks:cleanup'
export async function scheduleRetirement(tx: Tx, ids: string[]) {
  if (!ids.length) return
  const files = await tx.photoBookArtifact.findMany({ where: { jobId: { in: ids } }, select: { id: true } })
  await tx.photoBookArtifact.updateMany({ where: { jobId: { in: ids } }, data: { jobId: null, expiresAt: new Date() } })
  if (files.length) await insertTask(tx, { type: cleanupTask, dedupeKey: files[0]!.id, payload: { ids: files.map(f => f.id) } })
}

export async function deletePhotoBookTasks(tx: Tx, ids: string[]) {
  if (!ids.length) return
  // The initial delivery uses the job id, lease recovery uses jobId:deliveryId.
  await tx.$executeRaw`DELETE FROM task_outbox WHERE type = ${task}
    AND split_part(dedupe_key, ':', 1) = ANY(${ids}::text[])`
}

// The outbox lease and the job fence are independent. Invalidate both before
// deleting a revision so neither an already-running nor a queued attempt wins.
export async function stopJobs(tx: Tx, where: Prisma.PhotoBookJobWhereInput, state: 'cancelled'|'stale') {
  const jobs = await tx.photoBookJob.findMany({ where, select: { id: true } })
  const ids = jobs.map(j => j.id)
  if (!ids.length) return
  await tx.photoBookJob.updateMany({ where: { id: { in: ids } }, data: { state, lease: null, leaseUntil: null } })
  await deletePhotoBookTasks(tx, ids)
  await scheduleRetirement(tx, ids)
}

export async function invalidate(tx: Tx, row: PhotoBookRevision) {
  if (row.stale) return
  await stopJobs(tx, keyOf(row), 'stale')
  await tx.photoBookRevision.updateMany({ where: keyOf(row), data: { stale: true, plan: Prisma.DbNull } })
  if (row.editionId) await tx.photoBook.updateMany({
    where: { id: row.bookId, familyId: row.familyId, sharedEditionId: row.editionId }, data: { sharedEditionId: null },
  })
}

export const liveFiles = (now = new Date()) => ({ ready: true, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] })

export async function files(tx: Tx, row: Identity) {
  const items = await tx.photoBookArtifact.findMany({ where: { ...liveFiles(), familyId: row.familyId,
    job: { ...keyOf(row), kind: 'preview', state: 'ready' } }, orderBy: { position: 'asc' }, select: { id: true } })
  return items.map(f => f.id)
}

export async function jobDto(tx: Tx, job: Job): Promise<PhotoBookJob> {
  const file = job.state === 'ready' && job.kind !== 'preview' ? await tx.photoBookArtifact.findFirst({
    where: { jobId: job.id, ...liveFiles() }, select: { id: true },
  }) : null
  return describeJob(job, file)
}

export async function enqueue(tx: Tx, row: Identity, total: number, kind: PhotoBookJobKind = 'preview') {
  const job = await tx.photoBookJob.create({ data: { ...keyOf(row), kind, total } })
  await insertTask(tx, { type: task, dedupeKey: job.id, payload: { jobId: job.id } })
  return job
}

export async function requestJob(tx: Tx, access: Access, bookId: string, input: CreatePhotoBookJobRequest) {
  const book = await locked(tx, access, bookId)
  if (access.stamp !== book.accessStamp) throw changed()
  if (!input.editionId && input.revision !== book.revision) throw conflict()
  const row = await version(tx, book, input.revision)
  if (input.editionId && row.editionId !== input.editionId) throw missing()
  const projection = await verified(tx, access, row)
  const prior = await tx.photoBookJob.findFirst({ where: { ...keyOf(row), kind: input.kind,
    state: { in: ['ready', 'running', 'queued'] } }, orderBy: { createdAt: 'desc' } })
  if (prior && (prior.state !== 'ready' || await tx.photoBookArtifact.count({ where: { jobId: prior.id, ...liveFiles() } }))) return prior.id
  const active = await tx.photoBookJob.count({ where: { familyId: access.familyId, bookId, state: { in: ['queued', 'running'] } } })
  if (active) throw conflict()
  if (input.kind !== 'preview') await saveEdition(tx, row)
  return (await enqueue(tx, row, projection.originals.size, input.kind)).id
}

export async function getJob(tx: Tx, access: Access, bookId: string, id: string, cancel = false) {
  const book = await locked(tx, access, bookId)
  const job = await tx.photoBookJob.findFirst({ where: { familyId: access.familyId, bookId, id } })
  if (!job) throw missing()
  const row = await version(tx, book, job.revision)
  if (access.stamp !== book.accessStamp) throw changed()
  if (cancel && ['queued', 'running'].includes(job.state)) {
    await stopJobs(tx, { id }, 'cancelled')
    return jobDto(tx, { ...job, state: 'cancelled' })
  }
  if (job.state !== 'stale') {
    try { await verified(tx, access, row) } catch (error) {
      if (!(error instanceof AppError) || error.status !== 409) throw error
      await invalidate(tx, row)
      return jobDto(tx, { ...job, state: 'stale', processed: 0, total: 0, error: 'unavailable' })
    }
  }
  return jobDto(tx, job)
}
