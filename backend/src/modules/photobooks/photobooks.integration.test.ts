import { afterAll, expect, test } from 'bun:test'
import { randomUUID, createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { runControlDeletionMaintenance } from '../control'
import { createApp } from '../../app'
import { createPrivateStorage } from '../../storage'
import { drainTaskOutbox } from '../../outbox'
import type { BackendRuntime } from '../../runtime'
import { photoBookPlanSchema, photoBookSelectionSchema } from '@web-app-demo/contracts'
import { childrenFixtures, type FixtureFamily } from '../../test-support/children-fixtures'

const f = childrenFixtures()
const db = f.db
const root = mkdtempSync(join(tmpdir(), 'photobook-test-'))
const privateStorage = createPrivateStorage({ ...f.env, PRIVATE_STORAGE_LOCAL_ROOT: root })
const { storage } = privateStorage
const app = createApp({ prisma: db, env: f.env, privateStorage })
const drain = () => drainTaskOutbox({ prisma: db, privateStorage, env: f.env } as BackendRuntime)
const binary = (url: string, token: string) => app.request(url, { headers: { Authorization: 'Bearer ' + token } })
async function storeOriginal(asset: { id: string; originalKey: string }, background = '#8f935b') {
  const bytes = await sharp({ create: { width: 2200, height: 2100, channels: 3, background } }).jpeg().toBuffer()
  await db.mediaAsset.update({ where: { id: asset.id }, data: { sha256: createHash('sha256').update(bytes).digest('hex'), byteSize: bytes.length } })
  await storage.writeObject({ key: asset.originalKey, body: new Blob([new Uint8Array(bytes)]).stream(),
    contentLength: bytes.length, contentType: 'image/jpeg' })
}
async function fixturePhoto(includeSecondStory = false) {
  const family = await setup()
  const route = path(family)
  const { token } = family.owner
  const { memory, assets } = await story(family, '2026-03-08T22:00:00Z', ['photo'])
  const asset = assets[0]!
  await storeOriginal(asset)
  if (includeSecondStory) {
    const second = await story(family, '2026-03-08T23:00:00Z', ['photo'])
    await storeOriginal(second.assets[0]!, '#9f935b')
  }
  const { selectionId, coverId } = (await f.request(route + '/selections', token, 'POST', feed)).body
  const book = (await f.request(route, token, 'POST', { selectionId, mode: 'all' }, randomUUID())).body
  const url = route + '/' + book.id
  return { family, route, url, token, book, memory, asset, coverId, selectionId }
}
const families: string[] = []
const path = (family: FixtureFamily) => '/api/v1/families/' + family.id + '/photo-books'
const feed = { source: 'feed', from: '2026-03-08', to: '2026-03-08' }
async function setup() {
  const family = await f.family(undefined, [{ name: 'Один', birthDate: '2025-01-31' }, 'Два'])
  families.push(family.id)
  await db.family.update({ where: { id: family.id }, data: { timezone: 'America/New_York' } })
  return family
}
async function asset(family: FixtureFamily, mediaKind: 'photo' | 'video' = 'photo') {
  const mime = mediaKind === 'photo' ? 'image/jpeg' : 'video/mp4'
  return db.mediaAsset.create({ data: {
    familyId: family.id, uploaderId: family.owner.id, sourceKind: 'upload', purpose: 'memory', mediaKind,
    originalKey: 'media-originals/synthetic-books/' + randomUUID(), declaredMime: mime, verifiedMime: mime, sha256: createHash('sha256').update(randomUUID()).digest('hex'),
    byteSize: 3, width: 640, height: 480, originalStatus: 'stored', renditionStatus: 'ready',
  } })
}
async function story(family: FixtureFamily, date: string, kinds: ('photo'|'video')[], tagged = true) {
  const memory = await f.memory(family, { kind: 'media', tags: tagged ? family.children.map(({ id }) => ({ childId: id })) : [] })
  await db.memory.update({ where: { id: memory.id }, data: { occurredAt: new Date(date) } })
  const assets = await Promise.all(kinds.map(kind => asset(family, kind)))
  await db.memoryMedia.createMany({ data: assets.map(({ id }, position) => ({ familyId: family.id, memoryId: memory.id, mediaId: id, position })) })
  return { memory, assets }
}
afterAll(async () => {
  const familyId = { in: families }
  const jobs = await db.photoBookJob.findMany({ where: { familyId } })
  await db.taskOutbox.deleteMany({ where: { type: 'photobooks:render', dedupeKey: { in: jobs.map(j => j.id) } } })
  await db.photoBookArtifact.deleteMany({ where: { familyId } })
  const authorIds = (await db.family.findMany({ where: { id: familyId } })).map(row => row.ownerUserId)
  await db.controlStorageDelete.deleteMany({ where: { OR: [{ familyId }, { userId: { in: authorIds } }] } })
  await db.controlFamilyDeletion.deleteMany({ where: { familyId } })
  await db.controlUserDeletion.deleteMany({ where: { targetUserId: { in: authorIds } } })
  await db.album.deleteMany({ where: { familyId } })
  await db.memory.deleteMany({ where: { familyId } })
  await db.mediaAsset.deleteMany({ where: { familyId } })
  await f.cleanup()
  await f.disconnect()
  rmSync(root, { force: true, recursive: true })
})

test('identical uploads appear once per chapter, retaining the featured frame and the other story text', async () => {
  const family = await setup()
  const route = path(family)
  const { token } = family.owner
  const { assets } = await story(family, '2026-03-08T22:00:00Z', ['photo', 'photo', 'photo'])
  const later = await story(family, '2026-03-08T23:00:00Z', ['photo'])
  const text = 'А потом пошёл снег'
  await db.memory.update({ where: { id: later.memory.id }, data: { body: text } })
  await Promise.all([storeOriginal(assets[0]!), storeOriginal(assets[1]!), storeOriginal(assets[2]!, '#8f935f'),
    storeOriginal(later.assets[0]!)])
  const { selectionId } = (await f.request(route + '/selections', token, 'POST', feed)).body
  const hero = assets[1]!.id
  const edits = { coverId: assets[0]!.id, photos: [{ id: hero, featured: true }] }
  const book = (await f.request(route, token, 'POST', { selectionId, mode: 'all', edits }, randomUUID())).body
  const url = route + '/' + book.id
  expect(book.content.edits.coverId).toBe(hero)
  expect(book.content.chapters[0].stories[1]).toMatchObject({ photos: [], text })
  await drain()
  const plan = photoBookPlanSchema.parse((await f.request(url, token)).body.plan)
  const pages = plan.pages.filter(p => p.kind === 'story')
  expect(pages.flatMap(p => p.frames.map(frame => frame.photoId))).toEqual([hero, assets[2]!.id])
  expect(pages.flatMap(p => p.lines.map(line => line.text))).toContain(text)
  const changed = { ...book.content.edits, coverId: null, removedIds: [...book.content.edits.removedIds, hero] }
  const next = (await f.request(url, token, 'PATCH', { expectedRevision: 1, edits: changed })).body
  expect(next.content.chapters[0].stories[0].photos.filter((p: { id: string }) => !changed.removedIds.includes(p.id)))
    .toEqual([{ id: assets[2]!.id }])
  await f.request(url, token, 'DELETE')
})

test('DST boundaries, shared child tags, mixed attachment order and frozen selection', async () => {
  const family = await setup()
  const route = path(family) + '/selections'
  const token = family.owner.token
  await story(family, '2026-03-08T04:59:59Z', ['photo'])
  await story(family, '2026-03-08T05:00:00Z', ['photo', 'video', 'photo'])
  await story(family, '2026-03-09T03:59:59.999Z', ['photo'])
  await story(family, '2026-03-09T04:00:00Z', ['photo'])
  await story(family, '2026-03-08T22:00:00Z', ['photo'], false)
  const input = { ...feed, childIds: family.children.map(c => c.id) }
  const created = await f.request(route, token, 'POST', input)
  expect(created.response.status).toBe(201)
  const first = photoBookSelectionSchema.parse(created.body)
  expect(first).toMatchObject({ photoCount: 3, storyCount: 2, timezone: 'America/New_York' })
  expect(first.chapters[0]?.stories.map(item => item.photos.length)).toEqual([2, 1])
  await story(family, '2026-03-08T21:00:00Z', ['photo'])
  const next = await f.request(route + '/' + first.selectionId + '?limit=1', token)
  expect(next.body.photoCount).toBe(3)
  expect(next.body.nextCursor).toBeTruthy()
  expect(next.body.chapters[0].stories[0].photos).toHaveLength(1)
  expect((await f.request(route, token, 'POST', { ...input, childIds: [input.childIds[0]], includeUntagged: true })).body.photoCount).toBe(5)
})

test('server creates one draft with one fenced preview, rejects key reuse, stale saves and other family access', async () => {
  const family = await setup()
  const route = path(family)
  const { token } = family.owner
  const { memory } = await story(family, '2026-03-08T22:00:00Z', ['photo', 'photo'])
  const { selectionId, coverId } = (await f.request(route + '/selections', token, 'POST', feed)).body
  const key = randomUUID()
  const create = { selectionId, mode: 'all', excludedIds: [coverId] }
  const created = await f.request(route, token, 'POST', create, key)
  expect(created.response.status).toBe(201)
  const book = created.body
  expect(book.content.theme).toBe('minimal')
  expect(book.content.chapters[0].stories[0].photos).toHaveLength(1)
  expect(book.content.coverId).not.toBe(coverId)
  expect(book.job).toMatchObject({ state: 'queued', kind: 'preview' })
  expect((await f.request(route, token, 'POST', create, key)).body.id).toBe(book.id)
  expect((await f.request(route, token, 'POST', { ...create, theme: 'minimal' }, key)).body.id).toBe(book.id)
  expect((await f.request(route, token)).body.items).toHaveLength(1)
  expect((await f.request(route + '/' + book.id + '/jobs/' + book.job.jobId + '/cancel', token, 'POST')).body.state).toBe('cancelled')
  expect((await f.request(route + '/' + book.id, token)).body.job.state).toBe('cancelled')
  const restarted = (await f.request(route + '/' + book.id + '/jobs', token, 'POST', { revision: 1, kind: 'preview' }, randomUUID())).body
  expect(restarted.state).toBe('queued')
  expect(restarted.jobId).not.toBe(book.job.jobId)
  expect((await f.request(route, token, 'POST', { ...create, theme: 'classic' }, key)).response.status).toBe(409)
  const other = await f.member(family.id)
  const url = route + '/' + book.id
  expect((await f.request(url, other.token)).response.status).toBe(404)
  expect((await f.request(route, other.token)).body.items).toEqual([])
  expect((await f.request(path(await setup()) + '/' + book.id, token)).response.status).toBe(404)
  const save = { expectedRevision: 1, edits: { title: 'Первая правка' } }
  const saved = await f.request(url, token, 'PATCH', save)
  expect(saved.body.revision).toBe(2)
  expect((await f.request(url, token, 'PATCH', save)).response.status).toBe(409)
  expect((await f.request(url, token)).body.title).toBe('Первая правка')
  await db.memory.update({ where: { id: memory.id }, data: { childTagsVersion: { increment: 1 } } })
  expect((await f.request(route, token)).body.items[0]).toMatchObject({ state: 'check', coverFileId: null })
  expect((await f.request(url, token)).body.content.chapters).toEqual([])
  expect((await f.request(url, token, 'DELETE')).body.deletedId).toBe(book.id)
  expect((await f.request(url, token, 'DELETE')).body.deletedId).toBe(book.id)
  expect(await db.memory.count({ where: { id: memory.id } })).toBe(1)
})

test('real private storage and outbox, immutable edition, reuse, revoke and source loss', async () => {
  const { family, route, url, token, asset, coverId, selectionId } = await fixturePhoto()
  const viewer = await f.member(family.id, 'viewer')
  const thumb = await binary(route + '/selections/' + selectionId + '/photos/' + coverId, token)
  expect(thumb.status).toBe(200)
  expect(thumb.headers.get('cache-control')).toBe('private, no-store')
  expect((await thumb.arrayBuffer()).byteLength).toBeGreaterThan(100)
  expect((await drain()).done).toBeGreaterThan(0)
  const draft = (await f.request(url, token)).body
  expect(draft.job.state).toBe('ready')
  expect(draft.plan.theme).toBe('minimal')
  const page = url + '/artifacts/' + draft.pages[0]
  expect((await binary(page, viewer.token)).status).toBe(404)
  const key = randomUUID()
  const pdf = { revision: 1, kind: 'pdf' }
  const created = (await f.request(url + '/jobs', token, 'POST', pdf, key)).body
  expect((await f.request(url + '/jobs', token, 'POST', pdf, key)).body.jobId).toBe(created.jobId)
  expect((await f.request(url + '/jobs', token, 'POST', { ...pdf, kind: 'print' }, key)).response.status).toBe(409)
  await drain()
  const job = (await f.request(url + '/jobs/' + created.jobId, token)).body
  expect(job.state).toBe('ready')
  expect((await f.request(url + '/jobs', token, 'POST', pdf, randomUUID())).body.fileId).toBe(job.fileId)
  const file = url + '/artifacts/' + job.fileId
  const bytes = await (await binary(file, token)).arrayBuffer()
  expect(Buffer.from(bytes).subarray(0, 5).toString()).toBe('%PDF-')
  const { editionId } = (await f.request(url + '/editions', token, 'POST', { revision: 1 })).body
  expect((await f.request(url + '/sharing', token, 'PUT', { editionId })).body.sharedEditionId).toBe(editionId)
  expect((await binary(page, viewer.token)).status).toBe(200)
  expect((await binary(file, viewer.token)).status).toBe(404)
  const reader = (await f.request(url, viewer.token)).body
  expect(reader.role).toBe('reader')
  expect(reader.content).toBeUndefined()
  expect(reader.plan).toBeUndefined()
  expect(reader.pageText).toEqual(photoBookPlanSchema.parse(draft.plan).pages.map(p => p.lines.map(l => l.text).join('\n')))
  expect(reader.pageText[0]).toContain(reader.title)
  await f.request(url, token, 'PATCH', { expectedRevision: 1, edits: { title: 'Закрытая правка' } })
  expect((await f.request(url, viewer.token)).body.title).toBe(reader.title)
  await f.request(url + '/sharing', token, 'PUT', { editionId: null })
  expect((await binary(page, viewer.token)).status).toBe(404)
  expect((await binary(page, token)).status).toBe(200)
  await f.request(url + '/sharing', token, 'PUT', { editionId })
  await db.mediaAsset.update({ where: { id: asset.id }, data: { deletedAt: new Date() } })
  expect((await binary(file, token)).status).toBe(404)
  expect((await binary(page, viewer.token)).status).toBe(404)
  expect((await f.request(route, viewer.token)).body.items).toEqual([])
  await f.request(url, token, 'DELETE')
  await drain()
  expect(await db.photoBookArtifact.count({ where: { familyId: family.id } })).toBe(0)
  expect(await storage.headObject(asset.originalKey)).not.toBeNull()
})

test('control purge captures all book keys and removes author projects in another family without changing its originals', async () => {
  const { family, token, url } = await fixturePhoto()
  const other = await fixturePhoto()
  await db.familyMember.create({ data: { familyId: other.family.id, userId: family.owner.id, role: 'full' } })
  const selection = await f.request(other.route + '/selections', token, 'POST', feed)
  const privateCopy = await f.request(other.route, token, 'POST', { selectionId: selection.body.selectionId, mode: 'all' }, randomUUID())
  await f.request(url, token, 'PATCH', { expectedRevision: 1, edits: { title: 'Синтетическое название' } })
  await drain()
  const targetUserId = family.owner.id
  const files = await db.photoBookArtifact.findMany({ where: { authorId: targetUserId } })
  expect(files.length).toBeGreaterThan(5)
  const deletedAt = new Date(Date.now() - 31 * 86400_000)
  const purgeAfter = new Date(+deletedAt + 30 * 86400_000)
  await db.user.update({ where: { id: targetUserId }, data: { controlState: 'trashed' } })
  await db.controlUserDeletion.create({ data: { targetUserId, actorUserId: other.family.owner.id, deletedAt, purgeAfter,
    families: { create: [{ familyId: family.id, originalStatus: 'active', restoreEligible: true }] } } })
  for (let pass = 0; pass < 25; pass++) {
    await runControlDeletionMaintenance({ db, storage }, new Date(Date.UTC(2030, 0, 1) + pass * 17 * 60_000), 20)
    if ((await db.user.findUniqueOrThrow({ where: { id: targetUserId } })).controlState === 'purged') break
  }
  expect(await db.controlStorageDelete.findMany({ where: { familyId: family.id, completedAt: null },
    select: { lastErrorCode: true, attempts: true } })).toEqual([])
  expect(await db.controlFamilyDeletion.findUnique({ where: { familyId: family.id }, select: { purgeStage: true, lastErrorCode: true } })).toEqual({ purgeStage: 'purged', lastErrorCode: null })
  expect((await db.user.findUniqueOrThrow({ where: { id: targetUserId } })).controlState).toBe('purged')
  expect(await db.photoBook.count({ where: { authorId: targetUserId } })).toBe(0)
  expect(await db.photoBookRevision.count({ where: { bookId: privateCopy.body.id } })).toBe(0)
  expect(await db.photoBookArtifact.count({ where: { authorId: targetUserId } })).toBe(0)
  expect(await db.photoBookSelection.count({ where: { authorId: targetUserId } })).toBe(0)
  for (const file of files) expect(await storage.headObject(file.objectKey)).toBeNull()
  expect(await storage.headObject(other.asset.originalKey)).not.toBeNull()
  expect((await f.request(other.url, other.token)).body.pages.length).toBeGreaterThan(0)
})

test('247 images across 86 posts, all minus the last image, cursor spans groups and selection remains private', async () => {
  const family = await setup()
  const route = path(family)
  const { token } = family.owner
  const memories = Array.from({ length: 86 }, (_, index) => ({
    id: randomUUID(), familyId: family.id, childId: family.children[0]!.id, authorId: family.owner.id,
    body: 'История ' + index, kind: 'media' as const, occurredAt: new Date(Date.UTC(2026, 2, 8, 10, index)), firstPublishedAt: new Date(),
  }))
  const uploads = Array.from({ length: 247 }, () => ({
    id: randomUUID(), familyId: family.id, uploaderId: family.owner.id,
    sourceKind: 'upload' as const, purpose: 'memory' as const, mediaKind: 'photo' as const, byteSize: 10,
    originalKey: 'media-originals/test/' + randomUUID(), declaredMime: 'image/jpeg', verifiedMime: 'image/jpeg',
    width: 320, height: 240, sha256: 'a'.repeat(64), originalStatus: 'stored' as const, renditionStatus: 'ready' as const,
  }))
  await db.memory.createMany({ data: memories })
  await db.mediaAsset.createMany({ data: uploads })
  await db.memoryMedia.createMany({ data: uploads.map((item, index) => ({
    familyId: family.id, memoryId: memories[index % 86]!.id, mediaId: item.id, position: Math.floor(index / 86),
  })) })
  for (const memory of memories.slice(0, 18)) {
    const video = await asset(family, 'video')
    await db.memoryMedia.create({ data: { familyId: family.id, memoryId: memory.id, mediaId: video.id, position: 3 } })
  }
  const start = (await f.request(route + '/selections', token, 'POST', feed)).body
  expect(start).toMatchObject({ photoCount: 247, storyCount: 86 })
  const target = route + '/selections/' + start.selectionId
  expect((await f.request(target, (await f.member(family.id)).token)).response.status).toBe(404)
  const all: string[] = []
  let current = start
  for (;;) {
    const page = photoBookSelectionSchema.parse(current)
    const photos = page.chapters.flatMap(c => c.stories.flatMap(s => s.photos.map(p => p.id)))
    expect(photos.length).toBeLessThanOrEqual(48)
    all.push(...photos)
    if (!page.nextCursor) break
    current = (await f.request(target + '?cursor=' + page.nextCursor, token)).body
  }
  expect(new Set(all).size).toBe(247)
  const result = await f.request(route, token, 'POST', { selectionId: start.selectionId, mode: 'all', excludedIds: [all.at(-1)] }, randomUUID())
  const included = photoBookSelectionSchema.shape.chapters.parse(result.body.content.chapters).flatMap(c => c.stories.flatMap(s => s.photos.map(p => p.id)))
  expect(included).toEqual(all.slice(0, -1))
  await f.request(route + '/' + result.body.id, token, 'DELETE')
})

test('year album keeps sparse months, direct uploads, text-only opt-in, chapter chronology and caption comments', async () => {
  const family = await setup()
  const route = path(family)
  const { token } = family.owner
  const familyId = family.id
  const { id: albumId } = await db.album.create({ data: { familyId, childId: family.children[0]!.id, kind: 'year',
    title: 'Первый год', createActorId: family.owner.id, createOperation: 'synthetic', createRequestId: randomUUID(), initialPayloadHash: 'a'.repeat(64) } })
  const entries = await Promise.all([1, 2, 3].map(monthNumber => db.albumEntry.create({ data: {
    albumId, familyId, monthNumber, kind: 'month', orderKey: 10 - monthNumber, caption: monthNumber === 2 ? 'Второй текст' : null,
  } })))
  const upload = await asset(family)
  await db.albumPhoto.create({ data: { familyId, mediaId: upload.id } })
  const { memory, assets } = await story(family, '2026-03-08T22:00:00Z', ['photo','photo','photo'])
  const links = await Promise.all([upload, assets[0]!, assets[2]!, assets[1]!, assets[0]!].map((item, i) =>
    db.albumEntrySource.create({ data: { familyId, albumId, entryId: entries[i < 4 ? 0 : 2]!.id, sourceId: item.id,
      albumPhotoMediaId: i === 0 ? item.id : null, memoryId: i === 0 ? null : memory.id,
      sourceKind: 'private_storage', kind: 'photo', position: i < 4 ? i : 0 } })))
  // PostgreSQL rejects duplicate links within a chapter, but the third month can reuse the same photo.
  const duplicate = db.albumEntrySource.create({ data: { familyId, albumId, entryId: entries[0]!.id,
    sourceId: assets[0]!.id, memoryId: memory.id, sourceKind: 'private_storage', kind: 'photo', position: 4 } })
  await expect(Promise.resolve(duplicate)).rejects.toMatchObject({ code: 'P2002' })
  await db.albumEntry.update({ where: { id: entries[0]!.id }, data: { monthCoverSourceId: links[0]!.id } })
  await db.album.update({ where: { id: albumId }, data: { coverSourceId: links[0]!.id } })
  const source = { source: 'album', albumId }
  const first = photoBookSelectionSchema.parse((await f.request(route + '/selections', token, 'POST', source)).body)
  expect(first.photoCount).toBe(5)
  expect(first.chapters.map(c => c.title)).toEqual(['Первый месяц', 'Второй месяц', 'Третий месяц'])
  expect(first.chapters[0]?.stories[0]?.text).toBeUndefined()
  expect(first.chapters[0]?.stories).toHaveLength(2)
  expect(first.chapters[0]?.stories[1]).toMatchObject({ text: memory.body, date: { precision: 'day', value: '2026-03-08' } })
  expect(first.chapters[0]?.stories[1]?.photos.map(p => p.id)).toEqual(links.slice(1, 4).map(l => l.id))
  expect(first.chapters[2]?.stories[0]?.photos[0]?.repeat).toBe(true)
  const created = (await f.request(route, token, 'POST', { selectionId: first.selectionId, mode: 'all', excludedIds: [first.coverId] }, randomUUID())).body
  expect(created.content.chapters.map((c: {title: string}) => c.title)).toEqual(['Первый месяц', 'Третий месяц'])
  expect(created.content.coverId).toBe(links[1]!.id)
  expect(created.content.chapters[1].stories[0].photos).toEqual([{ id: links[4]!.id, repeat: true }])
  const url = route + '/' + created.id
  const comment = await db.memoryComment.create({ data: { familyId, memoryId: memory.id, authorId: family.owner.id,
    body: 'Только выбранный комментарий', createRequestId: randomUUID(), initialPayloadHash: 'a'.repeat(64) } })
  const fresh = (await f.request(url, token)).body
  expect(fresh.content.chapters[0]?.stories[0]?.comments[0]?.id).toBe(comment.id)
  const edits = { stories: [{ id: fresh.content.chapters[0].stories[0].id, commentIds: [comment.id] }] }
  expect((await f.request(url, token, 'PATCH', { expectedRevision: 1, edits, settings: { comments: true } })).body.revision).toBe(2)
  await db.memoryComment.update({ where: { id: comment.id }, data: { deletedAt: new Date(), body: '', version: { increment: 1 } } })
  expect((await f.request(url, token)).body.job.state).toBe('stale')
  await f.request(url, token, 'DELETE')
})

test('expired worker cannot replace the newer attempt, expired PDF regenerates and a deleted book stays deleted during export', async () => {
  const { family, token, url, book, asset } = await fixturePhoto()
  const write = storage.writeObject.bind(storage)
  let delayed: string | null = null
  let winner: string[] = []
  storage.writeObject = async input => {
    const result = await write(input)
    if (!delayed && input.key.startsWith('photo-books/')) {
      delayed = input.key
      const past = new Date(Date.now() - 3_600_000)
      await db.photoBookJob.update({ where: { id: book.job.jobId }, data: { leaseUntil: past } })
      await db.taskOutbox.updateMany({ where: { type: 'photobooks:render', dedupeKey: book.job.jobId }, data: { updatedAt: past } })
      await drain()
      winner = (await f.request(url, token)).body.pages
    }
    return result
  }
  try { await drain() } finally { storage.writeObject = write }
  expect(winner.length).toBeGreaterThan(2)
  expect((await f.request(url, token)).body.pages).toEqual(winner)
  await drain()
  expect(await storage.headObject(delayed!)).toBeNull()
  const pdf = { kind: 'pdf', revision: 1 }
  const exportJob = async () => (await f.request(url + '/jobs', token, 'POST', pdf, randomUUID())).body
  const exported = await exportJob()
  await drain()
  const job = (await f.request(url + '/jobs/' + exported.jobId, token)).body
  expect(job.state).toBe('ready')
  await db.photoBookArtifact.update({ where: { id: job.fileId }, data: { expiresAt: new Date(0) } })
  expect((await binary(url + '/artifacts/' + job.fileId, token)).status).toBe(404)
  const replacement = await exportJob()
  expect(replacement.jobId).not.toBe(job.jobId)
  expect(replacement.state).toBe('queued')
  storage.writeObject = async input => {
    const result = await write(input)
    await f.request(url, token, 'DELETE')
    return result
  }
  try { await drain() } finally { storage.writeObject = write }
  await drain()
  expect((await f.request(url, token)).response.status).toBe(404)
  expect(await db.photoBookJob.count({ where: { bookId: book.id } })).toBe(0)
  expect(await db.photoBookArtifact.count({ where: { familyId: family.id } })).toBe(0)
  expect(await storage.headObject(asset.originalKey)).not.toBeNull()
})

async function sharedExport() {
  const fixture = await fixturePhoto()
  const { family, route, token } = fixture
  const author = await f.member(family.id, 'full')
  const selection = (await f.request(route + '/selections', author.token, 'POST', feed)).body
  const create = { selectionId: selection.selectionId, mode: 'all' }
  const draft = (await f.request(route, author.token, 'POST', create, randomUUID())).body
  const url = route + '/' + draft.id
  await drain()
  const saved = await f.request(url + '/editions', author.token, 'POST', { revision: 1 })
  const { editionId } = saved.body
  const shared = (await f.request(url + '/sharing', author.token, 'PUT', { editionId })).body
  const page = url + '/artifacts/' + shared.pages[0]
  expect((await binary(page, token)).status).toBe(200)
  const pdf = (await f.request(url + '/jobs', author.token, 'POST', { revision: 1, kind: 'pdf' }, randomUUID())).body
  expect(pdf.state).toBe('queued')
  const where = { familyId_userId: { familyId: family.id, userId: author.id } }
  return { fixture, route, author, token, where, page, url, editionId, jobId: pdf.jobId as string }
}

test('downgraded author loses pending work, rejoining cannot restore old shared links or unpublished files', async () => {
  const { fixture, author, token, where, page, url, editionId } = await sharedExport()
  await db.familyMember.update({ where, data: { role: 'viewer', version: { increment: 1 } } })
  expect((await binary(page, token)).status).toBe(404)
  expect((await f.request(url, author.token)).response.status).toBe(404)
  await db.familyMember.update({ where, data: { role: 'full', version: { increment: 1 } } })
  await drain()
  expect((await binary(page, token)).status).toBe(404)
  expect((await binary(page, author.token)).status).toBe(404)
  expect((await f.request(url, author.token)).body.job.state).toBe('stale')
  expect((await f.request(url + '/sharing', author.token, 'PUT', { editionId })).response.status).toBe(409)
  await f.request(url, author.token, 'DELETE')
  await f.request(fixture.url, token, 'DELETE')
  await drain()
})

test('examples feedAll and forest views use event dates, remove video, preserve one caption and compute only unambiguous age', async () => {
  const family = await setup()
  const route = path(family)
  const { token } = family.owner
  const [one, two] = family.children
  await db.family.update({ where: { id: family.id }, data: { timezone: 'Europe/Moscow' } })
  await db.child.update({ where: { id: one!.id }, data: { birthDate: new Date('2024-01-01') } })
  await db.child.update({ where: { id: two!.id }, data: { birthDate: new Date('2022-05-10') } })
  await story(family, '2026-07-31T20:59:59Z', ['photo'])
  const early = await story(family, '2026-07-31T21:00:00Z', ['photo'])
  await db.memoryChildTag.deleteMany({ where: { memoryId: early.memory.id, childId: one!.id } })
  const forest = await story(family, '2026-09-15T10:00:00Z', ['photo','video','photo','photo'])
  const body = 'Вот это мы сегодня были в лесу'
  await db.memory.update({ where: { id: forest.memory.id }, data: { body } })
  await story(family, '2026-10-10T09:00:00Z', ['video'])
  const hidden = await story(family, '2026-11-04T07:00:00Z', ['photo'])
  await db.memory.update({ where: { id: hidden.memory.id }, data: { status: 'deleted', deletedAt: new Date() } })
  await story(await setup(), '2026-11-05T07:00:00Z', ['photo'], false)
  const end = await story(family, '2026-12-31T20:59:59Z', ['photo'], false)
  await story(family, '2026-12-31T21:00:00Z', ['photo'])
  await Promise.all([storeOriginal(early.assets[0]!), storeOriginal(forest.assets[0]!, '#9f935b')])
  const select = async (from: string, to: string, childIds: string[] = []) =>
    photoBookSelectionSchema.parse((await f.request(route + '/selections', token, 'POST', { source: 'feed', from, to, childIds })).body)
  const first = await select('2026-08-01', '2026-12-31')
  expect(first).toMatchObject({ photoCount: 5, storyCount: 3 })
  const stories = first.chapters[0]!.stories
  expect(stories.flatMap(s => s.photos.map(p => p.id))).toEqual([
    early.assets[0]!.id, forest.assets[0]!.id, forest.assets[2]!.id, forest.assets[3]!.id, end.assets[0]!.id,
  ])
  expect(stories[1]?.age).toBeNull()
  const group = await select('2026-09-15', '2026-09-15', [one!.id])
  expect(group.chapters[0]?.stories).toMatchObject([{ text: body, age: '2 года 8 месяцев', date: { precision: 'day', value: '2026-09-15' } }])
  const empty = await select('2026-10-10', '2026-10-10')
  expect(empty.photoCount).toBe(0)
  expect((await f.request(route, token, 'POST', { selectionId: empty.selectionId, mode: 'all' }, randomUUID())).response.status).toBe(400)
  const selectedIds = [early.assets[0]!.id, forest.assets[0]!.id]
  const volume = { selectionId: first.selectionId, mode: 'explicit', selectedIds, theme: 'classic' }
  const edits = { photos: [{ id: forest.assets[0]!.id, caption: 'Бежим' }] }
  const foreign = { photos: [{ id: end.assets[0]!.id, caption: 'Другой том' }] }
  expect((await f.request(route, token, 'POST', { ...volume, edits: foreign }, randomUUID())).response.status).toBe(400)
  const draft = (await f.request(route, token, 'POST', { ...volume, edits }, randomUUID())).body
  expect(draft.content.edits).toEqual(edits)
  expect(draft.content.chapters[0].stories[1]).toMatchObject({ text: body, photos: [{ id: forest.assets[0]!.id }] })
  const url = route + '/' + draft.id
  await drain()
  const plan = photoBookPlanSchema.parse((await f.request(url, token)).body.plan)
  expect(plan.theme).toBe('classic')
  expect(plan.pages.flatMap(p => p.lines).some(line => line.text === 'Бежим')).toBe(true)
  expect(plan.pages.flatMap(p => p.lines).filter(line => line.text === body)).toHaveLength(1)
  expect(plan.pages.filter(p => p.kind === 'story').flatMap(p => p.frames.map(frame => frame.photoId))).toEqual(selectedIds)
  const subset = await f.request(url, token, 'PATCH', { expectedRevision: 1,
    choice: { selectionId: first.selectionId, mode: 'explicit', selectedIds: selectedIds.slice(0, 1) } })
  expect(subset.body.content.chapters[0].stories).toHaveLength(1)
  expect(JSON.stringify(subset.body)).not.toContain(body)
  await drain()
  const updated = photoBookPlanSchema.parse((await f.request(url, token)).body.plan)
  expect(updated.theme).toBe('classic')
  expect(JSON.stringify(updated)).not.toContain(body)
  expect(new Set(updated.pages.flatMap(p => p.frames.map(frame => frame.photoId)))).toEqual(new Set([early.assets[0]!.id]))
  await f.request(url, token, 'DELETE')
})

test('album entries preserve precision, named first day, sparse month numbers, all twelve months and chosen-only cover', async () => {
  const family = await setup()
  const familyId = family.id
  const route = path(family)
  const { token } = family.owner
  const album = await db.album.create({ data: { familyId, childId: family.children[0]!.id, kind: 'year',
    title: 'Первый год', createActorId: family.owner.id, createOperation: 'synthetic', createRequestId: randomUUID(), initialPayloadHash: 'a'.repeat(64) } })
  const albumId = album.id
  const photos: string[] = []
  for (const monthNumber of [3, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
    const date = monthNumber === 1 ? { datePrecision: 'day' as const, dateValue: '2024-01-01' }
      : monthNumber === 3 ? { datePrecision: 'month' as const, dateValue: '2024-03' }
      : monthNumber === 4 ? { datePrecision: 'year' as const, dateValue: '2024' } : {}
    const entry = await db.albumEntry.create({ data: { albumId, familyId, monthNumber, kind: 'month', orderKey: monthNumber,
      ...date, ...(monthNumber === 1 ? { title: 'Первый день', caption: 'Мы дома!' } : {}) } })
    for (let position = 0; position < (monthNumber === 1 ? 2 : 1); position++) {
      const upload = await asset(family)
      await db.albumPhoto.create({ data: { familyId, mediaId: upload.id } })
      const link = await db.albumEntrySource.create({ data: { familyId, albumId, entryId: entry.id, sourceId: upload.id,
        albumPhotoMediaId: upload.id, sourceKind: 'private_storage', kind: 'photo', position } })
      photos.push(link.id)
      if (monthNumber === 1 && !position) await db.album.update({ where: { id: albumId }, data: { coverSourceId: link.id } })
    }
    if (monthNumber === 1) {
      const sparse = photoBookSelectionSchema.parse((await f.request(route + '/selections', token, 'POST', { source: 'album', albumId })).body)
      expect(sparse.photoCount).toBe(3)
      expect(sparse.chapters.map(c => c.caption)).toEqual(['Мы дома!', null])
      expect(sparse.chapters[0]?.title).toContain('Первый день')
      expect(sparse.chapters[1]?.title).toBe('Третий месяц')
      expect(sparse.chapters[0]?.date).toEqual({ precision: 'day', value: '2024-01-01' })
      expect(sparse.chapters[1]?.date).toEqual({ precision: 'month', value: '2024-03' })
      const draft = (await f.request(route, token, 'POST', { selectionId: sparse.selectionId, mode: 'all', excludedIds: [photos[1]] }, randomUUID())).body
      expect(draft.content.coverId).toBe(photos[2])
      expect(draft.content.chapters[0].stories[0].age ?? null).toBeNull()
      await f.request(route + '/' + draft.id, token, 'DELETE')
    }
  }
  const full = photoBookSelectionSchema.parse((await f.request(route + '/selections', token, 'POST', { source: 'album', albumId })).body)
  expect(full.chapters).toHaveLength(12)
  expect(full.chapters[3]?.date).toEqual({ precision: 'year', value: '2024' })
  expect(full.chapters[11]?.date).toEqual({ precision: 'unknown', value: null })
  expect(full.chapters[11]?.title).toBe('Двенадцатый месяц')
})

test('events, workshop and free source lists preserve order and child quotes across an actual cursor', async () => {
  const family = await setup()
  const familyId = family.id
  const assets = []
  for (let n = 0; n < 51; n++) assets.push(await asset(family))
  await db.albumPhoto.createMany({ data: assets.map(a => ({ familyId, mediaId: a.id })) })
  for (const kind of ['events', 'workshop', 'free'] as const) {
    const { id: albumId } = await db.album.create({ data: { familyId, childId: kind === 'free' ? null : family.children[0]!.id,
      kind, title: 'Истории', createActorId: family.owner.id, createOperation: 'synthetic', createRequestId: randomUUID(), initialPayloadHash: 'a'.repeat(64) } })
    const entries = await Promise.all([2, 1].map(orderKey => db.albumEntry.create({ data: { familyId, albumId, orderKey,
      kind: kind === 'workshop' ? 'work' : 'event', childQuote: kind === 'workshop' ? 'Это я!' : null, title: 'Работа ' + orderKey } })))
    const links = assets.map((item, i) => ({
      id: randomUUID(), familyId, albumId, entryId: entries[i < 50 ? 1 : 0]!.id, sourceId: item.id,
      albumPhotoMediaId: item.id, sourceKind: 'private_storage' as const, kind: 'photo' as const, position: i % 50,
    }))
    await db.albumEntrySource.createMany({ data: [...links].reverse() })
    const route = path(family) + '/selections'
    const first = photoBookSelectionSchema.parse((await f.request(route, family.owner.token, 'POST', { source: 'album', albumId })).body)
    const second = photoBookSelectionSchema.parse((await f.request(route + '/' + first.selectionId + '?cursor=' + first.nextCursor, family.owner.token)).body)
    expect(first.photoCount).toBe(51)
    expect(second.nextCursor).toBeNull()
    expect(first.chapters[0]?.title).toBe('Работа 1')
    expect(second.chapters.at(-1)?.title).toBe('Работа 2')
    if (kind === 'workshop') expect(second.chapters[0]?.quote).toBe('Это я!')
    const order = [first, second].flatMap(p => p.chapters.flatMap(c => c.stories.flatMap(s => s.photos.map(photo => photo.id))))
    expect(order).toEqual(links.map(link => link.id))
  }
})

test('reopen preview, save a selected comment, print and revoke while an authorized read is in progress', async () => {
  const { family, route, url, token, memory, asset } = await fixturePhoto()
  const reader = await f.member(family.id)
  const createComment = async (body: string) => db.memoryComment.create({ data: { familyId: family.id,
    memoryId: memory.id, authorId: family.owner.id, body, createRequestId: randomUUID(), initialPayloadHash: 'a'.repeat(64) } })
  const chosen = await createComment('Взяли с собой')
  await createComment('Лишняя реплика')
  await drain()
  const original = (await f.request(url, token)).body
  expect(original.plan.fonts).toBe('dejavu-2_37_3')
  expect((await f.request(route, token)).body.items).toHaveLength(1)
  expect((await f.request(url, token, 'PATCH', { expectedRevision: 1, lastPage: 2 })).body.lastPage).toBe(2)
  expect((await f.request(url, token)).body.lastPage).toBe(2)
  const edits = { stories: [{ id: original.content.chapters[0].stories[0].id, commentIds: [chosen.id] }] }
  await f.request(url, token, 'PATCH', { expectedRevision: 1, edits, settings: { comments: true } })
  await drain()
  const draft = (await f.request(url, token)).body
  expect(JSON.stringify(draft.plan)).toContain('Взяли с собой')
  expect(JSON.stringify(draft.plan)).not.toContain('Лишняя реплика')
  const print = (await f.request(url + '/jobs', token, 'POST', { revision: 2, kind: 'print' }, randomUUID())).body
  await drain()
  const printed = (await f.request(url + '/jobs/' + print.jobId, token)).body
  expect(printed.state).toBe('ready')
  const zip = await binary(url + '/artifacts/' + printed.fileId, token)
  expect(zip.headers.get('content-type')).toBe('application/zip')
  expect(Buffer.from(await zip.arrayBuffer()).subarray(0, 2).toString()).toBe('PK')
  const editionId = (await f.request(url, token)).body.editions[0].editionId
  await f.request(url + '/sharing', token, 'PUT', { editionId })
  const page = url + '/artifacts/' + draft.pages[0]
  expect((await binary(page, reader.token)).status).toBe(200)
  const read = storage.readObject.bind(storage)
  storage.readObject = async input => {
    const file = await read(input)
    await db.memoryComment.update({ where: { id: chosen.id }, data: { deletedAt: new Date(), body: '', version: 2 } })
    return file
  }
  try { expect((await binary(page, reader.token)).status).toBe(404) } finally { storage.readObject = read }
  expect((await f.request(url, reader.token)).response.status).toBe(404)
  expect((await f.request(url, token)).body.job.state).toBe('stale')
  await drain()
  expect(await db.photoBookArtifact.count({ where: { familyId: family.id } })).toBe(0)
  expect(await storage.headObject(asset.originalKey)).not.toBeNull()
  await f.request(url, token, 'DELETE')
})

test('missing original fails preview without substituting a rendition', async () => {
  const { token, url, asset } = await fixturePhoto()
  await storage.deleteObject(asset.originalKey)
  await drain()
  const result = await f.request(url, token)
  expect(result.body.job).toMatchObject({ state: 'failed', error: 'unavailable', actions: ['check'] })
  expect(result.body.pages).toEqual([])
  await f.request(url, token, 'DELETE')
})

test('reviewing a stale selection keeps only still permitted IDs and omits new, removed and unchosen frames', async () => {
  const family = await setup()
  const route = path(family)
  const { token } = family.owner
  const kept = await story(family, '2026-03-08T10:00:00Z', ['photo', 'photo'])
  const lost = await story(family, '2026-03-08T11:00:00Z', ['photo'])
  await storeOriginal(lost.assets[0]!)
  const { selectionId } = (await f.request(route + '/selections', token, 'POST', feed)).body
  const frozen = route + '/selections/' + selectionId
  const thumb = frozen + '/photos/' + lost.assets[0]!.id
  expect((await binary(thumb, token)).status).toBe(200)
  expect((await f.request(frozen, token)).body.photoCount).toBe(3)
  const created = (await f.request(route, token, 'POST', { selectionId, mode: 'all', excludedIds: [kept.assets[1]!.id] }, randomUUID())).body
  const url = route + '/' + created.id
  const [added] = await Promise.all([
    story(family, '2026-03-08T12:00:00Z', ['photo']),
    db.memory.update({ where: { id: lost.memory.id }, data: { status: 'deleted', deletedAt: new Date() } }),
  ])
  expect((await binary(thumb, token)).status).toBe(404)
  expect((await f.request(frozen, token)).response.status).toBe(409)
  expect((await f.request(route, token, 'POST', { selectionId, mode: 'all' }, randomUUID())).response.status).toBe(409)
  const reviewed = (await f.request(url, token)).body
  expect(reviewed.job.state).toBe('stale')
  expect(reviewed.content.chapters).toEqual([{ id: 'feed', stories: [{ id: 'feed:' + kept.memory.id, photos: [{ id: kept.assets[0]!.id }] }] }])
  expect(JSON.stringify(reviewed)).not.toContain(lost.assets[0]!.id)
  const fresh = photoBookSelectionSchema.parse((await f.request(route + '/selections', token, 'POST', feed)).body)
  expect(fresh.photoCount).toBe(3)
  expect(fresh.chapters[0]!.stories.flatMap(s => s.photos.map(p => p.id))).toEqual([...kept.assets, ...added.assets].map(a => a.id))
  const result = await f.request(url, token, 'PATCH', { expectedRevision: 1,
    choice: { selectionId: fresh.selectionId, mode: 'explicit', selectedIds: [kept.assets[0]!.id] } })
  expect(result.body.job.state).toBe('queued')
  await f.request(url, token, 'DELETE')
})

async function interruptExport(jobId: string, change: () => Promise<void>) {
  const write = storage.writeObject.bind(storage)
  let temporary: { id: string; objectKey: string } | undefined
  storage.writeObject = async input => {
    const result = await write(input)
    if (input.contentType === 'application/pdf') {
      const file = await db.photoBookArtifact.findFirstOrThrow({ where: { jobId, objectKey: input.key, ready: false } })
      await change()
      temporary = file
    }
    return result
  }
  try { await drain() } finally { storage.writeObject = write }
  expect(temporary).toBeDefined()
  // Check publication before any HTTP request can invalidate a mistakenly published result.
  expect((await db.photoBookJob.findUniqueOrThrow({ where: { id: jobId } })).state).toBe('stale')
  expect(await db.photoBookArtifact.count({ where: { jobId, ready: true } })).toBe(0)
  return temporary!
}

test('removing a full author during export and readmitting them requires fresh review and explicit sharing', async () => {
  const { fixture, route, author, token, where, page, url, editionId, jobId } = await sharedExport()
  const file = await interruptExport(jobId, async () => {
    await db.familyMember.update({ where, data: { revokedAt: new Date(), version: { increment: 1 } } })
  })
  expect((await binary(page, token)).status).toBe(404)
  expect((await f.request(url, author.token)).response.status).toBe(404)
  await db.familyMember.update({ where, data: { revokedAt: null, version: { increment: 1 }, membershipEpoch: { increment: 1 } } })
  expect((await binary(page, token)).status).toBe(404)
  expect((await binary(page, author.token)).status).toBe(404)
  expect((await binary(url + '/artifacts/' + file.id, author.token)).status).toBe(404)
  expect((await f.request(url, author.token)).body).toMatchObject({ job: { state: 'stale' }, pages: [], sharedEditionId: null })
  expect((await f.request(url + '/sharing', author.token, 'PUT', { editionId })).response.status).toBe(409)
  const { selectionId } = (await f.request(route + '/selections', author.token, 'POST', feed)).body
  const revised = await f.request(url, author.token, 'PATCH', { expectedRevision: 1, choice: { selectionId, mode: 'all' } })
  expect(revised.body).toMatchObject({ revision: 2, sharedEditionId: null })
  await drain()
  expect(await storage.headObject(file.objectKey)).toBeNull()
  expect((await f.request(url, token)).response.status).toBe(404)
  const edition = (await f.request(url + '/editions', author.token, 'POST', { revision: 2 })).body
  const shared = (await f.request(url + '/sharing', author.token, 'PUT', { editionId: edition.editionId })).body
  expect((await binary(url + '/artifacts/' + shared.pages[0], token)).status).toBe(200)
  expect((await binary(page, token)).status).toBe(404)
  await f.request(url, author.token, 'DELETE')
  await f.request(fixture.url, token, 'DELETE')
  await drain()
})

for (const change of ['photo deletion', 'caption edit'] as const) {
  test(change + ' after the PDF write prevents publication and closes existing page links', async () => {
    const { fixture, author, token, page, url, jobId } = await sharedExport()
    const { memory, asset } = fixture
    const file = await interruptExport(jobId, async () => {
      if (change === 'photo deletion') {
        await db.mediaAsset.update({ where: { id: asset.id }, data: { deletedAt: new Date() } })
        // A retry takes over while the original worker has yet to publish its output.
        const past = new Date(Date.now() - 3_600_000)
        await db.photoBookJob.update({ where: { id: jobId }, data: { leaseUntil: past } })
        await db.taskOutbox.updateMany({ where: { type: 'photobooks:render', dedupeKey: jobId }, data: { updatedAt: past } })
        await drain()
      } else {
        await db.memory.update({ where: { id: memory.id }, data: { body: 'Новая подпись', version: { increment: 1 } } })
      }
    })
    if (change === 'photo deletion') expect((await db.photoBookJob.findUniqueOrThrow({ where: { id: jobId } })).attempts).toBe(2)
    expect((await binary(page, token)).status).toBe(404)
    expect((await binary(page, author.token)).status).toBe(404)
    expect((await binary(url + '/artifacts/' + file.id, author.token)).status).toBe(404)
    expect((await f.request(url, token)).response.status).toBe(404)
    expect((await f.request(url + '/jobs/' + jobId, author.token)).body).toMatchObject({ state: 'stale', fileId: null })
    const reviewed = (await f.request(url, author.token)).body
    expect(reviewed).toMatchObject({ pages: [], plan: null, sharedEditionId: null, content: { chapters: [] } })
    expect(JSON.stringify(reviewed)).not.toContain(memory.body!)
    await drain()
    expect(await storage.headObject(file.objectKey)).toBeNull()
    await f.request(url, author.token, 'DELETE')
    await f.request(fixture.url, token, 'DELETE')
    await drain()
  })
}

test('removing a child tag alone changes the selection and age without editing the publication', async () => {
  const family = await setup()
  const route = path(family)
  const { token } = family.owner
  const { memory, assets } = await story(family, '2026-03-08T22:00:00Z', ['photo'])
  const [first, second] = family.children
  const select = async (childId: string) => photoBookSelectionSchema.parse(
    (await f.request(route + '/selections', token, 'POST', { ...feed, childIds: [childId] })).body)
  const original = await select(first!.id)
  expect(original.chapters[0]!.stories[0]!.age).toBe('1 год 1 месяц')
  const book = (await f.request(route, token, 'POST', { selectionId: original.selectionId, mode: 'all' }, randomUUID())).body
  const url = route + '/' + book.id

  const [removed, unchanged] = await db.$transaction([
    db.memoryChildTag.deleteMany({ where: { memoryId: memory.id, childId: first!.id } }),
    db.memory.update({ where: { id: memory.id }, data: { childTagsVersion: { increment: 1 } } }),
  ])
  expect(removed.count).toBe(1)
  expect(unchanged).toMatchObject({ version: memory.version, body: memory.body, childTagsVersion: memory.childTagsVersion + 1 })
  expect((await f.request(route + '/selections/' + original.selectionId, token)).response.status).toBe(409)
  expect((await f.request(url, token)).body).toMatchObject({ job: { state: 'stale' }, content: { chapters: [] } })
  expect((await select(first!.id)).photoCount).toBe(0)
  const current = await select(second!.id)
  expect(current.chapters[0]!.stories).toMatchObject([{ age: null, text: memory.body, photos: [{ id: assets[0]!.id }] }])
  await f.request(url, token, 'DELETE')
})

test.each(['failed', 'pending'] as const)('a %s source original revokes the shared page, PDF and thumbnails during a read', async originalStatus => {
  const { family, token, url, route, asset, coverId, selectionId, memory, book } = await fixturePhoto(true)
  expect(book.content.chapters[0].stories).toHaveLength(2)
  const viewer = await f.member(family.id, 'viewer')
  await drain()
  const pdf = (await f.request(url + '/jobs', token, 'POST', { revision: 1, kind: 'pdf' }, randomUUID())).body
  await drain()
  const job = (await f.request(url + '/jobs/' + pdf.jobId, token)).body
  expect(job.state).toBe('ready')
  const editionId = (await f.request(url, token)).body.editions[0].editionId
  const shared = (await f.request(url + '/sharing', token, 'PUT', { editionId })).body
  const page = url + '/artifacts/' + shared.pages[0]
  const file = url + '/artifacts/' + job.fileId
  const preview = url + '/photos/' + coverId + '?revision=1'
  const thumb = route + '/selections/' + selectionId + '/photos/' + coverId
  expect((await binary(page, viewer.token)).status).toBe(200)
  for (const endpoint of [file, preview, thumb]) expect((await binary(endpoint, token)).status).toBe(200)

  const read = storage.readObject.bind(storage)
  let changed = false
  storage.readObject = async input => {
    const result = await read(input)
    await db.mediaAsset.update({ where: { id: asset.id }, data: { originalStatus } })
    changed = true
    return result
  }
  let duringRead: Response
  try { duringRead = await binary(page, viewer.token) } finally { storage.readObject = read }
  expect(changed).toBe(true)
  const reader = await f.request(url, viewer.token)
  const statuses = {
    duringRead: duringRead.status, reader: reader.response.status, page: (await binary(page, viewer.token)).status,
    pdf: (await binary(file, token)).status, preview: (await binary(preview, token)).status, thumb: (await binary(thumb, token)).status,
  }
  expect(statuses).toEqual({ duringRead: 404, reader: 404, page: 404, pdf: 404, preview: 404, thumb: 404 })
  expect(JSON.stringify(reader.body)).not.toContain(memory.body!)
  expect(JSON.stringify(reader.body)).not.toContain(shared.title)
  expect(JSON.stringify(reader.body)).not.toContain(asset.originalKey)
  expect((await f.request(route, viewer.token)).body.items).toEqual([])
  expect((await f.request(url, token)).body).toMatchObject({ job: { state: 'stale' }, pages: [], plan: null })
  expect((await f.request(route + '/selections', token, 'POST', feed)).body.photoCount).toBe(1)
  await f.request(url, token, 'DELETE')
})
