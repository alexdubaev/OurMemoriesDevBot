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

const url = requireIntegrationDatabaseUrl()!
const prisma = createPrisma(url)
const origin = 'https://test.memoly.ru'
const env = loadEnv({ NODE_ENV: 'test', DATABASE_URL: url, WEBAPP_ORIGIN: origin, CORS_ORIGINS: origin,
  JWT_SECRET: randomUUID() + randomUUID(), MAX_ENABLED: 'false', AUTH_RATE_LIMIT_MAX: '10000',
  PRIVATE_STORAGE_DRIVER: 'filesystem', PRIVATE_STORAGE_LOCAL_ROOT: '.test-max-intro', PRIVATE_STORAGE_LOCAL_PUBLIC_URL: origin })
const app = createApp({ env, prisma, previewTools: true })
const ordinary = createApp({ env, prisma })
afterAll(async () => { await prisma.$disconnect() })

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

async function parent() {
  const subject = String(Math.floor(Math.random() * 1e12))
  const { id } = await prisma.user.create({ data: { displayName: 'Тест' } })
  const identity = await prisma.externalIdentity.create({ data: { provider: 'max', subject, userId: id } })
  await prisma.pilotAdmission.create({ data: { provider: 'max', subject } })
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
  return { id, call, step, principal: { userId: id, sessionId: session.id } }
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
  await Promise.all([call(confirm), call(confirm)])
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
  expect(await open()).toMatchObject({ name: 'Эля', reminderDue: true, reminders: true })
  expect((await open()).reminderDue).toBe(false)
  now = new Date('2026-03-31T07:00:00Z')
  const last = await open()
  expect(last).toMatchObject({ reminderDue: true, reminders: false })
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
