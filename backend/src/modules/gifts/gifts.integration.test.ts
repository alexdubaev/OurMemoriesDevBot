import { requireIntegrationDatabaseUrl } from '../../test-support/integration-database'
import { randomUUID } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'

import { afterAll, beforeEach, describe, expect, test } from 'bun:test'

import { createApp } from '../../app'
import { createPrisma } from '../../db'
import { loadEnv } from '../../env'
import { runBackgroundJob } from '../../jobs'
import { createPrivateStorage } from '../../storage'
import { pngFixture } from '../../storage/storage-contract'
import { signAccessToken } from '../auth'

const databaseUrl = requireIntegrationDatabaseUrl()

type User = { userId: string; token: string }
let subjectCounter = 0
const subject = () => String(47_000 + ++subjectCounter)

describe('Gift wishlist API', () => {
  const storageRoot = resolve('.test-gift-storage')
  const prisma = createPrisma(databaseUrl!)
  const env = loadEnv({
    DATABASE_URL: databaseUrl!,
    JWT_SECRET: '0123456789abcdef'.repeat(4),
    CORS_ORIGINS: 'http://localhost:5173',
    AUTH_RATE_LIMIT_MAX: '100000',
    PRIVATE_STORAGE_DRIVER: 'filesystem',
    PRIVATE_STORAGE_LOCAL_ROOT: storageRoot,
    PRIVATE_STORAGE_LOCAL_PUBLIC_URL: 'http://localhost:4000',
    PRIVATE_STORAGE_UPLOAD_MAX_BYTES: '100000000',
    MEDIA_FAMILY_QUOTA_BYTES: '1000000000',
  })
  const app = createApp({ env, prisma, privateStorage: createPrivateStorage(env) })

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

  test('full creates, every member reads, viewer cannot edit, outsiders get 404', async () => {
    const { owner, viewer, family } = await familyWithMembers()
    const outsider = await admittedUser('Чужой', subject())
    const otherFamily = await createFamily(outsider, 'Чужая семья')

    const photoMediaId = await giftPhoto(owner, family.id)
    const created = await api(owner, 'POST', gifts(family.id), {
      title: '  Конструктор  ', url: 'https://shop.example/item/1', price: '2 500 ₽', photoMediaId,
    }, randomUUID())
    expect(created.status).toBe(201)
    expect(created.headers.get('cache-control')).toBe('private, no-store')
    expect(created.body.gift).toMatchObject({
      childId: family.childId, title: 'Конструктор', url: 'https://shop.example/item/1', price: '2 500 ₽',
      photoMediaId, createdBy: { userId: owner.userId, name: 'Мама' }, reservation: null, version: 1,
    })
    const giftId = created.body.gift.id

    const listed = await api(viewer, 'GET', gifts(family.id))
    expect(listed.status).toBe(200)
    expect(listed.headers.get('cache-control')).toBe('private, no-store')
    expect(listed.body.gifts.map((gift: { id: string }) => gift.id)).toEqual([giftId])

    for (const variant of ['original', 'preview', 'display'] as const) {
      const contentPath = `/api/v1/families/${family.id}/media/${photoMediaId}/content?variant=${variant}`
      const headers = { Authorization: `Bearer ${viewer.token}` }
      const content = await app.request(contentPath, { headers })
      expect(content.status).toBe(200)
      expect(content.headers.get('cache-control')).toBe('private, no-store')
      const etag = content.headers.get('etag')
      expect(etag).toBeTruthy()

      const head = await app.request(contentPath, { method: 'HEAD', headers })
      expect(head.status).toBe(200)
      expect(head.headers.get('cache-control')).toBe('private, no-store')

      const conditional = await app.request(contentPath, { headers: { ...headers, 'If-None-Match': etag! } })
      expect(conditional.status).toBe(200)
      expect(conditional.headers.get('cache-control')).toBe('private, no-store')
    }
    expect((await api(outsider, 'GET', `/api/v1/families/${family.id}/media/${photoMediaId}/content?variant=preview`)).status).toBe(404)

    const viewerUpload = await api(viewer, 'POST', `/api/v1/families/${family.id}/uploads`, {
      purpose: 'gift', kind: 'photo', contentType: 'image/png', byteSize: pngFixture.byteLength,
    })
    expect(viewerUpload.status).toBe(403)

    for (const attempt of [
      await api(viewer, 'POST', gifts(family.id), { title: 'x', url: 'https://shop.example/', photoMediaId: randomUUID() }, randomUUID()),
      await api(viewer, 'PATCH', gift(family.id, giftId), { expectedVersion: 1, title: 'Другое' }),
      await api(viewer, 'DELETE', gift(family.id, giftId), undefined, undefined, { 'If-Match': '1' }),
    ]) {
      expect(attempt.status).toBe(403)
      expect(attempt.body.error.code).toBe('ROLE_FORBIDDEN')
    }

    const denied = await api(outsider, 'GET', gifts(family.id))
    expect(denied.status).toBe(404)
    expect(denied.headers.get('cache-control')).toBe('private, no-store')
    expect((await api(outsider, 'POST', reservation(family.id, giftId), { expectedVersion: 1 })).status).toBe(404)
    expect((await api(outsider, 'GET', gifts(otherFamily.id))).body.gifts).toEqual([])
    const crossFamily = await api(outsider, 'PATCH', gift(otherFamily.id, giftId), { expectedVersion: 1, title: 'Взлом' })
    expect(crossFamily.status).toBe(404)
    expect((await api(outsider, 'POST', reservation(otherFamily.id, giftId), { expectedVersion: 1 })).status).toBe(404)
  })

  test('one MAX profile claims the link across sessions without gaining any family access', async () => {
    const { owner, family, full } = await familyWithMembers()
    const item = await createGift(owner, family.id, 'Мяч')
    await api(full, 'POST', reservation(family.id, item.id), { expectedVersion: 1 })
    const shares = `${gifts(family.id)}/shares`
    expect((await api(full, 'POST', shares, {})).status).toBe(403)
    expect((await api(full, 'GET', shares)).status).toBe(403)
    const token = await createShare(owner, family.id)
    const first = await maxGuest('Анна')
    const second = await maxGuest('Борис')
    const open = (user: User) => api(user, 'POST', '/api/v1/gift-guest/open', { token })
    expect((await open({ ...first, token: '' })).status).toBe(401)
    expect((await open(await newSession(first.userId, null))).status).toBe(403)

    const results = await Promise.all([open(first), open(second)])
    expect(results.map((result) => result.status).sort()).toEqual([200, 404])
    const [winner, loser] = results[0]!.status === 200 ? [first, second] as const : [second, first] as const
    const accepted = results.find((result) => result.status === 200)!
    expect(accepted.headers.get('cache-control')).toBe('private, no-store')
    expect(accepted.body).toEqual({ gifts: [{
      id: item.id, title: 'Мяч', url: 'https://shop.example/item', price: null, status: 'taken', version: 2,
    }] })
    const listed = await api(owner, 'GET', shares)
    expect(listed.body.shares).toHaveLength(1)
    expect(listed.body.shares[0].name).toBe(winner.name)
    expect(JSON.stringify(listed.body)).not.toContain(token)
    expect((await open(loser)).status).toBe(404)
    expect((await open(await newSession(winner.userId, winner.identityId))).body).toEqual(accepted.body)
    expect(await prisma.familyMember.count({ where: { userId: winner.userId } })).toBe(0)
    for (const suffix of ['gifts', 'members', 'albums', 'memories', `media/${item.photoMediaId}/content?variant=original`]) {
      expect((await api(winner, 'GET', `/api/v1/families/${family.id}/${suffix}`)).status).toBe(404)
    }
    expect((await api(winner, 'PATCH', gift(family.id, item.id), { title: 'Правка', expectedVersion: 2 })).status).toBe(404)
    const cancel = await api(winner, 'POST', '/api/v1/gift-guest/cancel', { token, giftId: item.id, expectedVersion: 2 })
    expect(cancel.status).toBe(409)
    expect(JSON.stringify(cancel.body)).not.toContain('Папа')
  })

  function previewApp() {
    return createApp({ prisma, privateStorage: createPrivateStorage(env), previewTools: true,
      env: { ...env, NODE_ENV: 'test', MAX_ENABLED: false, WEBAPP_ORIGIN: 'https://test.memoly.ru' } })
  }

  test('free list has separate owner and guest authority, a single winner, and immediate closure', async () => {
    const preview = previewApp()
    const path = '/api/v1/free-wishlist/list'
    const post = async (cookie: string, input: unknown, origin = 'https://test.memoly.ru') => preview.request(path, {
      method: 'POST', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    })
    expect((await app.request(path, { method: 'POST' })).status).toBe(404)
    expect((await post('', { action: 'open' }, 'https://other.invalid')).status).toBe(403)
    const session = async () => (await post('', { action: 'open' })).headers.get('set-cookie')!.split(';')[0]!
    const owner = await session()
    const visitors = [await session(), await session()]
    const created = await post(owner, { action: 'create', title: 'Праздник' })
    expect(created.status).toBe(200)
    const { link } = await created.json() as { link: string }
    const add = { action: 'add', item: { title: 'Мяч', url: 'https://shop.example/ball', price: null, photo: null }, version: 1 }
    expect((await post(visitors[0]!, add)).status).toBe(404)
    const list = await (await post(owner, add)).json() as { items: { id: string }[] }
    const id = list.items[0]!.id
    const race = await Promise.all(visitors.map(cookie => post(cookie, { action: 'reserve', id, link, version: 2 })))
    expect(race.map(r => r.status).sort()).toEqual([200, 409])
    const loser = visitors[race.findIndex(r => r.status === 409)]!
    const visible = await (await post(loser, { action: 'open', link })).json()
    expect(visible).toEqual({ title: 'Праздник', version: 3, expiresAt: expect.any(String), items: [{ ...add.item, id, status: 'taken' }] })
    expect((await post(loser, { action: 'cancel', link, id, version: 3 })).status).toBe(409)
    expect((await post(owner, { action: 'close', version: 3 })).status).toBe(200)
    expect((await post(loser, { action: 'open', link })).status).toBe(404)
  })

  test('question history survives reopen, concurrent skips and exhaustion, separately per adult and child', async () => {
    const preview = previewApp()
    const { owner, full, family } = await familyWithMembers()
    const first = family.childId
    const second = await prisma.child.create({ data: { familyId: family.id, displayName: 'Без даты' } })
    const call = (user: User, id: string, body: unknown) =>
      api(user, 'POST', '/api/v1/families/' + family.id + '/questions/' + id, body, undefined, {}, preview)
    const open = { action: 'open' }
    const ask = async (user: User, id: string) => (await call(user, id, { action: 'ask', turn: (await call(user, id, open)).body.turn })).body
    await call(owner, first, open)
    await prisma.littleQuestion.updateMany({ where: { userId: owner.userId, childId: first }, data: { position: 1 } })
    const a = await ask(owner, first)
    expect(a.question).toBe('Что сегодня получилось впервые?')
    expect(a.needsBirthDate).toBe(false)
    expect((await call(owner, first, open)).body).toEqual(a)
    const results = await Promise.all([1, 2].map(() => call(owner, first, { action: 'skip', turn: a.turn })))
    expect(results.map(r => r.status).sort()).toEqual([200, 409])
    const b = (await call(owner, first, open)).body
    expect(b.question).not.toBe(a.question)
    expect((await ask(full, first)).question).not.toBe(a.question)
    const where = { userId: owner.userId, familyId: family.id, childId: first }
    const history = (await prisma.littleQuestion.findFirstOrThrow({ where })).seenIds
    expect(new Set(history).size).toBe(2)
    const unknown = await ask(owner, second.id)
    expect(unknown.needsBirthDate).toBe(true)
    const answers = new Set([unknown.question])
    let turn = unknown
    while (turn.question && answers.size <= 8) {
      turn = (await call(owner, second.id, { action: 'skip', turn: turn.turn })).body
      if (turn.question) {
        expect(answers.has(turn.question)).toBe(false)
        answers.add(turn.question)
      }
    }
    expect(answers.size).toBe(8)
    expect(turn).toMatchObject({ exhausted: true, question: null, dueAt: null })
    expect((await call(owner, second.id, open)).body).toEqual(turn)
    await prisma.child.update({ where: { id: second.id }, data: { birthDate: new Date() } })
    const fresh = await Promise.all([1, 2].map(() => call(owner, second.id, open)))
    expect(fresh[0]!.body).toEqual(fresh[1]!.body)
    expect(fresh[0]!.body.question).toBeTruthy()
    expect(answers.has(fresh[0]!.body.question)).toBe(false)
    expect((await call(owner, first, open)).body).toEqual(b)
  })

  test('MAX question is opt-in, child-scoped and consumed atomically with the family memory', async () => {
    const preview = previewApp()
    const { owner, viewer, family } = await familyWithMembers()
    const path = '/api/v1/families/' + family.id + '/questions/' + family.childId
    const call = (user: User, body: unknown) => api(user, 'POST', path, body, undefined, {}, preview)
    expect((await call(viewer, { action: 'open' })).status).toBe(403)
    const first = await Promise.all(Array.from({ length: 8 }, () => call(owner, { action: 'open' })))
    for (const result of first) {
      expect(result.status).toBe(200)
      expect(result.body).toMatchObject({ question: null, days: 0, turn: first[0]!.body.turn })
    }
    const { turn, question } = (await call(owner, { action: 'schedule', days: 7 })).body
    expect(question).toBeTruthy()
    const enriched = (await api(owner, 'POST', path + '?hints=1', { action: 'open' }, undefined, {}, preview)).body
    expect(enriched).toMatchObject({ turn, question })
    expect(enriched.hint.length).toBeGreaterThan(40)
    expect((await call(owner, { action: 'open' })).body.hint).toBeUndefined()
    const answer = { action: 'answer', turn, text: 'Солнышко' }
    const wrong = await giftPhoto(owner, family.id)
    expect((await call(owner, { ...answer, attachment: { mediaId: wrong, kind: 'photo' } })).status).toBe(404)
    const race = await Promise.all([call(owner, answer), call(owner, answer)])
    expect(race.map(r => r.status).sort()).toEqual([200, 409])
    const memories = await prisma.memory.findMany({ where: { familyId: family.id } })
    expect(memories).toHaveLength(1)
    expect(memories[0]?.body).toBe(question + '\nСолнышко')
    const waiting = (await call(owner, { action: 'open' })).body
    expect(waiting.question).toBeNull()
    expect((await api(owner, 'POST', path + '?hints=1', { action: 'open' }, undefined, {}, preview)).body.hint).toBeUndefined()
    expect(Date.parse(waiting.dueAt)).toBeGreaterThan(Date.now() + 6 * 86400_000)
    const next = (await call(owner, { action: 'ask', turn: waiting.turn })).body
    expect(next.question).not.toBe(question)
    expect((await call(owner, { action: 'skip', turn: next.turn })).body.question).not.toBe(next.question)
    expect((await call(owner, { action: 'schedule', days: 0 })).body.dueAt).toBeNull()
    await prisma.littleQuestion.updateMany({ where: { familyId: family.id }, data: { epoch: 0, intervalDays: 7 } })
    const reopened = await Promise.all([call(owner, { action: 'open' }), call(owner, { action: 'open' })])
    for (const result of reopened) {
      expect(result.status).toBe(200)
      expect(result.body).toMatchObject({ days: 0, dueAt: null, turn: reopened[0]!.body.turn })
    }
    const photoId = await uploadPhoto(owner, family.id, 'memory')
    const oneOff = (await call(owner, { action: 'ask', turn: reopened[0]!.body.turn })).body
    expect(oneOff.question).not.toBe(question)
    expect(oneOff.question).not.toBe(next.question)
    expect((await call(owner, { action: 'answer', turn: oneOff.turn, text: '', attachment: { kind: 'photo', mediaId: photoId } })).status).toBe(200)
    expect(await prisma.memoryMedia.count({ where: { familyId: family.id, mediaId: photoId } })).toBe(1)
  })

  test('one circle, two identities, protected previews and atomic revocation', async () => {
    const { owner, family } = await familyWithMembers()
    const item = await createGift(owner, family.id, 'Книга')
    const path = gifts(family.id) + '/shares'
    const enabled = previewApp()
    expect((await api(owner, 'POST', path, { group: true })).status).toBe(404)
    const { token } = (await api(owner, 'POST', path, { group: true }, undefined, {}, enabled)).body
    const a = await maxGuest('Анна')
    const b = await maxGuest('Борис')
    const request = (who: User, action: string, extra = {}) =>
      api(who, 'POST', '/api/v1/gift-guest/' + action, { token, ...extra }, undefined, {}, enabled)
    const preview = (who: User, giftId = item.id) => enabled.request('/api/v1/gift-guest/preview', {
      method: 'POST', headers: { Authorization: 'Bearer ' + who.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, giftId }),
    })
    expect((await preview(a)).status).toBe(404)
    for (const guest of [a, b]) expect((await request(guest, 'open')).status).toBe(200)
    const photo = await preview(a)
    expect(photo.status).toBe(200)
    expect(photo.headers.get('cache-control')).toBe('private, no-store')
    expect(photo.headers.get('content-type')).toBe('image/webp')
    expect((await photo.arrayBuffer()).byteLength).toBeGreaterThan(0)
    expect((await preview(a, item.photoMediaId)).status).toBe(404)
    const change = { giftId: item.id, expectedVersion: 1 }
    const race = await Promise.all([a, b].map((guest) => request(guest, 'reserve', change)))
    expect(race.map(r => r.status).sort()).toEqual([200, 409])
    const loser = race[0]!.status === 200 ? b : a
    expect((await request(loser, 'cancel', { ...change, expectedVersion: 2 })).status).toBe(409)
    const shares = (await api(owner, 'GET', path, undefined, undefined, {}, enabled)).body.shares
    expect(shares).toHaveLength(1)
    expect(shares[0].group).toBe(true)
    expect((await api(owner, 'DELETE', path + '/' + shares[0].id, undefined, undefined, {}, enabled)).status).toBe(204)
    expect((await preview(a)).status).toBe(404)
    expect((await request(b, 'open')).status).toBe(404)
    expect((await prisma.guestReservation.count({ where: { giftId: item.id } }))).toBe(0)
    expect((await prisma.gift.findUniqueOrThrow({ where: { id: item.id } })).version).toBe(3)
  })

  test('guest reservations are exclusive, cancellable only by their holder or owner, and released on revocation', async () => {
    const { owner, full, family } = await familyWithMembers()
    const item = await createGift(owner, family.id, 'Мишка')
    const guests = [await maxGuest('Иван'), await maxGuest('Зоя')]
    const links = []
    for (const user of guests) {
      const token = await createShare(owner, family.id)
      expect((await api(user, 'POST', '/api/v1/gift-guest/open', { token })).status).toBe(200)
      links.push({
        user,
        open: () => api(user, 'POST', '/api/v1/gift-guest/open', { token }),
        change: (action: 'reserve' | 'cancel', expectedVersion: number, giftId = item.id) =>
          api(user, 'POST', `/api/v1/gift-guest/${action}`, { token, giftId, expectedVersion }),
      })
    }
    const results = await Promise.all(links.map((link) => link.change('reserve', 1)))
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    const index = results.findIndex((result) => result.status === 200)
    const holder = links[index]!
    const other = links[1 - index]!
    expect((await holder.open()).body.gifts[0].status).toBe('mine')
    expect((await other.open()).body.gifts[0].status).toBe('taken')
    expect((await other.change('cancel', 2)).status).toBe(409)
    const memberView = await api(full, 'GET', gifts(family.id))
    expect(memberView.body.gifts[0].reservation.name).toBe('Гость')
    // Pre-sharing recovery code attempts this write without consulting guest reservations.
    await expect(Promise.resolve(prisma.gift.update({
      where: { id: item.id }, data: { reservedByUserId: full.userId, reservedAt: new Date() },
    }))).rejects.toThrow('Gift already reserved')
    const path = reservation(family.id, item.id)
    expect((await api(full, 'POST', path, { expectedVersion: 2 })).status).toBe(409)
    expect((await api(full, 'DELETE', path, { expectedVersion: 2 })).status).toBe(403)
    expect((await holder.change('cancel', 2)).body.gifts[0].status).toBe('free')
    expect((await holder.change('reserve', 3)).body.gifts[0].status).toBe('mine')

    const unrelated = await createGift(owner, family.id, 'Пазл')
    expect((await other.change('reserve', 1, unrelated.id)).status).toBe(200)
    const shares = `${gifts(family.id)}/shares`
    const listed = await api(owner, 'GET', shares)
    const share = listed.body.shares.find((entry: { name: string }) => entry.name === holder.user.name)
    const revokePath = `${shares}/${share.id}`
    expect((await api(full, 'DELETE', revokePath)).status).toBe(403)
    expect((await api(owner, 'DELETE', revokePath)).status).toBe(204)
    expect((await holder.open()).status).toBe(404)
    expect((await holder.change('reserve', 5)).status).toBe(404)
    expect((await other.open()).body.gifts).toContainEqual(expect.objectContaining({ id: unrelated.id, status: 'mine' }))
    const reclaimed = await api(full, 'POST', path, { expectedVersion: 5 })
    expect(reclaimed.status).toBe(200)
  })

  test('guest and family reservations race for a single place and the link cannot book another family’s gifts', async () => {
    const { owner, family, viewer } = await familyWithMembers()
    const item = await createGift(owner, family.id, 'Паровоз')
    const anotherOwner = await admittedUser('Другой', subject())
    const anotherFamily = await createFamily(anotherOwner, 'Другая')
    const anotherItem = await createGift(anotherOwner, anotherFamily.id, 'Книга')
    const guest = await maxGuest('Вера')
    const token = await createShare(owner, family.id)
    expect((await api(guest, 'POST', '/api/v1/gift-guest/open', { token })).status).toBe(200)
    const reserve = (giftId: string) => api(guest, 'POST', '/api/v1/gift-guest/reserve', { token, giftId, expectedVersion: 1 })
    expect((await reserve(anotherItem.id)).status).toBe(404)
    const [familyResult, guestResult] = await Promise.all([
      api(viewer, 'POST', reservation(family.id, item.id), { expectedVersion: 1 }), reserve(item.id),
    ])
    expect([familyResult.status, guestResult.status].sort()).toEqual([200, 409])
    const opened = await api(guest, 'POST', '/api/v1/gift-guest/open', { token })
    expect(opened.body.gifts).toEqual([expect.objectContaining({ id: item.id, status: guestResult.status === 200 ? 'mine' : 'taken' })])
    expect(JSON.stringify(guestResult.body)).not.toContain('Бабушка')
    expect((await api(owner, 'DELETE', reservation(family.id, item.id), { expectedVersion: 2 })).status).toBe(200)
    expect((await api(guest, 'POST', '/api/v1/gift-guest/open', { token })).body.gifts[0].status).toBe('free')
  })

  test('a pending invitation expires but an accepted profile keeps access', async () => {
    const { owner, family } = await familyWithMembers()
    const guest = await maxGuest('Кира')
    const accepted = await createShare(owner, family.id)
    const pending = await createShare(owner, family.id)
    const open = (token: string) => api(guest, 'POST', '/api/v1/gift-guest/open', { token })
    expect((await open(accepted)).status).toBe(200)
    await prisma.giftShare.updateMany({ where: { familyId: family.id }, data: { expiresAt: new Date(Date.now() - 60_000) } })
    expect((await open(pending)).status).toBe(404)
    expect((await open(accepted)).status).toBe(200)
  })

  async function createShare(owner: User, familyId: string): Promise<string> {
    const created = await api(owner, 'POST', `${gifts(familyId)}/shares`, {})
    expect(created.status).toBe(201)
    expect(created.headers.get('cache-control')).toBe('private, no-store')
    expect(created.body.token).toMatch(/^[a-zA-Z0-9_-]{43}$/)
    return created.body.token
  }

  async function maxGuest(name: string) {
    const user = await prisma.user.create({ data: { email: null, displayName: name } })
    const identity = await prisma.externalIdentity.create({ data: { userId: user.id, provider: 'max', subject: subject() } })
    return { ...await newSession(user.id, identity.id), identityId: identity.id, name }
  }

  async function newSession(userId: string, externalIdentityId: string | null): Promise<User> {
    const session = await prisma.authSession.create({ data: {
      userId, externalIdentityId, refreshTokenHash: randomUUID(), refreshTokenFamilyHash: randomUUID(),
      expiresAt: new Date(Date.now() + 600_000),
    } })
    return { userId, token: await signAccessToken({ sub: userId, sessionId: session.id }, env) }
  }

  test('manual gifts and guest links stay on the selected child, including a non-marketplace URL', async () => {
    const { owner, family } = await familyWithMembers()
    const first = await createGift(owner, family.id, 'Книга')
    const oldToken = await createShare(owner, family.id)
    const { id: childId } = await prisma.child.create({ data: { familyId: family.id, displayName: 'Второй' } })
    const photoMediaId = await giftPhoto(owner, family.id)
    const input = { childId, title: 'Барабан', url: 'https://shop.example/item', photoMediaId }
    const path = gifts(family.id)
    expect((await api(owner, 'POST', path, { ...input, childId: randomUUID() }, randomUUID())).status).toBe(409)
    const added = await api(owner, 'POST', path, input, randomUUID())
    expect(added.body.gift).toMatchObject(input)
    expect((await api(owner, 'GET', path)).body.gifts).toHaveLength(2)
    const share = await api(owner, 'POST', path + '/shares', { childId })
    expect(share.status).toBe(201)
    expect((await api(owner, 'GET', path + '/shares?childId=' + childId)).body.shares).toHaveLength(1)
    const guest = await maxGuest('Анна')
    const open = async (token: string) => (await api(guest, 'POST', '/api/v1/gift-guest/open', { token })).body.gifts
    expect(await open(oldToken)).toEqual([expect.objectContaining({ id: first.id })])
    expect(await open(share.body.token)).toEqual([expect.objectContaining({ id: added.body.gift.id })])
  })

  test('wishlist follows the oldest live child and profile removal preserves gifts by refusing deletion', async () => {
    const { owner, family } = await familyWithMembers()
    const youngest = await prisma.child.create({ data: {
      familyId: family.id, displayName: 'Младший', createdAt: new Date(Date.now() + 1_000),
    } })
    await prisma.child.create({ data: {
      familyId: family.id, displayName: 'Средний', createdAt: new Date(Date.now() + 2_000),
    } })
    await prisma.child.update({ where: { id: family.childId }, data: { deletedAt: new Date() } })

    const photoMediaId = await giftPhoto(owner, family.id)
    const created = await api(owner, 'POST', gifts(family.id), {
      title: 'Конструктор', url: 'https://shop.example/item', photoMediaId,
    }, randomUUID())
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    expect(created.body.gift.childId).toBe(youngest.id)

    const listed = await api(owner, 'GET', gifts(family.id))
    expect(listed.status).toBe(200)
    expect(listed.body.gifts.map((item: { id: string }) => item.id)).toEqual([created.body.gift.id])

    const deniedDelete = await api(owner, 'DELETE', `/api/v1/families/${family.id}/children/${youngest.id}`,
      undefined, undefined, { 'If-Match': '1' })
    expect(deniedDelete.status).toBe(409)
    expect(deniedDelete.body.error.message).toBe('У ребёнка есть подарки в списке желаний. Сначала удалите их')
    expect(await prisma.gift.findUniqueOrThrow({ where: { id: created.body.gift.id } })).toMatchObject({ childId: youngest.id })
    expect((await api(owner, 'GET', gifts(family.id))).body.gifts).toHaveLength(1)
  })

  test('a deletion queued before gift creation leaves the new gift on the next live child', async () => {
    const { owner, family } = await familyWithMembers()
    const next = await prisma.child.create({ data: {
      familyId: family.id, displayName: 'Младший', createdAt: new Date(Date.now() + 1_000),
    } })
    const photoMediaId = await giftPhoto(owner, family.id)
    let release!: () => void
    let locked!: () => void
    const held = new Promise<void>((resolve) => { locked = resolve })
    const released = new Promise<void>((resolve) => { release = resolve })
    const blocker = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM families WHERE id=${family.id}::uuid FOR UPDATE`
      locked()
      await released
    })
    await held

    const deletion = api(owner, 'DELETE', `/api/v1/families/${family.id}/children/${family.childId}`,
      undefined, undefined, { 'If-Match': '1' })
    const waitFor = async (fragment: 'FOR UPDATE' | 'FOR SHARE') => {
      const deadline = Date.now() + 5_000
      while (Date.now() < deadline) {
        const waiting = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid FROM pg_stat_activity
           WHERE datname=current_database() AND wait_event_type='Lock'
             AND query ILIKE '%FROM families%' AND query ILIKE ${`%${fragment}%`}
        `
        if (waiting.length) return
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      throw new Error(`No PostgreSQL family row-lock waiter appeared for ${fragment}`)
    }
    await waitFor('FOR UPDATE')
    const creation = api(owner, 'POST', gifts(family.id), {
      title: 'Игрушка', url: 'https://shop.example/item', photoMediaId,
    }, randomUUID())
    await waitFor('FOR SHARE')

    release()
    await blocker
    const deleted = await deletion
    const created = await creation
    expect(deleted.status).toBe(204)
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    expect(created.body.gift.childId).toBe(next.id)
  })

  test('metadata endpoint checks full family access before invoking the injected provider', async () => {
    const { owner, viewer, full, family } = await familyWithMembers()
    const outsider = await admittedUser('Чужой', subject())
    let fetchCount = 0
    const provider = {
      async resolve() {
        fetchCount += 1
        return { status: 'ready' as const, title: 'Набор кубиков', price: null,
          photo: { contentType: 'image/webp' as const, dataBase64: 'd2VicA==' } }
      },
    }
    const metadataApp = createApp({ env, prisma, privateStorage: createPrivateStorage(env), giftMetadataProvider: provider })
    const path = `${gifts(family.id)}/metadata`
    const input = { url: 'https://www.wildberries.ru/catalog/859795006/detail.aspx' }
    const request = async (user?: User) => {
      const response = await metadataApp.request(path, {
        method: 'POST',
        headers: { ...(user ? { Authorization: `Bearer ${user.token}` } : {}), 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      })
      return { response, body: await response.json() as any }
    }

    expect((await request()).response.status).toBe(401)
    expect((await request(viewer)).response.status).toBe(403)
    expect((await request(outsider)).response.status).toBe(404)
    expect(fetchCount).toBe(0)

    const allowed = await request(full)
    expect(allowed.response.status).toBe(200)
    expect(allowed.response.headers.get('cache-control')).toBe('private, no-store')
    expect(allowed.body).toEqual({ status: 'ready', title: 'Набор кубиков', price: null,
      photo: { contentType: 'image/webp', dataBase64: 'd2VicA==' } })
    expect(fetchCount).toBe(1)

    const membership = await prisma.familyMember.findUniqueOrThrow({
      where: { familyId_userId: { familyId: family.id, userId: full.userId } }, select: { version: true },
    })
    await api(owner, 'DELETE', `/api/v1/families/${family.id}/members/${full.userId}`, { expectedVersion: membership.version })
    expect((await request(full)).response.status).toBe(404)
    expect(fetchCount).toBe(1)
  })

  test('creation validates the photo, the input and the idempotency key', async () => {
    const { owner, family } = await familyWithMembers()
    const stranger = await admittedUser('Другая мама', subject())
    const strangerFamily = await createFamily(stranger, 'Другая семья')
    const foreignPhoto = await giftPhoto(stranger, strangerFamily.id)
    const memoryPhoto = await uploadPhoto(owner, family.id, 'memory')
    const photoMediaId = await giftPhoto(owner, family.id)
    const base = { title: 'Мяч', url: 'https://shop.example/ball' }

    for (const body of [
      base,
      { ...base, photoMediaId: foreignPhoto },
      { ...base, photoMediaId: memoryPhoto },
      { ...base, photoMediaId: randomUUID() },
      { ...base, photoMediaId, url: 'javascript:alert(1)' },
      { ...base, photoMediaId, url: 'https://user:pass@shop.example/' },
      { ...base, photoMediaId, title: 'я'.repeat(121) },
      { ...base, photoMediaId, price: '1'.repeat(31) },
    ]) {
      const rejected = await api(owner, 'POST', gifts(family.id), body, randomUUID())
      expect(rejected.status).toBe(422)
      expect(rejected.body.error.code).toBe('INVALID_INPUT')
    }

    const key = randomUUID()
    const first = await api(owner, 'POST', gifts(family.id), { ...base, photoMediaId }, key)
    expect(first.status).toBe(201)
    const replay = await api(owner, 'POST', gifts(family.id), { ...base, photoMediaId }, key)
    expect(replay.status).toBe(200)
    expect(replay.body.gift.id).toBe(first.body.gift.id)
    const changed = await api(owner, 'POST', gifts(family.id), { ...base, title: 'Другой мяч', photoMediaId }, key)
    expect(changed.status).toBe(409)
    expect(changed.body.error.code).toBe('IDEMPOTENCY_CONFLICT')
    expect(await prisma.gift.count()).toBe(1)

    const reused = await api(owner, 'POST', gifts(family.id), { ...base, title: 'Второй', photoMediaId }, randomUUID())
    expect(reused.status).toBe(422)
  })

  test('the 201st unbought gift is rejected and bought gifts do not count', async () => {
    const { owner, family } = await familyWithMembers()
    const assets = Array.from({ length: 200 }, () => randomUUID())
    await prisma.mediaAsset.createMany({ data: assets.map((id) => storedGiftAsset(id, family.id, owner.userId)) })
    await prisma.gift.createMany({ data: assets.map((photoMediaId, index) => ({
      familyId: family.id, childId: family.childId, title: `Подарок ${index}`, url: 'https://shop.example/',
      photoMediaId, createdByUserId: owner.userId,
    })) })
    const photoMediaId = await giftPhoto(owner, family.id)
    const body = { title: 'Лишний', url: 'https://shop.example/x', photoMediaId }
    const rejected = await api(owner, 'POST', gifts(family.id), body, randomUUID())
    expect(rejected.status).toBe(422)
    expect(rejected.body.error.message).toBe('В списке уже 200 подарков — удалите ненужные')

    const now = new Date()
    await prisma.gift.updateMany({
      where: { photoMediaId: assets[0] },
      data: { reservedByUserId: owner.userId, reservedAt: now, boughtAt: now },
    })
    expect((await api(owner, 'POST', gifts(family.id), body, randomUUID())).status).toBe(201)
  })

  test('reservation rules: anyone reserves, one holder, holder or owner releases, holder buys', async () => {
    const { owner, viewer, full, family } = await familyWithMembers()
    const created = await createGift(owner, family.id, 'Самокат')
    const id = created.id

    const alreadyOpen = await api(full, 'DELETE', purchase(family.id, id), { expectedVersion: 1 })
    expect(alreadyOpen.status).toBe(200)
    expect(alreadyOpen.body.gift.version).toBe(1)

    const reserved = await api(viewer, 'POST', reservation(family.id, id), { expectedVersion: 1 })
    expect(reserved.status).toBe(200)
    expect(reserved.body.gift.reservation).toMatchObject({ userId: viewer.userId, name: 'Бабушка', boughtAt: null })
    expect(reserved.body.gift.version).toBe(2)

    const again = await api(viewer, 'POST', reservation(family.id, id), { expectedVersion: 1 })
    expect(again.status).toBe(200)
    expect(again.body.gift.version).toBe(2)

    const taken = await api(full, 'POST', reservation(family.id, id), { expectedVersion: 2 })
    expect(taken.status).toBe(409)
    expect(taken.body.error.code).toBe('CONFLICT')

    expect((await api(full, 'DELETE', reservation(family.id, id), { expectedVersion: 2 })).status).toBe(403)
    expect((await api(full, 'POST', purchase(family.id, id), { expectedVersion: 2 })).status).toBe(403)
    expect((await api(full, 'DELETE', purchase(family.id, id), { expectedVersion: 2 })).status).toBe(403)

    const released = await api(owner, 'DELETE', reservation(family.id, id), { expectedVersion: 2 })
    expect(released.status).toBe(200)
    expect(released.body.gift.reservation).toBeNull()

    expect((await api(full, 'POST', purchase(family.id, id), { expectedVersion: 3 })).status).toBe(409)
    const stale = await api(viewer, 'POST', reservation(family.id, id), { expectedVersion: 2 })
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('VERSION_CONFLICT')

    expect((await api(viewer, 'POST', reservation(family.id, id), { expectedVersion: 3 })).status).toBe(200)
    const bought = await api(viewer, 'POST', purchase(family.id, id), { expectedVersion: 4 })
    expect(bought.status).toBe(200)
    expect(bought.body.gift.reservation.boughtAt).not.toBeNull()

    const locked = await api(viewer, 'DELETE', reservation(family.id, id), { expectedVersion: 5 })
    expect(locked.status).toBe(409)
    expect(locked.body.error.code).toBe('CONFLICT')
    expect((await api(owner, 'DELETE', reservation(family.id, id), { expectedVersion: 5 })).status).toBe(409)
    expect((await api(full, 'DELETE', purchase(family.id, id), { expectedVersion: 5 })).status).toBe(403)

    const unbought = await api(viewer, 'DELETE', purchase(family.id, id), { expectedVersion: 5 })
    expect(unbought.status).toBe(200)
    expect(unbought.body.gift.reservation).toMatchObject({ userId: viewer.userId, boughtAt: null })
    expect((await api(viewer, 'DELETE', reservation(family.id, id), { expectedVersion: 6 })).status).toBe(200)
    const repeatedUnbought = await api(full, 'DELETE', purchase(family.id, id), { expectedVersion: 7 })
    expect(repeatedUnbought.status).toBe(200)
    expect(repeatedUnbought.body.gift.version).toBe(7)
    expect((await prisma.gift.findUniqueOrThrow({ where: { id } })).version).toBe(7)
  })

  test('two members reserving the same gift at once produce one holder', async () => {
    const { owner, viewer, full, family } = await familyWithMembers()
    const created = await createGift(owner, family.id, 'Кукла')
    const results = await Promise.all([viewer, full].map((user) =>
      api(user, 'POST', reservation(family.id, created.id), { expectedVersion: 1 })))
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    expect(results.find((result) => result.status === 409)!.body.error.code).toBe('CONFLICT')
    const row = await prisma.gift.findUniqueOrThrow({ where: { id: created.id } })
    expect([viewer.userId, full.userId]).toContain(row.reservedByUserId!)
    expect(row.version).toBe(2)
  })

  test('list puts unbought gifts first by creation, then bought ones by purchase time, with names', async () => {
    const { owner, viewer, family } = await familyWithMembers()
    const a = await createGift(owner, family.id, 'A')
    const b = await createGift(owner, family.id, 'B')
    const c = await createGift(owner, family.id, 'C')
    const d = await createGift(owner, family.id, 'D')
    await prisma.gift.update({ where: { id: a.id }, data: { createdAt: new Date('2026-01-01T00:00:00Z') } })
    await prisma.gift.update({ where: { id: b.id }, data: { createdAt: new Date('2026-01-03T00:00:00Z') } })
    await prisma.gift.update({ where: { id: c.id }, data: { createdAt: new Date('2026-01-02T00:00:00Z') } })
    await prisma.gift.update({ where: { id: d.id }, data: { createdAt: new Date('2026-01-04T00:00:00Z') } })
    const reservedAt = new Date('2026-02-01T00:00:00Z')
    await prisma.gift.update({ where: { id: a.id }, data: { reservedByUserId: viewer.userId, reservedAt, boughtAt: new Date('2026-02-03T00:00:00Z') } })
    await prisma.gift.update({ where: { id: d.id }, data: { reservedByUserId: viewer.userId, reservedAt, boughtAt: new Date('2026-02-02T00:00:00Z') } })
    await prisma.gift.update({ where: { id: c.id }, data: { reservedByUserId: viewer.userId, reservedAt } })

    const listed = await api(owner, 'GET', gifts(family.id))
    expect(listed.body.gifts.map((item: { title: string }) => item.title)).toEqual(['B', 'C', 'A', 'D'])
    expect(listed.body.gifts[1].reservation).toEqual({ userId: viewer.userId, name: 'Бабушка', reservedAt: reservedAt.toISOString(), boughtAt: null })
    expect(listed.body.gifts[2].createdBy).toEqual({ userId: owner.userId, name: 'Мама' })
  })

  test('edits use optimistic versions and retire replaced or deleted photos in the same transaction', async () => {
    const { owner, full, family } = await familyWithMembers()
    const created = await createGift(owner, family.id, 'Пазл')
    const oldPhoto = created.photoMediaId
    const occupied = await createGift(owner, family.id, 'Другая игрушка')
    const { owner: foreignOwner, family: foreignFamily } = await familyWithMembers()
    const foreignPhoto = await giftPhoto(foreignOwner, foreignFamily.id)
    const memoryPhoto = await uploadPhoto(owner, family.id, 'memory')
    const rejectedPhotos = [foreignPhoto, memoryPhoto, occupied.photoMediaId]
    for (const rejectedPhoto of rejectedPhotos) {
      const rejected = await api(full, 'PATCH', gift(family.id, created.id), { expectedVersion: 1, photoMediaId: rejectedPhoto })
      expect(rejected.status).toBe(422)
      expect(await prisma.gift.findUniqueOrThrow({ where: { id: created.id } })).toMatchObject({ photoMediaId: oldPhoto, version: 1 })
    }
    for (const photoMediaId of rejectedPhotos) expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: photoMediaId } })).deletedAt).toBeNull()

    const newPhoto = await giftPhoto(full, family.id)
    const updated = await api(full, 'PATCH', gift(family.id, created.id), {
      expectedVersion: 1, title: 'Пазл 1000', url: 'http://shop.example/puzzle', price: null, photoMediaId: newPhoto,
    })
    expect(updated.status).toBe(200)
    expect(updated.body.gift).toMatchObject({ title: 'Пазл 1000', url: 'http://shop.example/puzzle', price: null, photoMediaId: newPhoto, version: 2 })
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: oldPhoto } })).deletedAt).not.toBeNull()
    expect(await prisma.taskOutbox.count({ where: { type: 'media:delete', dedupeKey: `media-delete:${oldPhoto}` } })).toBe(1)
    expect((await api(owner, 'GET', `/api/v1/families/${family.id}/media/${oldPhoto}/content?variant=preview`)).status).toBe(404)

    const stale = await api(owner, 'PATCH', gift(family.id, created.id), { expectedVersion: 1, title: 'Старое' })
    expect(stale.status).toBe(409)
    expect(stale.body.error.code).toBe('VERSION_CONFLICT')
    const staleDelete = await api(owner, 'DELETE', gift(family.id, created.id), undefined, undefined, { 'If-Match': '1' })
    expect(staleDelete.status).toBe(409)
    expect(staleDelete.body.error.code).toBe('VERSION_CONFLICT')

    await api(owner, 'POST', reservation(family.id, created.id), { expectedVersion: 2 })
    const removed = await api(full, 'DELETE', gift(family.id, created.id), undefined, undefined, { 'If-Match': '3' })
    expect(removed.status).toBe(204)
    expect(await prisma.gift.count({ where: { id: created.id } })).toBe(0)
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: newPhoto } })).deletedAt).not.toBeNull()
    expect(await prisma.taskOutbox.count({ where: { type: 'media:delete', dedupeKey: `media-delete:${newPhoto}` } })).toBe(1)
    expect((await api(full, 'DELETE', gift(family.id, created.id), undefined, undefined, { 'If-Match': '3' })).status).toBe(404)
  })

  test('removing or leaving a member releases their unbought reservations only', async () => {
    const { owner, viewer, full, family } = await familyWithMembers()
    const open = await createGift(owner, family.id, 'Открытый')
    const done = await createGift(owner, family.id, 'Купленный')
    const fullGift = await createGift(owner, family.id, 'Полный')
    await api(viewer, 'POST', reservation(family.id, open.id), { expectedVersion: 1 })
    await api(viewer, 'POST', reservation(family.id, done.id), { expectedVersion: 1 })
    await api(viewer, 'POST', purchase(family.id, done.id), { expectedVersion: 2 })
    await api(full, 'POST', reservation(family.id, fullGift.id), { expectedVersion: 1 })

    const membership = await prisma.familyMember.findUniqueOrThrow({
      where: { familyId_userId: { familyId: family.id, userId: viewer.userId } },
    })
    const removed = await api(owner, 'DELETE', `/api/v1/families/${family.id}/members/${viewer.userId}`, { expectedVersion: membership.version })
    expect(removed.status).toBe(204)
    const repeated = await api(owner, 'DELETE', `/api/v1/families/${family.id}/members/${viewer.userId}`, { expectedVersion: membership.version })
    expect(repeated.status).toBe(204)

    const released = await prisma.gift.findUniqueOrThrow({ where: { id: open.id } })
    expect(released).toMatchObject({ reservedByUserId: null, reservedAt: null, version: 3 })
    expect(await prisma.gift.findUniqueOrThrow({ where: { id: done.id } })).toMatchObject({ reservedByUserId: viewer.userId })
    const listed = await api(owner, 'GET', gifts(family.id))
    expect(listed.body.gifts.find((item: { id: string }) => item.id === done.id).reservation.name).toBe('Бабушка')
    expect((await api(viewer, 'GET', gifts(family.id))).status).toBe(404)

    const fullMembership = await prisma.familyMember.findUniqueOrThrow({
      where: { familyId_userId: { familyId: family.id, userId: full.userId } },
    })
    const left = await api(full, 'DELETE', `/api/v1/families/${family.id}/members/${full.userId}`, { expectedVersion: fullMembership.version })
    expect(left.status).toBe(204)
    expect(await prisma.gift.findUniqueOrThrow({ where: { id: fullGift.id } })).toMatchObject({ reservedByUserId: null })
  })

  test('daily media cleanup keeps photos attached to gifts', async () => {
    const { owner, family } = await familyWithMembers()
    const created = await createGift(owner, family.id, 'Книга')
    const loose = await giftPhoto(owner, family.id)
    const old = new Date('2026-09-01T00:00:00Z')
    await prisma.mediaAsset.updateMany({ where: { id: { in: [created.photoMediaId, loose] } }, data: { createdAt: old } })
    await runBackgroundJob('media:pending:cleanup', { prisma } as never, new Date('2026-09-10T00:00:00Z'))
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: created.photoMediaId } })).deletedAt).toBeNull()
    expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: loose } })).deletedAt).not.toBeNull()
  })

  const gifts = (familyId: string) => `/api/v1/families/${familyId}/gifts`
  const gift = (familyId: string, giftId: string) => `${gifts(familyId)}/${giftId}`
  const reservation = (familyId: string, giftId: string) => `${gift(familyId, giftId)}/reservation`
  const purchase = (familyId: string, giftId: string) => `${gift(familyId, giftId)}/purchase`

  async function createGift(user: User, familyId: string, title: string) {
    const photoMediaId = await giftPhoto(user, familyId)
    const created = await api(user, 'POST', gifts(familyId), { title, url: 'https://shop.example/item', photoMediaId }, randomUUID())
    expect(created.status).toBe(201)
    return created.body.gift as { id: string; photoMediaId: string }
  }

  async function familyWithMembers() {
    const owner = await admittedUser('Мама', subject())
    const viewer = await admittedUser('Бабушка', subject())
    const full = await admittedUser('Папа', subject())
    const family = await createFamily(owner, 'Семья')
    await inviteMember(owner, viewer, family.id, 'viewer')
    await inviteMember(owner, full, family.id, 'full')
    return { owner, viewer, full, family }
  }

  function storedGiftAsset(id: string, familyId: string, uploaderId: string) {
    return {
      id, familyId, uploaderId, sourceKind: 'upload' as const, purpose: 'gift' as const, mediaKind: 'photo' as const,
      originalKey: `media-originals/${id}`, declaredMime: 'image/png', verifiedMime: 'image/png',
      sha256: id.replaceAll('-', '').repeat(2), byteSize: 1n, width: 1, height: 1,
      originalStatus: 'stored' as const, renditionStatus: 'ready' as const,
    }
  }

  async function giftPhoto(user: User, familyId: string) {
    return uploadPhoto(user, familyId, 'gift')
  }

  async function uploadPhoto(user: User, familyId: string, purpose: 'gift' | 'memory') {
    const reserved = await api(user, 'POST', `/api/v1/families/${familyId}/uploads`, {
      purpose, kind: 'photo', contentType: 'image/png', byteSize: pngFixture.byteLength,
    }, randomUUID())
    if (reserved.status !== 201) throw new Error(JSON.stringify(reserved.body))
    const stored = await app.request(reserved.body.upload.url, {
      method: 'PUT', headers: reserved.body.upload.headers, body: pngFixture as unknown as BodyInit,
    })
    expect(stored.status).toBe(200)
    const finalized = await api(user, 'POST', `/api/v1/families/${familyId}/uploads/${reserved.body.upload.uploadId}/finalize`, {})
    expect(finalized.status).toBe(200)
    return reserved.body.assetId as string
  }

  async function clearFixtures() {
    await prisma.gift.deleteMany()
    await prisma.idempotencyRecord.deleteMany()
    await prisma.memoryComment.deleteMany()
    await prisma.memoryLike.deleteMany()
    await prisma.memorySeen.deleteMany()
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

  async function admittedUser(displayName: string, subject: string): Promise<User> {
    const user = await prisma.user.create({ data: { email: null, displayName } })
    const identity = await prisma.externalIdentity.create({ data: { userId: user.id, provider: 'max', subject } })
    await prisma.pilotAdmission.create({ data: { provider: 'max', subject } })
    const session = await prisma.authSession.create({
      data: {
        userId: user.id, externalIdentityId: identity.id, refreshTokenHash: `hash-${subject}`,
        refreshTokenFamilyHash: `family-${subject}`, expiresAt: new Date(Date.now() + 600_000),
      },
    })
    return { userId: user.id, token: await signAccessToken({ sub: user.id, sessionId: session.id }, env) }
  }

  async function createFamily(owner: User, name: string) {
    const created = await api(owner, 'POST', '/api/v1/families', { name, timezone: 'Europe/Moscow' }, randomUUID())
    expect(created.status).toBe(201)
    const avatarId = randomUUID()
    await prisma.mediaAsset.create({
      data: { ...storedGiftAsset(avatarId, created.body.family.id, owner.userId), purpose: 'child_avatar' },
    })
    const child = await prisma.child.create({
      data: {
        familyId: created.body.family.id, displayName: 'Ребёнок', birthDate: new Date('2024-01-01T00:00:00.000Z'), sex: 'girl',
        avatarMediaId: avatarId, avatarCrop: { x: 0, y: 0, width: 1, height: 1 },
      },
    })
    return { id: created.body.family.id as string, childId: child.id }
  }

  async function inviteMember(owner: User, member: User, familyId: string, role: 'full' | 'viewer') {
    const invite = await api(owner, 'POST', `/api/v1/families/${familyId}/invites`, { role }, randomUUID())
    expect(invite.status).toBe(201)
    const accepted = await api(member, 'POST', '/api/v1/invites/accept', { token: invite.body.rawToken })
    if (accepted.status !== 200) throw new Error(JSON.stringify(accepted.body))
  }

  async function api(
    user: User, method: string, path: string, body?: unknown, idempotencyKey?: string,
    extraHeaders: Record<string, string> = {},
    targetApp = app,
  ) {
    const response = await targetApp.request(path, {
      method,
      headers: {
        Authorization: `Bearer ${user.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        ...extraHeaders,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) as any : undefined }
  }
})
