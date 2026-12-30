import { requireIntegrationDatabaseUrl } from '../../test-support/integration-database'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { SignJWT } from 'jose'
import { OpenAPIHono } from '@hono/zod-openapi'
import sharp from 'sharp'

import { createApp } from '../../app'
import { createPrisma } from '../../db'
import { createPrismaIdempotencyExecutor } from '../../idempotency'
import { Prisma } from '../../generated/prisma/client'
import { loadEnv } from '../../env'
import { createPrivateStorage } from '../../storage'
import { runBackgroundJob } from '../../jobs'
import { disabledEmailDelivery } from '../../email'
import { pngFixture } from '../../storage/storage-contract'
import { createAuthModule, signAccessToken } from '../auth'
import { createFamiliesModule } from '../families'
import { createMaxVideoPlayback } from '../max'
import { createMediaTasks } from '.'
import { MediaService } from './application/media-service'
import { PrismaMediaRepository } from './infrastructure/prisma-media-repository'
import { processPhoto } from './infrastructure/photo-processor'
import { probeMediaWithRunner } from './infrastructure/media-probe'
import { createFfmpegRunner } from './infrastructure/ffmpeg-runner'
import { videoPosterObjectKey } from './infrastructure/video-poster'
import { createMediaRoutes } from './transport/routes'

const databaseUrl = requireIntegrationDatabaseUrl()

