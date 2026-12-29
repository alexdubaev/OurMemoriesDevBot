import { requireIntegrationDatabaseUrl } from '../../test-support/integration-database'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Client } from 'pg'

import { createApp } from '../../app'
import {
  createPrisma,
  type DbClient,
  userAuthenticationSessionTransactionOptions,
  userAuthorityTransitionTransactionOptions,
} from '../../db'
import { loadEnv } from '../../env'
import { createPrivateStorage } from '../../storage'
import {
  assertLoginCapableAdmin,
  bootstrapAdmin,
  parseAdminSeedConfig,
} from './infrastructure/admin-bootstrap'
import { bootstrapDevelopmentData } from '../../../scripts/development-seed'
import { advisoryLockWaitCount, waitForAdvisoryLockWait } from '../../race-regression-fixtures'

const databaseUrl = requireIntegrationDatabaseUrl()

describe('users and admin API integration', () => {
  const env = loadEnv({
    DATABASE_URL: databaseUrl!,
    JWT_SECRET: '12345678901234567890123456789012',
    CORS_ORIGINS: 'http://localhost:5173',
    // Short enough that a test can observe an access token expiring.
    ACCESS_TOKEN_TTL_SECONDS: '60',
  })
  const prisma = createPrisma(databaseUrl!)
  const lockMonitor = new Client({ connectionString: databaseUrl! })
  const app = createApp({ env, prisma, legacyPasswordAuthForTests: true })

  beforeAll(async () => { await lockMonitor.connect() })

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

  beforeEach(clearFixtures)

  afterAll(async () => {
    try {
      await clearFixtures()
    } finally {
      await Promise.all([lockMonitor.end(), prisma.$disconnect()])
    }
  })

  test('registers users with the user role and persists profile updates', async () => {
    const session = await register('profile@example.com', 'Initial Name')

    expect(session.user.role).toBe('user')

    const update = await app.request('/api/users/me', {
      method: 'PATCH',
      headers: authenticatedJsonHeaders(session.accessToken),
      body: JSON.stringify({ displayName: '  Updated Name  ' }),
    })
    const updateBody = await update.json()

    expect(update.status).toBe(200)
    expect(updateBody.user).toMatchObject({
      displayName: 'Updated Name',
      email: 'profile@example.com',
      role: 'user',
    })

    const me = await app.request('/api/auth/me', {
      headers: authenticatedHeaders(session.accessToken),
    })
    expect((await me.json()).user.displayName).toBe('Updated Name')

    const clear = await app.request('/api/users/me', {
      method: 'PATCH',
      headers: authenticatedJsonHeaders(session.accessToken),
      body: JSON.stringify({ displayName: null }),
    })
    expect((await clear.json()).user.displayName).toBeNull()

    for (const displayName of ['x', 'x'.repeat(81)]) {
      const invalid = await app.request('/api/users/me', {
        method: 'PATCH',
        headers: authenticatedJsonHeaders(session.accessToken),
        body: JSON.stringify({ displayName }),
      })
      expect(invalid.status).toBe(422)
      expect((await invalid.json()).error.code).toBe('INVALID_INPUT')
    }
  })

  test('persists a user theme in the authenticated profile shared by independent browser contexts', async () => {
    const session = await register('theme@example.com')

    const update = await app.request('/api/users/me', {
      method: 'PATCH',
      headers: authenticatedJsonHeaders(session.accessToken),
      body: JSON.stringify({ theme: 'rose' }),
    })

    expect(update.status).toBe(200)
    expect((await update.json()).user.theme).toBe('rose')

    const secondContext = await app.request('/api/auth/me', {
      headers: authenticatedHeaders(session.accessToken),
    })
    expect((await secondContext.json()).user.theme).toBe('rose')
  })

  test('Cinema isolates the five accents, survives storage failures and keeps the legacy profile', async () => {
    const first = await register('cinema-first@example.com')
    const other = await register('cinema-other@example.com')
    const root = await mkdtemp(join(tmpdir(), 'memoly-account-'))
    const privateStorage = createPrivateStorage({ ...env, PRIVATE_STORAGE_LOCAL_ROOT: root })
    const storage = privateStorage.storage
    const api = createApp({ env, prisma, privateStorage })
    const path = '/api/users/me/accent'
    const read = async (token: string) => {
      const response = await api.request(path, { headers: authenticatedHeaders(token) })
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toContain('no-store')
      return (await response.json()).accent
    }
    const save = (body: object) => api.request(path, {
      method: 'PATCH', headers: authenticatedJsonHeaders(first.accessToken), body: JSON.stringify(body),
    })
    try {
      expect((await api.request(path)).status).toBe(401)
      expect(await read(first.accessToken)).toBe('orange')
      expect(await storage.listObjects('account-accents')).toHaveLength(0)
      expect((await save({ accent: 'rose' })).status).toBe(422)
      expect((await save({ accent: 'pink', userId: other.user.id })).status).toBe(422)
      await app.request('/api/users/me', {
        method: 'PATCH', headers: authenticatedJsonHeaders(first.accessToken), body: JSON.stringify({ theme: 'rose' }),
      })
      for (const accent of ['pink', 'orange', 'blue', 'green', 'cyan']) {
        expect((await save({ accent })).status).toBe(200)
        expect(await read(first.accessToken)).toBe(accent)
      }
      expect(await read(other.accessToken)).toBe('orange')
      const relogin = await login('cinema-first@example.com')
      expect(await read(relogin.accessToken)).toBe('cyan')
      expect(relogin.user.theme).toBe('rose')
      const write = storage.writeObject.bind(storage)
      storage.writeObject = async () => { throw new Error('test write failure') }
      expect((await save({ accent: 'pink' })).ok).toBe(false)
      expect(await read(first.accessToken)).toBe('cyan')
      storage.writeObject = async (input) => {
        await write(input)
        throw new Error('test lost reply after durable write')
      }
      expect((await save({ accent: 'green' })).status).toBe(200)
      expect(await read(first.accessToken)).toBe('green')
      storage.writeObject = write
      const remove = storage.deleteObject.bind(storage)
      storage.deleteObject = async () => { throw new Error('test cleanup failure') }
      expect((await save({ accent: 'blue' })).status).toBe(200)
      expect(await read(first.accessToken)).toBe('blue')
      storage.deleteObject = remove
      const results = await Promise.all(['cyan', 'green', 'pink'].map((accent) => save({ accent })))
      expect(results.every((result) => result.status === 200)).toBe(true)
      expect(['cyan', 'green', 'pink']).toContain(await read(first.accessToken))
      const versions = await storage.listObjects('account-accents')
      expect(versions).toHaveLength(1)
      expect(versions[0]!.key).not.toContain(first.user.id)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('Cinema diagnostics require a unique designated account regardless of role', async () => {
    const first = await register('diagnostics-first@example.com')
    const other = await register('diagnostics-other@example.com')
    const path = '/api/users/me/diagnostics'
    const one = first.user.id
    const two = other.user.id
    expect((await app.request(path)).status).toBe(401)
    const check = async (owners: string[], token: string, expected: boolean) => {
      const api = createApp({ env: { ...env, CONTROL_OWNER_USER_IDS: owners }, prisma })
      const response = await api.request(path, { headers: authenticatedHeaders(token) })
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toContain('no-store')
      expect(await response.json()).toEqual({ userId: token === first.accessToken ? one : two, allowed: expected })
    }
    await check([], first.accessToken, false)
    await check([one, two], first.accessToken, false)
    await check([one], first.accessToken, true)
    await check([one], other.accessToken, false)
    await prisma.user.update({ where: { id: two }, data: { role: 'admin' } })
    const admin = await login('diagnostics-other@example.com')
    await check([one], admin.accessToken, false)
  })

  test('claims welcome once per account across retries and concurrent contexts', async () => {
    const first = await register('welcome-first@example.com')
    const other = await register('welcome-other@example.com')
    const path = '/api/v1/me/welcome/claim'
    const claim = async (token: string, body?: string) => {
      const response = await app.request(path, {
        method: 'POST',
        headers: { ...authenticatedHeaders(token), 'Content-Type': 'application/json' },
        body,
      })
      expect(response.status).toBe(200)
      return (await response.json()) as { showWelcome: boolean }
    }

    const initial = await prisma.user.findUniqueOrThrow({ where: { id: first.user.id } })
    expect(initial.welcomeShownAt).toBeNull()
    expect(await claim(first.accessToken)).toEqual({ showWelcome: true })
    const claimed = await prisma.user.findUniqueOrThrow({ where: { id: first.user.id } })
    expect(claimed.welcomeShownAt).toBeInstanceOf(Date)
    expect(await claim(first.accessToken)).toEqual({ showWelcome: false })
    expect((await Promise.all(Array.from({ length: 10 }, () => claim(first.accessToken))))
      .every((result) => result.showWelcome === false)).toBe(true)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: first.user.id } })).welcomeShownAt)
      .toEqual(claimed.welcomeShownAt)

    // A client-supplied id cannot claim or reset another account's marker.
    expect(await claim(first.accessToken, JSON.stringify({ userId: other.user.id })))
      .toEqual({ showWelcome: false })
    expect((await prisma.user.findUniqueOrThrow({ where: { id: other.user.id } })).welcomeShownAt)
      .toBeNull()
    expect(await claim(other.accessToken)).toEqual({ showWelcome: true })
  })

  test('parallel claims return exactly one first visit and reject anonymous calls', async () => {
    const session = await register('welcome-parallel@example.com')
    const path = '/api/v1/me/welcome/claim'
    const anonymous = await app.request(path, { method: 'POST' })
    expect(anonymous.status).toBe(401)
    const results = await Promise.all(Array.from({ length: 12 }, async () => {
      const response = await app.request(path, {
        method: 'POST', headers: authenticatedHeaders(session.accessToken),
      })
      expect(response.status).toBe(200)
      return (await response.json() as { showWelcome: boolean }).showWelcome
    }))
    expect(results.filter(Boolean)).toHaveLength(1)
    expect(results.filter((value) => !value)).toHaveLength(11)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: session.user.id } })).welcomeShownAt)
      .toBeInstanceOf(Date)
  })

  test('backfilled account never receives welcome after the migration', async () => {
    const session = await register('welcome-existing@example.com')
    const shownAt = new Date('2026-09-27T00:00:00.000Z')
    await prisma.user.update({ where: { id: session.user.id }, data: { welcomeShownAt: shownAt } })
    const response = await app.request('/api/v1/me/welcome/claim', {
      method: 'POST', headers: authenticatedHeaders(session.accessToken),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ showWelcome: false })
    expect((await prisma.user.findUniqueOrThrow({ where: { id: session.user.id } })).welcomeShownAt)
      .toEqual(shownAt)
  })

  test('rejects regular users from every admin endpoint', async () => {
    const session = await register('regular@example.com')

    const dashboard = await app.request('/api/admin/dashboard', {
      headers: authenticatedHeaders(session.accessToken),
    })
    const users = await app.request('/api/admin/users', {
      headers: authenticatedHeaders(session.accessToken),
    })
    const roleChange = await app.request(`/api/admin/users/${session.user.id}/role`, {
      method: 'PATCH',
      headers: authenticatedJsonHeaders(session.accessToken),
      body: JSON.stringify({ role: 'admin' }),
    })

    for (const response of [dashboard, users, roleChange]) {
      expect(response.status).toBe(403)
      expect((await response.json()).error.code).toBe('FORBIDDEN')
    }
  })

  test('lets admins inspect users and promote an account while revoking its sessions', async () => {
    const admin = await register('admin@example.com', 'Admin')
    await prisma.user.update({
      where: { id: admin.user.id },
      data: { role: 'admin' },
    })
    const target = await register('target@example.com', 'Target')
    const resetTokenBeforePromotion = 'p'.repeat(43)
    await createOutstandingPasswordResetToken(target.user.id, resetTokenBeforePromotion)

    const dashboard = await app.request('/api/admin/dashboard', {
      headers: authenticatedHeaders(admin.accessToken),
    })
    expect(dashboard.status).toBe(200)
    expect(await dashboard.json()).toEqual({
      totalUsers: 2,
      totalAdmins: 1,
      newUsersLast7Days: 2,
    })

    const list = await app.request('/api/admin/users?q=target&page=1&pageSize=20', {
      headers: authenticatedHeaders(admin.accessToken),
    })
    const listBody = await list.json()
    expect(list.status).toBe(200)
    expect(listBody).toMatchObject({
      page: 1,
      pageSize: 20,
      total: 1,
      hasNext: false,
    })
    expect(listBody.items).toEqual([
      {
        id: target.user.id,
        email: 'target@example.com',
        displayName: 'Target',
        role: 'user',
        createdAt: target.user.createdAt,
      },
    ])

    const maximumPage = await app.request('/api/admin/users?page=100&pageSize=1', {
      headers: authenticatedHeaders(admin.accessToken),
    })
    expect(maximumPage.status).toBe(200)
    expect(await maximumPage.json()).toMatchObject({
      items: [],
      page: 100,
      pageSize: 1,
      hasNext: false,
    })

    const excessivePage = await app.request('/api/admin/users?page=101', {
      headers: authenticatedHeaders(admin.accessToken),
    })
    expect(excessivePage.status).toBe(422)
    expect((await excessivePage.json()).error.code).toBe('INVALID_INPUT')

    const malformedUserId = await app.request('/api/admin/users/not-a-uuid/role', {
      method: 'PATCH',
      headers: authenticatedJsonHeaders(admin.accessToken),
      body: JSON.stringify({ role: 'admin' }),
    })
    expect(malformedUserId.status).toBe(422)
    expect((await malformedUserId.json()).error.code).toBe('INVALID_INPUT')

    const promote = await app.request(`/api/admin/users/${target.user.id}/role`, {
      method: 'PATCH',
      headers: authenticatedJsonHeaders(admin.accessToken),
      body: JSON.stringify({ role: 'admin' }),
    })
    expect(promote.status).toBe(200)
    expect((await promote.json()).user.role).toBe('admin')

    const revokedMe = await app.request('/api/auth/me', {
      headers: authenticatedHeaders(target.accessToken),
    })
    expect(revokedMe.status).toBe(401)
    await expectPasswordResetRejected(resetTokenBeforePromotion)

    const promotedLogin = await login('target@example.com')
    const promotedDashboard = await app.request('/api/admin/dashboard', {
      headers: authenticatedHeaders(promotedLogin.accessToken),
    })
    expect(promotedDashboard.status).toBe(200)

    const idempotentPromotion = await app.request(
      `/api/admin/users/${target.user.id}/role`,
      {
        method: 'PATCH',
        headers: authenticatedJsonHeaders(admin.accessToken),
        body: JSON.stringify({ role: 'admin' }),
      },
    )
    expect(idempotentPromotion.status).toBe(200)
    const stillAuthenticated = await app.request('/api/auth/me', {
      headers: authenticatedHeaders(promotedLogin.accessToken),
    })
    expect(stillAuthenticated.status).toBe(200)
  })

  test('rejects self-demotion and serializes concurrent cross-demotion', async () => {
    const first = await register('first-admin@example.com')
    const second = await register('second-admin@example.com')
    await prisma.user.updateMany({
      where: { id: { in: [first.user.id, second.user.id] } },
      data: { role: 'admin' },
    })

    const selfDemotion = await app.request(`/api/admin/users/${first.user.id}/role`, {
      method: 'PATCH',
      headers: authenticatedJsonHeaders(first.accessToken),
      body: JSON.stringify({ role: 'user' }),
    })
    expect(selfDemotion.status).toBe(409)

    const [firstDemotesSecond, secondDemotesFirst] = await Promise.all([
      app.request(`/api/admin/users/${second.user.id}/role`, {
        method: 'PATCH',
        headers: authenticatedJsonHeaders(first.accessToken),
        body: JSON.stringify({ role: 'user' }),
      }),
      app.request(`/api/admin/users/${first.user.id}/role`, {
        method: 'PATCH',
        headers: authenticatedJsonHeaders(second.accessToken),
        body: JSON.stringify({ role: 'user' }),
      }),
    ])

    const statuses = [firstDemotesSecond.status, secondDemotesFirst.status].sort()
    expect(statuses[0]).toBe(200)
    expect([401, 403]).toContain(statuses[1])
    expect(await prisma.user.count({ where: { role: 'admin' } })).toBe(1)
  })

  test('keeps queued role transitions from blocking unrelated target logins', async () => {
    const actor = await register('queue-actor@example.com')
    await prisma.user.update({
      where: { id: actor.user.id },
      data: { role: 'admin' },
    })
    const firstTarget = await register('queue-first@example.com')
    const secondTarget = await register('queue-second@example.com')
    const thirdTarget = await register('queue-third@example.com')

    const firstUpdateGate = gateNextUserUpdate(firstTarget.user.id)
    const firstRoleApp = createApp({ env, prisma: firstUpdateGate.db, legacyPasswordAuthForTests: true })
    // Resolves once both later role changes have asked for the global role lock the first one is
    // holding: from then on they are queued behind it, whatever the machine's pace.
    const roleLockQueue = { db: prisma }
    const queuedRoleApp = createApp({ env, prisma: roleLockQueue.db, legacyPasswordAuthForTests: true })
    const promote = (targetId: string, requestApp: typeof app) =>
      requestApp.request(`/api/admin/users/${targetId}/role`, {
        method: 'PATCH',
        headers: authenticatedJsonHeaders(actor.accessToken),
        body: JSON.stringify({ role: 'admin' }),
      })

    const firstRoleChange = promote(firstTarget.user.id, firstRoleApp)
    await firstUpdateGate.reached
    const lockWaitBaseline = await advisoryLockWaitCount(lockMonitor)

    let secondRoleSettled = false
    let thirdRoleSettled = false
    const secondRoleChange = Promise.resolve(promote(secondTarget.user.id, queuedRoleApp)).finally(() => {
      secondRoleSettled = true
    })
    const thirdRoleChange = Promise.resolve(promote(thirdTarget.user.id, queuedRoleApp)).finally(() => {
      thirdRoleSettled = true
    })
    // Raced against the role changes themselves so that a role change which no longer takes the
    // lock fails the queued assertion below instead of leaving this wait to the test timeout.
    await Promise.race([waitForAdvisoryLockWait(lockMonitor, lockWaitBaseline, 2), secondRoleChange, thirdRoleChange])

    const loginRequest = (email: string) =>
      app.request('/api/auth/token/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'password123' }),
      })
    // Awaited while the first role change still holds the queue: a login that had to wait for its
    // target's queued role change could not answer before the gate below is released.
    const loginResponses = await Promise.all([
      loginRequest(secondTarget.user.email),
      loginRequest(thirdTarget.user.email),
    ])

    const roleChangesWereQueued = !secondRoleSettled && !thirdRoleSettled
    firstUpdateGate.release()
    const roleResponses = await Promise.all([
      firstRoleChange,
      secondRoleChange,
      thirdRoleChange,
    ])

    expect(roleChangesWereQueued).toBe(true)
    expect(loginResponses.map(({ status }) => status)).toEqual([200, 200])
    expect(roleResponses.map(({ status }) => status)).toEqual([200, 200, 200])
  })

  test('makes an old-password login wait out a bootstrap that owns authentication authority', async () => {
    const existing = await register('bootstrap-reset-wins@example.com')
    const userUpdateGate = gateNextUserUpdate(existing.user.id)
    const reset = bootstrapAdmin(userUpdateGate.db, {
      email: existing.user.email,
      password: 'new-bootstrap-password',
    })
    await userUpdateGate.reached
    const lockWaitBaseline = await advisoryLockWaitCount(lockMonitor)

    // The login has to queue on the lock the bootstrap holds, and its transaction has to be
    // allowed to wait longer than an authority transition may run - otherwise it would die on
    // Prisma's timeout instead of answering against the credential the bootstrap installs.
    const authorityLock = { db: prisma }
    const loginTransactions = recordTransactionOptions(authorityLock.db)
    const loginApp = createApp({ env, prisma: loginTransactions.db, legacyPasswordAuthForTests: true })
    let loginSettled = false
    const oldPasswordLogin = Promise.resolve(loginApp.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: existing.user.email,
        password: 'password123',
      }),
    })).finally(() => {
      loginSettled = true
    })
    // Raced against the login so that a login which no longer takes the lock is caught by the
    // settled flag below instead of leaving this wait to the test timeout.
    await Promise.race([waitForAdvisoryLockWait(lockMonitor, lockWaitBaseline), oldPasswordLogin])
    const loginSettledBeforeReset = loginSettled
    userUpdateGate.release()

    const [, loginResponse] = await Promise.all([reset, oldPasswordLogin])
    expect(loginSettledBeforeReset).toBe(false)
    expect((loginTransactions.options[0] as { timeout?: number }).timeout).toBeGreaterThan(0)
    expect((loginTransactions.options[0] as { timeout: number }).timeout).toBeGreaterThan(
      userAuthorityTransitionTransactionOptions.timeout,
    )
    expect(loginResponse.status).toBe(401)
  })

  test('revokes a password login that wins session issuance before bootstrap reset', async () => {
    const existing = await register('login-before-bootstrap-reset@example.com')
    const sessionCreateGate = gateNextSessionCreate()
    const loginApp = createApp({ env, prisma: sessionCreateGate.db, legacyPasswordAuthForTests: true })
    const login = loginApp.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: existing.user.email,
        password: 'password123',
      }),
    })
    await sessionCreateGate.reached
    const lockWaitBaseline = await advisoryLockWaitCount(lockMonitor)

    const authorityLock = { db: prisma }
    let resetSettled = false
    const reset = bootstrapAdmin(authorityLock.db, {
      email: existing.user.email,
      password: 'newer-bootstrap-password',
    }).finally(() => {
      resetSettled = true
    })
    // The bootstrap has asked for the lock the login's transaction holds, so it is queued. Raced
    // against the bootstrap so that one which no longer takes the lock is caught by the settled
    // flag below instead of leaving this wait to the test timeout.
    await Promise.race([waitForAdvisoryLockWait(lockMonitor, lockWaitBaseline), reset])
    const resetSettledBeforeLogin = resetSettled
    sessionCreateGate.release()

    const [loginResponse] = await Promise.all([login, reset])
    const loginBody = await loginResponse.json()
    expect(loginResponse.status).toBe(200)
    expect(resetSettledBeforeLogin).toBe(false)
    expect(await app.request('/api/auth/me', {
      headers: authenticatedHeaders(loginBody.accessToken),
    })).toHaveProperty('status', 401)
  })

  test('issues a fresh-role login when role mutation owns authentication authority first', async () => {
    const admin = await register('role-first-admin@example.com')
    await prisma.user.update({
      where: { id: admin.user.id },
      data: { role: 'admin' },
    })
    const target = await register('role-first-target@example.com')
    const userUpdateGate = gateNextUserUpdate(target.user.id)
    const roleApp = createApp({ env, prisma: userUpdateGate.db, legacyPasswordAuthForTests: true })
    const roleChange = roleApp.request(`/api/admin/users/${target.user.id}/role`, {
      method: 'PATCH',
      headers: authenticatedJsonHeaders(admin.accessToken),
      body: JSON.stringify({ role: 'admin' }),
    })
    await userUpdateGate.reached
    const lockWaitBaseline = await advisoryLockWaitCount(lockMonitor)

    const authorityLock = { db: prisma }
    const loginApp = createApp({ env, prisma: authorityLock.db, legacyPasswordAuthForTests: true })
    let loginSettled = false
    const targetLogin = Promise.resolve(loginApp.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: target.user.email,
        password: 'password123',
      }),
    })).finally(() => {
      loginSettled = true
    })
    // The login has asked for the lock the role change holds, so it is queued behind it. Raced
    // against the login so that one which no longer takes the lock is caught by the settled flag
    // below instead of leaving this wait to the test timeout.
    await Promise.race([waitForAdvisoryLockWait(lockMonitor, lockWaitBaseline), targetLogin])
    const loginSettledBeforeRoleChange = loginSettled
    userUpdateGate.release()

    const [roleResponse, loginResponse] = await Promise.all([roleChange, targetLogin])
    const loginBody = await loginResponse.json()
    expect(roleResponse.status).toBe(200)
    expect(loginSettledBeforeRoleChange).toBe(false)
    expect(loginResponse.status).toBe(200)
    expect(loginBody.user.role).toBe('admin')
    expect(await app.request('/api/auth/me', {
      headers: authenticatedHeaders(loginBody.accessToken),
    })).toHaveProperty('status', 200)
  })

  test('seeds a locked admin idempotently and unlocks it only with an explicit password', async () => {
    await expect(assertLoginCapableAdmin(prisma)).rejects.toThrow(
      'password credential',
    )
    const localConfig = parseAdminSeedConfig({}, { requirePassword: false })
    expect(await bootstrapAdmin(prisma, localConfig)).toEqual({
      email: 'admin@example.com',
      locked: true,
    })
    const seeded = await prisma.user.findUniqueOrThrow({
      where: { email: 'admin@example.com' },
    })
    expect(seeded).toMatchObject({ passwordHash: null, role: 'admin' })
    await expect(assertLoginCapableAdmin(prisma)).rejects.toThrow(
      'password credential',
    )
    const lockedLogin = await app.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@example.com',
        password: 'a-strong-local-admin-password',
      }),
    })
    expect(lockedLogin.status).toBe(401)

    await prisma.user.update({
      where: { id: seeded.id },
      data: { passwordHash: 'existing-hash' },
    })
    expect(await bootstrapAdmin(prisma, localConfig)).toEqual({
      email: 'admin@example.com',
      locked: false,
    })
    expect(
      await prisma.user.findUniqueOrThrow({
        where: { id: seeded.id },
        select: { passwordHash: true },
      }),
    ).toEqual({ passwordHash: 'existing-hash' })

    const password = 'a-strong-local-admin-password'
    await bootstrapAdmin(
      prisma,
      parseAdminSeedConfig(
        {
          ADMIN_SEED_EMAIL: 'admin@example.com',
          ADMIN_SEED_PASSWORD: password,
        },
        { requirePassword: false },
      ),
    )
    const unlocked = await prisma.user.findUniqueOrThrow({
      where: { id: seeded.id },
      select: { passwordHash: true },
    })
    expect(unlocked.passwordHash).not.toBeNull()
    expect(await Bun.password.verify(password, unlocked.passwordHash!)).toBe(true)
    await expect(assertLoginCapableAdmin(prisma)).resolves.toBeUndefined()
  })

  test('concurrent first-admin bootstraps converge on one idempotent account', async () => {
    const config = {
      email: 'concurrent-bootstrap@example.com',
      password: null,
    }
    const results = await Promise.all([
      bootstrapAdmin(prisma, config),
      bootstrapAdmin(prisma, config),
    ])

    expect(results).toEqual([
      { email: config.email, locked: true },
      { email: config.email, locked: true },
    ])
    expect(await prisma.user.count({ where: { email: config.email } })).toBe(1)
    expect(await prisma.user.findUniqueOrThrow({
      where: { email: config.email },
      select: { passwordHash: true, role: true },
    })).toEqual({ passwordHash: null, role: 'admin' })
  })

  test('seeds login-ready development admin and user accounts idempotently', async () => {
    const accounts = {
      admin: {
        email: 'development-admin@example.com',
        password: 'development-admin-password',
      },
      user: {
        email: 'development-user@example.com',
        password: 'development-user-password',
      },
    }

    expect(await bootstrapDevelopmentData(prisma, accounts)).toEqual({
      admin: { email: accounts.admin.email, role: 'admin' },
      user: { email: accounts.user.email, role: 'user' },
    })
    const firstHashes = await prisma.user.findMany({
      where: { email: { in: [accounts.admin.email, accounts.user.email] } },
      orderBy: { email: 'asc' },
      select: { email: true, passwordHash: true },
    })

    await expect(bootstrapDevelopmentData(prisma, accounts)).resolves.toEqual({
      admin: { email: accounts.admin.email, role: 'admin' },
      user: { email: accounts.user.email, role: 'user' },
    })
    expect(await prisma.user.findMany({
      where: { email: { in: [accounts.admin.email, accounts.user.email] } },
      orderBy: { email: 'asc' },
      select: { email: true, passwordHash: true },
    })).toEqual(firstHashes)

    for (const [role, credentials] of Object.entries(accounts)) {
      const response = await app.request('/api/auth/token/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(credentials),
      })
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.user.role).toBe(role)
    }
  })

  test('concurrent first development seeds converge on one admin and user', async () => {
    const accounts = {
      admin: {
        email: 'concurrent-development-admin@example.com',
        password: 'concurrent-development-admin-password',
      },
      user: {
        email: 'concurrent-development-user@example.com',
        password: 'concurrent-development-user-password',
      },
    }
    let userReads = 0
    let markBothUserReadsComplete: () => void = () => undefined
    const bothUserReadsComplete = new Promise<void>((resolve) => {
      markBothUserReadsComplete = resolve
    })
    let releaseUserReads: () => void = () => undefined
    const userReadBarrier = new Promise<void>((resolve) => {
      releaseUserReads = resolve
    })
    const db = prisma.$extends({
      query: {
        user: {
          async findUnique({ args, query }) {
            const result = await query(args)
            if (args.where.email === accounts.user.email && userReads < 2) {
              userReads += 1
              if (userReads === 2) markBothUserReadsComplete()
              await userReadBarrier
            }
            return result
          },
        },
      },
    }) as unknown as DbClient

    const firstSeed = bootstrapDevelopmentData(db, accounts)
    const secondSeed = bootstrapDevelopmentData(db, accounts)
    await bothUserReadsComplete
    releaseUserReads()

    await expect(Promise.all([firstSeed, secondSeed])).resolves.toEqual([
      {
        admin: { email: accounts.admin.email, role: 'admin' },
        user: { email: accounts.user.email, role: 'user' },
      },
      {
        admin: { email: accounts.admin.email, role: 'admin' },
        user: { email: accounts.user.email, role: 'user' },
      },
    ])
    expect(await prisma.user.count({
      where: { email: { in: [accounts.admin.email, accounts.user.email] } },
    })).toBe(2)
  })

  test('replaces development user credentials and revokes stale authentication state', async () => {
    const accounts = {
      admin: {
        email: 'rotated-development-admin@example.com',
        password: 'rotated-development-admin-password',
      },
      user: {
        email: 'rotated-development-user@example.com',
        password: 'initial-development-user-password',
      },
    }
    await bootstrapDevelopmentData(prisma, accounts)

    const login = await app.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(accounts.user),
    })
    expect(login.status).toBe(200)
    const session = await login.json()
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: accounts.user.email },
      select: { id: true },
    })
    const resetToken = 'd'.repeat(43)
    await createOutstandingPasswordResetToken(user.id, resetToken)

    const replacementPassword = 'replacement-development-user-password'
    await bootstrapDevelopmentData(prisma, {
      ...accounts,
      user: { ...accounts.user, password: replacementPassword },
    })

    expect(await app.request('/api/auth/me', {
      headers: authenticatedHeaders(session.accessToken),
    })).toHaveProperty('status', 401)
    await expectPasswordResetRejected(resetToken)

    const oldPasswordLogin = await app.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(accounts.user),
    })
    expect(oldPasswordLogin.status).toBe(401)
    const replacementPasswordLogin = await app.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...accounts.user, password: replacementPassword }),
    })
    expect(replacementPasswordLogin.status).toBe(200)
  })

  test('revokes existing sessions when bootstrap changes privileges or credentials', async () => {
    const existing = await register('bootstrap-existing@example.com')
    const resetTokenBeforeBootstrap = 'b'.repeat(43)
    await createOutstandingPasswordResetToken(existing.user.id, resetTokenBeforeBootstrap)

    await bootstrapAdmin(prisma, {
      email: existing.user.email,
      password: null,
    })

    expect(await app.request('/api/auth/me', {
      headers: authenticatedHeaders(existing.accessToken),
    })).toHaveProperty('status', 401)
    await expectPasswordResetRejected(resetTokenBeforeBootstrap)
    expect(await prisma.user.findUniqueOrThrow({
      where: { id: existing.user.id },
      select: { role: true },
    })).toEqual({ role: 'admin' })

    const relogin = await login(existing.user.email)
    const replacementPassword = 'replacement-admin-password'

    await bootstrapAdmin(prisma, {
      email: existing.user.email,
      password: replacementPassword,
    })

    expect(await app.request('/api/auth/me', {
      headers: authenticatedHeaders(relogin.accessToken),
    })).toHaveProperty('status', 401)
    const oldPasswordLogin = await app.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: existing.user.email,
        password: 'password123',
      }),
    })
    expect(oldPasswordLogin.status).toBe(401)
    const replacementPasswordLogin = await app.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: existing.user.email,
        password: replacementPassword,
      }),
    })
    expect(replacementPasswordLogin.status).toBe(200)
    const replacementSession = await replacementPasswordLogin.json()
    const hashBeforeIdempotentSeed = await prisma.user.findUniqueOrThrow({
      where: { id: existing.user.id },
      select: { passwordHash: true },
    })

    await bootstrapAdmin(prisma, {
      email: existing.user.email,
      password: replacementPassword,
    })

    expect(await prisma.user.findUniqueOrThrow({
      where: { id: existing.user.id },
      select: { passwordHash: true },
    })).toEqual(hashBeforeIdempotentSeed)
    expect(await app.request('/api/auth/me', {
      headers: authenticatedHeaders(replacementSession.accessToken),
    })).toHaveProperty('status', 200)
  })

  function createOutstandingPasswordResetToken(userId: string, token: string) {
    return prisma.passwordResetToken.create({
      data: {
        userId,
        tokenHash: createHash('sha256').update(token).digest('hex'),
        expiresAt: new Date(Date.now() + 30 * 60 * 1_000),
      },
    })
  }

  async function expectPasswordResetRejected(token: string) {
    const response = await app.request('/api/auth/password-reset/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password: 'late-reset-password' }),
    })
    expect(response.status).toBe(400)
    expect((await response.json()).error.code).toBe('AUTH_PASSWORD_RESET_INVALID')
  }

  function gateNextSessionCreate() {
    let markReached: () => void = () => undefined
    const reached = new Promise<void>((resolve) => {
      markReached = resolve
    })
    let releaseGate: () => void = () => undefined
    const barrier = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    let gated = false
    const db = prisma.$extends({
      query: {
        authSession: {
          async create({ args, query }) {
            if (!gated) {
              gated = true
              markReached()
              await barrier
            }
            return query(args)
          },
        },
      },
    }) as unknown as DbClient
    return { db, reached, release: releaseGate }
  }

  function gateNextUserUpdate(userId: string) {
    let markReached: () => void = () => undefined
    const reached = new Promise<void>((resolve) => {
      markReached = resolve
    })
    let releaseGate: () => void = () => undefined
    const barrier = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    let gated = false
    const db = prisma.$extends({
      query: {
        user: {
          async update({ args, query }) {
            const updated = await query(args)
            if (!gated && args.where.id === userId) {
              gated = true
              markReached()
              await barrier
            }
            return updated
          },
        },
      },
    }) as unknown as DbClient
    return { db, reached, release: releaseGate }
  }

  /** The options of every `$transaction` opened through the returned client, in call order. */
  function recordTransactionOptions(db: DbClient) {
    const options: unknown[] = []
    const recording = new Proxy(db, {
      get(target, property) {
        if (property === '$transaction') {
          return (...args: unknown[]) => {
            options.push(args[1])
            return Reflect.apply(target.$transaction, target, args)
          }
        }
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    return { db: recording, options }
  }

  async function register(email: string, displayName?: string) {
    const response = await app.request('/api/auth/token/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password: 'password123',
        displayName,
      }),
    })
    expect(response.status).toBe(201)
    return response.json()
  }

  async function login(email: string) {
    const response = await app.request('/api/auth/token/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password: 'password123',
      }),
    })
    expect(response.status).toBe(200)
    return response.json()
  }
})

function authenticatedHeaders(accessToken: string) {
  return {
    Authorization: `Bearer ${accessToken}`,
  }
}

function authenticatedJsonHeaders(accessToken: string) {
  return {
    ...authenticatedHeaders(accessToken),
    'Content-Type': 'application/json',
  }
}
