import { randomUUID } from 'node:crypto'
import { afterAll, expect, test } from 'bun:test'
import { createApp } from '../../app'
import { createPrisma } from '../../db'
import { loadEnv } from '../../env'
import { requireIntegrationDatabaseUrl } from '../../test-support/integration-database'
import { signAccessToken } from '../auth'
import { createPrismaFamilyAccess } from '../families'
import { introduction } from './application/introduction'
import { introductionReport } from './application/intro-metrics'
import { littleQuestions } from './application/little-questions'

const url = requireIntegrationDatabaseUrl()!
const prisma = createPrisma(url)
const origin = 'https://test.memoly.ru'
const env = loadEnv({ NODE_ENV: 'test', DATABASE_URL: url, WEBAPP_ORIGIN: origin, CORS_ORIGINS: origin,
  JWT_SECRET: randomUUID() + randomUUID(), MAX_ENABLED: 'false', AUTH_RATE_LIMIT_MAX: '10000',
  PRIVATE_STORAGE_DRIVER: 'filesystem', PRIVATE_STORAGE_LOCAL_ROOT: '.test-max-intro', PRIVATE_STORAGE_LOCAL_PUBLIC_URL: origin })
const app = createApp({ env, prisma, previewTools: true })
const ordinary = createApp({ env, prisma })
afterAll(async () => { await prisma.$disconnect() })

test('secure product origin uses MAX session and family permissions, without preview tools or outgoing messages', async () => {
  const site = 'https://app.memoly.ru'
  const settings = { ...env, NODE_ENV: 'production', COOKIE_SECURE: true, MAX_ENABLED: true,
    CORS_ORIGINS: [site], WEBAPP_ORIGIN: site }
  const product = createApp({ env: settings, prisma })
  const { token } = await parent()
  const request = (input: object, path = '/api/v1/max/intro', key: string = randomUUID(), from = site) =>
    product.request(path, { method: 'POST', headers: { Origin: from, Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(input) })
  const intro = async (input: object) => {
    const response = await request(input)
    expect(response.status).toBe(200)
    return response.json()
  }
  const pending = await prisma.maxOutgoingResponse.count()
  const queued = await prisma.taskOutbox.count({ where: { type: 'max:notify-pilot' } })
  const welcome = await intro({ action: 'open' })
  expect(welcome.phase).toBe('welcome')
  expect((await request({ action: 'open' }, '/api/v1/max/intro', randomUUID(), origin)).status).toBe(403)
  expect((await product.request('/api/v1/max/intro', { method: 'POST' })).status).toBe(401)
  expect((await product.request('/api/v1/max/intro/report', { headers: { Authorization: 'Bearer ' + token } })).status).toBe(403)
  expect((await product.request('/api/v1/max/intro/attachment')).status).toBe(401)
  const otherProvider = await parent('telegram')
  expect((await product.request('/api/v1/max/intro', { method: 'POST', headers: {
    Origin: site, Authorization: 'Bearer ' + otherProvider.token, 'Content-Type': 'application/json',
  }, body: JSON.stringify({ action: 'open' }) })).status).toBe(403)
  const name = await intro({ action: 'begin', turn: welcome.turn })
  const birth = await intro({ action: 'name', turn: name.turn, name: 'Миша' })
  const profile = await intro({ action: 'birth', turn: birth.turn, birth: null })
  const family = await request({ name: 'Семья', timezone: 'Europe/Moscow' }, '/api/v1/families', profile.turn)
  const familyId = (await family.json()).family.id
  const path = '/api/v1/families/' + familyId
  const memory = await intro({ action: 'confirm', turn: profile.turn, familyId })
  expect((await request({ role: 'viewer' }, path + '/invites')).status).toBe(409)
  const draft = await intro({ action: 'draft', turn: memory.turn, date: '2025-03-01', text: 'Тест' })
  expect((await intro({ action: 'save', turn: draft.turn })).phase).toBe('card')
  expect((await request({ role: 'viewer' }, path + '/invites')).status).toBe(201)
  const questions = path + '/questions/' + memory.childId
  const open = await (await request({ action: 'open' }, questions)).json()
  const ask = await (await request({ action: 'ask', turn: open.turn }, questions)).json()
  expect(ask.question).toBeTruthy()
  expect((await request({ action: 'answer', turn: ask.turn, text: 'Ответ' }, questions)).status).toBe(200)
  expect(await prisma.memory.count({ where: { familyId } })).toBe(2)
  expect(await prisma.maxOutgoingResponse.count()).toBe(pending)
  expect(await prisma.taskOutbox.count({ where: { type: 'max:notify-pilot' } })).toBe(queued)
  expect((await request({ event: 'view', source: 'guest' }, '/api/v1/free-wishlist/metrics')).status).toBe(204)
  expect(() => createApp({ env: settings, prisma, previewTools: true })).toThrow('Expected isolated TEST')
})

test('the deployed staging runtime opens product routes only for the exact secure MAX app configuration', async () => {
  const site = 'https://app.memoly.ru'
  const live = { ...env, NODE_ENV: 'staging', MAX_ENABLED: true, COOKIE_SECURE: true,
    CORS_ORIGINS: [site], WEBAPP_ORIGIN: site }
  const list = (settings: typeof env) => createApp({ prisma, env: settings }).request('/api/v1/free-wishlist/list', {
    method: 'POST', headers: { Origin: site, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'open' }),
  })
  expect((await list(live)).status).toBe(200)
  for (const change of [{ NODE_ENV: undefined }, { NODE_ENV: 'test' }, { COOKIE_SECURE: false },
    { WEBAPP_ORIGIN: undefined }, { WEBAPP_ORIGIN: origin }, { MAX_ENABLED: false }, { CORS_ORIGINS: [origin] }]) {
    expect((await list({ ...live, ...change })).status).toBe(404)
  }
  expect(() => createApp({ env: live, prisma, legacyPasswordAuthForTests: true })).toThrow()
  expect(() => createApp({ env: { ...live, NODE_ENV: 'test', MAX_ENABLED: false }, prisma, previewTools: true })).toThrow()
})