describe('Private media API', () => {
  const storageRoot = resolve('.test-media-storage')
  const prisma = createPrisma(databaseUrl!)
  const env = loadEnv({
    DATABASE_URL: databaseUrl!,
    JWT_SECRET: '0123456789abcdef'.repeat(4),
    CORS_ORIGINS: 'http://localhost:5173',
    AUTH_RATE_LIMIT_MAX: '10000',
    PRIVATE_STORAGE_DRIVER: 'filesystem',
    PRIVATE_STORAGE_LOCAL_ROOT: storageRoot,
    PRIVATE_STORAGE_LOCAL_PUBLIC_URL: 'http://localhost:4000',
    PRIVATE_STORAGE_UPLOAD_MAX_BYTES: '100000000',
    MEDIA_FAMILY_QUOTA_BYTES: '150',
  })
  const privateStorage = createPrivateStorage(env)
  const app = createApp({ env, prisma, privateStorage })

  beforeEach(async () => {
    await clearFixtures()
    await rm(storageRoot, { recursive: true, force: true })
    await mkdir(storageRoot, { recursive: true })
  })

  afterAll(async () => {
    await clearFixtures()
    await prisma.$disconnect()
    await rm(storageRoot, { recursive: true, force: true })
  })

  test('real HTTP photo PUT is physically present before finalize and appears in the feed', async () => {
    const owner = await admittedUser('Владелец', '43010')
    const family = await createFamily(owner.token, 'Семья')
    const jpeg = new Uint8Array(await sharp({
      create: { width: 16, height: 16, channels: 3, background: '#aabbcc' },
    }).jpeg().toBuffer())
    const photoApp = createApp({ env: { ...env, MEDIA_FAMILY_QUOTA_BYTES: 1_000_000 }, prisma, privateStorage })
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (request) => photoApp.fetch(request) })
    const base = `http://127.0.0.1:${server.port}`
    const api = async (path: string, method: string, body?: unknown, key?: string) => {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${owner.token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      return { response, body: await response.json() as any }
    }

    try {
      const familyPath = `/api/v1/families/${family.body.family.id}`
      const reserved = await api(`${familyPath}/uploads`, 'POST', {
        purpose: 'memory', kind: 'photo', contentType: 'image/jpeg', byteSize: jpeg.byteLength,
      })
      expect(reserved.response.status).toBe(201)
      const signed = new URL(reserved.body.upload.url)
      const uploaded = await fetch(`${base}${signed.pathname}${signed.search}`, {
        method: reserved.body.upload.method,
        headers: reserved.body.upload.headers,
        body: jpeg as unknown as BodyInit,
        credentials: 'omit',
      })
      expect(uploaded.status).toBe(200)
      const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: reserved.body.assetId } })
      expect(await Bun.file(resolve(storageRoot, 'objects', asset.originalKey)).exists()).toBe(true)
      expect(await privateStorage.storage.headObject(asset.originalKey)).toMatchObject({
        contentLength: jpeg.byteLength, contentType: 'image/jpeg',
      })
      const finalized = await api(`${familyPath}/uploads/${reserved.body.upload.uploadId}/finalize`, 'POST')
      expect(finalized.response.status).toBe(200)
      expect(finalized.body.asset.originalStatus).toBe('stored')
      const memory = await api(`${familyPath}/memories`, 'POST', {
        kind: 'photo', childId: family.body.child.id, body: '',
        occurredAt: new Date(Date.now() - 30_000).toISOString(), mediaIds: [asset.id],
      }, randomUUID())
      expect(memory.response.status).toBe(201)
      const feed = await api(`${familyPath}/memories`, 'GET')
      expect(feed.body.items).toContainEqual(expect.objectContaining({ id: memory.body.id, kind: 'photo' }))
    } finally {
      server.stop(true)
    }
  })

  test('committed photo remains ready when temporary-directory cleanup fails', async () => {
    const owner = await admittedUser('Cleanup owner', '43004')
    const family = await createFamily(owner.token, 'Cleanup family')
    let cleanupReached = false
    let cleanupDirectory: string | undefined
    const auth = createAuthModule({ db: prisma, emailDelivery: disabledEmailDelivery, env })
    const families = createFamiliesModule({ db: prisma,
      idempotencyExecutor: createPrismaIdempotencyExecutor(prisma), idempotencySecret: env.JWT_SECRET,
      familyQuotaBytes: env.MEDIA_FAMILY_QUOTA_BYTES, multiFamilyActivation: env.MULTI_FAMILY_ACTIVATION,
      requireAuth: auth.requireAuth })
    const ffmpeg = createFfmpegRunner({ ffmpegPath: env.FFMPEG_PATH, ffprobePath: env.FFPROBE_PATH })
    const service = new MediaService(families.access, new PrismaMediaRepository(prisma), privateStorage.storage, {
      familyQuotaBytes: env.MEDIA_FAMILY_QUOTA_BYTES,
      maxPendingUploads: env.MEDIA_MAX_PENDING_UPLOADS,
      reservationTtlSeconds: env.MEDIA_RESERVATION_TTL_SECONDS,
      uploadUrlTtlSeconds: env.MEDIA_UPLOAD_URL_TTL_SECONDS,
    }, processPhoto, (path, kind) => probeMediaWithRunner(path, kind, ffmpeg), () => new Date(), async (directory) => {
        cleanupDirectory = directory
        cleanupReached = true
        throw new Error('injected cleanup failure after finalization')
      }, () => undefined,
    )
    const cleanupFaultApp = new OpenAPIHono()
    cleanupFaultApp.route('/storage', privateStorage.httpRoutes!)
    cleanupFaultApp.route('/api/v1', createMediaRoutes({ authenticateMediaAccess: auth.authenticateMediaAccess,
      cookieSecure: env.COOKIE_SECURE, requireAuth: auth.requireAuth, service }))
    let finalized: Awaited<ReturnType<typeof uploadPhoto>>
    try {
      finalized = await uploadPhoto(owner.token, family.body.family.id, 'memory', pngFixture, cleanupFaultApp)
    } finally {
      if (cleanupDirectory) await rm(cleanupDirectory, { recursive: true, force: true })
    }

    expect(finalized.finalized.response.status).toBe(200)
    expect(cleanupReached).toBe(true)
    expect(finalized.finalized.body.asset).toMatchObject({
      id: finalized.reserved.body.assetId,
      originalStatus: 'stored',
      renditionStatus: 'ready',
    })
    const [asset, familyState] = await Promise.all([
      prisma.mediaAsset.findUniqueOrThrow({ where: { id: finalized.reserved.body.assetId } }),
      prisma.family.findUniqueOrThrow({ where: { id: family.body.family.id } }),
    ])
    expect(asset).toMatchObject({ originalStatus: 'stored', renditionStatus: 'ready', deletedAt: null })
    expect(familyState.storageReservedBytes).toBe(0n)
    expect(familyState.storageUsedBytes).toBe(BigInt(pngFixture.byteLength))
    expect(await privateStorage.storage.headObject(asset.originalKey)).toMatchObject({ contentLength: pngFixture.byteLength })
    const displayVariant = await prisma.mediaVariant.findFirstOrThrow({ where: { mediaId: asset.id, variant: 'display' } })
    expect(await privateStorage.storage.headObject(displayVariant.objectKey)).toMatchObject({ contentType: 'image/webp' })
    const rendition = await privateStorage.storage.readObject({ key: displayVariant.objectKey })
    if (!rendition) throw new Error('Committed display variant is missing from private storage')
    expect((await new Response(rendition.body).arrayBuffer()).byteLength).toBeGreaterThan(0)
  })

  test('full uploads a photo and published members receive private HEAD and single-range bytes', async () => {
    const owner = await admittedUser('Владелец', '43001')
    const viewer = await admittedUser('Зритель', '43002')
    const outsider = await admittedUser('Чужой', '43003')
    const family = await createFamily(owner.token, 'Семья')
    const foreignFamily = await createFamily(outsider.token, 'Другая семья')
    await inviteMember(owner.token, viewer.token, family.body.family.id, 'viewer')
    const viewerMembership = await prisma.familyMember.findUniqueOrThrow({
      where: { familyId_userId: { familyId: family.body.family.id, userId: viewer.userId } },
    })

    const uploaded = await uploadPhoto(owner.token, family.body.family.id, 'memory', pngFixture)
    expect(uploaded.finalized.response.status).toBe(200)
    expect(uploaded.finalized.body.asset).toMatchObject({
      id: uploaded.reserved.body.assetId,
      purpose: 'memory',
      kind: 'photo',
      originalStatus: 'stored',
      renditionStatus: 'ready',
    })

    const memory = await jsonRequest(
      `/api/v1/families/${family.body.family.id}/memories`, owner.token, 'POST', {
        kind: 'photo', childId: family.body.child.id, body: '',
        occurredAt: new Date(Date.now() - 30_000).toISOString(),
        mediaIds: [uploaded.reserved.body.assetId],
      }, randomUUID(),
    )
    expect(memory.response.status).toBe(201)
    expect(memory.body.attachments).toHaveLength(1)
    const feed = await jsonRequest(`/api/v1/families/${family.body.family.id}/memories`, viewer.token, 'GET')
    expect(feed.response.status).toBe(200)
    expect(feed.body.items).toContainEqual(expect.objectContaining({
      id: memory.body.id,
      kind: 'photo',
      attachments: [expect.objectContaining({ id: uploaded.reserved.body.assetId })],
    }))

    const contentPath = `/api/v1/families/${family.body.family.id}/media/${uploaded.reserved.body.assetId}/content?variant=original`
    const head = await app.request(contentPath, {
      method: 'HEAD', headers: { Authorization: `Bearer ${viewer.token}` },
    })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(pngFixture.byteLength))
    expect(head.headers.get('cache-control')).toBe('private, no-store')
    expect(head.headers.get('referrer-policy')).toBe('no-referrer')

    const displayPath = contentPath.replace('variant=original', 'variant=display')
    const display = await app.request(displayPath, {
      headers: { Authorization: `Bearer ${viewer.token}` },
    })
    expect(display.status).toBe(200)
    expect(display.headers.get('cache-control')).toBe('private, no-cache')
    const displayEtag = display.headers.get('etag')
    expect(displayEtag).toBeTruthy()
    const unchanged = await app.request(displayPath, {
      headers: { Authorization: `Bearer ${viewer.token}`, 'If-None-Match': displayEtag! },
    })
    expect(unchanged.status).toBe(304)
    expect(unchanged.headers.get('cache-control')).toBe('private, no-cache')
    expect(await unchanged.arrayBuffer()).toHaveLength(0)

    const partial = await app.request(contentPath, {
      headers: { Authorization: `Bearer ${viewer.token}`, Range: 'bytes=8-19' },
    })
    expect(partial.status).toBe(206)
    expect(partial.headers.get('content-range')).toBe(`bytes 8-19/${pngFixture.byteLength}`)
    expect(partial.headers.get('cache-control')).toBe('private, no-store')
    expect(Buffer.from(await partial.arrayBuffer())).toEqual(pngFixture.subarray(8, 20))

    const mediaSession = await app.request(`/api/v1/families/${family.body.family.id}/media/playback-session`, {
      method: 'POST', headers: { Authorization: `Bearer ${viewer.token}` },
    })
    expect(mediaSession.status).toBe(204)
    const mediaCookie = mediaSession.headers.get('set-cookie')?.split(';')[0]
    expect(mediaCookie).toMatch(/^our_memories_media_access=/)

    const playbackBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 77, 52, 65, 32])
    const playbackKey = `media-playback/${uploaded.reserved.body.assetId}`
    await privateStorage.storage.writeObject({
      key: playbackKey,
      body: new Blob([playbackBytes]).stream(),
      contentLength: playbackBytes.byteLength,
      contentType: 'audio/mp4',
    })
    await prisma.mediaVariant.create({ data: {
      familyId: family.body.family.id,
      mediaId: uploaded.reserved.body.assetId,
      variant: 'playback',
      objectKey: playbackKey,
      sha256: 'a'.repeat(64),
      byteSize: BigInt(playbackBytes.byteLength),
      mime: 'audio/mp4',
      width: null,
      height: null,
      durationMs: 1_000,
      codec: 'mp4a.40.2',
    } })
    const playbackPath = contentPath.replace('variant=original', 'variant=playback')
    const cookieHead = await app.request(playbackPath, { method: 'HEAD', headers: { Cookie: mediaCookie! } })
    expect(cookieHead.status).toBe(200)
    expect(cookieHead.headers.get('content-type')).toBe('audio/mp4')
    const playbackRange = await app.request(playbackPath, {
      headers: { Cookie: mediaCookie!, Range: 'bytes=0-1023' },
    })
    expect(playbackRange.status).toBe(206)
    expect(playbackRange.headers.get('accept-ranges')).toBe('bytes')
    expect(playbackRange.headers.get('content-range')).toBe(`bytes 0-${playbackBytes.byteLength - 1}/${playbackBytes.byteLength}`)
    expect(playbackRange.headers.get('content-type')).toBe('audio/mp4')

    const cookieRange = await app.request(contentPath, {
      headers: { Cookie: mediaCookie!, Range: 'bytes=8-19' },
    })
    expect(cookieRange.status).toBe(206)
    expect(cookieRange.headers.get('accept-ranges')).toBe('bytes')
    expect(cookieRange.headers.get('content-range')).toBe(`bytes 8-19/${pngFixture.byteLength}`)
    expect(cookieRange.headers.get('content-length')).toBe('12')
    expect(cookieRange.headers.get('content-type')).toBe('image/png')
    expect((await app.request(contentPath, { headers: { Range: 'bytes=0-3' } })).status).toBe(401)
    expect((await app.request(`/api/v1/families/${family.body.family.id}`)).status).toBe(401)
    expect((await app.request(playbackPath, {
      headers: { Cookie: await expiredCookie(viewer.userId, viewer.sessionId) },
    })).status).toBe(401)

    expect((await app.request(contentPath, {
      headers: { Authorization: `Bearer ${outsider.token}` },
    })).status).toBe(404)
    expect((await app.request(contentPath.replace(family.body.family.id, foreignFamily.body.family.id), {
      headers: { Cookie: mediaCookie! },
    })).status).toBe(404)
    for (const request of [
      app.request(contentPath.replace('variant=original', 'variant=preview'), { method: 'HEAD', headers: { Authorization: `Bearer ${outsider.token}` } }),
      app.request(contentPath, { headers: { Authorization: `Bearer ${outsider.token}`, Range: 'bytes=0-3' } }),
    ]) expect((await request).status).toBe(404)
    const unsatisfiable = await app.request(contentPath, {
      headers: { Authorization: `Bearer ${viewer.token}`, Range: 'bytes=999-' },
    })
    expect(unsatisfiable.status).toBe(416)
    expect(unsatisfiable.headers.get('content-range')).toBe(`bytes */${pngFixture.byteLength}`)

    const revoked = await jsonRequest(
      `/api/v1/families/${family.body.family.id}/members/${viewer.userId}`,
      owner.token,
      'DELETE',
      { expectedVersion: viewerMembership.version },
    )
    expect(revoked.response.status).toBe(204)
    expect((await app.request(contentPath, { headers: { Cookie: mediaCookie! } })).status).toBe(404)
    const revokedValidator = await app.request(displayPath, {
      headers: { Authorization: `Bearer ${viewer.token}`, 'If-None-Match': displayEtag! },
    })
    expect(revokedValidator.status).toBe(404)

    const deleted = await app.request(`/api/v1/families/${family.body.family.id}/memories/${memory.body.id}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${owner.token}`, 'If-Match': String(memory.body.version) },
    })
    expect(deleted.status).toBe(204)
    expect(await prisma.taskOutbox.count({ where: { dedupeKey: `media-delete:${uploaded.reserved.body.assetId}` } })).toBe(1)
    expect((await app.request(contentPath, { headers: { Cookie: mediaCookie! } })).status).toBe(404)
  })

  test('family owners cannot read each other\'s stored photo variants by mixing family and media IDs', async () => {
    const first = await admittedUser('First family owner', '43031')
    const second = await admittedUser('Second family owner', '43032')
    const viewer = await admittedUser('Revocable viewer', '43033')
    const familyA = await createFamily(first.token, 'First private family')
    const familyB = await createFamily(second.token, 'Second private family')
    await inviteMember(first.token, viewer.token, familyA.body.family.id, 'viewer')
    const membership = await prisma.familyMember.findUniqueOrThrow({
      where: { familyId_userId: { familyId: familyA.body.family.id, userId: viewer.userId } },
    })
    const records = []
    for (const [owner, family] of [[first, familyA], [second, familyB]] as const) {
      const uploaded = await uploadPhoto(owner.token, family.body.family.id, 'memory', pngFixture)
      expect(uploaded.finalized.response.status).toBe(200)
      const published = await jsonRequest(`/api/v1/families/${family.body.family.id}/memories`, owner.token, 'POST', {
        kind: 'photo', childId: family.body.child.id, body: '',
        occurredAt: new Date().toISOString(), mediaIds: [uploaded.reserved.body.assetId],
      }, randomUUID())
      expect(published.response.status).toBe(201)
      const asset = await prisma.mediaAsset.findUniqueOrThrow({
        where: { id: uploaded.reserved.body.assetId }, include: { variants: true },
      })
      expect(asset.familyId).toBe(family.body.family.id)
      expect(asset.variants.map(({ variant }) => variant).sort()).toEqual(['display', 'preview'])
      records.push({ owner, familyId: family.body.family.id, asset })
    }
    const session = await app.request(`/api/v1/families/${records[0]!.familyId}/media/playback-session`, {
      method: 'POST', headers: { Authorization: `Bearer ${viewer.token}` },
    })
    expect(session.status).toBe(204)
    const cookie = session.headers.get('set-cookie')!.split(';')[0]!
    const validators = new Map<string, string>()
    for (const [index, record] of records.entries()) {
      const other = records[1 - index]!
      for (const variant of ['original', 'preview', 'display']) {
        const path = `/api/v1/families/${record.familyId}/media/${record.asset.id}/content?variant=${variant}`
        const own = await app.request(path, { headers: { Authorization: `Bearer ${record.owner.token}` } })
        expect(own.status).toBe(200)
        const key = variant === 'original' ? record.asset.originalKey
          : record.asset.variants.find((row) => row.variant === variant)!.objectKey
        const stored = await privateStorage.storage.readObject({ key })
        expect(stored).not.toBeNull()
        expect(new Uint8Array(await own.arrayBuffer())).toEqual(new Uint8Array(await new Response(stored!.body).arrayBuffer()))
        expect(own.headers.get('location')).toBeNull()
        const etag = own.headers.get('etag')!
        expect(etag).toBeTruthy()
        if (index === 0) {
          validators.set(variant, etag)
          expect((await app.request(path, { headers: { Cookie: cookie } })).status).toBe(200)
        }
        const headerVariants: Record<string, string>[] = [{}, { Range: 'bytes=0-3' }, { 'If-None-Match': etag }]
        for (const method of ['GET', 'HEAD']) {
          // Both callers have real access to their own family. A family-membership
          // check alone cannot reject a foreign asset placed under that family's URL.
          for (const headers of headerVariants) {
            const foreign = await app.request(path.replace(record.familyId, other.familyId), {
              method, headers: { Authorization: `Bearer ${other.owner.token}`, ...headers },
            })
            expect(foreign.status).toBe(404)
            expect(foreign.headers.get('etag')).toBeNull()
            expect(foreign.headers.get('location')).toBeNull()
          }
          expect((await app.request(path, { method })).status).toBe(401)
          expect((await app.request(path, { method, headers: { Authorization: `Bearer ${other.owner.token}` } })).status).toBe(404)
        }
      }
    }
    const revoked = await jsonRequest(`/api/v1/families/${records[0]!.familyId}/members/${viewer.userId}`,
      first.token, 'DELETE', { expectedVersion: membership.version })
    expect(revoked.response.status).toBe(204)
    expect((await prisma.familyMember.findUniqueOrThrow({ where: { familyId_userId: {
      familyId: records[0]!.familyId, userId: viewer.userId,
    } } })).revokedAt).not.toBeNull()
    for (const variant of ['original', 'preview', 'display']) {
      const path = `/api/v1/families/${records[0]!.familyId}/media/${records[0]!.asset.id}/content?variant=${variant}`
      const authentications: Record<string, string>[] = [{ Authorization: `Bearer ${viewer.token}` }, { Cookie: cookie }]
      for (const method of ['GET', 'HEAD']) {
        for (const authentication of authentications) {
          const response = await app.request(path, { method, headers: {
            ...authentication, Range: 'bytes=0-3', 'If-None-Match': validators.get(variant)!,
          } })
          expect(response.status).toBe(404)
          expect(response.headers.get('etag')).toBeNull()
        }
      }
    }
    // Access denial does not delete or move either family's published objects.
    for (const { asset, familyId } of records) {
      expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } }))
        .toMatchObject({ familyId, originalStatus: 'stored', deletedAt: null })
      expect(await privateStorage.storage.headObject(asset.originalKey)).not.toBeNull()
    }
  })

  test('a foreign family cannot finalize or publish another family\'s pending upload', async () => {
    const first = await admittedUser('Upload owner', '43041')
    const second = await admittedUser('Foreign upload owner', '43042')
    const familyA = await createFamily(first.token, 'Upload family')
    const familyB = await createFamily(second.token, 'Foreign upload family')
    const uploaded = await reserveAndPut(first.token, familyA.body.family.id, 'memory', pngFixture)
    const assetId = uploaded.reserved.body.assetId
    const before = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })
    const wrongFinalize = await jsonRequest(
      `/api/v1/families/${familyB.body.family.id}/uploads/${uploaded.reserved.body.upload.uploadId}/finalize`,
      second.token, 'POST', {},
    )
    expect(wrongFinalize.response.status).toBe(404)
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })).toEqual(before)
    expect(await prisma.taskOutbox.count({ where: { type: 'media:delete' } })).toBe(0)
    const finalized = await jsonRequest(
      `/api/v1/families/${familyA.body.family.id}/uploads/${uploaded.reserved.body.upload.uploadId}/finalize`,
      first.token, 'POST', {},
    )
    expect(finalized.response.status).toBe(200)
    const wrongPublish = await jsonRequest(`/api/v1/families/${familyB.body.family.id}/memories`, second.token, 'POST', {
      kind: 'photo', childId: familyB.body.child.id, body: '', occurredAt: new Date().toISOString(), mediaIds: [assetId],
    }, randomUUID())
    expect(wrongPublish.response.status).toBe(409)
    const nonexistentPublish = await jsonRequest(`/api/v1/families/${familyB.body.family.id}/memories`, second.token, 'POST', {
      kind: 'photo', childId: familyB.body.child.id, body: '', occurredAt: new Date().toISOString(), mediaIds: [randomUUID()],
    }, randomUUID())
    expect(nonexistentPublish.response.status).toBe(wrongPublish.response.status)
    expect(nonexistentPublish.body.error.code).toBe(wrongPublish.body.error.code)
    expect(nonexistentPublish.body.error.message).toBe(wrongPublish.body.error.message)
    expect(await prisma.memory.count({ where: { familyId: familyB.body.family.id } })).toBe(0)
    expect(await prisma.memoryMedia.count({ where: { mediaId: assetId } })).toBe(0)
    expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: assetId } }))
      .toMatchObject({ familyId: familyA.body.family.id, originalStatus: 'stored', deletedAt: null })
    expect(await privateStorage.storage.headObject(before.originalKey)).not.toBeNull()
  })

  test('finalized private videos enqueue and publish one authenticated poster without mutating playback state', async () => {
    const owner = await admittedUser('Video poster owner', '43020')
    const outsider = await admittedUser('Video poster outsider', '43021')
    const family = await createFamily(owner.token, 'Video poster family')
    const foreignFamily = await createFamily(outsider.token, 'Other video poster family')
    const videoApp = createApp({ env: { ...env, MEDIA_FAMILY_QUOTA_BYTES: 1_000_000 }, prisma, privateStorage })
    const sourceRoot = await mkdtemp(join(tmpdir(), 'video-poster-upload-'))
    try {
      const sourcePath = join(sourceRoot, 'source.mp4')
      const generated = await createFfmpegRunner({}).run('ffmpeg', [
        '-nostdin', '-v', 'error', '-threads', '1', '-filter_threads', '1',
        '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', sourcePath,
      ])
      expect(generated.exitCode).toBe(0)
      const videoBytes = new Uint8Array(await Bun.file(sourcePath).arrayBuffer())
      const reservedResponse = await videoApp.request(`/api/v1/families/${family.body.family.id}/uploads`, {
        method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose: 'memory', kind: 'video', contentType: 'video/mp4', byteSize: videoBytes.byteLength }),
      })
      const reserved = await reservedResponse.json() as any
      expect(reservedResponse.status).toBe(201)
      const put = await videoApp.request(reserved.upload.url, {
        method: 'PUT', headers: reserved.upload.headers, body: videoBytes as unknown as BodyInit,
      })
      expect(put.status).toBe(200)
      const finalizedResponse = await videoApp.request(
        `/api/v1/families/${family.body.family.id}/uploads/${reserved.upload.uploadId}/finalize`,
        { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: '{}' },
      )
      expect(finalizedResponse.status).toBe(200)

      const mediaId = reserved.assetId as string
      const posterTask = await prisma.taskOutbox.findUniqueOrThrow({
        where: { type_dedupeKey: { type: 'media:video-poster', dedupeKey: `media-video-poster:v1:${mediaId}` } },
      })
      expect(posterTask.payload).toEqual({ mediaId })
      expect(await prisma.taskOutbox.count({ where: { type: 'media:video-poster', dedupeKey: `media-video-poster:v1:${mediaId}` } })).toBe(1)
      expect(await prisma.taskOutbox.count({ where: { type: 'media:prepare', dedupeKey: `media-prepare:${mediaId}` } })).toBe(1)

      const memoryResponse = await videoApp.request(`/api/v1/families/${family.body.family.id}/memories`, {
        method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ kind: 'video', childId: family.body.child.id, body: '', occurredAt: new Date().toISOString(), mediaIds: [mediaId] }),
      })
      expect(memoryResponse.status).toBe(201)
      const createdMemory = await memoryResponse.json() as { id: string }
      const before = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } })
      const tasks = createMediaTasks({ prisma, privateStorage, env })
      await Promise.all([
        tasks.createVideoPoster({ mediaId }),
        tasks.createVideoPoster({ mediaId }),
      ])
      const after = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } })
      expect(after.updatedAt).toEqual(before.updatedAt)
      expect(after).toMatchObject({ renditionStatus: 'pending', durationMs: before.durationMs, width: before.width, height: before.height })
      expect(await prisma.mediaVariant.count({ where: { mediaId, variant: 'preview' } })).toBe(1)
      const preview = await prisma.mediaVariant.findUniqueOrThrow({ where: { mediaId_variant: { mediaId, variant: 'preview' } } })
      expect(preview).toMatchObject({ objectKey: videoPosterObjectKey(before.originalKey), mime: 'image/jpeg' })
      await prisma.mediaVariant.delete({ where: { mediaId_variant: { mediaId, variant: 'preview' } } })
      await tasks.createVideoPoster({ mediaId })
      const adopted = await prisma.mediaVariant.findUniqueOrThrow({ where: { mediaId_variant: { mediaId, variant: 'preview' } } })
      expect(adopted).toMatchObject({ objectKey: preview.objectKey, sha256: preview.sha256, byteSize: preview.byteSize })
      await expect(createMediaTasks({ prisma, privateStorage, env: { ...env, FFMPEG_PATH: 'video-poster-command-must-not-run' } })
        .createVideoPoster({ mediaId })).resolves.toBeUndefined()

      const path = `/api/v1/families/${family.body.family.id}/media/${mediaId}/content?variant=preview`
      expect((await videoApp.request(path)).status).toBe(401)
      const privateImage = await videoApp.request(path, { headers: { Authorization: `Bearer ${owner.token}` } })
      expect(privateImage.status).toBe(200)
      expect(privateImage.headers.get('content-type')).toContain('image/jpeg')
      expect(Buffer.from(await privateImage.arrayBuffer())).toEqual(Buffer.from(await Bun.file(resolve(storageRoot, 'objects', preview.objectKey)).arrayBuffer()))
      expect((await videoApp.request(path.replace(family.body.family.id, foreignFamily.body.family.id), {
        headers: { Authorization: `Bearer ${outsider.token}` },
      })).status).toBe(404)

      await tasks.prepareAsset({ mediaId })
      const playbackBeforeFailure = await prisma.mediaVariant.findUniqueOrThrow({
        where: { mediaId_variant: { mediaId, variant: 'playback' } },
      })
      const memoryDetailResponse = await videoApp.request(
        `/api/v1/families/${family.body.family.id}/memories/${createdMemory.id}`,
        { headers: { Authorization: `Bearer ${owner.token}` } },
      )
      expect(memoryDetailResponse.status).toBe(200)
      const memoryDetail = await memoryDetailResponse.json() as {
        attachments: Array<{
          id: string
          source: string
          previewPath?: string | null
          playbackPath?: string | null
          renditionStatus?: string
        }>
      }
      expect(memoryDetail.attachments).toHaveLength(1)
      expect(memoryDetail.attachments[0]).toMatchObject({
        id: mediaId,
        source: 'private_storage',
        previewPath: path,
        playbackPath: `/api/v1/families/${family.body.family.id}/media/${mediaId}/content?variant=playback`,
        renditionStatus: 'ready',
      })
      await prisma.mediaVariant.delete({ where: { mediaId_variant: { mediaId, variant: 'preview' } } })
      const sourceBeforeFailure = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } })
      await expect(createMediaTasks({ prisma, privateStorage, env: { ...env, FFMPEG_PATH: 'video-poster-extractor-does-not-exist' } })
        .createVideoPoster({ mediaId })).rejects.toThrow()
      expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } })).toEqual(sourceBeforeFailure)
      expect(await prisma.mediaVariant.findUniqueOrThrow({
        where: { mediaId_variant: { mediaId, variant: 'playback' } },
      })).toEqual(playbackBeforeFailure)
      const playbackSession = await videoApp.request(`/api/v1/families/${family.body.family.id}/media/playback-session`, {
        method: 'POST', headers: { Authorization: `Bearer ${owner.token}` },
      })
      const playbackCookie = playbackSession.headers.get('set-cookie')?.split(';', 1)[0]
      expect(playbackSession.status).toBe(204)
      const playbackResponse = await videoApp.request(path.replace('variant=preview', 'variant=playback'), {
        headers: { Cookie: playbackCookie!, Range: 'bytes=0-15' },
      })
      expect(playbackResponse.status).toBe(206)
      expect(playbackResponse.headers.get('content-type')).toContain('video/mp4')
      expect((await playbackResponse.arrayBuffer()).byteLength).toBe(16)

      const failedId = randomUUID()
      const failed = await prisma.mediaAsset.create({ data: {
        id: failedId, familyId: family.body.family.id, uploaderId: owner.userId, sourceKind: 'upload',
        purpose: 'memory', mediaKind: 'video', originalKey: `media-originals/${failedId}.mp4`,
        declaredMime: 'video/mp4', verifiedMime: 'video/mp4', sha256: 'c'.repeat(64),
        byteSize: BigInt(videoBytes.byteLength), width: 320, height: 240, durationMs: 1_000,
        originalStatus: 'stored', renditionStatus: 'pending',
      } })
      await expect(tasks.createVideoPoster({ mediaId: failed.id })).rejects.toThrow('missing')
      const failedAfter = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: failed.id } })
      expect(failedAfter).toMatchObject({ renditionStatus: 'pending', durationMs: 1_000, width: 320, height: 240 })
      expect(await prisma.mediaVariant.count({ where: { mediaId: failed.id, variant: 'preview' } })).toBe(0)

      const raceId = randomUUID()
      const raceOriginalKey = `media-originals/${raceId}.mp4`
      const racePosterKey = videoPosterObjectKey(raceOriginalKey)
      await privateStorage.storage.writeObject({ key: raceOriginalKey, body: new Blob([videoBytes]).stream(),
        contentLength: videoBytes.byteLength, contentType: 'video/mp4' })
      await prisma.mediaAsset.create({ data: {
        id: raceId, familyId: family.body.family.id, uploaderId: owner.userId, sourceKind: 'upload',
        purpose: 'memory', mediaKind: 'video', originalKey: raceOriginalKey,
        declaredMime: 'video/mp4', verifiedMime: 'video/mp4', sha256: 'd'.repeat(64),
        byteSize: BigInt(videoBytes.byteLength), width: 320, height: 240, durationMs: 1_000,
        originalStatus: 'stored', renditionStatus: 'pending',
      } })
      await prisma.family.update({ where: { id: family.body.family.id }, data: { storageUsedBytes: { increment: BigInt(videoBytes.byteLength) } } })
      let releaseWrite!: () => void
      let startWrite!: () => void
      const writeStarted = new Promise<void>((resolveStart) => { startWrite = resolveStart })
      const writeBlocked = new Promise<void>((resolveRelease) => { releaseWrite = resolveRelease })
      const raceStorage = new Proxy(privateStorage.storage, {
        get(target, property) {
          if (property === 'writeObject') return async (input: Parameters<typeof target.writeObject>[0]) => {
            if (input.key === racePosterKey) { startWrite(); await writeBlocked }
            return target.writeObject(input)
          }
          const value = Reflect.get(target, property, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const raceTasks = createMediaTasks({ prisma, privateStorage: { ...privateStorage, storage: raceStorage } as never, env })
      const posterInFlight = raceTasks.createVideoPoster({ mediaId: raceId })
      await writeStarted
      let requestDeleteLock!: () => void
      const deleteLockRequested = new Promise<void>((resolveRequest) => { requestDeleteLock = resolveRequest })
      const deletion = prisma.$transaction(async (tx) => {
        requestDeleteLock()
        await tx.$queryRaw(Prisma.sql`SELECT id FROM families WHERE id = ${family.body.family.id}::uuid FOR UPDATE`)
        await tx.mediaAsset.update({ where: { id: raceId }, data: { deletedAt: new Date() } })
      })
      await deleteLockRequested
      releaseWrite()
      await Promise.all([posterInFlight, deletion])
      await tasks.deleteAsset({ mediaId: raceId })
      expect(await privateStorage.storage.headObject(racePosterKey)).toBeNull()
      expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: raceId } })).storageDeletedAt).not.toBeNull()

      const abortedId = randomUUID()
      const abortedOriginalKey = `media-originals/${abortedId}.mp4`
      const abortedPosterKey = videoPosterObjectKey(abortedOriginalKey)
      await privateStorage.storage.writeObject({ key: abortedOriginalKey, body: new Blob([videoBytes]).stream(),
        contentLength: videoBytes.byteLength, contentType: 'video/mp4' })
      await prisma.mediaAsset.create({ data: {
        id: abortedId, familyId: family.body.family.id, uploaderId: owner.userId, sourceKind: 'upload',
        purpose: 'memory', mediaKind: 'video', originalKey: abortedOriginalKey,
        declaredMime: 'video/mp4', verifiedMime: 'video/mp4', sha256: 'e'.repeat(64),
        byteSize: BigInt(videoBytes.byteLength), width: 320, height: 240, durationMs: 1_000,
        originalStatus: 'stored', renditionStatus: 'pending',
      } })
      await prisma.family.update({ where: { id: family.body.family.id }, data: { storageUsedBytes: { increment: BigInt(videoBytes.byteLength) } } })
      let releaseAbortedWrite!: () => void
      let startAbortedWrite!: () => void
      let finishAbortedWriteCleanup!: () => void
      let hasReleasedAbortedWrite = false
      const abortedWriteStarted = new Promise<void>((resolveStart) => { startAbortedWrite = resolveStart })
      const abortedWriteBlocked = new Promise<void>((resolveRelease) => { releaseAbortedWrite = resolveRelease })
      const abortedWriteCleanup = new Promise<void>((resolveCleanup) => { finishAbortedWriteCleanup = resolveCleanup })
      const abortedStorage = new Proxy(privateStorage.storage, {
        get(target, property) {
          if (property === 'writeObject') return async (input: Parameters<typeof target.writeObject>[0]) => {
            if (input.key === abortedPosterKey) { startAbortedWrite(); await abortedWriteBlocked }
            return target.writeObject(input)
          }
          if (property === 'deleteObject') return async (key: string) => {
            await target.deleteObject(key)
            if (key === abortedPosterKey && hasReleasedAbortedWrite) finishAbortedWriteCleanup()
          }
          const value = Reflect.get(target, property, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      const abortController = new AbortController()
      const abortedTasks = createMediaTasks({ prisma, privateStorage: { ...privateStorage, storage: abortedStorage } as never, env })
      const abortedPosterTask = abortedTasks.createVideoPoster({ mediaId: abortedId, signal: abortController.signal })
      await abortedWriteStarted
      abortController.abort()
      await expect(abortedPosterTask).rejects.toThrow()
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM families WHERE id = ${family.body.family.id}::uuid FOR UPDATE`)
        await tx.mediaAsset.update({ where: { id: abortedId }, data: { deletedAt: new Date() } })
      })
      await abortedTasks.deleteAsset({ mediaId: abortedId })
      expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: abortedId } })).storageDeletedAt).not.toBeNull()
      hasReleasedAbortedWrite = true
      releaseAbortedWrite()
      const cleanupObserved = await new Promise<boolean>((resolveCleanup) => {
        const timer = setTimeout(() => resolveCleanup(false), 5_000)
        void abortedWriteCleanup.then(() => { clearTimeout(timer); resolveCleanup(true) })
      })
      expect(cleanupObserved).toBe(true)
      expect(await privateStorage.storage.headObject(abortedPosterKey)).toBeNull()
      expect(await prisma.mediaVariant.count({ where: { mediaId: abortedId, variant: 'preview' } })).toBe(0)
      expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: abortedId } })).storageDeletedAt).not.toBeNull()
    } finally {
      await rm(sourceRoot, { recursive: true, force: true })
    }
  }, 60_000)

  test('an upload waiting for its uploader leaves the family lock available to a concurrent publisher', async () => {
    const owner = await admittedUser('Автор', '43103')
    const { body } = await createFamily(owner.token, 'Семья')
    const familyId = body.family.id
    let upload!: ReturnType<typeof jsonRequest>
    const available = await prisma.$transaction(async (tx) => {
      // Hold the first lock used by publication before the upload starts.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${owner.userId}::uuid FOR UPDATE`
      upload = jsonRequest(`/api/v1/families/${familyId}/uploads`, owner.token, 'POST', {
        purpose: 'memory', kind: 'photo', contentType: 'image/png', byteSize: 100,
      })
      const deadline = Date.now() + 5_000
      for (;;) {
        await tx.$executeRaw`SELECT pg_stat_clear_snapshot()`
        const [row] = await tx.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS (
            SELECT FROM pg_stat_activity WHERE datname = current_database()
              AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
          ) AS waiting
        `
        if (row?.waiting) break
        if (Date.now() >= deadline) throw new Error('Upload did not wait for the publisher')
        await Bun.sleep(10)
      }
      return tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM families WHERE id = ${familyId}::uuid FOR UPDATE SKIP LOCKED
      `
    }, { timeout: 10_000 })
    expect((await upload).response.status).toBe(201)
    expect(available).toEqual([{ id: familyId }])
  }, 15_000)

  test('serializes quota reservations and viewers cannot reserve uploads', async () => {
    const owner = await admittedUser('Владелец', '43101')
    const viewer = await admittedUser('Зритель', '43102')
    const family = await createFamily(owner.token, 'Семья')
    await inviteMember(owner.token, viewer.token, family.body.family.id, 'viewer')
    const input = { purpose: 'memory', kind: 'photo', contentType: 'image/png', byteSize: 100 }

    const attempts = await Promise.all([
      jsonRequest(`/api/v1/families/${family.body.family.id}/uploads`, owner.token, 'POST', input),
      jsonRequest(`/api/v1/families/${family.body.family.id}/uploads`, owner.token, 'POST', input),
    ])
    expect(attempts.map(({ response }) => response.status).sort()).toEqual([201, 413])
    expect((await prisma.family.findUniqueOrThrow({ where: { id: family.body.family.id } })).storageReservedBytes)
      .toBe(100n)

    const denied = await jsonRequest(
      `/api/v1/families/${family.body.family.id}/uploads`, viewer.token, 'POST', input,
    )
    expect(denied.response.status).toBe(403)
  })

  test('revocation after ticket issuance blocks finalize and durably schedules cleanup', async () => {
    const owner = await admittedUser('Владелец', '43201')
    const member = await admittedUser('Участник', '43202')
    const family = await createFamily(owner.token, 'Семья')
    await inviteMember(owner.token, member.token, family.body.family.id, 'full')
    const membership = await prisma.familyMember.findUniqueOrThrow({
      where: { familyId_userId: { familyId: family.body.family.id, userId: member.userId } },
    })
    const upload = await reserveAndPut(member.token, family.body.family.id, 'memory', pngFixture)

    const revoked = await jsonRequest(
      `/api/v1/families/${family.body.family.id}/members/${member.userId}`,
      owner.token,
      'DELETE',
      { expectedVersion: membership.version },
    )
    expect(revoked.response.status).toBe(204)
    const finalized = await jsonRequest(
      `/api/v1/families/${family.body.family.id}/uploads/${upload.reserved.body.upload.uploadId}/finalize`,
      member.token, 'POST', {},
    )
    expect(finalized.response.status).toBe(403)
    expect(await prisma.taskOutbox.count({ where: { type: 'media:delete' } })).toBe(1)
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: upload.reserved.body.assetId } })).deletedAt)
      .not.toBeNull()
  })

  test('revocation cannot turn an already finalized asset into a deletion', async () => {
    const owner = await admittedUser('Владелец', '43211')
    const member = await admittedUser('Участник', '43212')
    const family = await createFamily(owner.token, 'Семья')
    await inviteMember(owner.token, member.token, family.body.family.id, 'full')
    const membership = await prisma.familyMember.findUniqueOrThrow({
      where: { familyId_userId: { familyId: family.body.family.id, userId: member.userId } },
    })
    const uploaded = await uploadPhoto(member.token, family.body.family.id, 'memory', pngFixture)
    await jsonRequest(
      `/api/v1/families/${family.body.family.id}/members/${member.userId}`,
      owner.token,
      'DELETE',
      { expectedVersion: membership.version },
    )
    const repeated = await jsonRequest(
      `/api/v1/families/${family.body.family.id}/uploads/${uploaded.reserved.body.upload.uploadId}/finalize`, member.token, 'POST', {},
    )
    expect(repeated.response.status).toBe(403)
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: uploaded.reserved.body.assetId } })).deletedAt).toBeNull()
    expect(await prisma.taskOutbox.count({ where: { dedupeKey: `media-delete:${uploaded.reserved.body.assetId}` } })).toBe(0)
  })

  test('retires finalized media that was never attached after the grace period', async () => {
    const owner = await admittedUser('Владелец', '43221')
    const family = await createFamily(owner.token, 'Семья')
    const uploaded = await uploadPhoto(owner.token, family.body.family.id, 'memory', pngFixture)
    await prisma.mediaAsset.update({ where: { id: uploaded.reserved.body.assetId }, data: { createdAt: new Date('2026-09-01T00:00:00Z') } })
    await runBackgroundJob('media:pending:cleanup', { prisma } as any, new Date('2026-09-10T00:00:00Z'))
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: uploaded.reserved.body.assetId } })).deletedAt).not.toBeNull()
    expect(await prisma.taskOutbox.count({ where: { dedupeKey: `media-delete:${uploaded.reserved.body.assetId}` } })).toBe(1)
  })

  test('rejects spoofed image bytes and keeps the cleanup key durable', async () => {
    const owner = await admittedUser('Владелец', '43301')
    const family = await createFamily(owner.token, 'Семья')
    const fake = Buffer.alloc(80, 0x20)
    fake.write('<!doctype html><script>')
    const upload = await reserveAndPut(owner.token, family.body.family.id, 'memory', fake)

    const finalized = await jsonRequest(
      `/api/v1/families/${family.body.family.id}/uploads/${upload.reserved.body.upload.uploadId}/finalize`,
      owner.token, 'POST', {},
    )
    expect(finalized.response.status).toBe(415)
    expect(await prisma.taskOutbox.count({
      where: { type: 'media:delete', dedupeKey: `media-delete:${upload.reserved.body.assetId}` },
    })).toBe(1)
  })

  test('child avatar assets share the lifecycle but cannot be published as MemoryMedia', async () => {
    const owner = await admittedUser('Владелец', '43401')
    const viewer = await admittedUser('Зритель', '43402')
    const full = await admittedUser('Полный доступ', '43403')
    const family = await createFamily(owner.token, 'Семья')
    await inviteMember(owner.token, viewer.token, family.body.family.id, 'viewer')
    await inviteMember(owner.token, full.token, family.body.family.id, 'full')
    expect((await jsonRequest(`/api/v1/families/${family.body.family.id}/uploads`, full.token, 'POST', {
      purpose: 'child_avatar', kind: 'photo', contentType: 'image/png', byteSize: pngFixture.byteLength,
    })).response.status).toBe(403)
    const uploaded = await uploadPhoto(owner.token, family.body.family.id, 'child_avatar', pngFixture)
    expect(uploaded.finalized.response.status).toBe(200)

    const memory = await jsonRequest(
      `/api/v1/families/${family.body.family.id}/memories`, owner.token, 'POST', {
        kind: 'photo', childId: family.body.child.id, body: '',
        occurredAt: new Date(Date.now() - 30_000).toISOString(),
        mediaIds: [uploaded.reserved.body.assetId],
      }, randomUUID(),
    )
    expect(memory.response.status).toBe(409)

    const completed = await jsonRequest(
      `/api/v1/families/${family.body.family.id}/child`, owner.token, 'PUT', {
        name: 'Ребёнок', birthDate: '2024-02-29', sex: 'girl',
        avatarMediaId: uploaded.reserved.body.assetId,
        avatarCrop: { x: 0, y: 0, width: 1, height: 1 },
        expectedVersion: (await prisma.child.findUniqueOrThrow({
          where: { id: family.body.child.id },
        })).version,
      },
    )
    expect(completed.response.status).toBe(200)
    const avatar = await app.request(
      `/api/v1/families/${family.body.family.id}/media/${uploaded.reserved.body.assetId}/content?variant=display`,
      { headers: { Authorization: `Bearer ${viewer.token}` } },
    )
    expect(avatar.status).toBe(200)
    expect(avatar.headers.get('content-type')).toBe('image/webp')
  })

  test('member avatar content follows active family membership and the current ready avatar id', async () => {
    const owner = await admittedUser('Владелец', '43501')
    const viewer = await admittedUser('Зритель', '43502')
    const outsider = await admittedUser('Посторонний', '43503')
    const family = await createFamily(owner.token, 'Семья')
    const otherFamily = await createFamily(outsider.token, 'Другая семья')
    await inviteMember(owner.token, viewer.token, family.body.family.id, 'viewer')
    const key = `avatars/${randomUUID()}`
    await privateStorage.storage.writeObject({
      key, body: new Blob([pngFixture.slice().buffer as ArrayBuffer]).stream(),
      contentLength: pngFixture.byteLength, contentType: 'image/png',
    })
    const sharedCrop = { x: 0.17, y: 0.08, width: 0.62, height: 0.62 }
    const avatar = await prisma.userAvatar.create({ data: {
      userId: owner.userId, state: 'ready', objectKey: key, contentType: 'image/png',
      byteSize: pngFixture.byteLength, expiresAt: new Date(Date.now() + 60_000), readyAt: new Date(), avatarCrop: sharedCrop,
    } })
    const path = `/api/v1/families/${family.body.family.id}/media/avatars/${owner.userId}/${avatar.id}/content`
    const members = await jsonRequest(`/api/v1/families/${family.body.family.id}/members`, viewer.token, 'GET')
    expect(members.body.items.find((item: { userId: string }) => item.userId === owner.userId).avatarPath).toBe(path)
    expect(members.body.items.find((item: { userId: string }) => item.userId === owner.userId).avatarCrop).toEqual(sharedCrop)
    expect(members.body.items.find((item: { userId: string }) => item.userId === viewer.userId).avatarPath).toBeNull()
    const note = await jsonRequest(`/api/v1/families/${family.body.family.id}/memories`, owner.token, 'POST', {
      kind: 'note', childId: family.body.child.id, body: 'Воспоминание', occurredAt: new Date().toISOString(),
    }, randomUUID())
    expect(note.response.status).toBe(201)
    const feed = await jsonRequest(`/api/v1/families/${family.body.family.id}/memories`, viewer.token, 'GET')
    expect(feed.body.items[0].author.avatarPath).toBe(path)
    expect(feed.body.items[0].author.avatarCrop).toEqual(sharedCrop)
    expect((await app.request(path, { headers: { Authorization: `Bearer ${viewer.token}` } })).status).toBe(200)
    expect((await app.request(path, { method: 'HEAD', headers: { Authorization: `Bearer ${owner.token}` } })).status).toBe(200)
    expect((await app.request(path)).status).toBe(401)
    expect((await app.request(path, { headers: { Authorization: `Bearer ${outsider.token}` } })).status).toBe(404)
    const session = await app.request(`/api/v1/families/${family.body.family.id}/media/playback-session`, {
      method: 'POST', headers: { Authorization: `Bearer ${viewer.token}` },
    })
    const cookie = session.headers.get('set-cookie')?.split(';', 1)[0]
    expect(cookie).toBeTruthy()
    expect((await app.request(path, { headers: { Cookie: cookie! } })).status).toBe(200)
    const wrongFamilyPath = path.replace(family.body.family.id, otherFamily.body.family.id)
    expect((await app.request(wrongFamilyPath, { headers: { Authorization: `Bearer ${outsider.token}` } })).status).toBe(404)
    await prisma.userAvatar.delete({ where: { id: avatar.id } })
    expect((await app.request(path, { headers: { Authorization: `Bearer ${viewer.token}` } })).status).toBe(404)
    const replacement = await prisma.userAvatar.create({ data: {
      userId: owner.userId, state: 'ready', objectKey: `avatars/${randomUUID()}`, contentType: 'image/png',
      byteSize: pngFixture.byteLength, expiresAt: new Date(Date.now() + 60_000), readyAt: new Date(),
    } })
    const replacedMembers = await jsonRequest(`/api/v1/families/${family.body.family.id}/members`, viewer.token, 'GET')
    expect(replacedMembers.body.items.find((item: { userId: string }) => item.userId === owner.userId).avatarPath)
      .toBe(path.replace(avatar.id, replacement.id))
    const viewerAvatar = await prisma.userAvatar.create({ data: {
      userId: viewer.userId, state: 'ready', objectKey: `avatars/${randomUUID()}`, contentType: 'image/png',
      byteSize: pngFixture.byteLength, expiresAt: new Date(Date.now() + 60_000), readyAt: new Date(),
    } })
    const viewerPath = `/api/v1/families/${family.body.family.id}/media/avatars/${viewer.userId}/${viewerAvatar.id}/content`
    await prisma.familyMember.update({
      where: { familyId_userId: { familyId: family.body.family.id, userId: viewer.userId } },
      data: { revokedAt: new Date() },
    })
    expect((await app.request(viewerPath, { headers: { Authorization: `Bearer ${owner.token}` } })).status).toBe(404)
  })

  test('MAX poster readiness is authenticated, private, and follows pending, ready, and deleted state', async () => {
    const owner = await admittedUser('Poster owner', '43510')
    const viewer = await admittedUser('Poster viewer', '43511')
    const outsider = await admittedUser('Poster outsider', '43512')
    const family = await createFamily(owner.token, 'Poster family')
    const foreignFamily = await createFamily(outsider.token, 'Other poster family')
    await inviteMember(owner.token, viewer.token, family.body.family.id, 'viewer')
    const created = await jsonRequest(`/api/v1/families/${family.body.family.id}/memories`, owner.token, 'POST', {
      kind: 'note', childId: family.body.child.id, body: 'Synthetic poster readiness memory', occurredAt: new Date().toISOString(),
    }, randomUUID())
    expect(created.response.status).toBe(201)

    const inbox = await prisma.maxInbox.create({ data: { eventKey: `poster-readiness-${randomUUID()}`, botId: 900n,
      eventKind: 'message_created', encryptedPayload: Buffer.from([1]), encryptionIv: Buffer.from([2]), encryptionAuthTag: Buffer.from([3]) } })
    const source = await prisma.maxSource.create({ data: { inboxId: inbox.id, botId: 900n, senderSubject: '43510', recipientId: 900n,
      messageId: `poster-message-${randomUUID()}`, status: 'published', plannedMemoryId: randomUUID(), memoryId: created.body.id,
      userId: owner.userId, familyId: family.body.family.id, childId: family.body.child.id } })
    const reference = await prisma.maxVideoReference.create({ data: { sourceId: source.id, memoryId: created.body.id,
      familyId: family.body.family.id, attachmentPosition: 0, providerAttachmentId: 'synthetic-provider-video' } })
    await prisma.taskOutbox.create({ data: { type: 'max:video-poster', dedupeKey: `max-video-poster:${reference.id}`, payload: { referenceId: reference.id } } })

    const playback = createMaxVideoPlayback({ runtime: { env, prisma, privateStorage } as never, api: {} as never })
    const posterApp = createApp({ env, prisma, privateStorage, maxVideoPlayback: playback })
    const path = `/api/v1/families/${family.body.family.id}/media/max-videos/${reference.id}/poster-readiness`
    expect((await posterApp.request(path)).status).toBe(401)
    const pending = await posterApp.request(path, { headers: { Authorization: `Bearer ${owner.token}` } })
    expect(pending.status).toBe(200)
    expect(pending.headers.get('cache-control')).toBe('private, no-store')
    expect(await pending.json()).toEqual({ state: 'pending' })
    expect((await posterApp.request(path, { headers: { Authorization: `Bearer ${viewer.token}` } })).status).toBe(200)
    expect((await posterApp.request(path, { headers: { Authorization: `Bearer ${outsider.token}` } })).status).toBe(404)
    expect((await posterApp.request(path.replace(family.body.family.id, foreignFamily.body.family.id), {
      headers: { Authorization: `Bearer ${outsider.token}` },
    })).status).toBe(404)

    const assetId = randomUUID()
    await prisma.mediaAsset.create({ data: { id: assetId, familyId: family.body.family.id, uploaderId: owner.userId,
      sourceKind: 'max', purpose: 'memory', mediaKind: 'photo', originalKey: `media-originals/${assetId}`,
      declaredMime: 'image/png', verifiedMime: 'image/png', sha256: 'a'.repeat(64), byteSize: BigInt(pngFixture.byteLength),
      width: 1, height: 1, originalStatus: 'stored', renditionStatus: 'ready' } })
    await prisma.mediaVariant.create({ data: { familyId: family.body.family.id, mediaId: assetId, variant: 'display',
      objectKey: `media-display/${assetId}`, sha256: 'b'.repeat(64), byteSize: BigInt(pngFixture.byteLength),
      mime: 'image/webp', width: 1, height: 1 } })
    await prisma.maxVideoReference.update({ where: { id: reference.id }, data: { thumbnailMediaId: assetId } })
    const ready = await posterApp.request(path, { headers: { Authorization: `Bearer ${owner.token}` } })
    expect(ready.status).toBe(200)
    expect(ready.headers.get('cache-control')).toBe('private, no-store')
    expect(await ready.json()).toEqual({ state: 'ready', posterPath: `/api/v1/families/${family.body.family.id}/media/${assetId}/content?variant=display` })

    const posterBytes = new Uint8Array(await sharp(pngFixture).webp().toBuffer())
    await privateStorage.storage.writeObject({ key: `media-display/${assetId}`, body: new Response(posterBytes).body!,
      contentLength: posterBytes.byteLength, contentType: 'image/webp' })
    const videoBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109])
    const cdnUrl = 'https://maxvd123.okcdn.ru/synthetic-family-isolation-video'
    const videoApp = createApp({ env, prisma, privateStorage, maxVideoPlayback: createMaxVideoPlayback({
      runtime: { env, prisma, privateStorage } as never,
      api: {
        getMessage: async () => ({ messageId: source.messageId, senderId: source.senderSubject, recipientId: '900',
          attachments: [{ kind: 'video', providerAttachmentId: reference.providerAttachmentId, currentToken: 'synthetic-token' }] }),
        getVideo: async () => ({ renditions: [{ url: cdnUrl, width: 320, height: 240, contentLength: videoBytes.byteLength }] }),
      } as never,
    }) })
    const root = path.replace('/poster-readiness', '')
    const playbackSession = await videoApp.request(`/api/v1/families/${family.body.family.id}/media/playback-session`, {
      method: 'POST', headers: { Authorization: `Bearer ${viewer.token}` },
    })
    expect(playbackSession.status).toBe(204)
    const playbackCookie = playbackSession.headers.get('set-cookie')!.split(';')[0]!
    const originalFetch = globalThis.fetch
    // Only the external MAX CDN is replaced. Family/session authorization,
    // reference lookup, the HTTP routes and private poster storage remain real.
    globalThis.fetch = Object.assign(async (input: URL | RequestInfo, init?: RequestInit) => {
      if (String(input) !== cdnUrl) throw new Error('Unexpected provider request in isolated media test')
      const range = new Headers(init?.headers).get('range')
      return new Response(init?.method === 'HEAD' ? null : range ? videoBytes.slice(0, 4) : videoBytes, {
        status: range ? 206 : 200, headers: { 'Content-Type': 'video/mp4',
          'Content-Length': String(range ? 4 : videoBytes.byteLength),
          ...(range ? { 'Content-Range': `bytes 0-3/${videoBytes.byteLength}` } : {}),
        },
      })
    }, { preconnect: originalFetch.preconnect })
    try {
      const playable = await videoApp.request(`${root}/content`, { headers: { Cookie: playbackCookie, Range: 'bytes=0-3' } })
      expect(playable.status).toBe(206)
      expect(new Uint8Array(await playable.arrayBuffer())).toEqual(videoBytes.slice(0, 4))
      const videoHead = await videoApp.request(`${root}/content`, { method: 'HEAD', headers: { Cookie: playbackCookie } })
      expect(videoHead.status).toBe(200)
      expect(videoHead.headers.get('content-length')).toBe(String(videoBytes.byteLength))
      // Only /content bypasses the family's Bearer middleware for native video
      // elements. Poster/readiness API requests still require a Bearer token.
      expect((await videoApp.request(`${root}/poster`, { headers: { Cookie: playbackCookie } })).status).toBe(401)
      const poster = await videoApp.request(`${root}/poster`, { headers: { Authorization: `Bearer ${viewer.token}` } })
      expect(poster.status).toBe(200)
      expect(new Uint8Array(await poster.arrayBuffer())).toEqual(posterBytes)
      const posterEtag = poster.headers.get('etag')!
      expect(await (await videoApp.request(`${root}/readiness`, { headers: { Authorization: `Bearer ${viewer.token}` } })).json())
        .toEqual({ state: 'ready', recheckable: false })
      for (const suffix of ['content', 'poster', 'readiness', 'poster-readiness']) {
        expect((await videoApp.request(`${root}/${suffix}`)).status).toBe(401)
        const mixedPath = `${root}/${suffix}`.replace(family.body.family.id, foreignFamily.body.family.id)
        expect((await videoApp.request(mixedPath, { headers: { Authorization: `Bearer ${outsider.token}` } })).status).toBe(404)
      }
      await prisma.familyMember.update({ where: { familyId_userId: {
        familyId: family.body.family.id, userId: viewer.userId,
      } }, data: { revokedAt: new Date() } })
      for (const suffix of ['content', 'poster', 'readiness', 'poster-readiness']) {
        const credentials: Record<string, string>[] = [{ Authorization: `Bearer ${viewer.token}` }]
        if (suffix === 'content') credentials.push({ Cookie: playbackCookie })
        for (const authentication of credentials) {
          const denied = await videoApp.request(`${root}/${suffix}`, { headers: {
            ...authentication, Range: 'bytes=0-3', 'If-None-Match': posterEtag,
          } })
          expect(denied.status).toBe(404)
          expect(denied.headers.get('etag')).toBeNull()
          expect(denied.headers.get('location')).toBeNull()
        }
      }
      expect((await prisma.maxVideoReference.findUniqueOrThrow({ where: { id: reference.id } })).thumbnailMediaId).toBe(assetId)
      expect(await privateStorage.storage.headObject(`media-display/${assetId}`)).not.toBeNull()
    } finally {
      globalThis.fetch = originalFetch
    }

    await prisma.memory.update({ where: { id: created.body.id }, data: { status: 'deleted', deletedAt: new Date() } })
    expect((await posterApp.request(path, { headers: { Authorization: `Bearer ${owner.token}` } })).status).toBe(404)
  })

  async function uploadPhoto(token: string, familyId: string, purpose: 'memory' | 'child_avatar', bytes: Uint8Array,
    targetApp: any = app) {
    const upload = await reserveAndPut(token, familyId, purpose, bytes, targetApp)
    const finalized = await jsonRequest(
      `/api/v1/families/${familyId}/uploads/${upload.reserved.body.upload.uploadId}/finalize`,
      token, 'POST', {}, undefined, targetApp,
    )
    return { ...upload, finalized }
  }

  async function reserveAndPut(token: string, familyId: string, purpose: 'memory' | 'child_avatar', bytes: Uint8Array,
    targetApp: any = app) {
    const reserved = await jsonRequest(`/api/v1/families/${familyId}/uploads`, token, 'POST', {
      purpose, kind: 'photo', contentType: 'image/png', byteSize: bytes.byteLength,
    }, undefined, targetApp)
    expect(reserved.response.status).toBe(201)
    const stored = await targetApp.request(reserved.body.upload.url, {
      method: 'PUT', headers: reserved.body.upload.headers, body: bytes as unknown as BodyInit,
    })
    expect(stored.status).toBe(200)
    return { reserved, stored }
  }

  async function clearFixtures() {
    await prisma.idempotencyRecord.deleteMany()
    await prisma.maxVideoReference.deleteMany()
    await prisma.maxSource.deleteMany()
    await prisma.maxInbox.deleteMany()
    await prisma.memoryLike.deleteMany()
    await prisma.memoryMedia.deleteMany()
    await prisma.memory.deleteMany()
    await prisma.child.updateMany({ data: { avatarMediaId: null } })
    await prisma.mediaVariant.deleteMany()
    await prisma.uploadReservation.deleteMany()
    await prisma.mediaAsset.deleteMany()
    await prisma.taskOutbox.deleteMany()
    await prisma.familyInvite.deleteMany()
    await prisma.child.deleteMany()
    await prisma.family.deleteMany()
    await prisma.authSession.deleteMany()
    await prisma.externalIdentity.deleteMany()
    await prisma.pilotAdmission.deleteMany()
    await prisma.user.deleteMany()
  }

  async function admittedUser(displayName: string, subject: string) {
    const user = await prisma.user.create({ data: { email: null, displayName } })
    const identity = await prisma.externalIdentity.create({ data: { userId: user.id, provider: 'max', subject } })
    await prisma.pilotAdmission.create({ data: { provider: 'max', subject } })
    const session = await prisma.authSession.create({
      data: {
        userId: user.id, externalIdentityId: identity.id, refreshTokenHash: `hash-${subject}`,
        refreshTokenFamilyHash: `family-${subject}`, expiresAt: new Date(Date.now() + 60_000),
      },
    })
    return { userId: user.id, sessionId: session.id, token: await signAccessToken({ sub: user.id, sessionId: session.id }, env) }
  }

  async function expiredCookie(userId: string, sessionId: string) {
    const token = await new SignJWT({ sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuedAt()
      .setExpirationTime(0)
      .sign(new TextEncoder().encode(env.JWT_SECRET))
    return `${'our_memories_media_access'}=${token}`
  }

  async function createFamily(token: string, name: string) {
    const created = await jsonRequest('/api/v1/families', token, 'POST', {
      name, timezone: 'Europe/Moscow',
    }, randomUUID())
    if (created.response.status === 201) {
      const avatar = await prisma.mediaAsset.create({
        data: {
          familyId: created.body.family.id, uploaderId: created.body.family.ownerUserId,
          sourceKind: 'upload', purpose: 'child_avatar', mediaKind: 'photo',
          originalKey: `media-originals/${randomUUID()}`, declaredMime: 'image/png', verifiedMime: 'image/png',
          sha256: randomUUID().replaceAll('-', '').repeat(2), byteSize: 1n, width: 1, height: 1,
          originalStatus: 'stored', renditionStatus: 'ready',
        },
      })
      const child = await prisma.child.create({
        data: { familyId: created.body.family.id, displayName: 'Test child', birthDate: new Date('2024-01-01T00:00:00.000Z'), sex: 'girl', avatarMediaId: avatar.id, avatarCrop: { x: 0, y: 0, width: 1, height: 1 } },
      })
      created.body.child = { id: child.id }
    }
    return created
  }

  async function inviteMember(ownerToken: string, memberToken: string, familyId: string, role: 'full' | 'viewer') {
    const invite = await jsonRequest(
      `/api/v1/families/${familyId}/invites`, ownerToken, 'POST', { role }, randomUUID(),
    )
    await jsonRequest('/api/v1/invites/accept', memberToken, 'POST', { token: invite.body.rawToken })
  }

  async function jsonRequest(
    path: string, token: string, method: string, body?: unknown, idempotencyKey?: string,
    targetApp: any = app,
  ) {
    const response = await targetApp.request(path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return { response, body: text ? JSON.parse(text) as any : undefined }
  }
})
