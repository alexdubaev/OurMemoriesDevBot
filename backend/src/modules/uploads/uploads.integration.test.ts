import { requireIntegrationDatabaseUrl } from '../../test-support/integration-database'
import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createApp } from '../../app'
import { createPrisma } from '../../db'
import { createPrismaAvatarsRepository } from './infrastructure/avatars-repository'
import { loadEnv } from '../../env'
import { privateStorageConfigFromEnv, type FilesystemStorageConfig } from '../../storage/config'
import { createFilesystemStorageRoutes } from '../../storage/filesystem-routes'
import { FilesystemPrivateStorage } from '../../storage/filesystem-storage'
import { pngFixture } from '../../storage/storage-contract'
import sharp from 'sharp'

const databaseUrl = requireIntegrationDatabaseUrl()

const jpegFixture = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(pngFixture.byteLength - 4, 0x20),
])

describe('avatar upload API integration', () => {
  const env = loadEnv({
    DATABASE_URL: databaseUrl!,
    JWT_SECRET: '12345678901234567890123456789012',
    CORS_ORIGINS: 'http://localhost:5173',
    ACCESS_TOKEN_TTL_SECONDS: '60',
    // This suite makes many authenticated requests in a row; the default limit would trip.
    AUTH_RATE_LIMIT_MAX: '200',
  })

  const prisma = createPrisma(databaseUrl!)
  let root: string | undefined
  let storage: FilesystemPrivateStorage
  let app: ReturnType<typeof createApp>

  async function clearFixtures() {
    await prisma.taskOutbox.deleteMany()
    await prisma.idempotencyRecord.deleteMany()
    await prisma.memoryLike.deleteMany()
    await prisma.maxVideoReference.deleteMany()
    await prisma.maxOutboundSource.deleteMany()
    await prisma.maxVideoUploadSession.deleteMany()
    await prisma.memoryMedia.deleteMany()
    await prisma.memory.deleteMany()
    await prisma.child.updateMany({ data: { avatarMediaId: null } })
    await prisma.mediaVariant.deleteMany()
    await prisma.uploadReservation.deleteMany()
    await prisma.userAvatar.deleteMany()
    await prisma.mediaAsset.deleteMany()
    await prisma.familyInvite.deleteMany()
    await prisma.child.deleteMany()
    await prisma.family.deleteMany()
    await prisma.passwordResetToken.deleteMany()
    await prisma.maxAuthReplay.deleteMany()
    await prisma.telegramAuthReplay.deleteMany()
    await prisma.authSession.deleteMany()
    await prisma.externalIdentity.deleteMany()
    await prisma.pilotAdmission.deleteMany()
    await prisma.user.deleteMany()
  }

  beforeEach(async () => {
    await clearFixtures()
    const storageRoot = await mkdtemp(join(tmpdir(), 'uploads-integration-'))
    root = storageRoot
    const config = privateStorageConfigFromEnv({
      ...env,
      PRIVATE_STORAGE_LOCAL_ROOT: storageRoot,
    }) as FilesystemStorageConfig
    storage = new FilesystemPrivateStorage(config)
    app = createApp({
      env,
      prisma,
      legacyPasswordAuthForTests: true,
      privateStorage: { storage, httpRoutes: createFilesystemStorageRoutes(config) },
    })
  })

  afterEach(async () => {
    if (root) {
      await rm(root, { recursive: true, force: true })
      root = undefined
    }
  })

  afterAll(async () => {
    try {
      await clearFixtures()
    } finally {
      await prisma.$disconnect()
    }
  })

  async function register(email: string) {
    const response = await app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'password-1234' }),
    })
    expect(response.status).toBe(201)
    return (await response.json()) as { accessToken: string; user: { id: string } }
  }

  function authenticated(accessToken: string) {
    return { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
  }

  async function requestTicket(accessToken: string, body: Buffer, contentType: string) {
    const response = await app.request('/api/uploads/avatar', {
      method: 'POST',
      headers: authenticated(accessToken),
      body: JSON.stringify({ contentType, byteSize: body.byteLength }),
    })
    expect(response.status).toBe(201)
    return (await response.json()).upload as {
      uploadId: string
      url: string
      method: string
      headers: Record<string, string>
    }
  }

  async function transfer(ticket: { url: string; headers: Record<string, string> }, body: Buffer) {
    return app.request(ticket.url, {
      method: 'PUT',
      headers: ticket.headers,
      body: new Uint8Array(body),
    })
  }

  async function finalize(accessToken: string, uploadId: string) {
    return app.request(`/api/uploads/avatar/${uploadId}/finalize`, {
      method: 'POST',
      headers: authenticated(accessToken),
    })
  }

  test('carries an avatar from ticket to published, and serves it through a signed URL', async () => {
    const session = await register('avatar@example.com')

    const ticket = await requestTicket(session.accessToken, pngFixture, 'image/png')
    expect((await transfer(ticket, pngFixture)).status).toBe(200)

    const finalized = await finalize(session.accessToken, ticket.uploadId)
    const body = await finalized.json()

    expect(finalized.status).toBe(200)
    expect(body.avatar).toMatchObject({ contentType: 'image/png', byteSize: pngFixture.byteLength })

    const download = await app.request(body.avatar.downloadUrl)
    expect(download.status).toBe(200)
    expect(Buffer.from(await download.arrayBuffer())).toEqual(pngFixture)

    const current = await app.request('/api/uploads/avatar', {
      headers: authenticated(session.accessToken),
    })
    expect((await current.json()).avatar.downloadUrl).toBeTruthy()

    const original = await app.request('/api/uploads/avatar/content', { headers: authenticated(session.accessToken) })
    expect(original.status).toBe(200)
    expect(original.headers.get('content-type')).toContain('image/png')
    expect(Number(original.headers.get('content-length'))).toBe(pngFixture.byteLength)
    expect(new Uint8Array(await original.arrayBuffer())).toEqual(new Uint8Array(pngFixture))
  })

  test('serves a compressed 48MP JPEG original without the preview decoder pixel cap', async () => {
    const session = await register('large-avatar@example.com')
    const largeJpeg = await sharp({ create: { width: 8_000, height: 6_000, channels: 3, background: '#abc' } }).jpeg({ quality: 35 }).toBuffer()
    expect(largeJpeg.byteLength).toBeLessThan(5 * 1024 * 1024)
    const ticket = await requestTicket(session.accessToken, largeJpeg, 'image/jpeg')
    expect((await transfer(ticket, largeJpeg)).status).toBe(200)
    expect((await finalize(session.accessToken, ticket.uploadId)).status).toBe(200)

    const response = await app.request('/api/uploads/avatar/content', { headers: authenticated(session.accessToken) })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('image/jpeg')
    expect(Number(response.headers.get('content-length'))).toBe(largeJpeg.byteLength)
    expect(Buffer.from(await response.arrayBuffer())).toEqual(largeJpeg)
  })

  test('reports no avatar for a user who has not uploaded one', async () => {
    const session = await register('empty@example.com')

    const response = await app.request('/api/uploads/avatar', {
      headers: authenticated(session.accessToken),
    })

    expect(response.status).toBe(200)
    expect((await response.json()).avatar).toBeNull()
  })

  test('requires authentication on every avatar route', async () => {
    for (const [path, method] of [
      ['/api/uploads/avatar', 'GET'],
      ['/api/uploads/avatar', 'POST'],
      ['/api/uploads/avatar', 'DELETE'],
      ['/api/uploads/avatar/crop', 'POST'],
      ['/api/uploads/avatar/preview', 'POST'],
      ['/api/uploads/avatar/content', 'GET'],
      ['/api/uploads/avatar/delegation', 'POST'],
      ['/api/uploads/avatar/delegation/permission', 'POST'],
      ['/api/uploads/avatar/delegation/crop', 'POST'],
      ['/api/uploads/avatar/delegation/replace', 'POST'],
      ['/api/uploads/avatar/019c0000-0000-7000-8000-000000000001/finalize', 'POST'],
    ] as const) {
      const response = await app.request(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method === 'POST' && path === '/api/uploads/avatar'
          ? { body: JSON.stringify({ contentType: 'image/png', byteSize: 1024 }) }
          : {}),
      })
      expect(response.status).toBe(401)
    }
  })

  test('preview validates locally supplied bytes without changing raster bytes or creating storage objects', async () => {
    const session = await register('preview@example.com')
    const beforeRows = await prisma.userAvatar.count()
    const beforeObjects = await storage.listObjects('avatars')
    const response = await app.request('/api/uploads/avatar/preview', {
      method: 'POST', headers: { Authorization: `Bearer ${session.accessToken}`, 'Content-Type': 'image/png' },
      body: new Uint8Array(pngFixture),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('image/png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(pngFixture))
    expect(await prisma.userAvatar.count()).toBe(beforeRows)
    expect(await storage.listObjects('avatars')).toEqual(beforeObjects)

    const invalid = await app.request('/api/uploads/avatar/preview', {
      method: 'POST', headers: { Authorization: `Bearer ${session.accessToken}`, 'Content-Type': 'image/png' }, body: new Uint8Array(128),
    })
    expect(invalid.status).toBe(422)
    expect(await prisma.userAvatar.count()).toBe(beforeRows)
    const oversized = await app.request('/api/uploads/avatar/preview', {
      method: 'POST', headers: { Authorization: `Bearer ${session.accessToken}`, 'Content-Type': 'image/png' }, body: new Uint8Array(20_000_001),
    })
    expect(oversized.status).toBe(422)
    expect(await prisma.userAvatar.count()).toBe(beforeRows)
  })

  test('publishes original bytes with crop and restricts crop edits to the current owner and avatar version', async () => {
    const owner = await register('crop-owner@example.com')
    const stranger = await register('crop-stranger@example.com')
    const ticket = await requestTicket(owner.accessToken, pngFixture, 'image/png')
    expect((await transfer(ticket, pngFixture)).status).toBe(200)
    const crop = { x: 0.2, y: 0.1, width: 0.6, height: 0.6 }
    const finalized = await app.request(`/api/uploads/avatar/${ticket.uploadId}/finalize`, {
      method: 'POST', headers: authenticated(owner.accessToken), body: JSON.stringify({ avatarCrop: crop }),
    })
    expect(finalized.status).toBe(200)
    const original = (await finalized.json()).avatar
    expect(original.avatarCrop).toEqual(crop)
    const download = await app.request(original.downloadUrl)
    expect(Buffer.from(await download.arrayBuffer())).toEqual(pngFixture)

    const updatedCrop = { x: 0, y: 0, width: 1, height: 1 }
    const update = (accessToken: string, expectedUpdatedAt: string) => app.request('/api/uploads/avatar/crop', {
      method: 'POST', headers: authenticated(accessToken),
      body: JSON.stringify({ avatarId: ticket.uploadId, expectedUpdatedAt, avatarCrop: updatedCrop }),
    })
    const forbidden = await update(stranger.accessToken, original.updatedAt)
    expect(forbidden.status).toBe(409)
    const edited = await update(owner.accessToken, original.updatedAt)
    expect(edited.status).toBe(200)
    const current = (await edited.json()).avatar
    expect(current.avatarCrop).toEqual(updatedCrop)
    expect(current.id).toBe(original.id)
    expect((await update(owner.accessToken, original.updatedAt)).status).toBe(409)
    const after = await app.request(current.downloadUrl)
    expect(Buffer.from(await after.arrayBuffer())).toEqual(pngFixture)
  })

  test('accepts and preserves WebP original bytes through the adult avatar flow', async () => {
    const session = await register('webp-avatar@example.com')
    const webp = await sharp(pngFixture).webp().toBuffer()
    const ticket = await requestTicket(session.accessToken, webp, 'image/webp')
    expect((await transfer(ticket, webp)).status).toBe(200)
    const finalized = await finalize(session.accessToken, ticket.uploadId)
    expect(finalized.status).toBe(200)
    const body = await finalized.json()
    expect(body.avatar).toMatchObject({ contentType: 'image/webp', byteSize: webp.byteLength })
    const original = await app.request(body.avatar.downloadUrl)
    expect(Buffer.from(await original.arrayBuffer())).toEqual(webp)
  })

  test('refuses to finalize an upload that never completed, then accepts the retry', async () => {
    const session = await register('interrupted@example.com')
    const ticket = await requestTicket(session.accessToken, pngFixture, 'image/png')

    const premature = await finalize(session.accessToken, ticket.uploadId)
    expect(premature.status).toBe(409)
    expect((await premature.json()).error.code).toBe('UPLOAD_NOT_COMPLETED')

    expect((await transfer(ticket, pngFixture)).status).toBe(200)
    expect((await finalize(session.accessToken, ticket.uploadId)).status).toBe(200)
  })

  test('recovers from an interrupted transfer by issuing a new write-once key', async () => {
    const session = await register('recovery@example.com')

    const abandoned = await requestTicket(session.accessToken, pngFixture, 'image/png')
    expect((await transfer(abandoned, pngFixture)).status).toBe(200)
    // A retry against the same key is refused, which is why a fresh ticket is required.
    expect((await transfer(abandoned, pngFixture)).status).toBe(412)

    const retry = await requestTicket(session.accessToken, pngFixture, 'image/png')
    expect(retry.url).not.toBe(abandoned.url)
    expect((await transfer(retry, pngFixture)).status).toBe(200)
    expect((await finalize(session.accessToken, retry.uploadId)).status).toBe(200)

    // The superseded pending row is gone, so the unique constraint is satisfied.
    expect(await prisma.userAvatar.count({ where: { state: 'pending' } })).toBe(0)
  })

  test('rejects bytes that are not the declared image', async () => {
    const session = await register('mismatch@example.com')
    const ticket = await requestTicket(session.accessToken, pngFixture, 'image/png')

    expect((await transfer(ticket, jpegFixture)).status).toBe(200)

    const finalized = await finalize(session.accessToken, ticket.uploadId)
    expect(finalized.status).toBe(409)
    expect((await finalized.json()).error.code).toBe('UPLOAD_REJECTED')
  })

  test('rejects an upload larger than the declared size at the storage endpoint', async () => {
    const session = await register('oversized@example.com')
    const ticket = await requestTicket(session.accessToken, pngFixture, 'image/png')

    const response = await transfer(ticket, Buffer.concat([pngFixture, Buffer.from([0])]))

    expect(response.status).toBe(403)
  })

  test('rejects an unsupported content type before any bytes move', async () => {
    const session = await register('unsupported@example.com')

    const response = await app.request('/api/uploads/avatar', {
      method: 'POST',
      headers: authenticated(session.accessToken),
      body: JSON.stringify({ contentType: 'image/svg+xml', byteSize: 1024 }),
    })

    expect(response.status).toBe(422)
  })

  test('reports a driver limit below the contract limit as a client error, not a server fault', async () => {
    // The contract accepts up to AVATAR_MAX_BYTES, but PRIVATE_STORAGE_UPLOAD_MAX_BYTES can be
    // configured lower. The storage layer then refuses a request the contract let through, and
    // that must reach the caller as 422 rather than surfacing as an unhandled 500.
    const tightEnv = { ...env, PRIVATE_STORAGE_UPLOAD_MAX_BYTES: 32 }
    const tightConfig = privateStorageConfigFromEnv({
      ...tightEnv,
      PRIVATE_STORAGE_LOCAL_ROOT: root!,
    }) as FilesystemStorageConfig
    const tightApp = createApp({
      env: tightEnv,
      prisma,
      legacyPasswordAuthForTests: true,
      privateStorage: {
        storage: new FilesystemPrivateStorage(tightConfig),
        httpRoutes: createFilesystemStorageRoutes(tightConfig),
      },
    })

    const register = await tightApp.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'tight@example.com', password: 'password-1234' }),
    })
    const { accessToken } = await register.json()

    const response = await tightApp.request('/api/uploads/avatar', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contentType: 'image/png', byteSize: pngFixture.byteLength }),
    })

    expect(response.status).toBe(422)
    expect((await response.json()).error.code).toBe('INVALID_INPUT')
  })

  test('keeps one live avatar per user and deletes the object it replaces', async () => {
    const session = await register('replace@example.com')

    const first = await requestTicket(session.accessToken, pngFixture, 'image/png')
    await transfer(first, pngFixture)
    await finalize(session.accessToken, first.uploadId)
    const firstKey = (await prisma.userAvatar.findFirstOrThrow({ where: { state: 'ready' } }))
      .objectKey

    const second = await requestTicket(session.accessToken, jpegFixture, 'image/jpeg')
    await transfer(second, jpegFixture)
    const replaced = await finalize(session.accessToken, second.uploadId)

    expect(replaced.status).toBe(200)
    expect((await replaced.json()).avatar.contentType).toBe('image/jpeg')
    expect(await prisma.userAvatar.count({ where: { userId: session.user.id } })).toBe(1)
    await waitForDeletion(firstKey)
  })

  test('never lets one user finalize or read another user’s upload', async () => {
    const owner = await register('owner@example.com')
    const intruder = await register('intruder@example.com')

    const ticket = await requestTicket(owner.accessToken, pngFixture, 'image/png')
    await transfer(ticket, pngFixture)

    expect((await finalize(intruder.accessToken, ticket.uploadId)).status).toBe(404)

    await finalize(owner.accessToken, ticket.uploadId)
    const intruderView = await app.request('/api/uploads/avatar', {
      headers: authenticated(intruder.accessToken),
    })
    expect((await intruderView.json()).avatar).toBeNull()
  })

  test('deletes the avatar and its object, and stays idempotent', async () => {
    const session = await register('delete@example.com')
    const ticket = await requestTicket(session.accessToken, pngFixture, 'image/png')
    await transfer(ticket, pngFixture)
    const published = await finalize(session.accessToken, ticket.uploadId)
    const { downloadUrl } = (await published.json()).avatar
    const key = (await prisma.userAvatar.findFirstOrThrow({ where: { state: 'ready' } })).objectKey

    const removed = await app.request('/api/uploads/avatar', {
      method: 'DELETE',
      headers: authenticated(session.accessToken),
    })

    expect(removed.status).toBe(200)
    expect((await removed.json()).avatar).toBeNull()
    await waitForDeletion(key)
    expect((await app.request(downloadUrl)).status).toBe(404)

    const again = await app.request('/api/uploads/avatar', {
      method: 'DELETE',
      headers: authenticated(session.accessToken),
    })
    expect(again.status).toBe(200)
  })

  test('repository cannot re-promote or discard an already published avatar', async () => {
    // This checks the repository's idempotent terminal-state boundary. It does not simulate two
    // concurrent finalizers; that race must be covered by the real lock/concurrency scenarios.
    const session = await register('race@example.com')
    const ticket = await requestTicket(session.accessToken, pngFixture, 'image/png')
    await transfer(ticket, pngFixture)

    const repository = createPrismaAvatarsRepository(prisma)
    await finalize(session.accessToken, ticket.uploadId)
    const published = await prisma.userAvatar.findFirstOrThrow({ where: { state: 'ready' } })

    // The loser's promote finds nothing pending and reports it, instead of deleting the winner.
    expect(
      await repository.promoteToReady({
        userId: session.user.id,
        uploadId: ticket.uploadId,
        readyAt: new Date(),
      }),
    ).toBeNull()

    // The loser's discard reports no object to delete, so the published bytes are left alone.
    expect(await repository.removePending(session.user.id, ticket.uploadId)).toBeNull()

    const survivor = await prisma.userAvatar.findUniqueOrThrow({ where: { id: published.id } })
    expect(survivor.state).toBe('ready')
    expect(survivor.objectKey).toBe(published.objectKey)
    expect(await storage.headObject(published.objectKey)).not.toBeNull()
  })

  test('removes a user’s avatar rows when the user is deleted', async () => {
    const session = await register('cascade@example.com')
    const ticket = await requestTicket(session.accessToken, pngFixture, 'image/png')
    await transfer(ticket, pngFixture)
    await finalize(session.accessToken, ticket.uploadId)

    await prisma.user.delete({ where: { id: session.user.id } })

    expect(await prisma.userAvatar.count({ where: { userId: session.user.id } })).toBe(0)
  })

  const delegationPath = '/api/uploads/avatar/delegation'
  const crop = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }

  async function delegationFamily() {
    const owner = await register('owner@example.com')
    const member = await register('member@example.com')
    const other = await register('other@example.com')
    const familyId = crypto.randomUUID()
    const ownerId = owner.user.id
    const memberId = member.user.id
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`
      await tx.family.create({ data: { id: familyId, ownerUserId: ownerId, name: 'Семья', timezone: 'Europe/Moscow' } })
      await tx.familyMember.createMany({ data: [
        { familyId, userId: ownerId, role: 'full' },
        { familyId, userId: memberId, role: 'viewer' },
        { familyId, userId: other.user.id, role: 'full' },
      ] })
    })
    return { owner: owner.accessToken, member: member.accessToken, other: other.accessToken, target: { familyId, memberId, ownerId } }
  }

  function delegation(token: string, target: object, change?: object) {
    return app.request(delegationPath + (change ? '/permission' : ''), {
      method: 'POST', headers: authenticated(token), body: JSON.stringify({ ...target, ...change }),
    })
  }

  test('delegation is private, only the member can grant or revoke, and stale grants cannot be replayed', async () => {
    const { owner, member, other, target } = await delegationFamily()
    const initial = await delegation(member, target)
    expect(initial.status).toBe(200)
    const denied = await initial.json()
    expect(denied).toMatchObject({ granted: false, avatar: null })
    const grant = { revision: denied.revision, granted: true }
    expect((await delegation(owner, target, grant)).status).toBe(403)
    expect((await delegation(other, target)).status).toBe(403)
    expect((await delegation(member, { ...target, ownerId: target.memberId }, grant)).status).toBe(403)
    const allowed = await (await delegation(member, target, grant)).json()
    expect(allowed.granted).toBe(true)
    expect(await (await delegation(owner, target)).json()).toEqual(allowed)
    expect((await delegation(member, target, { revision: allowed.revision, granted: false })).status).toBe(200)
    expect((await delegation(member, target, grant)).status).toBe(409)
    expect((await (await delegation(owner, target)).json()).granted).toBe(false)
  })

  async function grantedFamily() {
    const family = await delegationFamily()
    const { member, target } = family
    const denied = await (await delegation(member, target)).json()
    const permission = await (await delegation(member, target, { revision: denied.revision, granted: true })).json()
    expect(permission.granted).toBe(true)
    return { ...family, permission }
  }

  function replace(token: string, edit: object, bytes: Uint8Array = pngFixture) {
    const form = new FormData()
    form.set('edit', JSON.stringify(edit))
    form.set('photo', new Blob([new Uint8Array(bytes)], { type: 'image/png' }), 'photo')
    return app.request(delegationPath + '/replace', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: form,
    })
  }

  test('delegated replacement is size-limited, validated, tied to the grant and cannot touch pending uploads', async () => {
    const { owner, member, other, target, permission } = await grantedFamily()
    const edit = { ...target, revision: permission.revision, expected: null, avatarCrop: crop }
    const pending = await requestTicket(member, pngFixture, 'image/png')
    expect((await replace(owner, edit, new Uint8Array(5 * 1024 * 1024 + 1))).status).toBe(413)
    expect((await replace(owner, edit, new Uint8Array(6 * 1024 * 1024))).status).toBe(413)
    expect((await delegation(owner, { ...target, extra: 'x'.repeat(70_000) })).status).toBe(413)
    const invalid = await replace(owner, edit, Buffer.concat([pngFixture.subarray(0, 8), Buffer.alloc(120)]))
    expect(await invalid.json()).toMatchObject({ error: { code: 'UPLOAD_REJECTED' } })
    expect(invalid.status).toBe(409)
    expect((await replace(other, edit)).status).toBe(403)
    expect((await replace(owner, { ...edit, memberId: target.ownerId })).status).toBe(403)
    const another = await prisma.user.findUniqueOrThrow({ where: { email: 'other@example.com' } })
    expect((await replace(owner, { ...edit, memberId: another.id })).status).toBe(403)
    const largePhoto = await sharp(crypto.getRandomValues(new Uint8Array(256 * 256)), {
      raw: { width: 256, height: 256, channels: 1 },
    }).png().toBuffer()
    expect(largePhoto.byteLength).toBeGreaterThan(64 * 1024)
    expect((await replace(owner, edit, largePhoto)).status).toBe(200)
    expect((await replace(owner, edit)).status).toBe(409)
    const ready = await prisma.userAvatar.findFirstOrThrow({ where: { userId: target.memberId, state: 'ready' } })
    expect(ready.avatarCrop).toEqual(crop)
    expect(await prisma.userAvatar.findUnique({ where: { id: pending.uploadId } })).toMatchObject({ state: 'pending' })
    const photo = await app.request('/api/uploads/avatar/content', { headers: authenticated(member) })
    expect(Buffer.from(await photo.arrayBuffer())).toEqual(largePhoto)
    const visible = await (await delegation(owner, target)).json()
    expect(visible.avatar).toEqual({ id: ready.id, updatedAt: ready.updatedAt.toISOString(), avatarCrop: crop })
  })

  test('delegated save rechecks revocation after upload even if the member grants again', async () => {
    const { owner, member, target, permission } = await grantedFamily()
    const originalWrite = storage.writeObject.bind(storage)
    let revoked = false
    storage.writeObject = async (input) => {
      const result = await originalWrite(input)
      if (input.contentType === 'image/png') {
        const denied = await (await delegation(member, target, { revision: permission.revision, granted: false })).json()
        expect(denied.granted).toBe(false)
        expect((await delegation(member, target, { revision: denied.revision, granted: true })).status).toBe(200)
        revoked = true
      }
      return result
    }
    const result = await replace(owner, { ...target, revision: permission.revision, expected: null, avatarCrop: crop })
    expect(revoked).toBe(true)
    expect(result.status).toBe(403)
    expect(await prisma.userAvatar.count()).toBe(0)
    expect(await storage.listObjects('avatars')).toHaveLength(0)
  })

  test('delegated crop rejects competing edits, rejoined members and a changed owner', async () => {
    const { owner, member, other, target, permission } = await grantedFamily()
    const ticket = await requestTicket(member, pngFixture, 'image/png')
    await transfer(ticket, pngFixture)
    const { avatar } = await (await finalize(member, ticket.uploadId)).json()
    const edit = { ...target, revision: permission.revision, expected: { id: avatar.id, updatedAt: avatar.updatedAt }, avatarCrop: crop }
    const changeCrop = () => app.request(delegationPath + '/crop', {
      method: 'POST', headers: authenticated(owner), body: JSON.stringify(edit),
    })
    const responses = await Promise.all([changeCrop(), changeCrop()])
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409])
    expect((await replace(owner, edit)).status).toBe(409)
    const { familyId, memberId } = target
    const where = { familyId_userId: { familyId, userId: memberId } }
    await prisma.familyMember.update({ where, data: { revokedAt: new Date() } })
    expect((await changeCrop()).status).toBe(403)
    await prisma.familyMember.update({ where, data: { revokedAt: null, membershipEpoch: { increment: 1 } } })
    const denied = await (await delegation(member, target)).json()
    expect(denied).toMatchObject({ granted: false, avatar: null })
    expect((await changeCrop()).status).toBe(403)
    await delegation(member, target, { revision: denied.revision, granted: true })
    const newOwner = await prisma.user.findUniqueOrThrow({ where: { email: 'other@example.com' } })
    await prisma.family.update({ where: { id: familyId }, data: { ownerUserId: newOwner.id } })
    expect((await delegation(owner, target)).status).toBe(403)
    const next = await (await delegation(other, { ...target, ownerId: newOwner.id })).json()
    expect(next).toMatchObject({ granted: false, avatar: null })
    expect(await prisma.userAvatar.findUnique({ where: { id: avatar.id } })).toMatchObject({ avatarCrop: crop })
  })

  test('delegation fails closed on storage outages and while either account is inactive', async () => {
    const { owner, member, target, permission } = await grantedFamily()
    const edit = { ...target, revision: permission.revision, expected: null, avatarCrop: crop }
    const originalRead = storage.readRange.bind(storage)
    storage.readRange = async () => { throw new Error('test outage') }
    expect((await replace(owner, edit)).status).toBe(503)
    storage.readRange = originalRead
    const originalWrite = storage.writeObject.bind(storage)
    storage.writeObject = async () => { throw new Error('test outage') }
    expect((await replace(owner, edit)).status).toBe(503)
    expect(await prisma.userAvatar.count()).toBe(0)
    expect((await delegation(member, target, { revision: permission.revision, granted: false })).status).toBe(503)
    storage.writeObject = originalWrite
    expect((await replace(owner, edit)).status).toBe(403)
    await prisma.user.update({ where: { id: target.memberId }, data: { controlState: 'trashed' } })
    expect((await delegation(owner, target)).status).toBe(403)
    await prisma.user.update({ where: { id: target.memberId }, data: { controlState: 'active' } })
    await prisma.user.update({ where: { id: target.ownerId }, data: { controlState: 'trashed' } })
    expect((await delegation(member, target)).status).toBe(403)
  })

  /** Object deletion is deferred past the response on purpose, so poll rather than assume. */
  async function waitForDeletion(objectKey: string) {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if ((await storage.headObject(objectKey)) === null) return
      await new Promise((resolve) => setTimeout(resolve, 20))
    }

    throw new Error(`Storage object ${objectKey} was never deleted`)
  }
})
