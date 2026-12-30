import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { photoBookPlanSchema, type PhotoBookPlan, type PhotoBookVolume } from '@web-app-demo/contracts'
import type { BackendRuntime } from '../../../runtime'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { TaskHandlerContext } from '../../../outbox/types'
import { createStorageObjectKey } from '../../../storage'
import type { PhotoBookJob } from '../../../generated/prisma/client'
import { AppError } from '../../../http/errors'
import { contentFor, keyOf, locked, verified, version } from './revisions'
import { changed } from '../application/access'
import { membership } from './access'
import { insertTask } from '../../../outbox/store'
import { scheduleRetirement, task } from './jobs'
import { original, checksum, contentType, OriginalFailure } from './files'
import { layoutPhotoBook, PhotoBookRenderError, renderPhotoBookPage, renderPhotoBook, splitPhotoBook } from '../render'

type Runtime = Pick<BackendRuntime, 'prisma'|'env'|'privateStorage'>
const photoLimit = () => positiveLimit(process.env.PHOTO_BOOK_MAX_PHOTOS, 300)
const pageLimit = () => positiveLimit(process.env.PHOTO_BOOK_MAX_PAGES, 200)
function positiveLimit(value: string | undefined, fallback: number) {
  return Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback
}

const minute = 60_000
const day = 24 * 60 * minute

async function inspect(tx: Tx, job: PhotoBookJob) {
  const identity = await tx.photoBook.findFirst({ where: { id: job.bookId, familyId: job.familyId }, select: { authorId: true } })
  if (!identity) throw changed()
  const access = await membership(tx, job.familyId, identity.authorId)
  if (!access?.full) throw changed()
  const book = await locked(tx, access, job.bookId)
  if (book.accessStamp !== access.stamp) throw changed()
  const row = await version(tx, book, job.revision)
  if (row.revision !== book.revision && !row.editionId) throw changed()
  const projection = await verified(tx, access, row)
  return { projection, row, access }
}

const fence = (id: string, lease: string) => ({ id, lease, state: 'running', leaseUntil: { gt: new Date() } })

// Reserve the opaque key before writing a byte. A process killed during a PUT
// therefore leaves a recoverable record, never an unreachable private object.
async function write(runtime: Runtime, job: PhotoBookJob, authorId: string, lease: string, position: number,
  bytes: Uint8Array, signal: AbortSignal) {
  signal.throwIfAborted()
  const { familyId, id: jobId } = job
  const objectKey = createStorageObjectKey({ namespace: 'photo-books' })
  const byteSize = BigInt(bytes.byteLength)
  if (bytes.byteLength > runtime.env.PRIVATE_STORAGE_UPLOAD_MAX_BYTES) throw new OriginalFailure('too_large')
  await runtime.prisma.$transaction(async tx => {
    const count = await tx.$executeRaw`UPDATE families SET storage_used_bytes = storage_used_bytes + ${byteSize}
      WHERE id = ${familyId}::uuid AND status = 'active'
        AND storage_used_bytes + storage_reserved_bytes + ${byteSize} <= ${BigInt(runtime.env.MEDIA_FAMILY_QUOTA_BYTES)}`
    if (!count) throw new OriginalFailure('too_large')
    const access = await membership(tx, familyId, authorId)
    if (!access?.full) throw changed()
    const book = await locked(tx, access, job.bookId)
    if (access.stamp !== book.accessStamp || !await tx.photoBookJob.count({ where: fence(jobId, lease) })) throw changed()
    await tx.photoBookArtifact.create({ data: {
      authorId, familyId, jobId, lease, objectKey, byteSize, position, sha256: checksum(bytes),
      expiresAt: new Date(Date.now() + day),
    } })
  })
  signal.throwIfAborted()
  await runtime.privateStorage.storage.writeObject({ key: objectKey, body: new Blob([new Uint8Array(bytes)]).stream(),
    contentLength: bytes.byteLength, contentType: contentType(job.kind) })
}

async function publish(tx: Tx, job: PhotoBookJob, lease: string, plan: PhotoBookPlan, signal: AbortSignal) {
  const { row } = await inspect(tx, job)
  signal.throwIfAborted()
  const count = await tx.photoBookJob.updateMany({ where: fence(job.id, lease),
    data: { state: 'ready', processed: job.total, lease: null, leaseUntil: null, error: null } })
  if (!count.count) throw changed()
  await removeWakeups(tx, job.id)
  const preview = job.kind === 'preview'
  const files = await tx.photoBookArtifact.updateMany({ where: { jobId: job.id, lease, ready: false },
    data: { ready: true, expiresAt: preview ? null : new Date(Date.now() + 7 * day) } })
  if (files.count !== (preview ? plan.pages.length : 1)) throw changed()
  if (preview) await tx.photoBookRevision.updateMany({ where: keyOf(row), data: { plan } })
}

const maxAttempts = 3

function removeWakeups(tx: Tx, jobId: string) {
  return tx.taskOutbox.deleteMany({ where: {
    type: task, status: 'pending', dedupeKey: { startsWith: jobId + ':' },
  } })
}