test('anonymous metrics enforce origin and allow no visitor content or family access', async () => {
  const post = (body: object, at = origin) => app.request('/api/v1/free-wishlist/metrics', {
    method: 'POST', headers: { Origin: at, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const valid = { event: 'pledge', source: 'guest' }
  expect((await post(valid, 'https://other.invalid')).status).toBe(403)
  expect((await post({ ...valid, text: 'private' })).status).toBe(422)
  expect((await post(valid)).status).toBe(204)
})

test('daily questions wait until 10 local time tomorrow, and stopping clears the turn', async () => {
  const { call, id } = await parent()
  const created = await call({ name: 'Тест', timezone: 'Europe/Moscow' }, '/api/v1/families')
  const familyId = (await created.json()).family.id
  const child = await prisma.child.create({ data: { familyId, displayName: 'Демо' } })
  const path = '/api/v1/families/' + familyId + '/questions/' + child.id
  const result = await (await call({ action: 'schedule', days: 1 }, path)).json()
  expect(result.question).toBeNull()
  expect(new Date(result.dueAt).getUTCHours()).toBe(7)
  const next = await (await call({ action: 'schedule', days: 0 }, path)).json()
  expect(next.dueAt).toBeNull()
  expect(await prisma.littleQuestion.findFirst({ where: { userId: id } })).toMatchObject({ intervalDays: 0, promptId: null })
})

test('quiet hours delay automatic questions but never hide manual exhaustion or block a new explicit question', async () => {
  const { call, principal } = await parent()
  const created = await call({ name: 'Тест', timezone: 'Europe/Moscow' }, '/api/v1/families')
  const familyId = (await created.json()).family.id
  const scope = { familyId, principal }
  const profile = () => prisma.child.create({ data: { familyId, displayName: 'Без даты' } })
  const manual = await profile()
  const evening = await profile()
  const morning = await profile()
  let now = new Date('2026-03-26T20:00:00+03:00')
  const respond = littleQuestions(prisma, createPrismaFamilyAccess(prisma), () => now)
  const open = (id: string) => respond(scope, id, { action: 'open' })
  for (const { id } of [evening, morning]) {
    expect(await respond(scope, id, { action: 'schedule', days: 1 })).toMatchObject({
      dueAt: '2026-03-27T07:00:00.000Z', question: null, exhausted: false,
    })
  }
  now = new Date('2026-03-27T19:59:59.999+03:00')
  const active = await open(evening.id)
  expect(active.question).toBeTruthy()
  now = new Date('2026-03-27T20:00:00+03:00')
  const waiting = await open(morning.id)
  expect(waiting).toMatchObject({ question: null, exhausted: false, dueAt: '2026-03-27T07:00:00.000Z' })
  expect(await open(evening.id)).toEqual(active)
  const other = await respond(scope, evening.id, { action: 'skip', turn: active.turn })
  expect(other.question).toBeTruthy()
  expect(other.question).not.toBe(active.question)
  let turn = await respond(scope, manual.id, { action: 'ask', turn: (await open(manual.id)).turn })
  for (let n = 0; n < 8; n++) {
    expect(turn.question).toBeTruthy()
    turn = await respond(scope, manual.id, { action: 'skip', turn: turn.turn })
  }
  expect(turn).toMatchObject({ exhausted: true, question: null, dueAt: null, days: 0 })
  expect(await open(manual.id)).toEqual(turn)
  await prisma.child.update({ where: { id: manual.id }, data: { birthDate: new Date('2026-03-01') } })
  expect((await open(manual.id)).question).toBeTruthy()
  now = new Date('2026-03-28T08:59:59.999+03:00')
  expect(await open(morning.id)).toEqual(waiting)
  now = new Date('2026-03-28T09:00:00+03:00')
  expect((await open(morning.id)).question).toBeTruthy()
})

async function parent(provider: 'max' | 'telegram' = 'max') {
  const subject = String(Math.floor(Math.random() * 1e12))
  const { id } = await prisma.user.create({ data: { displayName: 'Тест' } })
  const identity = await prisma.externalIdentity.create({ data: { provider, subject, userId: id } })
  await prisma.pilotAdmission.create({ data: { provider, subject } })
  const session = await prisma.authSession.create({ data: { userId: id, externalIdentityId: identity.id,
    refreshTokenHash: randomUUID(), refreshTokenFamilyHash: randomUUID(), expiresAt: new Date(Date.now() + 600000) } })
  const token = await signAccessToken({ sub: id, sessionId: session.id }, env)
  const call = (body: object, path = '/api/v1/max/intro', key: string = randomUUID(), target = app) => target.request(path, {
    method: 'POST', headers: { Origin: origin, Authorization: 'Bearer ' + token, 'Idempotency-Key': key,
      'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const step = async (body: object) => {
    const response = await call(body)
    expect(response.status).toBe(200)
    return response.json()
  }
  return { id, token, call, step, principal: { userId: id, sessionId: session.id } }
}

for (const action of ['open', 'confirm'] as const) {
  test(`a concurrent ${action} cannot discard a profile committed while reading the family catalog`, async () => {
    const { call, step, principal } = await parent()
    const welcome = await step({ action: 'open' })
    const ask = await step({ action: 'begin', turn: welcome.turn })
    const date = await step({ action: 'name', name: 'Миша', turn: ask.turn })
    const preview = await step({ action: 'birth', birth: null, turn: date.turn })
    const created = await call({ name: 'Семья', timezone: 'Europe/Moscow' }, '/api/v1/families', preview.turn)
    const familyId = (await created.json()).family.id
    const confirm = { action: 'confirm', familyId, turn: preview.turn } as const
    let winner: { turn: string; childId: string } | undefined
    // Both requests use PostgreSQL. Commit the winning confirm after reading the old child list.
    const delayed = prisma.$extends({ query: { familyMember: {
      async findMany({ args, query }) {
        const catalog = await query(args)
        winner ??= await step(confirm)
        return catalog
      },
    } } }) as unknown as typeof prisma
    const respond = introduction(delayed, createPrismaFamilyAccess(prisma))
    const concurrent = respond(principal, action === 'open' ? { action } : confirm)
    if (action === 'confirm') await expect(concurrent).rejects.toMatchObject({ kind: 'conflict' })
    else expect(await concurrent).toMatchObject({ phase: 'memory', familyId })
    expect(winner?.childId).toBeTruthy()
    expect(await step({ action: 'open' })).toMatchObject({
      phase: 'memory', familyId, childId: winner!.childId, turn: winner!.turn,
    })
    expect(await prisma.child.count({ where: { familyId } })).toBe(1)
  })
}

test('TEST introduction resumes the approved profile, publishes once, and rejects stale or revoked turns', async () => {
  const { id, step, call } = await parent()
  expect((await call({ action: 'open' }, '/api/v1/max/intro', randomUUID(), ordinary)).status).toBe(404)
  const welcome = await step({ action: 'open' })
  expect(welcome.phase).toBe('welcome')
  const ask = await step({ action: 'begin', turn: welcome.turn })
  const date = await step({ action: 'name', name: 'Миша', turn: ask.turn })
  const preview = await step({ action: 'birth', birth: null, turn: date.turn })
  expect(await step({ action: 'open' })).toMatchObject({ phase: 'confirm', name: 'Миша', birth: null })
  expect(await prisma.family.count({ where: { ownerUserId: id } })).toBe(0)
  const created = await call({ name: 'Наша семья', timezone: 'Europe/Moscow' }, '/api/v1/families', preview.turn)
  expect(created.status).toBe(201)
  const familyId = (await created.json()).family.id
  const confirm = { action: 'confirm', familyId, turn: preview.turn }
  const confirmations = await Promise.all([call(confirm), call(confirm)])
  expect(confirmations.map(response => response.status).sort()).toEqual([200, 409])
  const profile = await step({ action: 'open' })
  expect(profile.phase).toBe('memory')
  expect(await prisma.child.count({ where: { familyId, birthDate: null } })).toBe(1)
  const path = '/api/v1/families/' + familyId + '/invites'
  expect((await call({ role: 'viewer' }, path)).status).toBe(409)
  const draft = await step({ action: 'draft', turn: profile.turn, text: 'Тёплый вечер', date: '2025-03-01' })
  expect(draft.phase).toBe('review')
  const save = { action: 'save', turn: draft.turn }
  await Promise.all([call(save), call(save)])
  const card = await step({ action: 'open' })
  expect(card).toMatchObject({ phase: 'card', text: 'Тёплый вечер' })
  expect(await prisma.memory.count({ where: { familyId } })).toBe(1)
  expect((await call({ ...save, turn: randomUUID() })).status).toBe(409)
  const before = await introductionReport(prisma)
  await Promise.all([step({ action: 'shown', turn: card.turn }), step({ action: 'shown', turn: card.turn })])
  const after = await introductionReport(prisma)
  expect(after.counts['ordinary.card']).toBe((before.counts['ordinary.card'] ?? 0) + 1)
  expect(JSON.stringify(after)).not.toContain('Тёплый вечер')
  expect((await call({ role: 'viewer' }, path, randomUUID(), ordinary)).status).toBe(409)
  const invite = await call({ role: 'viewer' }, path)
  expect(invite.status).toBe(201)
  const recipient = await parent()
  const token = (await invite.json()).rawToken
  expect((await recipient.call({ token }, '/api/v1/invites/preview')).status).toBe(200)
  expect(await prisma.familyMember.count({ where: { userId: recipient.id } })).toBe(0)
  expect((await recipient.call({ token }, '/api/v1/invites/accept')).status).toBe(200)
  const expired = await (await call({ role: 'full' }, path)).json()
  await prisma.familyInvite.update({ where: { id: expired.id }, data: { expiresAt: new Date(0) } })
  expect((await (await recipient.call({ token: expired.rawToken }, '/api/v1/invites/preview')).json()).error.code).toBe('INVITE_EXPIRED')
  const relative = await recipient.step({ action: 'open' })
  expect((await recipient.call({ action: 'begin', turn: relative.turn, familyId, childId: profile.childId })).status).toBe(404)
  await prisma.family.update({ where: { id: familyId }, data: { status: 'deleting' } })
  const blocked = await step({ action: 'open' })
  expect(JSON.stringify(blocked)).not.toContain('Тёплый вечер')
})

async function skippedIntro() {
  const account = await parent()
  const welcome = await account.step({ action: 'open' })
  const created = await account.call({ name: 'Тест', timezone: 'Europe/Moscow' }, '/api/v1/families')
  const familyId = (await created.json()).family.id
  const { id: childId } = await prisma.child.create({ data: { familyId, displayName: 'Демо' } })
  const profile = await account.step({ action: 'begin', turn: welcome.turn, familyId, childId })
  const skipped = await account.step({ action: 'skip', turn: profile.turn })
  return { ...account, familyId, childId, turn: skipped.turn }
}

test('skipping the introduction still counts editor and question publications, and only the visible first card', async () => {
  const { call, step, familyId, childId } = await skippedIntro()
  const path = '/api/v1/families/' + familyId
  const baseline = await introductionReport(prisma)
  const response = await call({ kind: 'note', childId, body: 'Летний день', occurredAt: '2025-03-01T10:00:00Z' }, path + '/memories')
  expect(response.status).toBe(201)
  const memoryId = (await response.json()).id
  const before = await introductionReport(prisma)
  expect(before.counts['ordinary.first']).toBe((baseline.counts['ordinary.first'] ?? 0) + 1)
  expect(before.counts['ordinary.card']).toBe(baseline.counts['ordinary.card'])
  expect(before.conversion!).toBeGreaterThan(baseline.conversion!)
  const questions = path + '/questions/' + childId
  const open = await (await call({ action: 'open' }, questions)).json()
  const ask = await (await call({ action: 'ask', turn: open.turn }, questions)).json()
  expect((await call({ action: 'answer', turn: ask.turn, text: 'Утром' }, questions)).status).toBe(200)
  const other = await prisma.memory.findFirstOrThrow({ where: { familyId, id: { not: memoryId } } })
  await step({ action: 'cardSeen', familyId, memoryId: other.id })
  expect((await introductionReport(prisma)).counts['ordinary.card']).toBe(baseline.counts['ordinary.card'])
  const seen = { action: 'cardSeen', familyId, memoryId }
  expect((await (await parent()).call(seen)).status).toBe(404)
  await Promise.all([step(seen), step(seen)])
  const after = await introductionReport(prisma)
  expect(after.counts['ordinary.repeat']).toBe((baseline.counts['ordinary.repeat'] ?? 0) + 1)
  expect(after.counts['ordinary.card']).toBe((baseline.counts['ordinary.card'] ?? 0) + 1)
  expect((await step({ action: 'open' })).remindersAvailable).toBe(false)
})

test('a question reply can be the first memory, including when a later capture uses the introduction', async () => {
  const { call, step, familyId, childId, turn } = await skippedIntro()
  const baseline = await introductionReport(prisma)
  const path = '/api/v1/families/' + familyId + '/questions/' + childId
  const open = await (await call({ action: 'open' }, path)).json()
  const ask = await (await call({ action: 'ask', turn: open.turn }, path)).json()
  expect((await call({ action: 'answer', turn: ask.turn, text: 'Утром' }, path)).status).toBe(200)
  const { id: memoryId } = await prisma.memory.findFirstOrThrow({ where: { familyId } })
  expect((await introductionReport(prisma)).counts['ordinary.first']).toBe((baseline.counts['ordinary.first'] ?? 0) + 1)
  await step({ action: 'cardSeen', familyId, memoryId })
  const review = await step({ action: 'draft', turn, text: 'Второе воспоминание', date: '2025-03-01' })
  const saved = await step({ action: 'save', turn: review.turn })
  expect(saved.first).toBe(false)
  await step({ action: 'shown', turn: saved.turn })
  const after = await introductionReport(prisma)
  expect(after.counts['ordinary.repeat']).toBe((baseline.counts['ordinary.repeat'] ?? 0) + 1)
  expect(after.counts['ordinary.card']).toBe((baseline.counts['ordinary.card'] ?? 0) + 1)
})

test('child deletion erases the linked review before any reopen and invalidates outstanding saves', async () => {
  const { id, call, step, token, familyId, childId, turn } = await skippedIntro()
  await prisma.child.create({ data: { familyId, displayName: 'Другой' } })
  const review = await step({ action: 'draft', turn, text: 'Приватный текст', date: '2025-03-01' })
  const deletion = await app.request('/api/v1/families/' + familyId + '/children/' + childId, {
    method: 'DELETE', headers: { Origin: origin, Authorization: 'Bearer ' + token, 'If-Match': '1' },
  })
  expect(deletion.status).toBe(204)
  const stored = await prisma.maxIntroduction.findUniqueOrThrow({ where: { userId: id } })
  expect(stored.draft).toEqual({ phase: 'regular' })
  expect(stored.turn).not.toBe(review.turn)
  expect((await call({ action: 'save', turn: review.turn })).status).toBe(409)
})

test('inactivity reminders are opt-in, quiet at night, limited to two, and reset neither the draft nor the limit', async () => {
  const { principal } = await parent()
  let now = new Date('2026-03-26T21:30:00Z')
  const send = introduction(prisma, createPrismaFamilyAccess(prisma), () => now)
  const open = () => send(principal, { action: 'open' })
  const start = await open()
  const beginning = await send(principal, { action: 'begin', turn: start.turn })
  const asking = await send(principal, { action: 'name', turn: beginning.turn, name: 'Эля' })
  const product = await send(principal, { action: 'product', message: 'https://ozon.ru/t/BXMlMjS' })
  expect(product.product?.shop).toBe('Ozon')
  expect(product.turn).toBe(asking.turn)
  const agreed = await send(principal, { action: 'reminders', enabled: true, timezone: 'Europe/Moscow', turn: asking.turn })
  now = new Date('2026-03-27T23:00:00Z')
  expect(await open()).toMatchObject({ reminderDue: false, turn: agreed.turn })
  now = new Date('2026-03-28T07:00:00Z')
  const first = await open()
  expect(first).toMatchObject({ name: 'Эля', reminderDue: true, reminders: true, turn: asking.turn })
  expect(await open()).toMatchObject({ reminderAt: first.reminderAt, reminderDue: true, turn: asking.turn })
  const ack = { action: 'reminderShown', turn: asking.turn, dueAt: first.reminderAt! } as const
  await Promise.all([send(principal, ack), send(principal, ack)])
  expect((await open()).reminderDue).toBe(false)
  now = new Date('2026-03-31T07:00:00Z')
  const last = await open()
  expect(last).toMatchObject({ reminderDue: true, reminders: true, turn: asking.turn })
  await send(principal, ack)
  expect((await open()).reminderDue).toBe(true)
  expect(await send(principal, { ...ack, dueAt: last.reminderAt! })).toMatchObject({ reminders: false, turn: asking.turn })
  expect((await send(principal, { action: 'reminders', enabled: true, timezone: 'Europe/Moscow', turn: last.turn })).reminders).toBe(false)
  now = new Date('2026-04-04T07:00:00Z')
  expect((await open()).reminderDue).toBe(false)
  const second = await parent()
  const before = await send(second.principal, { action: 'open' })
  const allowed = await send(second.principal, { action: 'reminders', enabled: true, timezone: 'Europe/Moscow', turn: before.turn })
  await send(second.principal, { action: 'reminders', enabled: false, timezone: 'Europe/Moscow', turn: allowed.turn })
  now = new Date('2026-04-06T07:00:00Z')
  expect(await send(second.principal, { action: 'open' })).toMatchObject({ reminders: false, reminderDue: false })
})
