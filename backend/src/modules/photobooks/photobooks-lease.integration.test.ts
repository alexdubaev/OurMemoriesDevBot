import { afterAll, expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { drainTaskOutbox, taskHandlers, type TaskHandler } from '../../outbox'
import type { BackendRuntime } from '../../runtime'
import { createPrivateStorage } from '../../storage'
import { childrenFixtures } from '../../test-support/children-fixtures'

const f = childrenFixtures()
const { db, env } = f
const type = 'photobooks:render'
const familyIds: string[] = []
const jobs: string[] = []
const tasks = (id: string) => ({ type, dedupeKey: { startsWith: id } })

afterAll(async () => {
  for (const id of jobs) await db.taskOutbox.deleteMany({ where: tasks(id) })
  const familyId = { in: familyIds }
  await db.photoBook.deleteMany({ where: { familyId } })
  await db.memory.deleteMany({ where: { familyId } })
  await db.mediaAsset.deleteMany({ where: { familyId } })
  await f.cleanup()
  await f.disconnect()
})

async function requestBook() {
  const family = await f.family()
  familyIds.push(family.id)
  const { token } = family.owner
  const memory = await f.memory(family, { kind: 'media' })
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(memory.occurredAt)
  const photo = await db.mediaAsset.create({ data: {
    familyId: family.id, uploaderId: family.owner.id, purpose: 'memory', mediaKind: 'photo', sourceKind: 'upload',
    originalKey: 'media-originals/test/' + randomUUID(), declaredMime: 'image/jpeg', verifiedMime: 'image/jpeg',
    width: 640, height: 480, byteSize: 10, sha256: 'a'.repeat(64), originalStatus: 'stored', renditionStatus: 'ready',
  } })
  await db.memoryMedia.create({ data: { familyId: family.id, memoryId: memory.id, mediaId: photo.id, position: 0 } })
  const path = '/api/v1/families/' + family.id + '/photo-books'
  const { body: selection } = await f.request(path + '/selections', token, 'POST', { source: 'feed', from: date, to: date })
  const { body: book } = await f.request(path, token, 'POST', { selectionId: selection.selectionId, mode: 'all' }, randomUUID())
  const id: string = book.job.jobId
  jobs.push(id)
  return { id, path: path + '/' + book.id, token }
}

test('a stalled original read cannot strand a render across early retries or overwrite a later lease', async () => {
  const { id } = await requestBook()
  const privateStorage = createPrivateStorage(env)
  const runtime = { prisma: db, privateStorage, env } as BackendRuntime
  const job = () => db.photoBookJob.findUniqueOrThrow({ where: { id } })
  const pending = { ...tasks(id), status: 'pending' as const }
  const stalled: Array<() => void> = []
  const runs: Promise<unknown>[] = []
  const blocked: Promise<unknown>[] = []
  privateStorage.storage.readObject = async () => {
    blocked.push(runs.at(-1)!)
    await new Promise<void>(resolve => stalled.push(resolve))
    throw new Error('Late read failure')
  }
  const handler = taskHandlers[type]
  const run: TaskHandler = (context, target) => {
    const work = handler.run(context, target)
    runs.push(work)
    return work
  }
  const drain = () => drainTaskOutbox(runtime, { handlers: { [type]: { ...handler, deadlineMs: 1200, run } } })
  const due = async () => db.taskOutbox.updateMany({ where: pending, data: { scheduledFor: new Date(0) } })
  try {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await drain()
      expect(stalled).toHaveLength(attempt)
      const active = await job()
      expect(active).toMatchObject({ state: 'running', attempts: attempt })
      if (attempt > 1) {
        stalled[attempt - 2]!()
        await blocked[attempt - 2]
        expect(await job()).toMatchObject({ state: 'running', lease: active.lease, attempts: attempt })
      }
      // A retry can arrive while the prior handler still ignores its aborted signal.
      for (let early = 0; early < 2; early++) {
        await due()
        await drain()
        const wakeups = await db.taskOutbox.findMany({ where: pending })
        expect(wakeups).toHaveLength(1)
        expect(+wakeups[0]!.scheduledFor).toBeGreaterThanOrEqual(+active.leaseUntil!)
        expect(await job()).toMatchObject({ state: 'running', lease: active.lease, attempts: attempt })
      }
      await db.photoBookJob.update({ where: { id }, data: { leaseUntil: new Date(0) } })
      await due()
    }
    await drain()
    expect(await job()).toMatchObject({ state: 'failed', attempts: 3, error: 'temporary', lease: null, leaseUntil: null })
    expect(await db.taskOutbox.count({ where: pending })).toBe(0)
  } finally {
    for (const release of stalled) release()
    await Promise.allSettled(runs)
  }
  expect(await job()).toMatchObject({ state: 'failed', attempts: 3 })
}, 30_000)

test('cancellation removes the durable recovery delivery as well as the original render', async () => {
  const { id, path, token } = await requestBook()
  const lease = randomUUID()
  const leaseUntil = new Date(Date.now() + 60_000)
  await db.photoBookJob.update({ where: { id }, data: { state: 'running', lease, leaseUntil, attempts: 1 } })
  const runtime = { prisma: db, env, privateStorage: createPrivateStorage(env) } as BackendRuntime
  await drainTaskOutbox(runtime, { handlers: { [type]: taskHandlers[type] } })
  const wakeup = await db.taskOutbox.findFirstOrThrow({ where: { ...tasks(id), status: 'pending' } })
  expect(wakeup).toMatchObject({ scheduledFor: leaseUntil, payload: { jobId: id, lease } })
  expect((await f.request(path + '/jobs/' + id + '/cancel', token, 'POST')).body.state).toBe('cancelled')
  expect(await db.taskOutbox.count({ where: tasks(id) })).toBe(0)
  expect(await taskHandlers[type].run({
    payload: wakeup.payload, attempt: 1, finalAttempt: false, now: new Date(), signal: new AbortController().signal,
  }, runtime)).toBe('skipped')
  expect(await db.photoBookJob.findUniqueOrThrow({ where: { id } })).toMatchObject({ state: 'cancelled', attempts: 1, lease: null })
})
