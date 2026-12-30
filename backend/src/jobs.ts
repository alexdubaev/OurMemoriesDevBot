import type { BackendRuntime } from './runtime'

/**
 * The one place a background job is declared.
 *
 * One of three ways to work off the request path, and the one for *recurring* work:
 *   - `background-tasks.ts` defers best-effort work inside a single API request. Losing it on a
 *     restart is acceptable.
 *   - `outbox/` queues durable one-off work in PostgreSQL. Losing it is not acceptable, so it is
 *     retried until it succeeds or gives up.
 *   - this file declares work that happens on a timer, whether or not anyone asked for it.
 *
 * A task type is never scheduled; one job here, `outbox:drain`, runs every type.
 *
 * **Keep every import in this file a type import.** Tooling outside the backend reads this list
 * without a database, and may run before `prisma:generate` has; a runtime import here would drag
 * the Prisma client and the env schema along. Reach for `runtime` inside a job body instead of
 * importing a service at the top.
 *
 * Jobs say what to do; they never say when or where. Three processes run this same registry:
 *   - `cron.ts`      - one-job executor for CLI/system cron or Yandex's HTTP timer adapter
 *   - `scheduler.ts` - a timer inside a long-running process, for a VPS or a cloud worker
 *   - `worker.ts`    - a loop, for work that must run more often than once a minute or in parallel
 *
 * Adding a job here makes it available to all three. See docs/BACKGROUND_JOBS.md.
 */
export type BackgroundJob = (runtime: BackendRuntime, now: Date) => Promise<void>