// A deadline can abandon an uninterruptible read before the job lease expires,
// even on the last outbox attempt. Keep a separate delivery for that expiry.
// The caller holds the job row lock, so repeated early deliveries coalesce.
async function wakeAtExpiry(tx: Tx, jobId: string, lease: string, scheduledFor: Date) {
  await removeWakeups(tx, jobId)
  await insertTask(tx, { type: task, dedupeKey: jobId + ':' + randomUUID(), scheduledFor, payload: { jobId, lease } })
}

async function claim(tx: Tx, jobId: string, lease: string, expectedLease?: string) {
  const [current] = await tx.$queryRaw<Pick<PhotoBookJob, 'state'|'lease'|'leaseUntil'|'attempts'>[]>`
    SELECT state, lease, lease_until AS "leaseUntil", attempts FROM photo_book_jobs
      WHERE id = ${jobId}::uuid AND state IN ('queued', 'running') FOR UPDATE`
  if (!current) return null
  if (current.state === 'running') {
    if (expectedLease && expectedLease !== current.lease) return null
    if (current.lease && current.leaseUntil && current.leaseUntil > new Date()) {
      await wakeAtExpiry(tx, jobId, current.lease, current.leaseUntil)
      return null
    }
  }
  await scheduleRetirement(tx, [jobId])
  if (current.attempts >= maxAttempts) {
    await tx.photoBookJob.update({ where: { id: jobId },
      data: { state: 'failed', error: 'temporary', lease: null, leaseUntil: null } })
    await removeWakeups(tx, jobId)
    return null
  }
  const leaseUntil = new Date(Date.now() + 15 * minute)
  const job = await tx.photoBookJob.update({ where: { id: jobId }, data: {
    state: 'running', lease, leaseUntil, processed: 0, attempts: { increment: 1 }, error: null,
  } })
  await wakeAtExpiry(tx, jobId, lease, leaseUntil)
  return job
}

export async function renderTask({ payload, finalAttempt, signal }: TaskHandlerContext, runtime: Runtime) {
  const { jobId, lease: expectedLease } = z.object({ jobId: z.uuid(), lease: z.uuid().optional() }).strict().parse(payload)
  const lease = randomUUID()
  const db = runtime.prisma
  signal.throwIfAborted()
  const job = await db.$transaction(tx => claim(tx, jobId, lease, expectedLease))
  if (!job) return 'skipped' as const
  let volumes: PhotoBookVolume[] | undefined
  let readFailure: unknown
  try {
    const { row, projection, access } = await db.$transaction(tx => inspect(tx, job), { timeout: 15_000 })
    const content = contentFor(row, projection)
    const seen = new Set<string>()
    async function read(id: string) {
      try {
        signal.throwIfAborted()
        const data = await original(runtime.privateStorage.storage, projection, id)
        if (!seen.has(id)) {
          seen.add(id)
          if (seen.size === 1 || seen.size % 10 === 0) {
            const progress = await db.photoBookJob.updateMany({ where: fence(jobId, lease), data: { processed: seen.size } })
            if (!progress.count) throw changed()
          }
        }
        return data
      } catch (error) {
        readFailure = error
        throw error
      }
    }
    const limits = { maxPages: pageLimit(), maxPhotos: photoLimit() }
    let plan = photoBookPlanSchema.safeParse(row.plan).data
    if (!plan) {
      try {
        plan = await layoutPhotoBook(content, read, limits)
      } catch (error) {
        if (error instanceof PhotoBookRenderError && error.code === 'too_large') volumes = await splitPhotoBook(content, read, limits)
        throw error
      }
    }
    if (job.kind === 'preview') {
      for (const page of plan.pages) {
        signal.throwIfAborted()
        const bytes = await renderPhotoBookPage(plan, page.number, read)
        await write(runtime, job, access.userId, lease, page.number, bytes, signal)
      }
    } else {
      const bytes = await renderPhotoBook(plan, job.kind === 'pdf' ? 'pdf' : 'print', read)
      await write(runtime, job, access.userId, lease, 0, bytes, signal)
    }
    await db.$transaction(tx => publish(tx, job, lease, plan, signal), { timeout: 15_000 })
    return 'done' as const
  } catch (caught) {
    if (signal.aborted) return 'skipped' as const
    const error = readFailure ?? caught
    const stale = error instanceof AppError
    const code = error instanceof OriginalFailure || error instanceof PhotoBookRenderError ? error.code : stale ? 'unavailable' : 'temporary'
    const retry = !finalAttempt && job.attempts < maxAttempts && (code === 'pending' || code === 'temporary')
    const active = await db.$transaction(async tx => {
      const result = await tx.photoBookJob.updateMany({ where: fence(jobId, lease),
        data: { state: stale ? 'stale' : retry ? 'queued' : 'failed', lease: null, leaseUntil: null, error: code } })
      if (!result.count) return false
      await removeWakeups(tx, jobId)
      if (volumes) await tx.photoBookRevision.updateMany({ where: { ...keyOf(job), stale: false }, data: { plan: { volumes } } })
      await scheduleRetirement(tx, [jobId])
      return true
    })
    if (retry && active) throw new Error('Photo book temporarily unavailable')
    return 'skipped' as const
  }
}