export const backgroundJobs = {
  noop: async () => {
    console.log('Job noop completed.')
  },
  'db:ping': async ({ prisma }) => {
    await prisma.$queryRaw`SELECT 1`
    console.log('Job db:ping completed.')
  },
  'control:collect': async ({ env, prisma }) => {
    if (!env.CONTROL_ENABLED) return
    try {
      const { collectControlMetrics } = await import('./modules/control')
      await collectControlMetrics({ db: prisma, env })
    } catch {
      // A metrics outage must not reveal host details or fail unrelated scheduled work.
      console.error('Job control:collect failed.')
    }
  },
  'control:retention': async ({ env, prisma }) => {
    if (!env.CONTROL_ENABLED) return
    try {
      const { pruneControlTelemetry } = await import('./modules/control')
      await pruneControlTelemetry(prisma)
    } catch {
      console.error('Job control:retention failed.')
    }
  },
  'control:deletion': async ({ prisma, privateStorage }, now) => {
    try {
      // Lifecycle cleanup is an already-approved obligation; CONTROL_ENABLED gates new owner
      // commands and must not strand operations that were previously initiated.
      const { runControlDeletionMaintenance } = await import('./modules/control')
      await runControlDeletionMaintenance({ db: prisma, storage: privateStorage.storage }, now)
    } catch {
      console.error('Job control:deletion failed.')
    }
  },
  'auth:sessions:cleanup': async ({ env, prisma }, now) => {
    const dayMs = 24 * 60 * 60 * 1000
    const retentionCutoff = new Date(
      now.getTime() - env.SESSION_RETENTION_DAYS * dayMs,
    )
    const absoluteRetentionCutoff = new Date(
      now.getTime() - (env.SESSION_ABSOLUTE_TTL_DAYS + env.SESSION_RETENTION_DAYS) * dayMs,
    )
    const [sessions, resetTokens] = await Promise.all([
      prisma.authSession.deleteMany({
        where: {
          OR: [
            { expiresAt: { lt: retentionCutoff } },
            { revokedAt: { lt: retentionCutoff } },
            { createdAt: { lt: absoluteRetentionCutoff } },
          ],
        },
      }),
      prisma.passwordResetToken.deleteMany({
        where: { expiresAt: { lt: now } },
      }),
    ])
    console.log(
      `Job auth:sessions:cleanup removed ${sessions.count} stale sessions and ${resetTokens.count} expired password reset tokens.`,
    )
  },
  'uploads:pending:cleanup': async ({ prisma, privateStorage }, now) => {
    // An upload whose signed URL has expired can never be finalized, so its row and any bytes
    // that did land are junk. Objects go first: a row deleted before its object would leave
    // storage holding a file nothing points at and nothing will ever look for again.
    const abandoned = await prisma.userAvatar.findMany({
      where: { state: 'pending', expiresAt: { lt: new Date(now.getTime() - 60 * 60 * 1000) } },
      orderBy: { expiresAt: 'asc' },
      take: 500,
    })

    // Only rows whose object is actually gone are deleted. Dropping a row after a failed object
    // delete would strand that object forever: the row is the only record of its key, so nothing
    // would ever look for it again. Keeping the row means the next run simply retries. Deletes
    // are idempotent, so a missing object still counts as removed and cannot block the queue.
    const deletedIds: string[] = []
    for (const upload of abandoned) {
      try {
        await privateStorage.storage.deleteObject(upload.objectKey)
        deletedIds.push(upload.id)
      } catch (error) {
        console.error(`Job uploads:pending:cleanup could not delete ${upload.objectKey}:`, error)
      }
    }

    const rows =
      deletedIds.length > 0
        ? await prisma.userAvatar.deleteMany({ where: { id: { in: deletedIds } } })
        : { count: 0 }

    console.log(
      `Job uploads:pending:cleanup removed ${rows.count} abandoned uploads, and left ${abandoned.length - deletedIds.length} to retry.`,
    )
  },
  'media:pending:cleanup': async ({ prisma }, now) => {
    const expired = await prisma.uploadReservation.findMany({
      where: { releasedAt: null, expiresAt: { lt: now } },
      select: { id: true, mediaId: true, familyId: true, bytes: true }, take: 500,
    })
    let releasedCount = 0
    for (const reservation of expired) {
      await prisma.$transaction(async (tx) => {
        // Finalization and rejection serialize on the family before touching a reservation. Keep
        // cleanup on that same order, then recheck eligibility while holding the family lock.
        await tx.$queryRaw`SELECT id FROM families WHERE id = ${reservation.familyId}::uuid FOR UPDATE`
        const released = await tx.uploadReservation.updateMany({
          where: {
            id: reservation.id,
            familyId: reservation.familyId,
            releasedAt: null,
            finalizedAt: null,
            expiresAt: { lt: now },
          },
          data: { releasedAt: now },
        })
        if (released.count === 0) return
        releasedCount += 1
        await tx.family.update({ where: { id: reservation.familyId }, data: { storageReservedBytes: { decrement: reservation.bytes } } })
        await tx.mediaAsset.updateMany({ where: { id: reservation.mediaId, deletedAt: null, legacyVideoRetainedAt: null },
          data: { deletedAt: now, originalStatus: 'failed', renditionStatus: 'failed' } })
        const { insertTask } = await import('./outbox/store')
        await insertTask(tx, { type: 'media:delete', dedupeKey: `media-delete:${reservation.mediaId}`,
          payload: { mediaId: reservation.mediaId }, scheduledFor: now })
      })
    }
    const abandoned = await prisma.mediaAsset.findMany({
      where: { originalStatus: 'stored', deletedAt: null, createdAt: { lt: new Date(now.getTime() - 24 * 60 * 60 * 1_000) },
        memories: { none: {} }, albumPhoto: { is: null }, avatarForChildren: { none: {} }, giftPhotoFor: { none: {} }, telegramVideoThumbnailFor: { is: null }, maxVideoThumbnailFor: { is: null }, maxVideoLegacyRetention: { is: null }, legacyVideoRetainedAt: null }, select: { id: true }, take: 500,
    })
    for (const asset of abandoned) {
      await prisma.$transaction(async (tx) => {
        const marked = await tx.mediaAsset.updateMany({ where: { id: asset.id, deletedAt: null,
          memories: { none: {} }, albumPhoto: { is: null }, avatarForChildren: { none: {} }, giftPhotoFor: { none: {} }, telegramVideoThumbnailFor: { is: null }, maxVideoThumbnailFor: { is: null }, maxVideoLegacyRetention: { is: null }, legacyVideoRetainedAt: null }, data: { deletedAt: now } })
        if (marked.count === 0) return
        const { insertTask } = await import('./outbox/store')
        await insertTask(tx, { type: 'media:delete', dedupeKey: `media-delete:${asset.id}`,
          payload: { mediaId: asset.id }, scheduledFor: now })
      })
    }
    console.log(`Job media:pending:cleanup released ${releasedCount} expired reservations and retired ${abandoned.length} unattached assets.`)
  },
  'media:orphans:reconcile': async (runtime, now) => {
    const { prisma, privateStorage } = runtime
    const { createMediaTasks } = await import('./modules/media')
    const pendingDeletes = await prisma.mediaAsset.findMany({
      where: { deletedAt: { not: null }, storageDeletedAt: null, maxVideoLegacyRetention: { is: null }, legacyVideoRetainedAt: null }, select: { id: true }, take: 500,
    })
    for (const asset of pendingDeletes) {
      try { await createMediaTasks(runtime).deleteAsset({ mediaId: asset.id }) }
      catch (error) { console.error(`Job media:orphans:reconcile could not delete media ${asset.id}:`, error) }
    }
    const graceCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1_000)
    for (const prefix of ['media-originals', 'media-display', 'media-preview', 'media-playback']) {
      const objects = await privateStorage.storage.listObjects(prefix)
      for (const object of objects) {
        if (object.lastModified >= graceCutoff) continue
        const [asset, variant] = await Promise.all([
          prisma.mediaAsset.findFirst({ where: { originalKey: object.key }, select: { id: true } }),
          prisma.mediaVariant.findFirst({ where: { objectKey: object.key }, select: { id: true } }),
        ])
        if (!asset && !variant) await privateStorage.storage.deleteObject(object.key)
      }
    }
    const { reconcilePhotoBooks } = await import('./modules/photobooks')
    await reconcilePhotoBooks(runtime, now)
    console.log('Job media:orphans:reconcile completed.')
  },
  'telegram:deliveries:cleanup': async ({ prisma }, now) => {
    const retentionCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1_000)
    const deliveries = await prisma.telegramVideoDelivery.deleteMany({
      where: { expiresAt: { lt: retentionCutoff } },
    })
    console.log(`Job telegram:deliveries:cleanup removed ${deliveries.count} expired pointers.`)
  },
  'outbox:drain': async (runtime, now) => {
    const { drainOptionsFromEnv, drainTaskOutbox } = await import('./outbox')
    const metrics = await drainTaskOutbox(runtime, {
      ...drainOptionsFromEnv(runtime.env),
      now,
    })

    // One line, because an operator reads these in a log: `backlog` climbing across runs means
    // the drain cannot keep up, and `unhandled` above zero means rows are queued for a task type
    // this deployment has no handler for.
    console.log('Job outbox:drain completed.', metrics)
  },
} satisfies Record<string, BackgroundJob>

export type BackgroundJobName = keyof typeof backgroundJobs

export function backgroundJobNames(): BackgroundJobName[] {
  return Object.keys(backgroundJobs) as BackgroundJobName[]
}

export function isBackgroundJobName(value: string): value is BackgroundJobName {
  // `value in backgroundJobs` would also accept 'constructor', 'toString' and the rest of
  // Object.prototype, and those would then run nothing and exit 0 - a provider timer would
  // report a healthy job every night while doing no work.
  return Object.hasOwn(backgroundJobs, value)
}

export async function runBackgroundJob(
  jobName: string,
  runtime: BackendRuntime,
  now = new Date(),
) {
  if (!isBackgroundJobName(jobName)) {
    throw new Error(
      `Unknown job "${jobName}". Available jobs: ${backgroundJobNames().join(', ')}`,
    )
  }

  await backgroundJobs[jobName](runtime, now)
}
