import { promptById } from './application/question-picker'
import { deliverQuestion } from './infrastructure/deliver-question'
import { questionPreferences } from './application/question-schedule'
import { requireIntegrationDatabaseUrl } from '../../test-support/integration-database'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { Client } from 'pg'

import { createPrisma } from '../../db'
import { loadEnv } from '../../env'
import { createPrivateStorage } from '../../storage'
import { createMediaService, createMediaTasks } from '../media'
import { pngFixture } from '../../storage/storage-contract'
import { createDetailedInviteStartResolver, createPrismaFamilyAccess } from '../families'
import type { BackendRuntime } from '../../runtime'
import { createMaxAcceptUpdate } from './application/accept-update'
import { createMaxModule } from './index'
import type { MaxAcceptedEvent, MaxApiPort, MaxInboundEvent } from './application/ports'
import { createMaxPayloadCrypto } from './infrastructure/payload-crypto'
import { createMaxTaskProcessor } from './infrastructure/process-task'
import { createMaxResponseDelivery } from './infrastructure/deliver-response'
import { bindMaxChannelAndQueue, createMaxChannelOnboarding } from './application/channel-onboarding'
import { createMaxVideoStreamDownload, MaxMediaDownloadError } from './infrastructure/media-download'
import { createMaxApi, MaxProviderError } from './infrastructure/max-api'
import { MaxChannelProviderError } from './infrastructure/max-channel-provider'
import { PrismaMaxRepository } from './infrastructure/prisma-max-repository'
import { parseGiftShare } from './application/gift-share'
import { normalizeMaxUpdate } from './transport/update-mapping'
import { createMaxWebhook } from './transport/webhook'
import { MemoryService, PrismaMemoryRepository, createSourceMemoryPublisher } from '../memories'
import { createPrismaIdempotencyExecutor } from '../../idempotency'
import { choicePayload, readCandidates } from '../../bot-family-target'
import { expireMaxTarget, resolveMaxTarget } from './infrastructure/source-target'
import { createMaxVideoPosterProcessor } from './infrastructure/video-poster'
import { runBackgroundJob } from '../../jobs'
import { waitForDatabaseLockWait } from '../../race-regression-fixtures'

const databaseUrl = requireIntegrationDatabaseUrl()

describe('MAX durable capture', () => {
  const prisma = createPrisma(databaseUrl!)
  const lockMonitor = new Client({ connectionString: databaseUrl! })
  const key = Buffer.alloc(32, 17).toString('base64url')
  const crypto = createMaxPayloadCrypto(key)
  const repository = new PrismaMaxRepository(prisma)
  const accept = createMaxAcceptUpdate({ botId: '900', repository, encrypt: crypto.encrypt, now: () => new Date() })
  const webhookSecret = 'M'.repeat(43)
  const webhook = createMaxWebhook({
    secret: webhookSecret, bodyLimitBytes: 64 * 1024, acceptUpdate: accept,
  })
  const headers = { 'X-Max-Bot-Api-Secret': webhookSecret, 'Content-Type': 'application/json' }
  const activeStorageRoots = new Set<string>()
  const activeGateReleases = new Set<() => void>()
  const activeGateTransactions = new Set<Promise<unknown>>()
  const activeGateClients = new Set<ReturnType<typeof createPrisma>>()
  const textUpdate = {
    update_type: 'message_created', timestamp: 1_757_844_000_000, message: {
      sender: { user_id: 77 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 900 },
      body: { mid: 'max-message-1', text: 'Текстовая заметка', attachments: [] },
    },
  }
  const botStarted = {
    update_type: 'bot_started', timestamp: 1_757_844_000_001, chat_id: 88, user: { user_id: 77 }, payload: null,
  }

  beforeAll(async () => { await lockMonitor.connect() })
  beforeEach(async () => {
    await prisma.maxOutgoingResponse.deleteMany()
    await prisma.maxSource.deleteMany()
    await prisma.maxInbox.deleteMany()
    // Unbound lifecycle history has no Family owner to cascade it during fixture reset.
    await prisma.maxChannelBinding.deleteMany()
    await prisma.taskOutbox.deleteMany()
    await prisma.memoryMedia.deleteMany()
    await prisma.memory.deleteMany()
    await prisma.child.deleteMany()
    await prisma.family.deleteMany()
    await prisma.externalIdentity.deleteMany()
    await prisma.user.deleteMany()
  })
  afterEach(async () => {
    for (const release of activeGateReleases) release()
    activeGateReleases.clear()
    await Promise.race([
      Promise.allSettled(activeGateTransactions),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ])
    activeGateTransactions.clear()
    await Promise.all([...activeGateClients].map((client) => client.$disconnect()))
    activeGateClients.clear()
    for (const root of activeStorageRoots) await rm(root, { recursive: true, force: true })
    activeStorageRoots.clear()
  })
  afterAll(async () => { await lockMonitor.end(); await prisma.$disconnect() })

  for (const kind of ['note', 'photo', 'voice'] as const) {
    test('MAX question requires explicit confirmation, publishes once to the chosen child: ' + kind, async () => {
      const fixture = await imageFixture('77', 'question')
      const { userId, familyId, runtime } = fixture
      const child = await prisma.child.create({ data: { familyId, displayName: 'Второй' } })
      const scope = { familyId, principal: { userId, sessionId: randomUUID() } }
      const now = new Date()
      const prefs = questionPreferences(prisma, createPrismaFamilyAccess(prisma), true, () => now)
      const open = () => prefs(scope, child.id, { action: 'preferences' })
      expect((await open()).connected).toBe(false)
      const sent: Parameters<MaxApiPort['sendMessage']>[0][] = []
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77', recipientId: '900', occurredAt: now.toISOString(),
        messageId: 'answer-' + kind, text: kind === 'note' ? 'Прыгали по лужам' : null,
        attachments: kind === 'note' ? [] : kind === 'photo' ? [{ kind: 'image', providerAttachmentId: 'test-photo' }]
          : [{ kind: 'voice', providerAttachmentId: 'test-voice', url: 'https://i.oneme.ru/1' }],
      }
      const api = fixture.api(event)
      api.sendMessage = async input => { sent.push(input) }
      const audio = kind === 'voice' ? await oggVoiceFixture() : null
      const bytes = audio?.bytes ?? pngFixture
      await audio?.cleanup()
      const process = createMaxTaskProcessor({ runtime, crypto, api, media: fixture.media,
        download: async () => ({ bytes, contentType: kind === 'voice' ? 'audio/ogg' : 'image/png', contentLength: bytes.byteLength }) })
      const start = await accept({ kind: 'bot_started', userId: '77', chatId: '77', payload: null, occurredAt: now.toISOString() })
      await process({ inboxId: start.inboxId })
      await prisma.maxOutgoingResponse.updateMany({ where: { inboxId: start.inboxId }, data: { deliveredAt: now } })
      const initial = await open()
      expect(initial).toMatchObject({ connected: true, days: 0 })
      const schedule = await prefs(scope, child.id, { action: 'subscribe', days: 3, time: '18:30', turn: initial.turn })
      expect(await open()).toMatchObject({ time: '18:30', days: 3 })
      const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:little-question', dedupeKey: schedule.turn } } })
      expect(task.scheduledFor.toISOString().slice(11, 16)).toBe('15:30')
      const deliver = (at: Date) => deliverQuestion(prisma, api, 'OurMemoriesMaxBot', task.payload, at)
      expect(await deliver(now)).toBe('skipped')
      if (kind === 'note') {
        const send = api.sendMessage
        api.sendMessage = async input => { await send(input); throw new Error('simulated lost receipt') }
        await expect(deliver(task.scheduledFor)).rejects.toThrow('simulated lost receipt')
        api.sendMessage = send
        expect(await deliver(task.scheduledFor)).toBe('skipped')
      } else await Promise.all([deliver(task.scheduledFor), deliver(task.scheduledFor)])
      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({ userId: '77', questionCard: 'first' })
      const action = (index: number) => sent.at(-1)!.buttons![index]!.payload!
      const callback = async (payload: string, subject = '77') => {
        const input = { kind: 'family_choice' as const, userId: subject, payload, callbackId: randomUUID(), occurredAt: new Date().toISOString() }
        const accepted = await accept(input)
        await process({ inboxId: accepted.inboxId })
        expect((await accept(input)).duplicate).toBe(true)
      }
      const first = action(0)
      await callback(first, '88')
      expect(sent).toHaveLength(1)
      await callback(action(1))
      expect(sent).toHaveLength(2)
      const question = promptById(sent[1]!.questionCard!)!.text
      const reply = action(0)
      await callback(first)
      expect(sent).toHaveLength(2)
      await callback(reply)
      expect(sent.at(-1)!.text).toContain('подтверждение')
      const cancelled = await accept({ ...event, occurredAt: new Date().toISOString(), messageId: 'cancelled' })
      await process({ inboxId: cancelled.inboxId })
      const stale = action(0)
      await callback(action(1))
      await callback(stale)
      expect(await prisma.memory.count({ where: { familyId } })).toBe(0)
      const fast = await accept({ kind: 'family_choice', userId: '77', payload: reply, callbackId: randomUUID(), occurredAt: new Date().toISOString() })
      const captured = await accept({ ...event, occurredAt: new Date().toISOString() })
      await process({ inboxId: fast.inboxId })
      const offers = sent.length
      await process({ inboxId: captured.inboxId })
      await process({ inboxId: captured.inboxId })
      expect(sent).toHaveLength(offers + 1)
      expect(sent.at(-1)!.text).toContain('Второй')
      expect(await prisma.memory.count({ where: { familyId } })).toBe(0)
      expect(await prisma.maxOutgoingResponse.count({ where: { inboxId: captured.inboxId } })).toBe(0)
      const save = action(0)
      await callback(save, '88')
      expect((await prisma.maxSource.findUniqueOrThrow({ where: { inboxId: captured.inboxId } })).familyId).toBeNull()
      await callback(save)
      await callback(save)
      await process({ inboxId: captured.inboxId })
      await process({ inboxId: captured.inboxId })
      const memories = await prisma.memory.findMany({ where: { familyId } })
      expect(memories).toHaveLength(1)
      expect(memories[0]).toMatchObject({ childId: child.id, kind, body: [question, event.text].filter(Boolean).join('\n') })
      const current = await open()
      const stop = await prefs(scope, child.id, { action: 'subscribe', days: 0, time: '18:30', turn: current.turn })
      expect(stop.days).toBe(0)
      await callback(reply)
      expect(await deliver(task.scheduledFor)).toBe('skipped')
      expect(await prisma.taskOutbox.count({ where: { type: 'max:little-question', status: 'pending' } })).toBe(0)
      const again = await prefs(scope, child.id, { action: 'subscribe', days: 7, time: '10:15', turn: stop.turn })
      const later = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:little-question', dedupeKey: again.turn } } })
      const before = sent.length
      if (kind === 'note') {
        await accept({ kind: 'bot_stopped', chatId: '77', userId: '77', occurredAt: new Date().toISOString(), payload: null })
        expect((await open()).connected).toBe(false)
      } else if (kind === 'photo') {
        await prisma.familyMember.updateMany({ where: { userId, familyId }, data: { membershipEpoch: { increment: 1 } } })
      } else {
        await prisma.child.update({ where: { id: child.id }, data: { deletedAt: new Date() } })
      }
      expect(await deliverQuestion(prisma, api, 'OurMemoriesMaxBot', later.payload, later.scheduledFor)).toBe('skipped')
      expect(sent).toHaveLength(before)
    })
  }

  test('MAX wishlist recognizes only one product card and leaves notes and other stores alone', () => {
    expect(parseGiftShare('https://ozon.ru/t/BXMlMjS')?.shop).toBe('Ozon')
    expect(parseGiftShare('Ботинки\nhttps://market.yandex.ru/cc/Bw7p25')?.title).toBe('Ботинки')
    expect(parseGiftShare('https://www.wildberries.ru/catalog/859795006/detail.aspx')?.shop).toBe('Wildberries')
    for (const text of ['https://shop.example/item', 'https://ozon.ru/', 'https://ozon.ru.attacker.example/t/abc',
      'https://ozon.ru/t/abc https://market.yandex.ru/cc/Bw7p25', 'Сегодня купили https://ozon.ru/t/abc']) {
      expect(parseGiftShare(text)).toBeNull()
    }
  })

  test('MAX wishlist saves a private share once, then requires its sender to choose a live child', async () => {
    const fixture = await imageFixture('77', 'gift')
    try {
      const url = 'https://ozon.ru/t/BXMlMjS'
      let lookups = 0
      const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        giftMetadata: { resolve: async () => {
          lookups++
          return { status: 'partial', title: 'Ozon · артикул 5633722392', price: null, photo: null }
        } } })
      const send = async (mid: string) => {
        const body = { mid, text: url, attachments: [{ type: 'share', payload: { url }, title: 'Новогодний набор' }] }
        const update = { ...textUpdate, message: { ...textUpdate.message, body } }
        const result = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(update) })
        expect(result.status).toBe(200)
        const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: mid } })
        await process({ inboxId: source.inboxId })
        return source
      }
      const first = await send('gift-1')
      expect(await process({ inboxId: first.inboxId })).toBe('skipped')
      await send('gift-2')
      expect(await prisma.gift.count()).toBe(1)
      expect(await prisma.gift.findFirstOrThrow({ include: { photoMedia: true } })).toMatchObject({
        title: 'Новогодний набор', url, childId: fixture.childId,
        photoMedia: { purpose: 'gift', originalStatus: 'stored', sourceKind: 'max' },
      })
      const second = await prisma.child.create({ data: { familyId: fixture.familyId, displayName: 'Второй' } })
      const other = await send('gift-3')
      const pending = await prisma.maxSource.findUniqueOrThrow({ where: { id: other.id } })
      const candidates = readCandidates(pending.choiceCandidates)
      expect(candidates.map((item) => item.name)).toContain('Второй')
      const choose = async (userId: string) => {
        const callback = await accept({ kind: 'family_choice', callbackId: randomUUID(), userId,
          payload: choicePayload(other.id, candidates.findIndex((item) => item.childId === second.id)), occurredAt: new Date().toISOString() })
        await process({ inboxId: callback.inboxId })
      }
      await choose('78')
      expect((await prisma.maxSource.findUniqueOrThrow({ where: { id: other.id } })).childId).toBeNull()
      expect(lookups).toBe(1)
      await choose('77')
      await process({ inboxId: other.inboxId })
      expect(await prisma.gift.count({ where: { childId: second.id } })).toBe(1)
      expect(await prisma.memory.count()).toBe(0)
      expect((await prisma.maxInbox.findUniqueOrThrow({ where: { id: other.inboxId } })).encryptedPayload).toHaveLength(0)
    } finally { await fixture.cleanup() }
  })

  test('atomically persists a text event, logical response, and UUID-only tasks', async () => {
    const response = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(textUpdate) })
    expect(response.status).toBe(200)
    const inbox = await prisma.maxInbox.findFirstOrThrow({ include: { source: true, responses: true } })
    const processTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${inbox.id}` } } })
    const responseRow = inbox.responses[0]
    expect(inbox.source).toMatchObject({ senderSubject: '77', recipientId: 900n, messageId: 'max-message-1', plannedMemoryId: expect.any(String) })
    expect(processTask.payload).toEqual({ inboxId: inbox.id })
    expect(responseRow).toMatchObject({ kind: 'accepted', destinationUserId: 77n, text: 'Получено. Сохраняем…' })
    const deliveryTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:deliver-response', dedupeKey: `max-response:${responseRow.id}` } } })
    expect(deliveryTask.payload).toEqual({ responseId: responseRow.id })
    expect(crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag })).toEqual(expect.objectContaining({ kind: 'message_created', text: 'Текстовая заметка' }))
    expect(JSON.stringify([processTask.payload, deliveryTask.payload])).not.toContain('Текстовая заметка')
  })

  test('reuses one committed boundary for sequential and concurrent duplicate deliveries', async () => {
    const body = JSON.stringify(textUpdate)
    const first = await webhook.request('/webhooks/max', { method: 'POST', headers, body })
    expect(first.status).toBe(200)
    const repeats = await Promise.all(Array.from({ length: 10 }, () => webhook.request('/webhooks/max', { method: 'POST', headers, body })))
    expect(repeats.every((item) => item.status === 200)).toBe(true)
    expect(await prisma.maxInbox.count()).toBe(1)
    expect(await prisma.maxSource.count()).toBe(1)
    expect(await prisma.maxOutgoingResponse.count()).toBe(1)
    expect(await prisma.taskOutbox.count({ where: { type: { startsWith: 'max:' } } })).toBe(2)
  })

  test('ingests a signed channel text post through webhook, durable source, worker, and Memory exactly once', async () => {
    const actor = await maxFamily('78007', 'full')
    const chatId = -79560265048692n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: chatId } })
    const update = {
      update_type: 'message_created', timestamp: 1_757_844_123_000,
      message: { recipient: { chat_id: Number(chatId), chat_type: 'channel' },
        body: { mid: 'channel-text-1', text: 'MAX live text test', attachments: [] } },
    }
    const first = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(update) })
    expect(first.status).toBe(200)
    const inbox = await prisma.maxInbox.findFirstOrThrow({ include: { source: true, responses: true } })
    expect(inbox.source).toMatchObject({ senderSubject: '0', recipientId: chatId, messageId: 'channel-text-1' })
    expect(inbox.responses).toHaveLength(0)
    const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${inbox.id}` } } })
    await expect(createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(task.payload)).resolves.toBe('done')
    const memory = await prisma.memory.findFirstOrThrow()
    expect(memory).toMatchObject({ familyId: actor.familyId, childId: actor.childId, authorId: actor.userId, body: 'MAX live text test', kind: 'note',
      occurredAt: new Date(update.timestamp), sourcePublishedAt: new Date(update.timestamp) })
    expect(await prisma.maxOutgoingResponse.count()).toBe(0)
    const duplicate = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(update) })
    expect(duplicate.status).toBe(200)
    expect(await prisma.memory.count()).toBe(1)
    expect(await prisma.maxSource.count()).toBe(1)
  })

  test('accepts observed senderless channel webhook shape for supported live content types', async () => {
    const chatId = -79560265048692n
    const cases = [
      { label: 'text', attachments: [] },
      { label: 'photo', attachments: [{ type: 'image', payload: { photo_id: 701, token: 'synthetic-photo-token', url: 'https://i.oneme.ru/synthetic-photo' } }] },
      { label: 'video', attachments: [{ type: 'video', payload: { id: 702, token: 'synthetic-video-token', url: 'https://v.oneme.ru/synthetic-video', duration: 3, width: 320, height: 240 } }] },
      { label: 'mixed', attachments: [
        { type: 'image', payload: { photo_id: 703, token: 'synthetic-mixed-photo-token', url: 'https://i.oneme.ru/synthetic-mixed-photo' } },
        { type: 'video', payload: { id: 704, token: 'synthetic-mixed-video-token', url: 'https://v.oneme.ru/synthetic-mixed-video', duration: 3, width: 320, height: 240 } },
      ] },
      { label: 'voice', attachments: [{ type: 'audio', payload: { id: 'synthetic-voice-id', token: 'synthetic-voice-token', url: 'https://i.oneme.ru/synthetic-voice' } }] },
    ]
    for (const [index, fixture] of cases.entries()) {
      const messageId = `observed-channel-${fixture.label}`
      const response = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify({
        update_type: 'message_created', timestamp: 1_757_844_130_000 + index,
        message: { recipient: { chat_type: 'channel', chat_id: Number(chatId) },
          body: { mid: messageId, text: `synthetic ${fixture.label}`, attachments: fixture.attachments } },
      }) })
      expect(response.status).toBe(200)
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { source: { messageId } }, include: { source: true } })
      expect(inbox.source).toMatchObject({ senderSubject: '0', recipientId: chatId, messageId })
      await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: {
        type: 'max:process', dedupeKey: `max-process:${inbox.id}`,
      } } })
    }
    expect(await prisma.maxInbox.count()).toBe(cases.length)
    expect(await prisma.maxSource.count()).toBe(cases.length)
  })

  test('uses the bound family owner when a channel post omits sender and denies an unbound channel', async () => {
    const owner = await maxFamily('78008', 'full')
    const chatId = -79560265048692n
    await prisma.family.update({ where: { id: owner.familyId }, data: { maxBackupChatId: chatId } })
    const channelUpdate = (mid: string, id: bigint) => ({ update_type: 'message_created', timestamp: 1_757_844_124_000,
      message: { recipient: { chat_id: Number(id), chat_type: 'channel', user_id: null }, body: { mid, text: 'owner fallback', attachments: [] } } })
    const bound = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(channelUpdate('channel-no-sender', chatId)) })
    expect(bound.status).toBe(200)
    const boundInbox = await prisma.maxInbox.findFirstOrThrow({ include: { source: true } })
    expect(boundInbox.source).toMatchObject({ senderSubject: '0', recipientId: chatId })
    const boundTask = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    await expect(createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(boundTask.payload)).resolves.toBe('done')
    expect(await prisma.memory.findFirstOrThrow()).toMatchObject({ familyId: owner.familyId, authorId: owner.userId })
    const unbound = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(channelUpdate('channel-unbound', -79560265048693n)) })
    expect(unbound.status).toBe(200)
    const unboundInbox = await prisma.maxInbox.findFirstOrThrow({ where: { source: { messageId: 'channel-unbound' } }, include: { source: true } })
    await expect(createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })({ inboxId: unboundInbox.id })).resolves.toBe('done')
    expect(await prisma.memory.count()).toBe(1)
    expect((await prisma.maxSource.findUniqueOrThrow({ where: { id: unboundInbox.source!.id } })).status).toBe('denied')
    expect(await prisma.maxOutgoingResponse.count()).toBe(0)
  })

  test('publishes one channel photo Memory and keeps multiple photos in provider order', async () => {
    const fixture = await imageFixture('78009', 'channel-photos')
    try {
      await prisma.family.update({ where: { id: fixture.familyId }, data: { maxBackupChatId: -79560265048692n } })
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', isChannel: true, senderId: '78009', recipientId: '-79560265048692',
        messageId: 'channel-photo-1', occurredAt: '2026-09-30T10:01:00.000Z', text: null,
        attachments: [{ kind: 'image', providerAttachmentId: '51' }, { kind: 'image', providerAttachmentId: '52' }],
      }
      const accepted = await accept(event)
      const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media, api: fixture.api(event),
        download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }) })
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('done')
      const memory = await prisma.memory.findFirstOrThrow()
      const attachments = await prisma.memoryMedia.findMany({ where: { memoryId: memory.id }, orderBy: { position: 'asc' } })
      expect(memory).toMatchObject({ kind: 'photo', familyId: fixture.familyId, authorId: fixture.userId })
      expect(attachments).toHaveLength(2)
      expect(attachments.map(({ position }) => position)).toEqual([0, 1])
      expect(await prisma.maxOutgoingResponse.count()).toBe(0)
    } finally { await fixture.cleanup() }
  })

test('direct channel photo cannot publish after its family switches channels during download', async () => {
    const fixture = await imageFixture('78009', 'channel-switch')
    try {
      const chatId = -79560265048692n
      const familyId = fixture.familyId
      await prisma.family.update({ where: { id: familyId }, data: { maxBackupChatId: chatId } })
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', isChannel: true, senderId: '78009', recipientId: String(chatId),
        messageId: 'channel-before-switch', occurredAt: '2026-09-30T10:01:00.000Z', text: null,
        attachments: [{ kind: 'image', providerAttachmentId: '51' }],
      }
      const accepted = await accept(event)
      let downloads = 0
      const processor = createMaxTaskProcessor({
        runtime: fixture.runtime, crypto, media: fixture.media, api: fixture.api(event),
        download: async () => {
          downloads++
          await prisma.family.update({ where: { id: familyId }, data: { maxBackupChatId: chatId - 1n } })
          return { bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }
        },
      })
      await processor({ inboxId: accepted.inboxId })
      await processor({ inboxId: accepted.inboxId })
      expect(downloads).toBe(1)
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.mediaAsset.count({ where: { familyId, deletedAt: null } })).toBe(0)
      expect(await prisma.maxSource.findFirstOrThrow()).toMatchObject({ status: 'denied', familyId })
      expect(await prisma.maxOutgoingResponse.count()).toBe(0)
    } finally { await fixture.cleanup() }
  })

  test('publishes a channel video with the existing MAX video reference and readiness path', async () => {
    const fixture = await imageFixture('78010', 'channel-video')
    try {
      await prisma.family.update({ where: { id: fixture.familyId }, data: { maxBackupChatId: -79560265048692n } })
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', isChannel: true, senderId: '78010', recipientId: '-79560265048692', messageId: 'channel-video-1',
        occurredAt: '2026-09-30T10:02:00.000Z', text: null,
        attachments: [{ kind: 'video', providerAttachmentId: 'video-channel-1', durationSeconds: 3, width: 320, height: 240 }],
      }
      const accepted = await accept(event)
      const sourceApi = fixture.api(event)
      const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: { ...sourceApi,
        getMessage: async (messageId, signal) => ({ ...(await sourceApi.getMessage(messageId, signal)), senderId: '0' }),
        getVideo: async () => ({
        width: 320, height: 240, durationMs: 3_000, renditions: [{ url: 'https://maxvd1.okcdn.ru/channel-video.mp4', width: 320, height: 240, contentLength: 10 }],
      }) } })
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('done')
      const memory = await prisma.memory.findFirstOrThrow()
      expect(memory).toMatchObject({ kind: 'video', familyId: fixture.familyId, authorId: fixture.userId })
      expect(await prisma.maxVideoReference.findFirstOrThrow({ where: { memoryId: memory.id } })).toMatchObject({
        sourceId: expect.any(String), providerAttachmentId: 'video-channel-1', attachmentPosition: 0, durationMs: 3_000,
      })
      expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max' } })).toBe(0)
      expect(await prisma.maxOutgoingResponse.count()).toBe(0)
    } finally { await fixture.cleanup() }
  })

  test('publishes a channel native voice attachment through the existing voice path without a channel reply', async () => {
    const fixture = await imageFixture('78017', 'channel-voice')
    const voice = await oggVoiceFixture()
    try {
      await prisma.family.update({ where: { id: fixture.familyId }, data: { maxBackupChatId: -79560265048692n } })
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', isChannel: true, senderId: '78017', recipientId: '-79560265048692', messageId: 'channel-voice-1',
        occurredAt: '2026-09-30T10:02:30.000Z', text: 'voice caption', attachments: [{ kind: 'voice', providerAttachmentId: 'voice-channel-1', url: 'https://i.oneme.ru/voice-channel-1' }],
      }
      const response = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify({
        update_type: 'message_created', timestamp: new Date(event.occurredAt).getTime(), message: {
          sender: { user_id: 78017 }, recipient: { chat_id: -79560265048692, chat_type: 'channel', user_id: null },
          body: { mid: event.messageId, text: event.text, attachments: [{ type: 'audio', payload: { id: 'voice-channel-1', token: 'voice-token', url: 'https://i.oneme.ru/voice-channel-1' } }] },
        },
      }) })
      expect(response.status).toBe(200)
      const inbox = await prisma.maxInbox.findFirstOrThrow({ include: { source: true, responses: true } })
      expect(inbox.source).toMatchObject({ recipientId: -79560265048692n, messageId: event.messageId })
      expect(inbox.responses).toHaveLength(0)
      const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${inbox.id}` } } })
      const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media, api: fixture.api(event),
        download: async () => ({ bytes: voice.bytes, contentType: 'audio/ogg', contentLength: voice.bytes.byteLength }) })
      await expect(processor(task.payload)).resolves.toBe('done')
      const memory = await prisma.memory.findFirstOrThrow()
      expect(memory).toMatchObject({ kind: 'voice', familyId: fixture.familyId, authorId: fixture.userId, body: 'voice caption' })
      expect(await prisma.memoryMedia.count({ where: { memoryId: memory.id } })).toBe(1)
      expect(await prisma.maxOutgoingResponse.count()).toBe(0)
    } finally { await fixture.cleanup(); await voice.cleanup() }
  })

  test('MAX note, photo, video and voice imports tag the only child and leave two children untagged, also on redelivery', async () => {
    const voice = await oggVoiceFixture()
    try {
      for (const [index, childCount] of [[1, 1], [2, 2]] as const) {
        const subject = `7820${index}`
        const fixture = await imageFixture(subject, `child-tags-${childCount}`)
        try {
          const chatId = -79560265048600n - BigInt(index)
          await prisma.family.update({ where: { id: fixture.familyId }, data: { maxBackupChatId: chatId } })
          if (childCount === 2) await prisma.child.create({ data: { familyId: fixture.familyId, displayName: 'Synthetic younger', createdAt: new Date(Date.now() + 60_000) } })
          const base = { kind: 'message_created' as const, isChannel: true as const, senderId: subject, recipientId: chatId.toString(), occurredAt: '2026-09-30T11:00:00.000Z' }
          const events: Array<{ event: Extract<MaxInboundEvent, { kind: 'message_created' }>; bytes: Uint8Array; contentType: string }> = [
            { event: { ...base, messageId: `tags-note-${index}`, text: 'Synthetic note', attachments: [] }, bytes: pngFixture, contentType: 'image/png' },
            { event: { ...base, messageId: `tags-photo-${index}`, text: null, attachments: [{ kind: 'image', providerAttachmentId: `tag-photo-${index}` }] }, bytes: pngFixture, contentType: 'image/png' },
            { event: { ...base, messageId: `tags-video-${index}`, text: null, attachments: [{ kind: 'video', providerAttachmentId: `tag-video-${index}`, durationSeconds: 3, width: 320, height: 240 }] }, bytes: pngFixture, contentType: 'image/png' },
            { event: { ...base, messageId: `tags-voice-${index}`, text: null, attachments: [{ kind: 'voice', providerAttachmentId: `tag-voice-${index}`, url: 'https://i.oneme.ru/tag-voice' }] }, bytes: voice.bytes, contentType: 'audio/ogg' },
          ]
          for (const { event, bytes, contentType } of events) {
            const accepted = await accept(event)
            const sourceApi = fixture.api(event)
            const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
              api: { ...sourceApi, getVideo: async () => ({ width: 320, height: 240, durationMs: 3_000,
                renditions: [{ url: 'https://maxvd1.okcdn.ru/tag-video.mp4', width: 320, height: 240, contentLength: 10 }] }) },
              download: async () => ({ bytes, contentType, contentLength: bytes.byteLength }) })
            await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('done')
            // Redelivery of the same provider message and a repeated task neither fail nor duplicate.
            expect((await accept(event)).inboxId).toBe(accepted.inboxId)
            await expect(processor({ inboxId: accepted.inboxId })).resolves.toBeDefined()
          }
          const memories = await prisma.memory.findMany({ where: { familyId: fixture.familyId }, include: { childTags: true } })
          expect(memories.map(({ kind }) => kind).sort()).toEqual(['note', 'photo', 'video', 'voice'])
          for (const memory of memories) {
            expect(memory.childId).toBe(fixture.childId)
            expect(memory.childTags.map(({ childId, attachmentId }) => ({ childId, attachmentId })))
              .toEqual(childCount === 1 ? [{ childId: fixture.childId, attachmentId: null }] : [])
          }
        } finally { await fixture.cleanup() }
      }
    } finally { await voice.cleanup() }
  })

  test('MAX direct import never targets a deleted child and tags the remaining only child', async () => {
    const actor = await maxFamily('77', 'full')
    await prisma.child.update({ where: { id: actor.childId! }, data: { deletedAt: new Date() } })
    const live = await prisma.child.create({ data: { familyId: actor.familyId, displayName: 'Synthetic live child', createdAt: new Date(Date.now() + 60_000) } })
    const response = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(textUpdate) })
    expect(response.status).toBe(200)
    const inbox = await prisma.maxInbox.findFirstOrThrow()
    await expect(createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })({ inboxId: inbox.id })).resolves.toBe('done')
    const memory = await prisma.memory.findFirstOrThrow({ include: { childTags: true } })
    expect(memory.childId).toBe(live.id)
    expect(memory.childTags.map(({ childId, attachmentId }) => ({ childId, attachmentId }))).toEqual([{ childId: live.id, attachmentId: null }])
    expect((await prisma.maxSource.findFirstOrThrow()).childId).toBe(live.id)
  })

  test('publishes photo, photo, video from one channel post as one ordered Memory on redelivery', async () => {
    const fixture = await imageFixture('78011', 'channel-mixed')
    try {
      await prisma.family.update({ where: { id: fixture.familyId }, data: { maxBackupChatId: -79560265048692n } })
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', isChannel: true, senderId: '78011', recipientId: '-79560265048692', messageId: 'channel-mixed-1',
        occurredAt: '2026-09-30T10:03:00.000Z', text: 'Mixed channel post', attachments: [
          { kind: 'image', providerAttachmentId: '61' }, { kind: 'image', providerAttachmentId: '62' },
          { kind: 'video', providerAttachmentId: '63', durationSeconds: 1, width: 320, height: 240 },
        ],
      }
      const accepted = await accept(event)
      const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        api: { ...fixture.api(event), getVideo: async () => ({ width: 320, height: 240, durationMs: 1_000, renditions: [
          { url: 'https://maxvd1.okcdn.ru/channel-mixed.mp4', width: 320, height: 240, contentLength: 12 },
        ] }) },
        download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }),
        videoDownload: async () => { throw new Error('MAX video bytes must not be downloaded') },
      })
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('done')
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('skipped')
      const memory = await prisma.memory.findFirstOrThrow()
      const attachments = await prisma.memoryMedia.findMany({ where: { memoryId: memory.id }, orderBy: { position: 'asc' } })
      const media = await prisma.mediaAsset.findMany({ where: { id: { in: attachments.map(({ mediaId }) => mediaId) } }, select: { id: true, mediaKind: true } })
      expect(memory).toMatchObject({ kind: 'media', familyId: fixture.familyId, authorId: fixture.userId, body: 'Mixed channel post' })
      expect(attachments.map(({ position }) => position)).toEqual([0, 1])
      expect(attachments.map(({ mediaId }) => media.find((asset) => asset.id === mediaId)?.mediaKind)).toEqual(['photo', 'photo'])
      const source = await prisma.maxSource.findUniqueOrThrow({ where: { inboxId: accepted.inboxId } })
      expect(await prisma.maxVideoReference.findFirstOrThrow({ where: { sourceId: source.id } })).toMatchObject({
        attachmentPosition: 2, providerAttachmentId: '63',
      })
      expect(await prisma.memory.count()).toBe(1)
      expect(await prisma.maxOutgoingResponse.count()).toBe(0)
    } finally { await fixture.cleanup() }
  })

  test('does not reserve or process a channel post already linked to a sent MAX backup', async () => {
    const fixture = await imageFixture('78012', 'channel-backup-loop')
    const chatId = -79560265048692n
    try {
      await prisma.family.update({ where: { id: fixture.familyId }, data: { maxBackupChatId: chatId } })
      const asset = await fixture.media.ingestTrustedPhoto({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max:backup-loop-fixture' } },
        { assetId: randomUUID(), sourceKind: 'max', bytes: pngFixture })
      const publisher = createSourceMemoryPublisher(prisma, createPrismaFamilyAccess(prisma))
      const originalMemoryId = await publisher.publish({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max:backup-loop-fixture' } }, {
        id: randomUUID(), childId: fixture.childId, kind: 'photo', body: 'synthetic existing backup', occurredAt: new Date('2026-09-30T10:04:00.000Z'), mediaIds: [asset.asset.id],
      })
      await prisma.maxMemoryBackup.create({ data: { familyId: fixture.familyId, memoryId: originalMemoryId, body: 'synthetic existing backup',
        state: 'sent', channelChatId: chatId, providerMessageId: 'memoLy-backup-provider-1' } })
      const update = { update_type: 'message_created', timestamp: 1_757_844_125_000, message: {
        sender: { user_id: 78012 }, recipient: { chat_id: Number(chatId), chat_type: 'channel', user_id: null },
        body: { mid: 'memoLy-backup-provider-1', text: 'synthetic existing backup', attachments: [] },
      } }
      const response = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(update) })
      expect(response.status).toBe(200)
      expect(await prisma.maxInbox.count()).toBe(0)
      expect(await prisma.maxSource.count()).toBe(0)
      expect(await prisma.taskOutbox.count()).toBe(0)
      expect(await prisma.memory.count()).toBe(1)
    } finally { await fixture.cleanup() }
  })

  test('durably defers senderless webhook during send intent, then suppresses only a correlated echo', async () => {
    const fixture = await imageFixture('78017', 'channel-backup-send-intent-loop')
    const chatId = -79560265048692n
    try {
      await prisma.family.update({ where: { id: fixture.familyId }, data: { maxBackupChatId: chatId } })
      const asset = await fixture.media.ingestTrustedPhoto({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max:backup-send-intent-fixture' } },
        { assetId: randomUUID(), sourceKind: 'max', bytes: pngFixture })
      const originalMemoryId = await createSourceMemoryPublisher(prisma, createPrismaFamilyAccess(prisma)).publish(
        { familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max:backup-send-intent-fixture' } },
        { id: randomUUID(), childId: fixture.childId, kind: 'photo', body: 'synthetic in-flight backup', occurredAt: new Date('2026-09-30T10:04:30.000Z'), mediaIds: [asset.asset.id] },
      )
      const backup = await prisma.maxMemoryBackup.create({ data: { familyId: fixture.familyId, memoryId: originalMemoryId,
        body: 'synthetic in-flight backup', state: 'send_intent', channelChatId: chatId, sendIntentAt: new Date() } })
      const update = { update_type: 'message_created', timestamp: 1_757_844_126_000, message: {
        sender: null, recipient: { chat_id: Number(chatId), chat_type: 'channel', user_id: null },
        body: { mid: 'memoLy-backup-in-flight-1', text: 'synthetic in-flight backup', attachments: [] },
      } }
      const early = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(update) })
      expect(early.status).toBe(200)
      const inbox = await prisma.maxInbox.findFirstOrThrow({ include: { source: true } })
      expect(inbox.status).toBe('accepted')
      expect(inbox.source?.status).toBe('accepted')
      expect(inbox.encryptedPayload.byteLength).toBeGreaterThan(0)
      const process = createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })
      await expect(process({ inboxId: inbox.id })).rejects.toThrow('awaits outbound provider correlation')
      expect(await prisma.maxInbox.findUniqueOrThrow({ where: { id: inbox.id } })).toMatchObject({ status: 'accepted', processedAt: null })
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: inbox.source!.id } })).toMatchObject({ status: 'accepted', memoryId: null })
      expect(await prisma.memory.count()).toBe(1)

      await prisma.maxMemoryBackup.update({ where: { id: backup.id }, data: {
        state: 'sent', providerMessageId: 'memoLy-backup-in-flight-1',
      } })
      expect(await process({ inboxId: inbox.id })).toBe('done')
      expect(await process({ inboxId: inbox.id })).toBe('skipped')
      const processedInbox = await prisma.maxInbox.findUniqueOrThrow({ where: { id: inbox.id } })
      expect(processedInbox.status).toBe('processed')
      expect(processedInbox.encryptedPayload.byteLength).toBe(0)
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: inbox.source!.id } })).toMatchObject({ status: 'denied', rejectionCode: 'self_loop', memoryId: null })
      expect((await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(update) })).status).toBe(200)
      expect(await prisma.maxInbox.count()).toBe(1)
      expect(await prisma.maxSource.count()).toBe(1)
      expect(await prisma.memory.count()).toBe(1)
    } finally { await fixture.cleanup() }
  })

  test('senderless owner post survives unresolved send and known different correlation', async () => {
    const fixture = await imageFixture('78018', 'channel-senderless-owner-during-send')
    const chatId = -79560265048692n
    try {
      await prisma.family.update({ where: { id: fixture.familyId }, data: { maxBackupChatId: chatId } })
      const asset = await fixture.media.ingestTrustedPhoto({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max:senderless-owner-fixture' } },
        { assetId: randomUUID(), sourceKind: 'max', bytes: pngFixture })
      const originalMemoryId = await createSourceMemoryPublisher(prisma, createPrismaFamilyAccess(prisma)).publish(
        { familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max:senderless-owner-fixture' } },
        { id: randomUUID(), childId: fixture.childId, kind: 'photo', body: 'synthetic original', occurredAt: new Date('2026-09-30T10:04:45.000Z'), mediaIds: [asset.asset.id] },
      )
      const backup = await prisma.maxMemoryBackup.create({ data: { familyId: fixture.familyId, memoryId: originalMemoryId,
        body: 'synthetic original', state: 'ambiguous', channelChatId: chatId, sendIntentAt: new Date() } })
      const update = { update_type: 'message_created', timestamp: 1_757_844_126_100, message: {
        sender: null, recipient: { chat_id: Number(chatId), chat_type: 'channel', user_id: null },
        body: { mid: 'human-channel-note-during-send', text: 'A real owner note', attachments: [] },
      } }
      expect((await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(update) })).status).toBe(200)
      const inbox = await prisma.maxInbox.findFirstOrThrow({ include: { source: true } })
      const process = createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })
      await expect(process({ inboxId: inbox.id })).rejects.toThrow('awaits outbound provider correlation')
      await prisma.maxMemoryBackup.update({ where: { id: backup.id }, data: { providerMessageId: 'different-provider-message', state: 'ambiguous' } })
      expect(await process({ inboxId: inbox.id })).toBe('done')
      expect(await process({ inboxId: inbox.id })).toBe('skipped')
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: inbox.source!.id } })).toMatchObject({ status: 'published', memoryId: expect.any(String) })
      expect((await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(update) })).status).toBe(200)
      expect(await prisma.maxSource.count()).toBe(1)
      expect(await prisma.memory.count()).toBe(2)
    } finally { await fixture.cleanup() }
  })

  test('does not route a bound channel post to another family or admit viewer/unlinked senders', async () => {
    const sender = await maxFamily('78013', 'full')
    const boundFamily = await maxFamily('78014', 'full')
    const viewer = await maxMember('78015', 'viewer')
    const unlinked = await maxMember('78016', 'full')
    await prisma.familyMember.create({ data: { familyId: boundFamily.familyId, userId: viewer.userId, role: 'viewer' } })
    await prisma.family.update({ where: { id: boundFamily.familyId }, data: { maxBackupChatId: -79560265048692n } })
    const makeEvent = (senderId: string, messageId: string): Extract<MaxInboundEvent, { kind: 'message_created' }> => ({
      kind: 'message_created', isChannel: true, senderId, recipientId: '-79560265048692', messageId,
      occurredAt: '2026-09-30T10:05:00.000Z', text: `denied ${messageId}`, attachments: [],
    })
    for (const event of [makeEvent(sender.subject, 'channel-foreign-family'), makeEvent(viewer.subject, 'channel-viewer'), makeEvent(unlinked.subject, 'channel-unlinked')]) {
      const accepted = await accept(event)
      await expect(createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })({ inboxId: accepted.inboxId })).resolves.toBe('done')
    }
    expect(await prisma.memory.count()).toBe(0)
    const sources = await prisma.maxSource.findMany({ orderBy: { messageId: 'asc' } })
    expect(sources).toHaveLength(3)
    expect(sources.every((source) => source.status === 'denied')).toBe(true)
    expect(sources.every((source) => source.familyId === null || source.familyId === boundFamily.familyId)).toBe(true)
    expect(await prisma.maxOutgoingResponse.count()).toBe(0)
    expect(sender.familyId).not.toBe(boundFamily.familyId)
  })

  test('acknowledges the bot own backup post without inbox, source, response, or tasks', async () => {
    const selfPost = {
      ...textUpdate,
      message: {
        ...textUpdate.message,
        sender: { user_id: 900 },
        body: { ...textUpdate.message.body, mid: 'max-self-backup-1' },
      },
    }
    const body = JSON.stringify(selfPost)
    const responses = await Promise.all(Array.from({ length: 2 }, () => webhook.request('/webhooks/max', { method: 'POST', headers, body })))
    expect(responses.map((response) => response.status)).toEqual([200, 200])
    expect(await prisma.maxInbox.count()).toBe(0)
    expect(await prisma.maxSource.count()).toBe(0)
    expect(await prisma.maxOutgoingResponse.count()).toBe(0)
    expect(await prisma.taskOutbox.count()).toBe(0)

    const userResponse = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(textUpdate) })
    expect(userResponse.status).toBe(200)
    expect(await prisma.maxInbox.count()).toBe(1)
    expect(await prisma.maxSource.count()).toBe(1)
  })

  test('bot_started queues processing before creating one welcome response and no source', async () => {
    const response = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(botStarted) })
    expect(response.status).toBe(200)
    const inbox = await prisma.maxInbox.findFirstOrThrow({ include: { responses: true } })
    expect(await prisma.maxSource.count()).toBe(0)
    expect(inbox.responses).toHaveLength(0)
    const processTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${inbox.id}` } } })
    await createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(processTask.payload)
    const completed = await prisma.maxInbox.findUniqueOrThrow({ where: { id: inbox.id }, include: { responses: true } })
    expect(completed.responses).toHaveLength(1)
    expect(completed.responses[0]).toMatchObject({ kind: 'welcome', destinationUserId: 77n })
    expect(completed.encryptedPayload.byteLength).toBe(0)
  })

  test('first and returning bot starts persist one choice even when distinct starts race', async () => {
    const events = [
      { ...botStarted, timestamp: 1_757_844_010_001, chat_id: 801 },
      { ...botStarted, timestamp: 1_757_844_010_002, chat_id: 802 },
    ]
    const accepted = await Promise.all(events.map(async (event) => {
      const result = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(event) })
      expect(result.status).toBe(200)
    }))
    expect(accepted).toHaveLength(2)
    const tasks = await prisma.taskOutbox.findMany({ where: { type: 'max:process' } })
    const process = createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })
    await Promise.all(tasks.map((task) => process(task.payload)))
    const responses = await prisma.maxOutgoingResponse.findMany({ where: { kind: 'welcome' } })
    expect(responses).toHaveLength(2)
    expect(responses.filter((response) => response.text === 'Добро пожаловать в memoLy ❤️\nОткройте приложение, чтобы продолжить.')).toHaveLength(1)
    expect(responses.filter((response) => response.text === 'С возвращением в memoLy ❤️\nОткройте приложение, чтобы продолжить.')).toHaveLength(1)
  })

  test('configured MAX owner receives only a brief welcome on starts without publishing a memory', async () => {
    const owner = await prisma.user.create({ data: { displayName: 'Synthetic replay owner' } })
    const subject = '771234567'
    await prisma.externalIdentity.create({ data: { userId: owner.id, provider: 'max', subject } })
    const runtime = { prisma, env: { CONTROL_ENABLED: true, CONTROL_OWNER_USER_IDS: [owner.id] } } as unknown as BackendRuntime
    const process = createMaxTaskProcessor({ runtime, crypto })
    const sendStart = async (timestamp: number, payload: string | null) => {
      const body = { ...botStarted, timestamp, user: { user_id: Number(subject) }, payload }
      const accepted = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(body) })
      expect(accepted.status).toBe(200)
      const inbox = await prisma.maxInbox.findFirstOrThrow({ orderBy: { receivedAt: 'desc' }, include: { source: true } })
      const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${inbox.id}` } } })
      await process(task.payload)
      await process(task.payload)
      return prisma.maxOutgoingResponse.findUniqueOrThrow({ where: { inboxId_kind: { inboxId: inbox.id, kind: 'welcome' } } })
    }
    const first = await sendStart(1_757_844_030_001, null)
    const preview = await sendStart(1_757_844_030_002, 'guide_preview')
    expect(first.text).toBe('Добро пожаловать в memoLy ❤️\nОткройте приложение, чтобы продолжить.')
    expect(preview.text).toBe('С возвращением в memoLy ❤️\nОткройте приложение, чтобы продолжить.')
    expect(first.buttons).toEqual({ pilotStartedAt: new Date(1_757_844_030_001).toISOString() })
    expect(preview.buttons).toEqual({ pilotStartedAt: new Date(1_757_844_030_002).toISOString() })
    const legacyCaption = await accept({ kind: 'message_created', senderId: subject, recipientId: '900',
      messageId: 'owner-start-caption', occurredAt: '2026-10-27T10:00:00.000Z', text: '/start', hasAttachments: true })
    await process({ inboxId: legacyCaption.inboxId })
    expect(await prisma.maxOutgoingResponse.count({ where: { inboxId: legacyCaption.inboxId, kind: 'welcome' } })).toBe(0)
    expect(await prisma.maxOutgoingResponse.count({ where: { inboxId: legacyCaption.inboxId, kind: 'unsupported_media' } })).toBe(1)
    const legacyCommand = await accept({ kind: 'message_created', senderId: subject, recipientId: '900',
      messageId: 'owner-start-command', occurredAt: '2026-10-27T10:00:01.000Z', text: '/start', hasAttachments: false })
    const ownerStartTask = await prisma.taskOutbox.findUniqueOrThrow({ where: {
      type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${legacyCommand.inboxId}` },
    } })
    expect(await process(ownerStartTask.payload)).toBe('done')
    expect(await process(ownerStartTask.payload)).toBe('skipped')
    expect(await prisma.maxSource.findUniqueOrThrow({ where: { inboxId: legacyCommand.inboxId } }))
      .toMatchObject({ status: 'denied', rejectionCode: 'owner_start_command' })
    const ownerStartResponse = await prisma.maxOutgoingResponse.findUniqueOrThrow({ where: {
      inboxId_kind: { inboxId: legacyCommand.inboxId, kind: 'welcome' },
    } })
    expect(ownerStartResponse).toMatchObject({ text: 'Добро пожаловать в memoLy ❤️\nОткройте приложение, чтобы продолжить.', buttons: null })
    expect(await prisma.taskOutbox.count({ where: { type: 'max:deliver-response', payload: { path: ['responseId'], equals: ownerStartResponse.id } } })).toBe(1)
    const browser = await sendStart(1_757_844_030_004, `browser_${'8'.repeat(24)}`)
    expect(browser).toMatchObject({ text: 'Откройте memoLy, чтобы подтвердить вход в браузере.', buttons: { kind: 'browser_approval' } })
    const ordinary = await accept({ kind: 'bot_started', chatId: '88', userId: '771234568',
      occurredAt: '2026-10-27T10:01:00.000Z', payload: null })
    await process({ inboxId: ordinary.inboxId })
    const ordinaryResponse = await prisma.maxOutgoingResponse.findUniqueOrThrow({ where: {
      inboxId_kind: { inboxId: ordinary.inboxId, kind: 'welcome' },
    } })
    expect(ordinaryResponse.text).toBe('Добро пожаловать в memoLy ❤️\nОткройте приложение, чтобы продолжить.')
    expect(ordinaryResponse.buttons).toEqual({ pilotStartedAt: '2026-10-27T10:01:00.000Z' })
    expect(await prisma.maxSource.count()).toBe(2)
    expect(await prisma.maxSource.count({ where: { status: 'denied' } })).toBe(1)
    expect(await prisma.memory.count()).toBe(0)
  })

  test('browser approval starts preserve the challenge and do not consume ordinary welcome state', async () => {
    const browserPayload = `browser_${'7'.repeat(24)}`
    const browserBody = { ...botStarted, timestamp: 1_757_844_020_001, chat_id: 803, payload: browserPayload }
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(browserBody) })
    const [browserInbox] = await prisma.maxInbox.findMany({ where: { eventKind: 'bot_started' }, orderBy: { receivedAt: 'asc' } })
    if (!browserInbox) throw new Error('browser bot_started fixture was not stored')
    const browserTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${browserInbox.id}` } } })
    await createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(browserTask.payload)
    const browserResponse = await prisma.maxOutgoingResponse.findUniqueOrThrow({ where: { inboxId_kind: { inboxId: browserInbox.id, kind: 'welcome' } } })
    expect(browserResponse).toMatchObject({ text: 'Откройте memoLy, чтобы подтвердить вход в браузере.', buttons: { kind: 'browser_approval' } })
    expect((await prisma.maxInbox.findUniqueOrThrow({ where: { id: browserInbox.id } })).encryptedPayload.byteLength).toBeGreaterThan(0)

    const ordinaryBody = { ...botStarted, timestamp: 1_757_844_020_002, chat_id: 804, payload: null }
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(ordinaryBody) })
    const ordinaryInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_started', id: { not: browserInbox.id } } })
    const ordinaryTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${ordinaryInbox.id}` } } })
    await createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(ordinaryTask.payload)
    const ordinaryResponse = await prisma.maxOutgoingResponse.findUniqueOrThrow({ where: { inboxId_kind: { inboxId: ordinaryInbox.id, kind: 'welcome' } } })
    expect(ordinaryResponse.text).toBe('Добро пожаловать в memoLy ❤️\nОткройте приложение, чтобы продолжить.')
  })

  test('queues only newly accepted lifecycle events and treats identical deliveries as duplicates', async () => {
    const chatId = '9223372036854775807'
    const rawBody = `{"update_type":"bot_added","timestamp":1757844000002,"chat_id":${chatId},"is_channel":true,"user":{"user_id":77}}`
    const first = await webhook.request('/webhooks/max', { method: 'POST', headers, body: rawBody })
    const duplicate = await webhook.request('/webhooks/max', { method: 'POST', headers, body: rawBody })
    expect(first.status).toBe(200)
    expect(duplicate.status).toBe(200)

    const inboxRows = await prisma.maxInbox.findMany({ include: { source: true, responses: true } })
    expect(inboxRows).toHaveLength(1)
    expect(inboxRows[0].eventKind).toBe('bot_added')
    expect(inboxRows[0].source).toBeNull()
    expect(inboxRows[0].responses).toHaveLength(0)
    expect(crypto.decrypt<{ kind: string; rawPayload: string }>({ ciphertext: inboxRows[0].encryptedPayload, iv: inboxRows[0].encryptionIv, authTag: inboxRows[0].encryptionAuthTag }))
      .toEqual({ kind: 'bot_added', rawPayload: rawBody })
    expect(await prisma.taskOutbox.count({ where: { type: 'max:process' } })).toBe(1)
    expect(await prisma.taskOutbox.count({ where: { type: 'max:process', dedupeKey: `max-process:${inboxRows[0]!.id}` } })).toBe(1)
    expect(await prisma.memory.count()).toBe(0)
    expect(await prisma.maxSource.count()).toBe(0)
    expect(await prisma.maxOutgoingResponse.count()).toBe(0)
  })

  test('auto-binds and reconnects the exact signed channel for one full family without a child', async () => {
    const actorSubject = '9007199254740993'
    const actor = await maxFamily(actorSubject, 'full', false)
    const chatId = -9007199254740993n
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async (id) => {
      expect(id).toBe(chatId)
      return { title: 'Private memories' }
    }, now: () => new Date('2026-10-01T10:00:00.000Z') })
    const sendLifecycle = async (kind: 'bot_added' | 'bot_removed', timestamp: number, duplicate = false) => {
      const body = `{"update_type":"${kind}","timestamp":${timestamp},"chat_id":${chatId},"is_channel":true,"user":{"user_id":${actorSubject}}}`
      const response = await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      expect(response.status).toBe(200)
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: kind }, orderBy: { receivedAt: 'desc' } })
      const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: {
        type: 'max:process', dedupeKey: `max-process:${inbox.id}`,
      } } })
      const process = createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto,
        processChannelLifecycle: channel.processLifecycle })
      await expect(process(task.payload)).resolves.toBe('done')
      expect(await prisma.maxInbox.findUniqueOrThrow({ where: { id: inbox.id }, select: { status: true } }))
        .toEqual({ status: 'processed' })
      if (duplicate) {
        const repeat = await webhook.request('/webhooks/max', { method: 'POST', headers, body })
        expect(repeat.status).toBe(200)
      }
      return inbox.id
    }

    await sendLifecycle('bot_added', 1_790_841_600_001, true)
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } }))
      .toEqual({ maxBackupChatId: chatId })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } }))
      .toMatchObject({ familyId: actor.familyId, title: 'Private memories', state: 'connected', version: 1 })
    expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'welcome' } })).toBe(1)

    await sendLifecycle('bot_removed', 1_790_841_601_000)
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } }))
      .toEqual({ maxBackupChatId: null })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } }))
      .toMatchObject({ familyId: actor.familyId, state: 'disconnected', version: 2 })

    const secondFamily = await maxFamily('78019', 'full', false)
    await prisma.familyMember.create({ data: { familyId: secondFamily.familyId, userId: actor.userId, role: 'full' } })
    await sendLifecycle('bot_added', 1_790_841_602_000)
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } }))
      .toEqual({ maxBackupChatId: chatId })
    const reconnected = await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })
    expect(reconnected).toMatchObject({ familyId: actor.familyId, title: 'Private memories', state: 'connected', version: 3 })

    const staleBody = `{"update_type":"bot_removed","timestamp":1,"chat_id":${chatId},"is_channel":true,"user":{"user_id":${actorSubject}}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: staleBody })
    const staleInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_removed' }, orderBy: { receivedAt: 'desc' } })
    const staleTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: {
      type: 'max:process', dedupeKey: `max-process:${staleInbox.id}`,
    } } })
    await createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto,
      processChannelLifecycle: channel.processLifecycle })(staleTask.payload)
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ state: 'connected', version: 3 })
    expect(actor.childId).toBeNull()
  })

  test('binds an unsafe signed channel ID then ingests raw text and photo posts exactly once', async () => {
    const fixture = await imageFixture('78019', 'unsafe-signed-channel')
    const chatId = '-9007199254740993'
    const lifecycleBody = `{"update_type":"bot_added","timestamp":1790841810000,"chat_id":${chatId},"is_channel":true,"user":{"user_id":78019}}`
    const onboarding = createMaxChannelOnboarding({ prisma, verifyChannel: async (id) => {
      expect(id).toBe(BigInt(chatId))
      return { title: 'Unsafe signed channel fixture' }
    }, now: () => new Date('2026-10-01T10:00:00.000Z') })
    try {
      expect((await webhook.request('/webhooks/max', { method: 'POST', headers, body: lifecycleBody })).status).toBe(200)
      const lifecycleInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
      await onboarding.processLifecycle(lifecycleInbox.id, crypto.decrypt({
        ciphertext: lifecycleInbox.encryptedPayload, iv: lifecycleInbox.encryptionIv, authTag: lifecycleInbox.encryptionAuthTag,
      }))
      expect(await prisma.family.findUniqueOrThrow({ where: { id: fixture.familyId }, select: { maxBackupChatId: true } }))
        .toEqual({ maxBackupChatId: BigInt(chatId) })

      const posts = [
        { mid: 'unsafe-channel-text', text: 'exact signed text', attachments: [] },
        { mid: 'unsafe-channel-photo', text: 'exact signed photo', attachments: [{ type: 'image', payload: {
          photo_id: 51, token: 'ingress-only-token', url: 'https://i.oneme.ru/ingress-only',
        } }] },
      ]
      const lookupBodies = new Map([
        ['unsafe-channel-text', `{"messages":[{"recipient":{"chat_id":${chatId},"chat_type":"channel","user_id":null},"body":{"mid":"unsafe-channel-text","attachments":[]}}]}`],
        ['unsafe-channel-photo', `{"messages":[{"recipient":{"chat_id":${chatId},"chat_type":"channel","user_id":null},"body":{"mid":"unsafe-channel-photo","attachments":[{"type":"image","payload":{"photo_id":51,"token":"resolved-photo-token","url":"https://i.oneme.ru/resolved-signed-photo"}}]}}]}`],
      ])
      const provider = createMaxApi('max:test-only-token', { fetch: async (input) => {
        const url = new URL(String(input))
        const expectedId = url.searchParams.get('message_ids')
        const body = expectedId ? lookupBodies.get(expectedId) : null
        if (!body) throw new Error('unexpected provider request')
        return new Response(body, { headers: { 'content-type': 'application/json' } })
      } })
      for (const post of posts) {
        const body = `{"update_type":"message_created","timestamp":1790841811000,"message":{"recipient":{"chat_id":${chatId},"chat_type":"channel"},"body":${JSON.stringify(post)}}}`
        expect((await webhook.request('/webhooks/max', { method: 'POST', headers, body })).status).toBe(200)
        expect((await webhook.request('/webhooks/max', { method: 'POST', headers, body })).status).toBe(200)
        const source = await prisma.maxSource.findUniqueOrThrow({ where: { botId_recipientId_messageId: {
          botId: 900n, recipientId: BigInt(chatId), messageId: post.mid,
        } } })
        const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: {
          type: 'max:process', dedupeKey: `max-process:${source.inboxId}`,
        } } })
        const inbox = await prisma.maxInbox.findUniqueOrThrow({ where: { id: source.inboxId } })
        const event = crypto.decrypt<MaxAcceptedEvent>({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag })
        if (event.kind !== 'message_created') throw new Error('expected channel message event')
        const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
          api: { ...fixture.api(event), getMessage: provider.getMessage },
          download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }),
        })
        await expect(processor(task.payload)).resolves.toBe('done')
        await expect(processor(task.payload)).resolves.toBe('skipped')
      }
      expect(await prisma.maxInbox.count({ where: { eventKind: 'message_created' } })).toBe(2)
      expect(await prisma.memory.count({ where: { familyId: fixture.familyId } })).toBe(2)
      expect(await prisma.memory.findFirstOrThrow({ where: { familyId: fixture.familyId, body: 'exact signed text' } }))
        .toMatchObject({ kind: 'note' })
      expect(await prisma.memory.findFirstOrThrow({ where: { familyId: fixture.familyId, body: 'exact signed photo' } }))
        .toMatchObject({ kind: 'photo' })
    } finally { await fixture.cleanup() }
  })

  test('asks an actor-bound family choice for multiple full families and rejects a spoofed selector', async () => {
    const actor = await maxMember('78020', 'full')
    const firstFamily = await maxFamilyForUser(actor.userId, 'First synthetic family', actor.subject, 'full', false)
    const secondFamily = await maxFamily('78022', 'full', false)
    await prisma.familyMember.create({ data: { familyId: secondFamily.familyId, userId: actor.userId, role: 'full' } })
    const viewerFamily = await maxFamily('78021', 'full', false)
    await prisma.familyMember.create({ data: { familyId: viewerFamily.familyId, userId: actor.userId, role: 'viewer' } })
    const chatId = -9007199254740995n
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Choice channel' }), now: () => new Date('2026-10-01T10:00:00.000Z') })
    const lifecycleBody = `{"update_type":"bot_added","timestamp":1790841700000,"chat_id":${chatId},"is_channel":true,"user":{"user_id":78020}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: lifecycleBody })
    const lifecycleInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
    await channel.processLifecycle(lifecycleInbox.id, crypto.decrypt({ ciphertext: lifecycleInbox.encryptedPayload, iv: lifecycleInbox.encryptionIv, authTag: lifecycleInbox.encryptionAuthTag }))
    const decision = await prisma.maxChannelDecision.findFirstOrThrow({ where: { originInboxId: lifecycleInbox.id } })
    expect(decision).toMatchObject({ actorSubject: '78020', actorUserId: actor.userId, phase: 'select_family', status: 'pending', expectedChannelVersion: 1 })
    const candidateFamilyIds = decision.candidateFamilyIds as string[]
    expect(candidateFamilyIds).toHaveLength(2)
    expect(new Set(candidateFamilyIds).size).toBe(2)
    expect([...candidateFamilyIds].sort()).toEqual([firstFamily.familyId, secondFamily.familyId].sort())
    const response = await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { channelDecisionId: decision.id } })
    const buttons = response.buttons as Array<{ text: string; payload: string }>
    expect(buttons).toHaveLength(candidateFamilyIds.length)
    for (let index = 0; index < candidateFamilyIds.length; index += 1) {
      const candidate = await prisma.family.findUniqueOrThrow({ where: { id: candidateFamilyIds[index]! }, select: { name: true } })
      expect(buttons[index]!.text).toContain(candidate.name)
      expect(buttons[index]!.payload).toBe(`max_channel:${decision.id}:select:${index}`)
    }
    const buttonPayloadFor = (familyId: string) => {
      const index = candidateFamilyIds.indexOf(familyId)
      expect(index).toBeGreaterThanOrEqual(0)
      return buttons[index]!.payload
    }

    const callback = async (userId: string, timestamp: number, selectedPayload: string) => {
      const body = JSON.stringify({ update_type: 'message_callback', timestamp, callback: {
        user: { user_id: Number(userId) }, callback_id: `channel-choice-${timestamp}`,
        payload: selectedPayload,
      }, message: { recipient: { chat_type: 'dialog', user_id: Number(userId) } } })
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' }, orderBy: { receivedAt: 'desc' } })
      const event = crypto.decrypt<{ kind: 'family_choice'; userId: string; payload: string; callbackId: string }>({
        ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag,
      })
      await channel.processCallback(inbox.id, event)
    }
    await callback('78021', 1790841701000, buttonPayloadFor(firstFamily.familyId))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: firstFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'pending' })

    await prisma.familyMember.update({ where: { familyId_userId: { familyId: secondFamily.familyId, userId: actor.userId } }, data: { role: 'viewer' } })
    await callback('78020', 1790841701500, buttonPayloadFor(secondFamily.familyId))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: secondFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: secondFamily.familyId, userId: actor.userId } }, data: { role: 'full' } })
    const mappedIdentity = await prisma.externalIdentity.findUniqueOrThrow({ where: { provider_subject: { provider: 'max', subject: actor.subject } } })
    await prisma.externalIdentity.update({ where: { id: mappedIdentity.id }, data: { userId: secondFamily.userId } })
    await callback('78020', 1790841701750, buttonPayloadFor(firstFamily.familyId))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: firstFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    await prisma.externalIdentity.update({ where: { id: mappedIdentity.id }, data: { userId: actor.userId } })

    await callback('78020', 1790841702000, buttonPayloadFor(firstFamily.familyId))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: firstFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: secondFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: viewerFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'completed' })
  })

  test('persists all family choices and accepts the 31st original candidate index', async () => {
    const actor = await maxMember('78112', 'full')
    const familyIds = await prisma.$transaction(async (tx) => {
      const ids: string[] = []
      for (let index = 0; index < 31; index += 1) {
        const owner = await tx.user.create({ data: { displayName: `Synthetic family owner ${index}` } })
        const family = await tx.family.create({ data: { ownerUserId: owner.id, name: `Family candidate ${index}`, timezone: 'UTC' } })
        await tx.familyMember.create({ data: { familyId: family.id, userId: owner.id, role: 'full' } })
        await tx.familyMember.create({ data: { familyId: family.id, userId: actor.userId, role: 'full' } })
        ids.push(family.id)
      }
      return ids
    })
    const chatId = -BigInt(Date.now()) * 100_000n - 707n
    const channel = createMaxChannelOnboarding({ prisma, now: () => new Date('2026-10-01T10:00:00.000Z'), verifyChannel: async () => ({ title: '31 choices' }) })
    const body = `{"update_type":"bot_added","timestamp":1790841810000,"chat_id":${chatId},"is_channel":true,"user":{"user_id":78112}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body })
    const origin = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
    await channel.processLifecycle(origin.id, crypto.decrypt({ ciphertext: origin.encryptedPayload, iv: origin.encryptionIv, authTag: origin.encryptionAuthTag }))
    const decision = await prisma.maxChannelDecision.findFirstOrThrow({ where: { originInboxId: origin.id } })
    const candidates = decision.candidateFamilyIds as string[]
    expect(candidates).toHaveLength(31)
    const lastFamilyId = candidates[30]!
    expect(familyIds).toContain(lastFamilyId)
    const response = await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { channelDecisionId: decision.id } })
    const buttons = response.buttons as Array<{ text: string; payload: string }>
    expect(buttons).toHaveLength(31)
    expect(buttons[30]!.payload).toBe(`max_channel:${decision.id}:select:30`)
    const callbackBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841811000, callback: {
      user: { user_id: 78112 }, callback_id: 'select-31st-family', payload: `max_channel:${decision.id}:select:30`,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78112 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: callbackBody })
    const callbackInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' } })
    await channel.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: lastFamilyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
  })

  test('single-family onboarding directly asks replacement and permits replace after old rights are lost', async () => {
    const actor = await maxFamily('78023', 'full', false)
    const oldChatId = -911n
    const newChatId = -912n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: oldChatId } })
    await prisma.maxChannelBinding.create({ data: { chatId: oldChatId, familyId: actor.familyId, state: 'connected', title: 'A' } })
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async (chatId) => {
      if (chatId === oldChatId) return { title: 'A' }
      return { title: 'B' }
    }, now: () => new Date('2026-10-01T10:00:00.000Z') })
    const body = `{"update_type":"bot_added","timestamp":1790841710000,"chat_id":${newChatId},"is_channel":true,"user":{"user_id":78023}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body })
    const lifecycleInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
    await channel.processLifecycle(lifecycleInbox.id, crypto.decrypt({ ciphertext: lifecycleInbox.encryptedPayload, iv: lifecycleInbox.encryptionIv, authTag: lifecycleInbox.encryptionAuthTag }))
    const decision = await prisma.maxChannelDecision.findFirstOrThrow({ where: { originInboxId: lifecycleInbox.id } })
    const response = await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { channelDecisionId: decision.id } })
    expect(decision).toMatchObject({ phase: 'confirm_replacement', selectedFamilyId: actor.familyId, expectedActiveChatId: oldChatId })
    expect(response.text).toBe('Заменить “A” на “B”?')
    expect(response.buttons).toEqual([
      { text: 'Заменить', payload: `max_channel:${decision.id}:replace:0` },
      { text: 'Отмена', payload: `max_channel:${decision.id}:cancel:0` },
    ])

    // Provider can confirm the new target while the old channel's rights are gone.
    const replace = createMaxChannelOnboarding({ prisma, now: () => new Date('2026-10-01T10:00:00.000Z'), verifyChannel: async (chatId) => {
      if (chatId === oldChatId) throw new MaxChannelProviderError(403)
      return { title: 'B refreshed' }
    } })
    const callbackBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841711000, callback: {
      user: { user_id: 78023 }, callback_id: 'explicit-replacement', payload: `max_channel:${decision.id}:replace:0`,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78023 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: callbackBody })
    const callbackInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' } })
    await replace.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: newChatId })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: newChatId } })).toMatchObject({ state: 'connected', title: 'B refreshed' })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'completed' })
    await replace.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: newChatId })
  })

  test('retains bot-added actor provenance until an actorless permissions update can bind the current single Full family', async () => {
    const actor = await maxFamily('78120', 'full', false)
    const chatId = -BigInt(Date.now()) * 100_000n - 920n
    let writable = false
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => {
      if (!writable) throw new MaxChannelProviderError(403)
      return { title: 'Pending permissions channel' }
    }, now: () => new Date('2026-10-01T10:00:00.000Z') })
    const deliver = async (body: string, kind: 'bot_added' | 'bot_admin_permissions_changed') => {
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: kind }, orderBy: { receivedAt: 'desc' } })
      await channel.processLifecycle(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
      return inbox
    }
    const added = await deliver(`{"update_type":"bot_added","timestamp":1790841820000,"chat_id":${chatId},"is_channel":true,"user":{"user_id":78120}}`, 'bot_added')
    expect(await prisma.maxChannelDecision.findUnique({ where: { originInboxId: added.id } })).toMatchObject({
      actorSubject: '78120', actorUserId: actor.userId, candidateFamilyIds: [actor.familyId], phase: 'await_permissions', status: 'pending',
    })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    writable = true
    const permissions = await deliver(`{"update_type":"bot_admin_permissions_changed","timestamp":1790841821000,"chat_id":${chatId},"is_channel":true}`, 'bot_admin_permissions_changed')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ familyId: actor.familyId, state: 'connected', version: 2 })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: added.id }, select: { status: true } })).toEqual({ status: 'completed' })
    expect(await prisma.maxOutgoingResponse.count({ where: { inboxId: permissions.id } })).toBe(1)
  })

  test('permissions updates without trusted bot-added provenance remain connected but unbound', async () => {
    const actor = await maxFamily('78121', 'full', false)
    const chatId = -BigInt(Date.now()) * 100_000n - 921n
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Unproven channel' }) })
    const body = `{"update_type":"bot_admin_permissions_changed","timestamp":1790841822000,"chat_id":${chatId},"is_channel":true,"user":{"user_id":78121}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body })
    const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_admin_permissions_changed' } })
    await channel.processLifecycle(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ familyId: null, state: 'connected' })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.maxChannelDecision.count()).toBe(0)
  })

  test('removal invalidates pending bot-added provenance and later permissions cannot resurrect it', async () => {
    const actor = await maxFamily('78122', 'full', false)
    const chatId = -BigInt(Date.now()) * 100_000n - 922n
    let writable = false
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => {
      if (!writable) throw new MaxChannelProviderError(403)
      return { title: 'Removed before permissions' }
    } })
    const deliver = async (kind: 'bot_added' | 'bot_removed' | 'bot_admin_permissions_changed', timestamp: number, withActor: boolean) => {
      const body = `{"update_type":"${kind}","timestamp":${timestamp},"chat_id":${chatId},"is_channel":true${withActor ? ',"user":{"user_id":78122}' : ''}}`
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: kind }, orderBy: { receivedAt: 'desc' } })
      await channel.processLifecycle(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
    }
    await deliver('bot_added', 1790841823000, true)
    const pending = await prisma.maxChannelDecision.findFirstOrThrow({ where: { chatId, status: 'pending' } })
    await deliver('bot_removed', 1790841823000, true)
    writable = true
    await deliver('bot_admin_permissions_changed', 1790841825000, false)
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: pending.id }, select: { status: true } })).toEqual({ status: 'cancelled' })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ familyId: null, state: 'disconnected' })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
  })

  test('repeated permission failures preserve only the original candidate snapshot for an actor-bound choice', async () => {
    const actor = await maxMember('78123', 'full')
    const first = await maxFamilyForUser(actor.userId, 'Pending first family', actor.subject, 'full', false)
    const second = await maxFamily('78124', 'full', false)
    await prisma.familyMember.create({ data: { familyId: second.familyId, userId: actor.userId, role: 'full' } })
    const later = await maxFamily('78125', 'full', false)
    const chatId = -BigInt(Date.now()) * 100_000n - 923n
    let writable = false
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => {
      if (!writable) throw new MaxChannelProviderError(403)
      return { title: 'Pending choice channel' }
    }, now: () => new Date('2026-10-01T10:00:00.000Z') })
    const deliver = async (kind: 'bot_added' | 'bot_admin_permissions_changed', timestamp: number) => {
      const withActor = kind === 'bot_added' ? ',"user":{"user_id":78123}' : ''
      const body = `{"update_type":"${kind}","timestamp":${timestamp},"chat_id":${chatId},"is_channel":true${withActor}}`
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: kind }, orderBy: { receivedAt: 'desc' } })
      await channel.processLifecycle(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
      return inbox
    }
    const added = await deliver('bot_added', 1790841826000)
    const firstDecision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: added.id } })
    expect([...(firstDecision.candidateFamilyIds as string[])].sort()).toEqual([first.familyId, second.familyId].sort())
    expect(firstDecision.phase).toBe('await_permissions')
    await deliver('bot_admin_permissions_changed', 1790841827000)
    const carried = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: firstDecision.id } })
    expect([...(carried.candidateFamilyIds as string[])].sort()).toEqual([first.familyId, second.familyId].sort())
    expect(carried).toMatchObject({ phase: 'await_permissions', status: 'pending', expectedChannelVersion: 2 })
    await prisma.familyMember.create({ data: { familyId: later.familyId, userId: actor.userId, role: 'full' } })
    writable = true
    const ready = await deliver('bot_admin_permissions_changed', 1790841828000)
    const readyDecision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: firstDecision.id } })
    expect(readyDecision).toMatchObject({ phase: 'select_family', status: 'pending', actorSubject: actor.subject, actorUserId: actor.userId })
    const offeredCandidateIds = readyDecision.candidateFamilyIds as string[]
    expect(offeredCandidateIds).toHaveLength(2)
    expect(new Set(offeredCandidateIds).size).toBe(2)
    expect([...offeredCandidateIds].sort()).toEqual([first.familyId, second.familyId].sort())
    expect(offeredCandidateIds).not.toContain(later.familyId)
    const response = await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { inboxId: ready.id } })
    expect(response.destinationUserId).toBe(BigInt(actor.subject))
    const buttons = response.buttons as Array<{ text: string; payload: string }>
    expect(buttons).toHaveLength(offeredCandidateIds.length)
    for (let index = 0; index < offeredCandidateIds.length; index += 1) {
      const candidate = await prisma.family.findUniqueOrThrow({ where: { id: offeredCandidateIds[index]! }, select: { name: true } })
      expect(buttons[index]!.text).toContain(candidate.name)
      expect(buttons[index]!.payload).toBe(`max_channel:${readyDecision.id}:select:${index}`)
    }
    const selectedIndex = offeredCandidateIds.indexOf(second.familyId)
    expect(selectedIndex).toBeGreaterThanOrEqual(0)
    const selectedButton = buttons[selectedIndex]!
    expect(selectedButton.text).toContain((await prisma.family.findUniqueOrThrow({ where: { id: second.familyId }, select: { name: true } })).name)
    const callbackBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841829000, callback: {
      user: { user_id: 78124 }, callback_id: 'pending-choice-wrong-actor', payload: selectedButton.payload,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78124 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: callbackBody })
    const callbackInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' } })
    await channel.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))
    const afterWrongActor = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: firstDecision.id } })
    expect(afterWrongActor.status).toBe('pending')
    expect(afterWrongActor.candidateFamilyIds).toEqual(offeredCandidateIds)
    expect(await prisma.family.findUniqueOrThrow({ where: { id: second.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    const allowedBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841830000, callback: {
      user: { user_id: 78123 }, callback_id: 'pending-choice-right-actor', payload: selectedButton.payload,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78123 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: allowedBody })
    const allowedInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' }, orderBy: { receivedAt: 'desc' } })
    await channel.processCallback(allowedInbox.id, crypto.decrypt({ ciphertext: allowedInbox.encryptedPayload, iv: allowedInbox.encryptionIv, authTag: allowedInbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: second.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: later.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: firstDecision.id }, select: { status: true } })).toEqual({ status: 'completed' })
  })

  test('a revoked or remapped lifecycle actor cannot consume pending bot-added provenance', async () => {
    const revokedActor = await maxFamilyWithMember('78126', 'full')
    const remappedActor = await maxFamilyWithMember('78127', 'full')
    const replacementIdentity = await prisma.user.create({ data: { displayName: 'Unrelated identity target' } })
    const firstChat = -BigInt(Date.now()) * 100_000n - 924n
    const secondChat = firstChat - 1n
    const writable = new Set<bigint>()
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async (chatId) => {
      if (!writable.has(chatId)) throw new MaxChannelProviderError(403)
      return { title: 'Pending actor channel' }
    } })
    const add = async (subject: string, chatId: bigint, timestamp: number) => {
      const body = `{"update_type":"bot_added","timestamp":${timestamp},"chat_id":${chatId},"is_channel":true,"user":{"user_id":${subject}}}`
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' }, orderBy: { receivedAt: 'desc' } })
      await channel.processLifecycle(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
      return inbox
    }
    const firstAdded = await add('78126', firstChat, 1790841831000)
    const secondAdded = await add('78127', secondChat, 1790841832000)
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: revokedActor.familyId, userId: revokedActor.userId } }, data: { revokedAt: new Date() } })
    const identity = await prisma.externalIdentity.findUniqueOrThrow({ where: { provider_subject: { provider: 'max', subject: remappedActor.subject } } })
    await prisma.externalIdentity.update({ where: { id: identity.id }, data: { userId: replacementIdentity.id } })
    writable.add(firstChat); writable.add(secondChat)
    for (const [chatId, timestamp] of [[firstChat, 1790841833000], [secondChat, 1790841834000]] as const) {
      const body = `{"update_type":"bot_admin_permissions_changed","timestamp":${timestamp},"chat_id":${chatId},"is_channel":true}`
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_admin_permissions_changed' }, orderBy: { receivedAt: 'desc' } })
      await channel.processLifecycle(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
    }
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: firstAdded.id }, select: { status: true } })).toEqual({ status: 'cancelled' })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: secondAdded.id }, select: { status: true } })).toEqual({ status: 'cancelled' })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: firstChat } })).toMatchObject({ familyId: null, state: 'connected' })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: secondChat } })).toMatchObject({ familyId: null, state: 'connected' })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: revokedActor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: remappedActor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
  })

  test('removal while permissions verification is in flight wins against the stale provenance snapshot', async () => {
    const actor = await maxFamily('78128', 'full', false)
    const chatId = -BigInt(Date.now()) * 100_000n - 925n
    let writable = false
    let pausePermissions = false
    let enteredVerification!: () => void
    let releaseVerification!: () => void
    const verificationEntered = new Promise<void>((resolve) => { enteredVerification = resolve })
    const verificationRelease = new Promise<void>((resolve) => { releaseVerification = resolve })
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => {
      if (!writable) throw new MaxChannelProviderError(403)
      if (pausePermissions) { enteredVerification(); await verificationRelease }
      return { title: 'Removal wins race' }
    } })
    const send = async (kind: 'bot_added' | 'bot_removed' | 'bot_admin_permissions_changed', timestamp: number) => {
      const withActor = kind === 'bot_added' || kind === 'bot_removed' ? ',"user":{"user_id":78128}' : ''
      const body = `{"update_type":"${kind}","timestamp":${timestamp},"chat_id":${chatId},"is_channel":true${withActor}}`
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: kind }, orderBy: { receivedAt: 'desc' } })
      const event = crypto.decrypt<Extract<MaxAcceptedEvent, { kind: 'bot_added' | 'bot_removed' | 'bot_admin_permissions_changed' }>>({
        ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag,
      })
      return { inbox, event }
    }
    const added = await send('bot_added', 1790841835000)
    await channel.processLifecycle(added.inbox.id, added.event)
    const pending = await prisma.maxChannelDecision.findFirstOrThrow({ where: { chatId, status: 'pending' } })
    writable = true
    pausePermissions = true
    const delayed = await send('bot_admin_permissions_changed', 1790841837000)
    const processingPermissions = channel.processLifecycle(delayed.inbox.id, delayed.event)
    await verificationEntered
    const removed = await send('bot_removed', 1790841836000)
    await channel.processLifecycle(removed.inbox.id, removed.event)
    releaseVerification()
    await processingPermissions
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: pending.id }, select: { status: true } })).toEqual({ status: 'cancelled' })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ familyId: null, state: 'disconnected' })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
  })

  test('trusted pending provenance requires and completes explicit confirmation to replace a healthy channel', async () => {
    const actor = await maxFamily('78129', 'full', false)
    const oldChatId = -BigInt(Date.now()) * 100_000n - 926n
    const chatId = oldChatId - 1n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: oldChatId } })
    await prisma.maxChannelBinding.create({ data: { chatId: oldChatId, familyId: actor.familyId, state: 'connected', title: 'Healthy current' } })
    let targetWritable = false
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async (id) => {
      if (id === chatId && !targetWritable) throw new MaxChannelProviderError(403)
      return { title: id === oldChatId ? 'Healthy current' : 'Confirmed target' }
    }, now: () => new Date('2026-10-01T10:00:00.000Z') })
    const addedBody = `{"update_type":"bot_added","timestamp":1790841838000,"chat_id":${chatId},"is_channel":true,"user":{"user_id":78129}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: addedBody })
    const added = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
    await channel.processLifecycle(added.id, crypto.decrypt({ ciphertext: added.encryptedPayload, iv: added.encryptionIv, authTag: added.encryptionAuthTag }))
    targetWritable = true
    const permissionsBody = `{"update_type":"bot_admin_permissions_changed","timestamp":1790841839000,"chat_id":${chatId},"is_channel":true}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: permissionsBody })
    const permissions = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_admin_permissions_changed' } })
    await channel.processLifecycle(permissions.id, crypto.decrypt({ ciphertext: permissions.encryptedPayload, iv: permissions.encryptionIv, authTag: permissions.encryptionAuthTag }))
    const decision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: added.id } })
    expect(decision).toMatchObject({ phase: 'confirm_replacement', status: 'pending', selectedFamilyId: actor.familyId,
      expectedActiveChatId: oldChatId, expectedActiveVersion: 1 })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: oldChatId })
    const response = await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { inboxId: permissions.id } })
    expect(response.buttons).toHaveLength(2)
    const callbackBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841840000, callback: {
      user: { user_id: 78129 }, callback_id: 'pending-confirm-replacement', payload: `max_channel:${decision.id}:replace:0`,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78129 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: callbackBody })
    const callbackInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' } })
    await channel.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: oldChatId } })).toMatchObject({ familyId: actor.familyId, state: 'replaced', version: 2 })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ familyId: actor.familyId, state: 'connected', version: 2 })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'completed' })
  })

  test('trusted pending provenance clears a permanently unavailable old channel before connecting', async () => {
    const actor = await maxFamily('78130', 'full', false)
    const oldChatId = -BigInt(Date.now()) * 100_000n - 927n
    const chatId = oldChatId - 1n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: oldChatId } })
    await prisma.maxChannelBinding.create({ data: { chatId: oldChatId, familyId: actor.familyId, state: 'connected', title: 'Lost current' } })
    let targetWritable = false
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async (id) => {
      if (id === chatId && !targetWritable || id === oldChatId) throw new MaxChannelProviderError(403)
      return { title: 'Available target' }
    }, now: () => new Date('2026-10-01T10:00:00.000Z') })
    const addedBody = `{"update_type":"bot_added","timestamp":1790841841000,"chat_id":${chatId},"is_channel":true,"user":{"user_id":78130}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: addedBody })
    const added = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
    await channel.processLifecycle(added.id, crypto.decrypt({ ciphertext: added.encryptedPayload, iv: added.encryptionIv, authTag: added.encryptionAuthTag }))
    targetWritable = true
    const permissionsBody = `{"update_type":"bot_admin_permissions_changed","timestamp":1790841842000,"chat_id":${chatId},"is_channel":true}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: permissionsBody })
    const permissions = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_admin_permissions_changed' } })
    await channel.processLifecycle(permissions.id, crypto.decrypt({ ciphertext: permissions.encryptedPayload, iv: permissions.encryptionIv, authTag: permissions.encryptionAuthTag }))
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: oldChatId } })).toMatchObject({ familyId: actor.familyId, state: 'permission_problem', version: 2 })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ familyId: actor.familyId, state: 'connected' })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: added.id }, select: { status: true } })).toEqual({ status: 'completed' })
  })

  test('actor-bound recovery offers consent then binds only after connect callback', async () => {
    const actor = await maxFamily('78024', 'full', false)
    const chatId = -913n
    const origin = await prisma.maxInbox.create({ data: {
      eventKey: `actor-recovery-${randomUUID()}`, botId: 900n, eventKind: 'bot_added',
      encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0),
    } })
    await prisma.maxOutgoingResponse.create({ data: { inboxId: origin.id, destinationUserId: BigInt(actor.subject), kind: 'family_choice', text: 'Исходный выбор семьи', buttons: [] } })
    let actorAdmin = true
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Recovered' }), verifyActorAdmin: async () => actorAdmin })
    const noAdmin = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Recovered' }), verifyActorAdmin: async () => false })
    expect(await noAdmin.offerActorChannelConnection({ inboxId: origin.id, actorSubject: actor.subject, actorUserId: actor.userId, familyId: actor.familyId, chatId })).toBe(false)
    expect(await channel.offerActorChannelConnection({ inboxId: origin.id, actorSubject: actor.subject, actorUserId: actor.userId, familyId: actor.familyId, chatId })).toBe(true)
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    const decision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: origin.id } })
    const forged = await channel.offerActorChannelConnection({ inboxId: origin.id, actorSubject: actor.subject, actorUserId: randomUUID(), familyId: actor.familyId, chatId })
    expect(forged).toBe(false) // Reusing an origin inbox with a different actor mapping cannot claim the persisted offer.
    expect(decision).toMatchObject({ phase: 'confirm_actor_connection', status: 'pending', actorSubject: actor.subject, actorUserId: actor.userId, expectedActiveChatId: null, expectedActiveVersion: 0 })
    const offer = await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { channelDecisionId: decision.id } })
    expect(offer.kind).toBe('welcome')
    expect(offer.buttons).toEqual([
      { text: 'Подключить', payload: `max_channel:${decision.id}:connect:0` },
      { text: 'Отмена', payload: `max_channel:${decision.id}:cancel:0` },
    ])
    const callbackBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841711000, callback: {
      user: { user_id: 78025 }, callback_id: 'actor-recovery-connect-wrong-actor', payload: `max_channel:${decision.id}:connect:0`,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78025 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: callbackBody })
    const callbackInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice', status: 'accepted' }, orderBy: { receivedAt: 'desc' } })
    await channel.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    actorAdmin = false
    const revokedBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841711500, callback: {
      user: { user_id: Number(actor.subject) }, callback_id: 'actor-recovery-admin-revoked', payload: `max_channel:${decision.id}:connect:0`,
    }, message: { recipient: { chat_type: 'dialog', user_id: Number(actor.subject) } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: revokedBody })
    const revokedInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice', status: 'accepted' }, orderBy: { receivedAt: 'desc' } })
    await channel.processCallback(revokedInbox.id, crypto.decrypt({ ciphertext: revokedInbox.encryptedPayload, iv: revokedInbox.encryptionIv, authTag: revokedInbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    actorAdmin = true
    const authorizedBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841712000, callback: {
      user: { user_id: Number(actor.subject) }, callback_id: 'actor-recovery-connect', payload: `max_channel:${decision.id}:connect:0`,
    }, message: { recipient: { chat_type: 'dialog', user_id: Number(actor.subject) } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: authorizedBody })
    const authorizedInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice', status: 'accepted' }, orderBy: { receivedAt: 'desc' } })
    await channel.processCallback(authorizedInbox.id, crypto.decrypt({ ciphertext: authorizedInbox.encryptedPayload, iv: authorizedInbox.encryptionIv, authTag: authorizedInbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ familyId: actor.familyId, state: 'connected', title: 'Recovered', version: 2 })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'completed' })
  })

  test('actor recovery accepts a family-null active channel and clears a dangling old pointer', async () => {
    const first = await maxFamily('78026', 'full', false)
    const activeTarget = -914n
    await prisma.family.update({ where: { id: first.familyId }, data: { maxBackupChatId: activeTarget } })
    await prisma.maxChannelBinding.create({ data: { chatId: activeTarget, familyId: null, state: 'connected', title: 'Existing unbound' } })
    const second = await maxFamily('78027', 'full', false)
    const dangling = -915n
    await prisma.family.update({ where: { id: second.familyId }, data: { maxBackupChatId: dangling } })
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Recovery target' }), verifyActorAdmin: async () => true })
    const finish = async (actor: typeof first, chatId: bigint) => {
      const origin = await prisma.maxInbox.create({ data: { eventKey: `actor-recovery-${randomUUID()}`, botId: 900n, eventKind: 'bot_added', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
      expect(await channel.offerActorChannelConnection({ inboxId: origin.id, actorSubject: actor.subject, actorUserId: actor.userId, familyId: actor.familyId, chatId })).toBe(true)
      const decision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: origin.id } })
      const callbackInbox = await prisma.maxInbox.create({ data: { eventKey: `actor-callback-${randomUUID()}`, botId: 900n, eventKind: 'family_choice', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
      await channel.processCallback(callbackInbox.id, { payload: `max_channel:${decision.id}:connect:0`, userId: actor.subject, callbackId: randomUUID() })
      expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
    }
    await finish(first, activeTarget)
    await finish(second, -916n)
    expect(await prisma.family.findUniqueOrThrow({ where: { id: second.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: -916n })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: -916n } })).toMatchObject({ familyId: second.familyId, state: 'connected', version: 2 })
  })

  test('actor recovery callback rejects stale binding and Family state; healthy replacement needs a second admin check', async () => {
    const actor = await maxFamilyWithMember('78028', 'full')
    const target = -917n
    const old = -918n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: old } })
    await prisma.maxChannelBinding.create({ data: { chatId: old, familyId: actor.familyId, state: 'connected', title: 'Healthy old' } })
    const admin = { allowed: true }
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async (id) => ({ title: id === old ? 'Healthy old' : 'New channel' }), verifyActorAdmin: async (id) => id === target && admin.allowed })
    const origin = await prisma.maxInbox.create({ data: { eventKey: `actor-recovery-${randomUUID()}`, botId: 900n, eventKind: 'bot_added', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
    expect(await channel.offerActorChannelConnection({ inboxId: origin.id, actorSubject: actor.subject, actorUserId: actor.userId, familyId: actor.familyId, chatId: target })).toBe(true)
    const decision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: origin.id } })
    const post = async (action: 'connect' | 'replace', subject = actor.subject) => {
      const inbox = await prisma.maxInbox.create({ data: { eventKey: `actor-callback-${randomUUID()}`, botId: 900n, eventKind: 'family_choice', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
      await channel.processCallback(inbox.id, { payload: `max_channel:${decision.id}:${action}:0`, userId: subject, callbackId: randomUUID() })
      return inbox
    }
    await post('connect')
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { phase: true } })).toEqual({ phase: 'confirm_actor_replacement' })
    admin.allowed = false
    await post('replace')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: old })
    admin.allowed = true
    await post('replace', '78029')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: old })
    const replacementPointer = -922n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: replacementPointer } })
    await post('replace')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: replacementPointer })
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: old } })
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: actor.familyId, userId: actor.userId } }, data: { role: 'viewer' } })
    await post('replace')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: old })
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: actor.familyId, userId: actor.userId } }, data: { role: 'full' } })
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: actor.familyId, userId: actor.userId } }, data: { revokedAt: new Date() } })
    await post('replace')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: old })
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: actor.familyId, userId: actor.userId } }, data: { revokedAt: null } })
    const identity = await prisma.externalIdentity.findUniqueOrThrow({ where: { provider_subject: { provider: 'max', subject: actor.subject } } })
    const reassigned = await prisma.user.create({ data: { displayName: 'Reassigned callback identity' } })
    await prisma.externalIdentity.update({ where: { id: identity.id }, data: { userId: reassigned.id } })
    await post('replace')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: old })
    await prisma.externalIdentity.update({ where: { id: identity.id }, data: { userId: actor.userId } })
    await prisma.maxChannelBinding.update({ where: { chatId: target }, data: { version: { increment: 1 } } })
    await post('replace')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: old })

    const successfulTarget = -929n
    const successfulOrigin = await prisma.maxInbox.create({ data: { eventKey: `actor-recovery-${randomUUID()}`, botId: 900n, eventKind: 'bot_added', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
    const successfulChannel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Replacement target' }), verifyActorAdmin: async () => true })
    expect(await successfulChannel.offerActorChannelConnection({ inboxId: successfulOrigin.id, actorSubject: actor.subject, actorUserId: actor.userId, familyId: actor.familyId, chatId: successfulTarget })).toBe(true)
    const successfulDecision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: successfulOrigin.id } })
    for (const action of ['connect', 'replace'] as const) {
      const callbackInbox = await prisma.maxInbox.create({ data: { eventKey: `actor-callback-${randomUUID()}`, botId: 900n, eventKind: 'family_choice', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
      await successfulChannel.processCallback(callbackInbox.id, { payload: `max_channel:${successfulDecision.id}:${action}:0`, userId: actor.subject, callbackId: randomUUID() })
    }
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: old } })).toMatchObject({ familyId: actor.familyId, state: 'replaced', version: 2 })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: successfulTarget } })).toMatchObject({ familyId: actor.familyId, state: 'connected', version: 2 })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: successfulTarget })
  })

  test('actor recovery replacement proceeds after confirmed permanent loss of old channel access', async () => {
    const actor = await maxFamilyWithMember('78037', 'full')
    const target = -931n
    const old = -932n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: old } })
    await prisma.maxChannelBinding.create({ data: { chatId: old, familyId: actor.familyId, state: 'connected', title: 'Old channel' } })
    let oldAccess = true
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async (id) => {
      if (id === old && !oldAccess) throw new MaxChannelProviderError(403)
      return { title: id === old ? 'Old channel' : 'New channel' }
    }, verifyActorAdmin: async (id) => id === target })
    const origin = await prisma.maxInbox.create({ data: { eventKey: `actor-recovery-${randomUUID()}`, botId: 900n, eventKind: 'bot_added', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
    expect(await channel.offerActorChannelConnection({ inboxId: origin.id, actorSubject: actor.subject, actorUserId: actor.userId, familyId: actor.familyId, chatId: target })).toBe(true)
    const decision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: origin.id } })
    const post = async (action: 'connect' | 'replace') => {
      const inbox = await prisma.maxInbox.create({ data: { eventKey: `actor-callback-${randomUUID()}`, botId: 900n, eventKind: 'family_choice', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
      await channel.processCallback(inbox.id, { payload: `max_channel:${decision.id}:${action}:0`, userId: actor.subject, callbackId: randomUUID() })
      return inbox
    }
    await post('connect')
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { phase: true } })).toEqual({ phase: 'confirm_actor_replacement' })
    oldAccess = false
    const replacementInbox = await post('replace')
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: old } })).toMatchObject({ state: 'replaced', version: 2 })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: target } })).toMatchObject({ familyId: actor.familyId, state: 'connected', version: 2 })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: target })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'completed' })
    expect((await prisma.maxOutgoingResponse.findUniqueOrThrow({ where: { inboxId_kind: { inboxId: replacementInbox.id, kind: 'welcome' } } })).text).toContain('подключён к семье')
  })

  test('actor recovery offers require current Full membership and reject foreign channel history', async () => {
    const viewer = await maxFamily('78030', 'viewer', false)
    const active = await maxFamilyWithMember('78031', 'full')
    const foreign = await maxFamily('78032', 'full', false)
    const inactive = await maxFamilyWithMember('78034', 'full')
    await prisma.family.update({ where: { id: inactive.familyId }, data: { status: 'deleting' } })
    const foreignChannel = -919n
    await prisma.maxChannelBinding.create({ data: { chatId: foreignChannel, familyId: foreign.familyId, state: 'connected', title: 'Foreign' } })
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Verified' }), verifyActorAdmin: async () => true })
    const offer = async (actor: typeof viewer, familyId: string, chatId: bigint, actorUserId = actor.userId) => {
      const inbox = await prisma.maxInbox.create({ data: { eventKey: `actor-recovery-${randomUUID()}`, botId: 900n, eventKind: 'bot_added', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
      return channel.offerActorChannelConnection({ inboxId: inbox.id, actorSubject: actor.subject, actorUserId, familyId, chatId })
    }
    expect(await offer(viewer, viewer.familyId, -920n)).toBe(false)
    expect(await offer(inactive, inactive.familyId, -927n)).toBe(false)
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: active.familyId, userId: active.userId } }, data: { revokedAt: new Date() } })
    expect(await offer(active, active.familyId, -921n)).toBe(false)
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: active.familyId, userId: active.userId } }, data: { revokedAt: null } })
    expect(await offer(foreign, foreign.familyId, foreignChannel, randomUUID())).toBe(false)
    // A foreign historical association cannot be reassigned even to a different active Full Family.
    expect(await offer(active, active.familyId, foreignChannel)).toBe(false)
  })

  test('actor recovery callback does not bind after the bot loses write access', async () => {
    const actor = await maxFamily('78035', 'full', false)
    const target = -928n
    let botCanWrite = true
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => {
      if (!botCanWrite) throw new MaxChannelProviderError(403)
      return { title: 'Write revoked before callback' }
    }, verifyActorAdmin: async () => true })
    const origin = await prisma.maxInbox.create({ data: { eventKey: `actor-recovery-${randomUUID()}`, botId: 900n, eventKind: 'bot_added', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
    expect(await channel.offerActorChannelConnection({ inboxId: origin.id, actorSubject: actor.subject, actorUserId: actor.userId, familyId: actor.familyId, chatId: target })).toBe(true)
    const decision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: origin.id } })
    const callback = async (callbackId: string) => {
      const inbox = await prisma.maxInbox.create({ data: { eventKey: `actor-callback-${randomUUID()}`, botId: 900n, eventKind: 'family_choice', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
      await channel.processCallback(inbox.id, { payload: `max_channel:${decision.id}:connect:0`, userId: actor.subject, callbackId })
    }
    botCanWrite = false
    await callback('bot-write-lost')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'pending' })
    botCanWrite = true
    await callback('bot-write-restored')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: target })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'completed' })
  })

  test('actor recovery callback does not bind into a Family that became inactive after the offer', async () => {
    const actor = await maxFamilyWithMember('78036', 'full')
    const target = -930n
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Inactive callback family' }), verifyActorAdmin: async () => true })
    const origin = await prisma.maxInbox.create({ data: { eventKey: `actor-recovery-${randomUUID()}`, botId: 900n, eventKind: 'bot_added', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
    expect(await channel.offerActorChannelConnection({ inboxId: origin.id, actorSubject: actor.subject, actorUserId: actor.userId, familyId: actor.familyId, chatId: target })).toBe(true)
    const decision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: origin.id } })
    await prisma.family.update({ where: { id: actor.familyId }, data: { status: 'deleting' } })
    const callbackInbox = await prisma.maxInbox.create({ data: { eventKey: `actor-callback-${randomUUID()}`, botId: 900n, eventKind: 'family_choice', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
    await channel.processCallback(callbackInbox.id, { payload: `max_channel:${decision.id}:connect:0`, userId: actor.subject, callbackId: 'inactive-family' })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: target }, select: { familyId: true } })).toEqual({ familyId: null })
  })

  test('actor recovery cancel and expiry never change Family routing', async () => {
    const actor = await maxFamily('78033', 'full', false)
    const clock = { value: new Date('2026-10-01T10:00:00.000Z') }
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Expiring' }), verifyActorAdmin: async () => true, now: () => clock.value })
    const offer = async (chatId: bigint) => {
      const inbox = await prisma.maxInbox.create({ data: { eventKey: `actor-recovery-${randomUUID()}`, botId: 900n, eventKind: 'bot_added', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
      expect(await channel.offerActorChannelConnection({ inboxId: inbox.id, actorSubject: actor.subject, actorUserId: actor.userId, familyId: actor.familyId, chatId })).toBe(true)
      return prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: inbox.id } })
    }
    const cancelled = await offer(-923n)
    const cancelInbox = await prisma.maxInbox.create({ data: { eventKey: `actor-callback-${randomUUID()}`, botId: 900n, eventKind: 'family_choice', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
    await channel.processCallback(cancelInbox.id, { payload: `max_channel:${cancelled.id}:cancel:0`, userId: actor.subject, callbackId: 'cancel' })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: cancelled.id }, select: { status: true } })).toEqual({ status: 'cancelled' })
    const expired = await offer(-924n)
    clock.value = new Date(clock.value.getTime() + 16 * 60_000)
    const expiredInbox = await prisma.maxInbox.create({ data: { eventKey: `actor-callback-${randomUUID()}`, botId: 900n, eventKind: 'family_choice', encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) } })
    await channel.processCallback(expiredInbox.id, { payload: `max_channel:${expired.id}:connect:0`, userId: actor.subject, callbackId: 'expired' })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: expired.id }, select: { status: true } })).toEqual({ status: 'pending' })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
  })

  test('multi-family selection that targets a healthy active channel transitions to explicit replacement', async () => {
    const actor = await maxMember('78102', 'full')
    const targetFamily = await maxFamilyForUser(actor.userId, 'Multi replacement family', actor.subject, 'full', false)
    const other = await maxFamily('78103', 'full', false)
    await prisma.familyMember.create({ data: { familyId: other.familyId, userId: actor.userId, role: 'full' } })
    const oldChatId = -BigInt(Date.now()) * 100_000n - 202n
    const targetChatId = oldChatId - 1n
    await prisma.family.update({ where: { id: targetFamily.familyId }, data: { maxBackupChatId: oldChatId } })
    await prisma.maxChannelBinding.create({ data: { chatId: oldChatId, familyId: targetFamily.familyId, state: 'connected', title: 'Family A' } })
    const fixedNow = () => new Date('2026-10-01T10:00:00.000Z')
    const channel = createMaxChannelOnboarding({ prisma, now: fixedNow, verifyChannel: async (chatId) => ({ title: chatId === oldChatId ? 'Family A' : 'Family B' }) })
    const lifecycleBody = `{"update_type":"bot_added","timestamp":1790841750000,"chat_id":${targetChatId},"is_channel":true,"user":{"user_id":78102}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: lifecycleBody })
    const lifecycleInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
    await channel.processLifecycle(lifecycleInbox.id, crypto.decrypt({ ciphertext: lifecycleInbox.encryptedPayload, iv: lifecycleInbox.encryptionIv, authTag: lifecycleInbox.encryptionAuthTag }))
    const decision = await prisma.maxChannelDecision.findFirstOrThrow({ where: { originInboxId: lifecycleInbox.id } })
    expect(decision.phase).toBe('select_family')
    const candidateIds = decision.candidateFamilyIds as string[]
    const index = candidateIds.indexOf(targetFamily.familyId)
    expect(index).toBeGreaterThanOrEqual(0)
    const postCallback = async (action: 'select' | 'replace', buttonIndex: number, callbackId: string) => {
      const body = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841751000 + buttonIndex, callback: {
        user: { user_id: 78102 }, callback_id: callbackId, payload: `max_channel:${decision.id}:${action}:${buttonIndex}`,
      }, message: { recipient: { chat_type: 'dialog', user_id: 78102 } } })
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice', status: 'accepted' }, orderBy: { receivedAt: 'desc' } })
      await channel.processCallback(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
      return inbox.id
    }
    const selectInboxId = await postCallback('select', index, 'multi-replacement-select')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: targetFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: oldChatId })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id } })).toMatchObject({ phase: 'confirm_replacement', selectedFamilyId: targetFamily.familyId })
    expect(await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { inboxId: selectInboxId } })).toMatchObject({ text: 'Заменить “Family A” на “Family B”?' })
    const otherIndex = candidateIds.indexOf(other.familyId)
    expect(otherIndex).toBeGreaterThanOrEqual(0)
    await postCallback('select', otherIndex, 'forged-select-after-confirm')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: targetFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: oldChatId })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { phase: true } })).toEqual({ phase: 'confirm_replacement' })
    await postCallback('replace', 0, 'multi-replacement-confirm')
    expect(await prisma.family.findUniqueOrThrow({ where: { id: targetFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: targetChatId })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: other.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
  })

  test('cancel leaves the existing channel active and concurrent new channels never silently replace the winner', async () => {
    const actor = await maxFamily('78025', 'full', false)
    const oldChatId = -914n
    const choiceChatId = -915n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: oldChatId } })
    await prisma.maxChannelBinding.create({ data: { chatId: oldChatId, familyId: actor.familyId, state: 'connected', title: 'Existing' } })
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async (chatId) => ({ title: chatId === choiceChatId ? 'Candidate' : 'Concurrent' }) })
    const lifecycleBody = `{"update_type":"bot_added","timestamp":1790841720000,"chat_id":${choiceChatId},"is_channel":true,"user":{"user_id":78025}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: lifecycleBody })
    const lifecycleInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
    await channel.processLifecycle(lifecycleInbox.id, crypto.decrypt({ ciphertext: lifecycleInbox.encryptedPayload, iv: lifecycleInbox.encryptionIv, authTag: lifecycleInbox.encryptionAuthTag }))
    const decision = await prisma.maxChannelDecision.findFirstOrThrow({ where: { originInboxId: lifecycleInbox.id } })
    const callbackBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841721000, callback: {
      user: { user_id: 78025 }, callback_id: 'cancel-replacement', payload: `max_channel:${decision.id}:cancel:0`,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78025 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: callbackBody })
    const callbackInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' } })
    await channel.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: oldChatId })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'cancelled' })

    const concurrentActor = await maxFamily('78026', 'full', false)
    const first = -916n
    const second = -917n
    const concurrentStart = new Date()
    const bodies = [first, second].map((id, index) => `{"update_type":"bot_added","timestamp":${1790841730000 + index},"chat_id":${id},"is_channel":true,"user":{"user_id":78026}}`)
    await Promise.all(bodies.map((body) => webhook.request('/webhooks/max', { method: 'POST', headers, body })))
    const concurrentInboxes = await prisma.maxInbox.findMany({ where: { eventKind: 'bot_added', receivedAt: { gte: concurrentStart } }, orderBy: { receivedAt: 'asc' } })
    const initialResults = await Promise.allSettled(concurrentInboxes.map(async (inbox) => {
      const event = crypto.decrypt<Extract<MaxAcceptedEvent, { kind: 'bot_added' }>>({
        ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag,
      })
      await channel.processLifecycle(inbox.id, event)
    }))
    const retryResults = await Promise.all(initialResults.map(async (result, index) => {
      if (result.status !== 'rejected') return result
      const inbox = concurrentInboxes[index]!
      try {
        await channel.processLifecycle(inbox.id, crypto.decrypt({
          ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag,
        }))
        return { status: 'fulfilled' as const, value: undefined }
      } catch (reason) {
        return { status: 'rejected' as const, reason }
      }
    }))
    expect(retryResults.every((result) => result.status === 'fulfilled')).toBe(true)
    const activePointer = (await prisma.family.findUniqueOrThrow({ where: { id: concurrentActor.familyId }, select: { maxBackupChatId: true } })).maxBackupChatId
    if (activePointer === null) throw new Error('Concurrent MAX channel bind did not select a winner')
    expect([first, second]).toContain(activePointer)
    const bindings = await prisma.maxChannelBinding.findMany({ where: { chatId: { in: [first, second] } } })
    expect(bindings.filter((binding) => binding.familyId === concurrentActor.familyId && binding.state === 'connected')).toHaveLength(1)
    expect(await prisma.maxChannelDecision.findFirst({ where: { status: 'pending', chatId: { in: [first, second] } }, select: { phase: true, selectedFamilyId: true } }))
      .toEqual({ phase: 'confirm_replacement', selectedFamilyId: concurrentActor.familyId })
  })

  test('channel status preserves active state on transient verification failure and disconnects on permanent loss', async () => {
    const actor = await maxFamily('78024', 'full', false)
    const chatId = -913n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: chatId } })
    await prisma.maxChannelBinding.create({ data: { chatId, familyId: actor.familyId, state: 'connected', title: 'Status title' } })
    const transient = createMaxChannelOnboarding({ prisma, verifyChannel: async () => { throw new MaxChannelProviderError(503) } })
    await expect(transient.status(actor.familyId, actor.userId)).resolves.toEqual({ state: 'connected', title: 'Status title', canManage: true })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
    const permanent = createMaxChannelOnboarding({ prisma, verifyChannel: async () => { throw new MaxChannelProviderError(403) } })
    await expect(permanent.status(actor.familyId, actor.userId)).resolves.toEqual({ state: 'permission_problem', title: 'Status title', canManage: true })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ familyId: actor.familyId, state: 'permission_problem' })
  })

  test('malformed MAX channel callback UUID is answered safely and terminally', async () => {
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'unused' }) })
    const malformed = '-'.repeat(36)
    const body = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841740000, callback: {
      user: { user_id: 78100 }, callback_id: 'malformed-channel-callback', payload: `max_channel:${malformed}:select:0`,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78100 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body })
    const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' } })
    const event = crypto.decrypt<{ kind: 'family_choice'; payload: string; userId: string; callbackId: string }>({
      ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag,
    })
    expect(await channel.processCallback(inbox.id, event)).toBe(false)
    const processor = createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto, processChannelCallback: channel.processCallback })
    expect(await processor({ inboxId: inbox.id })).toBe('done')
    const processedInbox = await prisma.maxInbox.findUniqueOrThrow({ where: { id: inbox.id } })
    expect(processedInbox.status).toBe('processed')
    expect(processedInbox.encryptedPayload.byteLength).toBe(0)
    expect(await prisma.maxChannelDecision.count()).toBe(0)
    expect(await prisma.family.count()).toBe(0)
  })

  test('expired channel selection callbacks do not bind or change a pending decision', async () => {
    const actor = await maxMember('78106', 'full')
    const first = await maxFamilyForUser(actor.userId, 'Expired first family', actor.subject, 'full', false)
    const second = await maxFamily('78107', 'full', false)
    await prisma.familyMember.create({ data: { familyId: second.familyId, userId: actor.userId, role: 'full' } })
    const chatId = -BigInt(Date.now()) * 100_000n - 303n
    const channel = createMaxChannelOnboarding({ prisma, now: () => new Date('2026-10-01T10:00:00.000Z'), verifyChannel: async () => ({ title: 'Expired choice' }) })
    const lifecycleBody = `{"update_type":"bot_added","timestamp":1790841760000,"chat_id":${chatId},"is_channel":true,"user":{"user_id":78106}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: lifecycleBody })
    const lifecycleInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
    await channel.processLifecycle(lifecycleInbox.id, crypto.decrypt({ ciphertext: lifecycleInbox.encryptedPayload, iv: lifecycleInbox.encryptionIv, authTag: lifecycleInbox.encryptionAuthTag }))
    const decision = await prisma.maxChannelDecision.findFirstOrThrow({ where: { originInboxId: lifecycleInbox.id } })
    await prisma.maxChannelDecision.update({ where: { id: decision.id }, data: { expiresAt: new Date('2026-10-01T09:59:59.000Z') } })
    const callbackBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841761000, callback: {
      user: { user_id: 78106 }, callback_id: 'expired-channel-selection', payload: `max_channel:${decision.id}:select:0`,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78106 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: callbackBody })
    const callbackInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' } })
    await channel.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id }, select: { status: true } })).toEqual({ status: 'pending' })
    expect(await prisma.family.findMany({ where: { id: { in: [first.familyId, second.familyId] }, maxBackupChatId: chatId } })).toHaveLength(0)
  })

  test('a historical channel occupied by another family cannot transfer to the event actor', async () => {
    const existing = await maxFamily('78108', 'full', false)
    const actor = await maxFamily('78109', 'full', false)
    const chatId = -BigInt(Date.now()) * 100_000n - 404n
    await prisma.family.update({ where: { id: existing.familyId }, data: { maxBackupChatId: chatId } })
    await prisma.maxChannelBinding.create({ data: { chatId, familyId: existing.familyId, state: 'connected', title: 'Owned channel' } })
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async () => ({ title: 'Owned channel' }) })
    const lifecycleBody = `{"update_type":"bot_added","timestamp":1790841770000,"chat_id":${chatId},"is_channel":true,"user":{"user_id":78109}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: lifecycleBody })
    const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' } })
    await channel.processLifecycle(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: existing.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: chatId })
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: null })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId } })).toMatchObject({ familyId: existing.familyId, state: 'connected' })
    expect(await prisma.maxChannelDecision.count()).toBe(0)
  })

  test('two replacement callbacks racing from the same old pointer produce one winner', async () => {
    const actor = await maxFamily('78110', 'full', false)
    const oldChatId = -BigInt(Date.now()) * 100_000n - 505n
    const firstChatId = oldChatId - 1n
    const secondChatId = oldChatId - 2n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: oldChatId } })
    await prisma.maxChannelBinding.create({ data: { chatId: oldChatId, familyId: actor.familyId, state: 'connected', title: 'Original' } })
    const channel = createMaxChannelOnboarding({ prisma, now: () => new Date('2026-10-01T10:00:00.000Z'), verifyChannel: async (chatId) => ({ title: `Channel ${chatId}` }) })
    const lifecycleInboxes = []
    for (const [index, chatId] of [firstChatId, secondChatId].entries()) {
      const body = `{"update_type":"bot_added","timestamp":${1790841780000 + index},"chat_id":${chatId},"is_channel":true,"user":{"user_id":78110}}`
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' }, orderBy: { receivedAt: 'desc' } })
      lifecycleInboxes.push(inbox)
      await channel.processLifecycle(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
    }
    const decisions = await prisma.maxChannelDecision.findMany({ where: { originInboxId: { in: lifecycleInboxes.map(({ id }) => id) } } })
    expect(decisions).toHaveLength(2)
    const callbackInboxes = []
    for (const [index, decision] of decisions.entries()) {
      const body = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841790000 + index, callback: {
        user: { user_id: 78110 }, callback_id: `concurrent-replace-${index}`, payload: `max_channel:${decision.id}:replace:0`,
      }, message: { recipient: { chat_type: 'dialog', user_id: 78110 } } })
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      callbackInboxes.push(await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice', status: 'accepted' }, orderBy: { receivedAt: 'desc' } }))
    }
    await Promise.all(callbackInboxes.map((inbox) => channel.processCallback(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))))
    const winner = (await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).maxBackupChatId
    if (winner === null) throw new Error('Concurrent replacement did not retain an active channel')
    expect([firstChatId, secondChatId]).toContain(winner)
    expect(await prisma.maxChannelBinding.count({ where: { chatId: { in: [firstChatId, secondChatId] }, familyId: actor.familyId, state: 'connected' } })).toBe(1)
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: oldChatId } })).toMatchObject({ state: 'replaced', version: 2 })
  })

  test('concurrent unbound channel additions retry into direct replacement instead of a one-family selector', async () => {
    const actor = await maxFamily('78113', 'full', false)
    const firstChatId = -BigInt(Date.now()) * 100_000n - 808n
    const secondChatId = firstChatId - 1n
    let arrivals = 0
    let releaseReads!: () => void
    const readsReleased = new Promise<void>((resolve) => { releaseReads = resolve })
    const wrappedDb = new Proxy(prisma, {
      get(target, property) {
        if (property !== 'familyMember') return Reflect.get(target, property, target)
        return new Proxy(target.familyMember, {
          get(delegate, method, receiver) {
            const value = Reflect.get(delegate, method, receiver)
            if (method !== 'findMany') return value
            return async (...args: Parameters<typeof prisma.familyMember.findMany>) => {
              const rows = await value(...args)
              arrivals += 1
              if (arrivals === 2) releaseReads()
              await readsReleased
              return rows
            }
          },
        })
      },
    })
    const channel = createMaxChannelOnboarding({ prisma: wrappedDb as never, now: () => new Date('2026-10-01T10:00:00.000Z'), verifyChannel: async () => ({ title: 'Concurrent target' }) })
    const inboxes: Array<{ id: string; event: Extract<MaxAcceptedEvent, { kind: 'bot_added' }> }> = []
    for (const [index, chatId] of [firstChatId, secondChatId].entries()) {
      const body = `{"update_type":"bot_added","timestamp":${1790841795000 + index},"chat_id":${chatId},"is_channel":true,"user":{"user_id":78113}}`
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added', status: 'accepted' }, orderBy: { receivedAt: 'desc' } })
      inboxes.push({ id: inbox.id, event: crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }) })
    }
    const attempts = await Promise.allSettled(inboxes.map(({ id, event }) => channel.processLifecycle(id, event)))
    expect(attempts.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(attempts.filter(({ status }) => status === 'rejected')).toHaveLength(1)
    const winner = (await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).maxBackupChatId
    if (winner === null) throw new Error('Concurrent lifecycle bind did not retain a winner')
    const retryIndex = attempts.findIndex(({ status }) => status === 'rejected')
    const retry = inboxes[retryIndex]!
    await channel.processLifecycle(retry.id, retry.event)
    const decision = await prisma.maxChannelDecision.findUniqueOrThrow({ where: { originInboxId: retry.id } })
    expect(decision).toMatchObject({ phase: 'confirm_replacement', selectedFamilyId: actor.familyId, expectedActiveChatId: winner })
    expect(decision.candidateFamilyIds).toEqual([actor.familyId])
  })

  test('removed and re-added target channel invalidates an older replacement callback', async () => {
    const actor = await maxFamily('78111', 'full', false)
    const oldChatId = -BigInt(Date.now()) * 100_000n - 606n
    const targetChatId = oldChatId - 1n
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: oldChatId } })
    await prisma.maxChannelBinding.create({ data: { chatId: oldChatId, familyId: actor.familyId, state: 'connected', title: 'Old' } })
    const channel = createMaxChannelOnboarding({ prisma, now: () => new Date('2026-10-01T10:00:00.000Z'), verifyChannel: async (chatId) => ({ title: chatId === oldChatId ? 'Old' : 'Target' }) })
    const lifecycle = async (kind: 'bot_added' | 'bot_removed', timestamp: number) => {
      const body = `{"update_type":"${kind}","timestamp":${timestamp},"chat_id":${targetChatId},"is_channel":true,"user":{"user_id":78111}}`
      await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const inbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: kind, status: 'accepted' }, orderBy: { receivedAt: 'desc' } })
      await channel.processLifecycle(inbox.id, crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))
    }
    await lifecycle('bot_added', 1790841800000)
    const oldDecision = await prisma.maxChannelDecision.findFirstOrThrow({ where: { chatId: targetChatId, status: 'pending' } })
    const originalVersion = (await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: targetChatId } })).version
    await lifecycle('bot_removed', 1790841801000)
    await lifecycle('bot_added', 1790841802000)
    expect((await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: targetChatId } })).version).toBeGreaterThan(originalVersion)
    const callbackBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841803000, callback: {
      user: { user_id: 78111 }, callback_id: 'stale-target-version', payload: `max_channel:${oldDecision.id}:replace:0`,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78111 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: callbackBody })
    const callbackInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice', status: 'accepted' }, orderBy: { receivedAt: 'desc' } })
    await channel.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))
    expect(await prisma.family.findUniqueOrThrow({ where: { id: actor.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: oldChatId })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: oldDecision.id }, select: { status: true } })).toEqual({ status: 'cancelled' })
  })

  test('switching a channel creates a fresh runnable unsent backup task generation', async () => {
    const actor = await maxFamily('78101', 'full')
    const oldChatId = -BigInt(Date.now()) * 100_000n - 101n
    const newChatId = oldChatId - 1n
    const memory = await prisma.memory.create({ data: {
      familyId: actor.familyId, childId: actor.childId!, authorId: actor.userId, kind: 'note', body: 'generation test',
      occurredAt: new Date('2026-01-02T03:04:05.000Z'), status: 'published', firstPublishedAt: new Date('2026-01-02T03:04:05.000Z'),
    } })
    await prisma.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: oldChatId } })
    await prisma.maxChannelBinding.create({ data: { chatId: oldChatId, familyId: actor.familyId, state: 'connected', version: 1 } })
    const backup = await prisma.maxMemoryBackup.create({ data: { familyId: actor.familyId, memoryId: memory.id,
      body: memory.body, state: 'pending', channelChatId: oldChatId } })
    const oldTaskKey = `max-backup-media:${memory.id}:channel:${oldChatId}:1`
    await prisma.taskOutbox.create({ data: { type: 'max:backup-media', dedupeKey: oldTaskKey, payload: { memoryId: memory.id },
      status: 'done', processedAt: new Date() } })
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7341288911)`
      await tx.$queryRaw`SELECT id FROM families WHERE id = ${actor.familyId}::uuid FOR UPDATE`
      await tx.maxChannelBinding.update({ where: { chatId: oldChatId }, data: { state: 'disconnected', version: { increment: 1 } } })
      await tx.family.update({ where: { id: actor.familyId }, data: { maxBackupChatId: null } })
      await tx.maxMemoryBackup.update({ where: { id: backup.id }, data: { state: 'needs_configuration', channelChatId: null } })
      await tx.maxChannelBinding.create({ data: { chatId: newChatId, familyId: actor.familyId, state: 'connected', version: 1 } })
      expect(await bindMaxChannelAndQueue(tx, actor.familyId, newChatId, 1)).toBe(1)
    })
    const newTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: {
      type: 'max:backup-media', dedupeKey: `max-backup-media:${memory.id}:channel:${newChatId}:1`,
    } } })
    expect(newTask.status).toBe('pending')
    expect(await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:backup-media', dedupeKey: oldTaskKey } }, select: { status: true } }))
      .toEqual({ status: 'done' })
    expect(await prisma.maxMemoryBackup.findUniqueOrThrow({ where: { id: backup.id } })).toMatchObject({ state: 'pending', channelChatId: newChatId, sendIntentAt: null, providerMessageId: null })
  })

  test('does not replace a healthy channel switched in after family-choice preverification', async () => {
    const actor = await maxMember('78030', 'full')
    const firstFamily = await maxFamilyForUser(actor.userId, 'Race first family', actor.subject, 'full', false)
    const secondFamily = await maxFamily('78031', 'full', false)
    await prisma.familyMember.create({ data: { familyId: secondFamily.familyId, userId: actor.userId, role: 'full' } })
    const oldChatId = -901n
    const newChatId = -902n
    const switchedChatId = -903n
    await prisma.family.update({ where: { id: firstFamily.familyId }, data: { maxBackupChatId: oldChatId } })
    await prisma.maxChannelBinding.create({ data: { chatId: oldChatId, familyId: firstFamily.familyId, state: 'connected', title: 'A' } })
    const channel = createMaxChannelOnboarding({ prisma, verifyChannel: async (chatId) => {
      if (chatId === oldChatId && !(await prisma.maxChannelBinding.findUnique({ where: { chatId: switchedChatId } }))) {
        await prisma.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(7341288911)`
          await tx.$queryRaw`SELECT id FROM families WHERE id = ${firstFamily.familyId}::uuid FOR UPDATE`
          await tx.maxChannelBinding.create({ data: { chatId: switchedChatId, familyId: firstFamily.familyId, state: 'connected', title: 'C' } })
          await tx.maxChannelBinding.update({ where: { chatId: oldChatId }, data: { state: 'replaced', version: { increment: 1 } } })
          await tx.family.update({ where: { id: firstFamily.familyId }, data: { maxBackupChatId: switchedChatId } })
        })
      }
      return { title: chatId === oldChatId ? 'A' : chatId === switchedChatId ? 'C' : 'B' }
    } })
    const lifecycleBody = `{"update_type":"bot_added","timestamp":1790841800000,"chat_id":${newChatId},"is_channel":true,"user":{"user_id":78030}}`
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: lifecycleBody })
    const lifecycleInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'bot_added' }, orderBy: { receivedAt: 'desc' } })
    await channel.processLifecycle(lifecycleInbox.id, crypto.decrypt({ ciphertext: lifecycleInbox.encryptedPayload, iv: lifecycleInbox.encryptionIv, authTag: lifecycleInbox.encryptionAuthTag }))
    const decision = await prisma.maxChannelDecision.findFirstOrThrow({ where: { originInboxId: lifecycleInbox.id } })
    const candidates = decision.candidateFamilyIds as string[]
    const index = candidates.indexOf(firstFamily.familyId)
    expect(index).toBeGreaterThanOrEqual(0)

    const callbackBody = JSON.stringify({ update_type: 'message_callback', timestamp: 1790841801000, callback: {
      user: { user_id: 78030 }, callback_id: 'stale-family-choice', payload: `max_channel:${decision.id}:select:${index}`,
    }, message: { recipient: { chat_type: 'dialog', user_id: 78030 } } })
    await webhook.request('/webhooks/max', { method: 'POST', headers, body: callbackBody })
    const callbackInbox = await prisma.maxInbox.findFirstOrThrow({ where: { eventKind: 'family_choice' } })
    await channel.processCallback(callbackInbox.id, crypto.decrypt({ ciphertext: callbackInbox.encryptedPayload, iv: callbackInbox.encryptionIv, authTag: callbackInbox.encryptionAuthTag }))

    expect(await prisma.family.findUniqueOrThrow({ where: { id: firstFamily.familyId }, select: { maxBackupChatId: true } })).toEqual({ maxBackupChatId: switchedChatId })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: switchedChatId } })).toMatchObject({ state: 'connected', familyId: firstFamily.familyId, title: 'C' })
    expect(await prisma.maxChannelBinding.findUniqueOrThrow({ where: { chatId: newChatId } })).toMatchObject({ state: 'connected', familyId: null, title: 'B' })
    expect(await prisma.maxChannelDecision.findUniqueOrThrow({ where: { id: decision.id } })).toMatchObject({ phase: 'select_family', status: 'pending' })
  })

  test('routes valid and invalid invite starts without accepting or creating Core data', async () => {
    const fixedNow = new Date('2026-09-15T10:00:00.000Z')
    const active = await maxFamily('23001', 'full')
    const inactive = await maxFamily('23002', 'full')
    const activeToken = token('active')
    const expiredToken = token('expired')
    const revokedToken = token('revoked')
    const usedToken = token('used')
    const inactiveToken = token('inactive')
    await prisma.familyInvite.createMany({ data: [
      invite(active.familyId, active.userId, activeToken),
      invite(active.familyId, active.userId, expiredToken, { expiresAt: new Date('2026-09-14T10:00:00.000Z') }),
      invite(active.familyId, active.userId, revokedToken, { revokedAt: new Date('2026-09-14T10:00:00.000Z') }),
      invite(active.familyId, active.userId, usedToken, { acceptedAt: new Date('2026-09-14T10:00:00.000Z'), acceptedBy: active.userId }),
      invite(inactive.familyId, inactive.userId, inactiveToken),
    ] })
    await prisma.family.update({ where: { id: inactive.familyId }, data: { status: 'deleting' } })
    const before = await Promise.all([
      prisma.familyInvite.count(), prisma.familyMember.count(), prisma.user.count(), prisma.externalIdentity.count(),
    ])
    const cases = [
      { payload: `invite_${activeToken}`, expected: 'Вас пригласили в семью „Family 23001“ 💌' },
      { payload: `invite_${expiredToken}`, expected: 'Срок действия приглашения истёк.' },
      { payload: `invite_${revokedToken}`, expected: 'Это приглашение больше не действует.' },
      { payload: `invite_${usedToken}`, expected: 'Это приглашение уже использовано.' },
      { payload: `invite_${inactiveToken}`, expected: 'Не удалось найти действующее приглашение.' },
      { payload: 'invite_short', expected: 'Это приглашение недействительно или устарело. Откройте приложение memoLy, чтобы продолжить.' },
      { payload: 'campaign_abc', expected: 'С возвращением в memoLy ❤️' },
      { payload: null, expected: 'С возвращением в memoLy ❤️' },
    ] as const
    for (const [index, fixture] of cases.entries()) {
      const accepted = await accept({ kind: 'bot_started', chatId: '88', userId: '77', occurredAt: `2026-09-15T10:0${index}:00.000Z`, payload: fixture.payload })
      const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${accepted.inboxId}` } } })
      await createMaxTaskProcessor({
        runtime: { prisma } as unknown as BackendRuntime,
        crypto,
        resolveDetailedInviteStart: createDetailedInviteStartResolver(prisma, () => fixedNow),
      })(task.payload)
      const processed = await prisma.maxInbox.findUniqueOrThrow({ where: { id: accepted.inboxId }, include: { responses: true } })
      expect(processed.responses[0]?.text).toContain(fixture.expected)
      expect(processed.responses[0]?.text).not.toContain(activeToken)
      expect(processed.encryptedPayload.byteLength > 0).toBe(fixture.payload === `invite_${activeToken}`)
    }
    expect(await Promise.all([
      prisma.familyInvite.count(), prisma.familyMember.count(), prisma.user.count(), prisma.externalIdentity.count(),
    ])).toEqual(before)
  })

  test('concurrent processing creates one welcome response and retains encrypted invite context until delivery', async () => {
    const family = await maxFamily('23010', 'full')
    const rawToken = token('concurrent')
    await prisma.familyInvite.create({ data: invite(family.familyId, family.userId, rawToken) })
    const accepted = await accept({ kind: 'bot_started', chatId: '89', userId: '77', occurredAt: '2026-09-15T11:00:00.000Z', payload: `invite_${rawToken}` })
    const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${accepted.inboxId}` } } })
    const process = createMaxTaskProcessor({
      runtime: { prisma } as unknown as BackendRuntime,
      crypto,
      resolveInviteStart: async (value) => { expect(value).toBe(rawToken); return 'active' },
    })
    await Promise.all(Array.from({ length: 10 }, () => process(task.payload)))
    expect(await prisma.maxOutgoingResponse.count({ where: { inboxId: accepted.inboxId, kind: 'welcome' } })).toBe(1)
    expect(await prisma.taskOutbox.count({ where: { type: 'max:process', dedupeKey: `max-process:${accepted.inboxId}` } })).toBe(1)
    expect((await prisma.maxInbox.findUniqueOrThrow({ where: { id: accepted.inboxId } })).encryptedPayload.byteLength).toBeGreaterThan(0)
  })

  test('leaves the encrypted inbox retryable when invite resolution fails', async () => {
    const rawToken = token('failure')
    const accepted = await accept({ kind: 'bot_started', chatId: '90', userId: '77', occurredAt: '2026-09-15T12:00:00.000Z', payload: `invite_${rawToken}` })
    const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${accepted.inboxId}` } } })
    const process = createMaxTaskProcessor({
      runtime: { prisma } as unknown as BackendRuntime,
      crypto,
      resolveInviteStart: async () => { throw new Error('synthetic resolver outage') },
    })
    await expect(process(task.payload)).rejects.toThrow('synthetic resolver outage')
    const inbox = await prisma.maxInbox.findUniqueOrThrow({ where: { id: accepted.inboxId } })
    expect(inbox.status).toBe('accepted')
    expect(inbox.encryptedPayload.byteLength).toBeGreaterThan(0)
    expect(await prisma.maxOutgoingResponse.count({ where: { inboxId: accepted.inboxId } })).toBe(0)
  })

  test('delivery retries do not rerun invite classification', async () => {
    const family = await maxFamily('23011', 'full')
    const rawToken = token('delivery')
    await prisma.familyInvite.create({ data: invite(family.familyId, family.userId, rawToken) })
    const accepted = await accept({ kind: 'bot_started', chatId: '91', userId: '77', occurredAt: '2026-09-15T13:00:00.000Z', payload: `invite_${rawToken}` })
    const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${accepted.inboxId}` } } })
    let resolverCalls = 0
    await createMaxTaskProcessor({
      runtime: { prisma } as unknown as BackendRuntime,
      crypto,
      resolveDetailedInviteStart: async (value, actor) => {
        resolverCalls += 1
        expect(value).toBe(rawToken)
        expect(actor).toBe('77')
        return { status: 'valid', familyName: 'Family 23011', role: 'viewer' }
      },
    })(task.payload)
    const response = await prisma.maxOutgoingResponse.findUniqueOrThrow({ where: { inboxId_kind: { inboxId: accepted.inboxId, kind: 'welcome' } } })
    let attempts = 0
    let deliveryResolutions = 0
    let sentInput: Parameters<MaxApiPort['sendMessage']>[0] | undefined
    const delivery = createMaxResponseDelivery({
      prisma,
      crypto,
      maxBotUsername: 'OurMemoriesMaxBot',
      resolveDetailedInviteStart: async (value, actor) => {
        deliveryResolutions += 1
        expect(value).toBe(rawToken)
        expect(actor).toBe('77')
        return { status: 'valid', familyName: 'Family 23011', role: 'viewer' }
      },
      api: {
        getMe: async () => ({ userId: 900, username: 'OurMemoriesMaxBot', isBot: true }),
        getSubscriptions: async () => [], createSubscription: async () => ({ success: true }),
         deleteSubscription: async () => ({ success: true }),
         sendMessage: async (input) => { attempts += 1; sentInput = input; if (attempts === 1) throw new Error('synthetic provider outage') },
         createVideoUpload: async () => ({ url: 'https://upload.example.test/video', token: 'upload-token' }),
         sendVideoMessage: async () => ({ messageId: 'unused' }),
         getMessage: async () => ({ messageId: 'unused', senderId: '77', recipientId: '900', attachments: [] }),
      },
    })
    await expect(delivery({ responseId: response.id })).rejects.toThrow('synthetic provider outage')
    expect((await prisma.maxInbox.findUniqueOrThrow({ where: { id: accepted.inboxId } })).encryptedPayload.byteLength).toBeGreaterThan(0)
    await expect(delivery({ responseId: response.id })).resolves.toBe('done')
    await expect(delivery({ responseId: response.id })).resolves.toBe('skipped')
    expect(attempts).toBe(2)
    expect(resolverCalls).toBe(1)
    expect(deliveryResolutions).toBe(2)
    expect(sentInput).toMatchObject({
      buttons: [{ type: 'open_app', text: 'Открыть приглашение', webApp: 'OurMemoriesMaxBot', payload: `invite_${rawToken}` }],
    })
    expect(sentInput?.text).toContain('Вас пригласили в семью „Family 23011“ 💌')
    expect((await prisma.maxInbox.findUniqueOrThrow({ where: { id: accepted.inboxId } })).encryptedPayload.byteLength).toBe(0)
    const alreadyMember = await maxMember('77', 'viewer')
    await prisma.familyMember.create({ data: { familyId: family.familyId, userId: alreadyMember.userId, role: 'viewer' } })
    const usedToken = token('already-member')
    await prisma.familyInvite.create({ data: invite(family.familyId, family.userId, usedToken, { acceptedAt: new Date('2026-09-15T13:30:00.000Z'), acceptedBy: family.userId }) })
    const alreadyAccepted = await accept({ kind: 'bot_started', chatId: '92', userId: '77', occurredAt: '2026-09-15T13:31:00.000Z', payload: `invite_${usedToken}` })
    const alreadyTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${alreadyAccepted.inboxId}` } } })
    await createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(alreadyTask.payload)
    const alreadyResponse = await prisma.maxOutgoingResponse.findUniqueOrThrow({ where: { inboxId_kind: { inboxId: alreadyAccepted.inboxId, kind: 'welcome' } } })
    const alreadySent: Parameters<MaxApiPort['sendMessage']>[0][] = []
    const alreadyDelivery = createMaxResponseDelivery({
      prisma, crypto, maxBotUsername: 'OurMemoriesMaxBot',
      resolveDetailedInviteStart: createDetailedInviteStartResolver(prisma, () => new Date('2026-09-15T13:32:00.000Z')),
      api: {
        getMe: async () => ({ userId: 900, username: 'OurMemoriesMaxBot', isBot: true }),
        getSubscriptions: async () => [], createSubscription: async () => ({ success: true }),
        deleteSubscription: async () => ({ success: true }), sendMessage: async (input) => { alreadySent.push(input) },
        createVideoUpload: async () => ({ url: 'https://upload.example.test/video', token: 'upload-token' }),
        sendVideoMessage: async () => ({ messageId: 'unused' }),
        getMessage: async () => ({ messageId: 'unused', senderId: '77', recipientId: '900', attachments: [] }),
      },
    })
    expect((await prisma.maxInbox.findUniqueOrThrow({ where: { id: alreadyAccepted.inboxId } })).encryptedPayload.byteLength).toBeGreaterThan(0)
    await expect(alreadyDelivery({ responseId: alreadyResponse.id })).resolves.toBe('done')
    expect(alreadySent[0]).toMatchObject({
      text: 'Вы уже состоите в этой семье. Откройте memoLy.',
      buttons: [{ type: 'open_app', text: 'Открыть memoLy', webApp: 'OurMemoriesMaxBot', payload: `invite_${usedToken}` }],
    })
    expect((await prisma.maxInbox.findUniqueOrThrow({ where: { id: alreadyAccepted.inboxId } })).encryptedPayload.byteLength).toBe(0)
  })

  test('propagates a transaction failure as retryable webhook failure without persistence', async () => {
    const normalized = normalizeMaxUpdate(textUpdate)
    if (normalized.kind !== 'message_created') throw new Error('fixture did not normalize to a message')
    const badEvent = { ...normalized, recipientId: 'not-a-number' } as MaxInboundEvent
    await expect(accept(badEvent)).rejects.toThrow()
    expect(await prisma.maxInbox.count()).toBe(0)
    expect(await prisma.maxSource.count()).toBe(0)
    expect(await prisma.maxOutgoingResponse.count()).toBe(0)
    expect(await prisma.taskOutbox.count({ where: { type: { startsWith: 'max:' } } })).toBe(0)
  })

  test('real module composition persists through its verified route and uses the verified bot identity', async () => {
    const env = loadEnv({
      DATABASE_URL: databaseUrl!, JWT_SECRET: '0123456789abcdef'.repeat(4),
      MAX_ENABLED: 'true', MAX_BOT_TOKEN: 'max:test-only-token', MAX_BOT_EXPECTED_USERNAME: 'OurMemoriesMaxBot',
      MAX_INBOX_ENCRYPTION_KEY: key, MAX_WEBHOOK_URL: 'https://api.example.test/webhooks/max',
      MAX_WEBHOOK_SECRET: headers['X-Max-Bot-Api-Secret'], MAX_MINI_APP_URL: 'https://app.example.test',
    })
    const runtime = { env, prisma } as unknown as BackendRuntime
    const module = createMaxModule({
      runtime,
      identity: { userId: 900, username: 'OurMemoriesMaxBot', isBot: true },
      api: {
        getMe: async () => ({ userId: 900, username: 'OurMemoriesMaxBot', isBot: true }),
        getSubscriptions: async () => [], createSubscription: async () => ({ success: true }),
         deleteSubscription: async () => ({ success: true }), sendMessage: async () => undefined,
         createVideoUpload: async () => ({ url: 'https://upload.example.test/video', token: 'upload-token' }),
         sendVideoMessage: async () => ({ messageId: 'unused' }),
         getMessage: async () => ({ messageId: 'unused', senderId: '77', recipientId: '900', attachments: [] }),
      } satisfies MaxApiPort,
    })
    const response = await module.routes.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify({ ...textUpdate, message: { ...textUpdate.message, body: { ...textUpdate.message.body, mid: 'module-message-1' } } }) })
    expect(response.status).toBe(200)
    const inbox = await prisma.maxInbox.findFirstOrThrow({ include: { responses: true } })
    expect(inbox.botId).toBe(900n)
    expect(crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag })).toEqual(expect.objectContaining({ messageId: 'module-message-1', text: 'Текстовая заметка' }))
    expect(inbox.responses).toHaveLength(1)
    expect(await prisma.taskOutbox.count({ where: { type: { startsWith: 'max:' } } })).toBe(2)
  })

  test('passes no plaintext in outbox payloads for attachment responses', async () => {
    const attachmentEvent: MaxInboundEvent = { kind: 'message_created', senderId: '77', recipientId: '900', messageId: 'max-message-attachment', occurredAt: '2025-09-14T10:00:00.000Z', text: 'caption', hasAttachments: true }
    await accept(attachmentEvent)
    const tasks = await prisma.taskOutbox.findMany({ where: { type: { startsWith: 'max:' } } })
    expect(tasks).toHaveLength(2)
    expect(tasks.every((task) => Object.keys(task.payload as object).length === 1)).toBe(true)
    expect(JSON.stringify(tasks.map((task) => task.payload))).not.toContain('caption')
  })

  test('publishes one fixed-id note for an authorized MAX owner', async () => {
    const user = await prisma.user.create({ data: { displayName: 'MAX owner' } })
    await prisma.externalIdentity.create({ data: { userId: user.id, provider: 'max', subject: '77' } })
    const family = await prisma.$transaction(async (tx) => {
      const created = await tx.family.create({ data: {
        ownerUserId: user.id, name: 'MAX family', timezone: 'Europe/Moscow',
      } })
      await tx.familyMember.create({ data: { familyId: created.id, userId: user.id, role: 'full' } })
      return created
    })
    const child = await prisma.child.create({ data: { familyId: family.id, displayName: 'MAX child' } })

    const liveDialogUpdate = {
      update_type: 'message_created', timestamp: 1_757_845_200_000, message: {
        sender: { user_id: 77 }, recipient: { chat_type: 'dialog', chat_id: 900, user_id: 900 },
        body: { mid: 'max-webhook-live-text-1', text: 'Live-shaped MAX text note', attachments: [] },
      },
    }
    const response = await webhook.request('/webhooks/max', {
      method: 'POST', headers, body: JSON.stringify(liveDialogUpdate),
    })
    expect(response.status).toBe(200)
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    const process = createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })
    await Promise.all(Array.from({ length: 10 }, () => process(task.payload)))

    expect(await prisma.memory.count()).toBe(1)
    expect(await prisma.memory.findFirstOrThrow()).toMatchObject({
      id: expect.any(String), familyId: family.id, childId: child.id, body: 'Live-shaped MAX text note',
      kind: 'note', occurredAt: new Date('2025-09-14T10:20:00.000Z'),
    })
    expect(await prisma.maxInbox.count()).toBe(1)
    expect(await prisma.maxSource.count()).toBe(1)
    expect(await prisma.maxSource.count({ where: { status: 'published', memoryId: { not: null } } })).toBe(1)
    expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'saved' } })).toBe(1)
    expect(await prisma.maxInbox.findFirstOrThrow()).toMatchObject({ status: 'processed', processedAt: expect.any(Date) })
    expect((await prisma.maxInbox.findFirstOrThrow()).encryptedPayload.byteLength).toBe(0)
  })

  test('retries a failed response without rerunning publication or changing its source state', async () => {
    const user = await prisma.user.create({ data: { displayName: 'MAX delivery owner' } })
    await prisma.externalIdentity.create({ data: { userId: user.id, provider: 'max', subject: '22010' } })
    const family = await prisma.$transaction(async (tx) => {
      const created = await tx.family.create({ data: { ownerUserId: user.id, name: 'MAX delivery family', timezone: 'Europe/Moscow' } })
      await tx.familyMember.create({ data: { familyId: created.id, userId: user.id, role: 'full' } })
      return created
    })
    await prisma.child.create({ data: { familyId: family.id, displayName: 'Delivery child' } })
    await accept({ kind: 'message_created', senderId: '22010', recipientId: '900', messageId: 'max-message-reply-retry', occurredAt: '2026-09-14T10:00:00.000Z', text: 'Reply retry note', hasAttachments: false })
    const processTask = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    await createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(processTask.payload)
    const saved = await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { kind: 'saved' } })
    const sourceBefore = await prisma.maxSource.findFirstOrThrow()
    let attempts = 0
    const delivery = createMaxResponseDelivery({
      prisma,
      api: {
        getMe: async () => ({ userId: 900, username: 'OurMemoriesMaxBot', isBot: true }),
        getSubscriptions: async () => [], createSubscription: async () => ({ success: true }),
        deleteSubscription: async () => ({ success: true }),
        sendMessage: async () => { attempts += 1; if (attempts === 1) throw new Error('synthetic provider outage') },
        createVideoUpload: async () => ({ url: 'https://upload.example.test/video', token: 'upload-token' }),
        sendVideoMessage: async () => ({ messageId: 'unused' }),
        getMessage: async () => ({ messageId: 'unused', senderId: '77', recipientId: '900', attachments: [] }),
      },
    })
    await expect(delivery({ responseId: saved.id })).rejects.toThrow('synthetic provider outage')
    expect(await prisma.memory.count()).toBe(1)
    expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: sourceBefore.id } })).toMatchObject({ status: 'published', memoryId: sourceBefore.memoryId })
    expect(await prisma.maxOutgoingResponse.findUniqueOrThrow({ where: { id: saved.id } })).toMatchObject({ deliveredAt: null })
    await expect(delivery({ responseId: saved.id })).resolves.toBe('done')
    await expect(delivery({ responseId: saved.id })).resolves.toBe('skipped')
    expect(attempts).toBe(2)
    expect(await prisma.memory.count()).toBe(1)
    expect(await prisma.maxOutgoingResponse.findUniqueOrThrow({ where: { id: saved.id } })).toMatchObject({ deliveredAt: expect.any(Date) })
  })

  test('terminally denies an unauthorized text without creating a Memory', async () => {
    const event: MaxInboundEvent = {
      kind: 'message_created', senderId: '77', recipientId: '900', messageId: 'max-message-denied',
      occurredAt: '2026-09-14T10:00:00.000Z', text: 'Private text', hasAttachments: false,
    }
    await accept(event)
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    await createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(task.payload)

    expect(await prisma.memory.count()).toBe(0)
    expect(await prisma.maxSource.findFirstOrThrow()).toMatchObject({ status: 'denied', rejectionCode: 'denied' })
    expect(await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { kind: 'denied' } })).toMatchObject({
      text: 'Материал не сохранён: нет семьи с правом публикации и профилем ребёнка.', destinationUserId: 77n,
    })
    expect((await prisma.maxInbox.findFirstOrThrow()).encryptedPayload.byteLength).toBe(0)
  })

  test('terminally ignores attachment and bot-started events without core records', async () => {
    const attachment: MaxInboundEvent = {
      kind: 'message_created', senderId: '77', recipientId: '900', messageId: 'max-message-media',
      occurredAt: '2026-09-14T10:00:00.000Z', text: 'Caption', hasAttachments: true,
    }
    await accept(attachment)
    const attachmentTask = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    await createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(attachmentTask.payload)
    expect(await prisma.memory.count()).toBe(0)
    expect(await prisma.mediaAsset.count()).toBe(0)
    expect(await prisma.maxSource.findFirstOrThrow()).toMatchObject({ status: 'unsupported_media' })

    await prisma.taskOutbox.deleteMany()
    const started: MaxInboundEvent = { kind: 'bot_started', chatId: '88', userId: '77', occurredAt: '2026-09-14T10:00:00.000Z', payload: null }
    await accept(started)
    const startedTask = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    await createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(startedTask.payload)
    expect(await prisma.user.count()).toBe(0)
    expect(await prisma.externalIdentity.count()).toBe(0)
    expect(await prisma.family.count()).toBe(0)
    expect(await prisma.memory.count()).toBe(0)
    expect(await prisma.maxInbox.count({ where: { status: 'processed' } })).toBe(2)
  })

  test('does not create a denial response when a stale processor loses the source transition', async () => {
    const event: MaxInboundEvent = {
      kind: 'message_created', senderId: '77', recipientId: '900', messageId: 'max-message-stale-denial',
      occurredAt: '2026-09-14T10:00:00.000Z', text: 'Private text', hasAttachments: false,
    }
    await accept(event)
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    let reportResolver!: () => void
    let releaseResolver!: () => void
    const resolverReported = new Promise<void>((resolve) => { reportResolver = resolve })
    const resolverRelease = new Promise<void>((resolve) => { releaseResolver = resolve })
    activeGateReleases.add(releaseResolver)
    const gatedPrisma = new Proxy(prisma, {
      get(target, property, receiver) {
        if (property !== 'externalIdentity') return Reflect.get(target, property, receiver)
        return new Proxy(target.externalIdentity, {
          get(identityTarget, identityProperty, identityReceiver) {
            if (identityProperty !== 'findUnique') return Reflect.get(identityTarget, identityProperty, identityReceiver)
            return async () => {
              reportResolver()
              await resolverRelease
              return null
            }
          },
        })
      },
    }) as typeof prisma

    const process = createMaxTaskProcessor({ runtime: { prisma: gatedPrisma } as unknown as BackendRuntime, crypto })
    const running = process(task.payload)
    await resolverReported
    const source = await prisma.maxSource.findFirstOrThrow()
    await prisma.maxSource.update({ where: { id: source.id }, data: { status: 'published', memoryId: randomUUID() } })
    releaseResolver()

    expect(await running).toBe('skipped')
    expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'denied' } })).toBe(0)
    expect(await prisma.maxInbox.findFirstOrThrow()).toMatchObject({ status: 'accepted' })
    expect((await prisma.maxInbox.findFirstOrThrow()).encryptedPayload.byteLength).toBeGreaterThan(0)
  })

  test('admits invited full members and denies viewer, revoked, inactive, and childless contexts', async () => {
    const owner = await maxFamily('22001', 'full')
    const invited = await maxMember('22002', 'full')
    await prisma.familyMember.create({ data: { familyId: owner.familyId, userId: invited.userId, role: 'full' } })
    const invitedResult = await processEvent({
      kind: 'message_created', senderId: invited.subject, recipientId: '900', messageId: 'max-message-invited',
      occurredAt: '2026-09-14T10:00:00.000Z', text: 'Invited full note', hasAttachments: false,
    })
    expect(invitedResult).toBe('done')
    expect(await prisma.memory.findFirstOrThrow()).toMatchObject({ familyId: owner.familyId, authorId: invited.userId, body: 'Invited full note' })

    const viewer = await maxFamily('22003', 'viewer')
    await processEvent({
      kind: 'message_created', senderId: viewer.subject, recipientId: '900', messageId: 'max-message-viewer',
      occurredAt: '2026-09-14T10:00:00.000Z', text: 'Viewer note', hasAttachments: false,
    })
    const revoked = await maxFamilyWithMember('22004', 'full')
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: revoked.familyId, userId: revoked.userId } }, data: { revokedAt: new Date() } })
    await processEvent({
      kind: 'message_created', senderId: revoked.subject, recipientId: '900', messageId: 'max-message-revoked',
      occurredAt: '2026-09-14T10:00:00.000Z', text: 'Revoked note', hasAttachments: false,
    })
    const inactive = await maxFamily('22005', 'full')
    await prisma.family.update({ where: { id: inactive.familyId }, data: { status: 'deleting' } })
    await processEvent({
      kind: 'message_created', senderId: inactive.subject, recipientId: '900', messageId: 'max-message-inactive',
      occurredAt: '2026-09-14T10:00:00.000Z', text: 'Inactive note', hasAttachments: false,
    })
    const childless = await maxFamily('22006', 'full', false)
    await processEvent({
      kind: 'message_created', senderId: childless.subject, recipientId: '900', messageId: 'max-message-childless',
      occurredAt: '2026-09-14T10:00:00.000Z', text: 'Childless note', hasAttachments: false,
    })
    expect(await prisma.memory.count()).toBe(1)
    expect(await prisma.maxSource.count({ where: { status: 'denied' } })).toBe(4)
    expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'denied' } })).toBe(4)
  })

  test('uses Unicode code points for the 8000/8001 text boundary', async () => {
    const owner = await maxFamily('22008', 'full')
    await processEvent({
      kind: 'message_created', senderId: owner.subject, recipientId: '900', messageId: 'max-message-8000',
      occurredAt: '2026-09-14T10:00:00.000Z', text: '💛'.repeat(8_000), hasAttachments: false,
    })
    await processEvent({
      kind: 'message_created', senderId: owner.subject, recipientId: '900', messageId: 'max-message-8001',
      occurredAt: '2026-09-14T10:01:00.000Z', text: '💛'.repeat(8_001), hasAttachments: false,
    })

    expect(await prisma.memory.count()).toBe(1)
    expect([...((await prisma.memory.findFirstOrThrow()).body)].length).toBe(8_000)
    expect(await prisma.maxSource.count({ where: { status: 'denied' } })).toBe(1)
    expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'denied' } })).toBe(1)
  })

  test('denies when revocation commits before the publisher membership lock', async () => {
    const owner = await maxFamilyWithMember('22009', 'full')
    await accept({
      kind: 'message_created', senderId: owner.subject, recipientId: '900', messageId: 'max-message-revocation-race',
      occurredAt: '2026-09-14T10:00:00.000Z', text: 'Race note', hasAttachments: false,
    })
    const source = await prisma.maxSource.findFirstOrThrow()
    const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${source.inboxId}` } } })
    let lockReported!: () => void
    let releaseLock!: () => void
    const lockEntered = new Promise<void>((resolve) => { lockReported = resolve })
    const lockRelease = new Promise<void>((resolve) => { releaseLock = resolve })
    activeGateReleases.add(releaseLock)
    const gatedPrisma = new Proxy(prisma, {
      get(target, property, receiver) {
        if (property !== '$transaction') return Reflect.get(target, property, receiver)
        return async <T>(callback: (tx: typeof prisma) => Promise<T>) => {
          const transaction = target.$transaction(async (tx) => callback(new Proxy(tx, {
          get(transactionTarget, transactionProperty, transactionReceiver) {
            if (transactionProperty !== '$queryRaw') return Reflect.get(transactionTarget, transactionProperty, transactionReceiver)
            return async (...args: Parameters<typeof tx.$queryRaw>) => {
              lockReported()
              await lockRelease
              return tx.$queryRaw(...args)
            }
          },
          }) as typeof prisma))
          activeGateTransactions.add(transaction)
          void transaction.finally(() => activeGateTransactions.delete(transaction)).catch(() => undefined)
          return transaction
        }
      },
    }) as typeof prisma
    const running = createMaxTaskProcessor({ runtime: { prisma: gatedPrisma } as unknown as BackendRuntime, crypto })(task.payload)
    await lockEntered
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: owner.familyId, userId: owner.userId } }, data: { revokedAt: new Date() } })
    releaseLock()

    expect(await running).toBe('done')
    expect(await prisma.memory.count()).toBe(0)
    expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'denied' } })).toBe(1)
  })

  test('publishes one synthetic quick image with exact bytes and caption through private media', async () => {
    const user = await prisma.user.create({ data: { displayName: 'MAX image owner' } })
    await prisma.externalIdentity.create({ data: { userId: user.id, provider: 'max', subject: '77123' } })
    const family = await prisma.$transaction(async (tx) => {
      const created = await tx.family.create({ data: { ownerUserId: user.id, name: 'Image family', timezone: 'Europe/Moscow' } })
      await tx.familyMember.create({ data: { familyId: created.id, userId: user.id, role: 'full' } })
      return created
    })
    const child = await prisma.child.create({ data: { familyId: family.id, displayName: 'Image child' } })
    const storageRoot = `.max-image-${randomUUID()}`
    activeStorageRoots.add(storageRoot)
    const env = loadEnv({ DATABASE_URL: databaseUrl!, JWT_SECRET: '0123456789abcdef'.repeat(4), MAX_ENABLED: 'true', MAX_BOT_TOKEN: 'max:test-only-token',
      MAX_BOT_EXPECTED_USERNAME: 'OurMemoriesMaxBot', MAX_INBOX_ENCRYPTION_KEY: key, MAX_WEBHOOK_URL: 'https://api.example.test/webhooks/max', MAX_WEBHOOK_SECRET: webhookSecret,
      MAX_MINI_APP_URL: 'https://app.example.test', PRIVATE_STORAGE_LOCAL_ROOT: storageRoot })
    const privateStorage = createPrivateStorage(env)
    const runtime = { env, prisma, privateStorage } as unknown as BackendRuntime
    const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: '77123', recipientId: '900', messageId: 'max-image-one',
      occurredAt: '2026-09-15T10:00:00.000Z', text: 'image caption', attachments: [{ kind: 'image', providerAttachmentId: '1' }] }
    await accept(event)
    const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    const process = createMaxTaskProcessor({ runtime, crypto, api: {
      getMe: async () => ({ userId: 900, username: 'OurMemoriesMaxBot', isBot: true }), getSubscriptions: async () => [], createSubscription: async () => ({ success: true }), deleteSubscription: async () => ({ success: true }), sendMessage: async () => undefined,
      createVideoUpload: async () => ({ url: 'https://upload.example.test/video', token: 'upload-token' }), sendVideoMessage: async () => ({ messageId: 'unused' }),
      getMessage: async () => ({ messageId: event.messageId, senderId: event.senderId, recipientId: event.recipientId, attachments: [{ kind: 'image', providerAttachmentId: '1', url: 'https://i.oneme.ru/synthetic' }] }),
    }, media: createMediaService({ db: prisma, env, familyAccess: createPrismaFamilyAccess(prisma), storage: privateStorage.storage }), download: async () => ({ bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength }) })
    await expect(process(task.payload)).resolves.toBe('done')
    const memory = await prisma.memory.findUniqueOrThrow({ where: { id: source.plannedMemoryId }, include: { media: { include: { asset: true } } } })
    expect(memory).toMatchObject({ familyId: family.id, childId: child.id, kind: 'photo', body: 'image caption' })
    expect(memory.media).toHaveLength(1)
    expect(memory.media[0]!.asset).toMatchObject({ sourceKind: 'max', originalStatus: 'stored', sha256: createHash('sha256').update(pngFixture).digest('hex') })
    await prisma.mediaAsset.updateMany({ where: { sourceKind: 'max' }, data: { deletedAt: new Date() } })
    await rm(storageRoot, { recursive: true, force: true })
  })

  test('captures a native audio webhook once and exposes one voice Memory/feed attachment', async () => {
    const fixture = await imageFixture('77130', 'native-audio')
    let audio: Awaited<ReturnType<typeof oggVoiceFixture>> | undefined
    const raw = {
      update_type: 'message_created', timestamp: 1_757_844_000_010, message: {
        sender: { user_id: 77130 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 900 },
        body: { mid: 'max-native-audio-one', text: 'native audio caption', attachments: [{ type: 'audio', payload: { id: '987', token: 'transient-token', url: 'https://i.oneme.ru/audio-987' } }] },
      },
    }
    const body = JSON.stringify(raw)
    try {
      const generatedAudio = await oggVoiceFixture()
      audio = generatedAudio
      const first = await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      const duplicate = await webhook.request('/webhooks/max', { method: 'POST', headers, body })
      expect(first.status).toBe(200)
      expect(duplicate.status).toBe(200)
      expect(await prisma.maxInbox.count()).toBe(1)
      expect(await prisma.maxSource.count()).toBe(1)
      expect(await prisma.maxOutgoingResponse.count()).toBe(1)
      expect(await prisma.maxSourceAttachment.count()).toBe(1)
      const inbox = await prisma.maxInbox.findFirstOrThrow()
      expect(JSON.stringify(crypto.decrypt({ ciphertext: inbox.encryptedPayload, iv: inbox.encryptionIv, authTag: inbox.encryptionAuthTag }))).not.toContain('transient-token')

      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: 'max-native-audio-one' }, include: { attachments: true } })
      const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${source.inboxId}` } } })
      const event = normalizeMaxUpdate(raw)
      if (event.kind !== 'message_created') throw new Error('audio fixture did not normalize to a message')
      const process = createMaxTaskProcessor({
        runtime: fixture.runtime, crypto,
        api: fixture.api(event), media: fixture.media,
        download: async () => ({ bytes: generatedAudio.bytes, contentType: 'audio/ogg', contentLength: generatedAudio.bytes.byteLength }),
      })
      await expect(process(task.payload)).resolves.toBe('done')

      const memory = await prisma.memory.findUniqueOrThrow({ where: { id: source.plannedMemoryId }, include: { media: { include: { asset: true } } } })
      expect(memory).toMatchObject({ familyId: fixture.familyId, childId: fixture.childId, kind: 'voice', body: 'native audio caption' })
      expect(memory.media).toHaveLength(1)
      const asset = memory.media[0]!.asset
      expect(asset).toMatchObject({ sourceKind: 'max', mediaKind: 'voice', originalStatus: 'stored', verifiedMime: 'audio/ogg' })
      expect(await prisma.taskOutbox.count({ where: { type: 'media:prepare' } })).toBe(1)
      const prepareTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'media:prepare', dedupeKey: `media-prepare:${asset.id}` } } })
      await createMediaTasks({ prisma, privateStorage: { storage: fixture.storage }, env: fixture.env }).prepareAsset(prepareTask.payload as { mediaId: string })

      const feed = await new MemoryService(
        createPrismaFamilyAccess(prisma),
        new PrismaMemoryRepository(prisma, createPrismaIdempotencyExecutor(prisma)),
        { assertReadyForPublication: async () => undefined },
        'max-native-audio-feed-test-secret',
      ).list({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max-feed-test' } }, { limit: 20 })
      expect(feed.items).toContainEqual(expect.objectContaining({ id: memory.id, kind: 'voice', attachments: [expect.objectContaining({ id: asset.id, kind: 'voice' })] }))

      const mediaScope = { familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: `max:${source.id}` } }
      const original = await fixture.media.content(mediaScope, asset.id, 'original')
      expect(original).toMatchObject({ contentType: 'audio/ogg', contentLength: generatedAudio.bytes.byteLength })
      expect(new Uint8Array(await new Response(original.body).arrayBuffer())).toEqual(generatedAudio.bytes)
      const playback = await fixture.media.content(mediaScope, asset.id, 'playback')
      expect(playback.contentType).toBe('audio/mp4')
      expect(playback.contentLength).toBeGreaterThan(0)
    } finally {
      await audio?.cleanup()
      await fixture.cleanup()
    }
  })

  test('keeps recognized audio failure neutral instead of unsupported media', async () => {
    const fixture = await imageFixture('77131', 'native-audio-failure')
    const raw = {
      update_type: 'message_created', timestamp: 1_757_844_000_011, message: {
        sender: { user_id: 77131 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 900 },
        body: { mid: 'max-native-audio-failure', text: 'broken audio', attachments: [{ type: 'audio', payload: { id: '988', token: 'transient-token', url: 'https://i.oneme.ru/audio-988' } }] },
      },
    }
    try {
      const accepted = await webhook.request('/webhooks/max', { method: 'POST', headers, body: JSON.stringify(raw) })
      expect(accepted.status).toBe(200)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: 'max-native-audio-failure' } })
      const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${source.inboxId}` } } })
      const event = normalizeMaxUpdate(raw)
      if (event.kind !== 'message_created') throw new Error('audio fixture did not normalize to a message')
      await expect(createMaxTaskProcessor({
        runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media,
        download: async () => { throw new MaxMediaDownloadError() },
      })(task.payload)).resolves.toBe('done')
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.maxSource.count({ where: { status: 'denied' } })).toBe(1)
      expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'denied' } })).toBe(1)
      expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'unsupported_media' } })).toBe(0)
      expect((await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { inboxId: source.inboxId, kind: 'denied' } })).text).toBe('Не удалось сохранить это сообщение в memoLy.')
    } finally {
      await fixture.cleanup()
    }
  })

  test('publishes three quick images as one ordered photo Memory', async () => {
    const fixture = await imageFixture('77124', 'three-images')
    const attachments = ['1', '2', '3'].map((providerAttachmentId) => ({ kind: 'image' as const, providerAttachmentId }))
    const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: '77124', recipientId: '900', messageId: 'max-image-three', occurredAt: '2026-09-15T10:00:00.000Z', text: 'three images', attachments }
    await accept(event)
    const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: { orderBy: { position: 'asc' } } } })
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media, download: async () => ({ bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength }) })
    await expect(process(task.payload)).resolves.toBe('done')
    const memory = await prisma.memory.findUniqueOrThrow({ where: { id: source.plannedMemoryId }, include: { media: { orderBy: { position: 'asc' }, include: { asset: true } } } })
    expect(memory.kind).toBe('photo')
    expect(memory.media.map(({ mediaId }) => mediaId)).toEqual(source.attachments.map(({ plannedMediaId }) => plannedMediaId))
    expect(memory.media.every(({ asset }) => asset.sha256 === createHash('sha256').update(pngFixture).digest('hex'))).toBe(true)
    await fixture.cleanup()
  })

  test('resumes a ready deterministic asset after an attachment claim crash without downloading again', async () => {
    const fixture = await imageFixture('771241', 'resume-ready')
    const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: '771241', recipientId: '900', messageId: 'max-image-resume', occurredAt: '2026-09-15T10:00:00.000Z', text: 'resume', attachments: [{ kind: 'image', providerAttachmentId: '1' }] }
    await accept(event)
    const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: true } })
    await fixture.media.ingestTrustedPhoto({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: `max:${source.id}` } }, { assetId: source.attachments[0]!.plannedMediaId, sourceKind: 'max', bytes: pngFixture })
    await prisma.maxSourceAttachment.update({ where: { id: source.attachments[0]!.id }, data: { status: 'processing', claimToken: randomUUID(), claimUntil: new Date(Date.now() - 1_000) } })
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    let downloads = 0
    const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media, download: async () => { downloads += 1; return { bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength } } })
    await expect(process(task.payload)).resolves.toBe('done')
    expect(downloads).toBe(0)
    expect(await prisma.memory.count()).toBe(1)
    await fixture.cleanup()
  })

  test('publishes one file attachment from octet-stream bytes with the exact SHA', async () => {
    const fixture = await imageFixture('77125', 'file-image')
    const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: '77125', recipientId: '900', messageId: 'max-image-file', occurredAt: '2026-09-15T10:00:00.000Z', text: 'file caption', attachments: [{ kind: 'file', providerAttachmentId: 'payload-file-1', filename: 'photo.png', declaredSize: pngFixture.byteLength }] }
    await accept(event)
    const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media, download: async () => ({ bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength }) })
    await expect(process(task.payload)).resolves.toBe('done')
    const memory = await prisma.memory.findUniqueOrThrow({ where: { id: source.plannedMemoryId }, include: { media: { include: { asset: true } } } })
    expect(memory).toMatchObject({ kind: 'photo', body: 'file caption' })
    expect(memory.media[0]!.asset).toMatchObject({ sha256: createHash('sha256').update(pngFixture).digest('hex'), byteSize: BigInt(pngFixture.byteLength) })
    await fixture.cleanup()
  })

  test('keeps two separate file messages as separate Memories', async () => {
    const fixture = await imageFixture('77126', 'two-files')
    for (const [index, body] of ['first file', 'second file'].entries()) {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: '77126', recipientId: '900', messageId: `max-image-file-${index}`, occurredAt: `2026-09-15T10:0${index}:00.000Z`, text: body, attachments: [{ kind: 'file', providerAttachmentId: `payload-file-${index}`, filename: 'photo.png', declaredSize: pngFixture.byteLength }] }
      await accept(event)
      const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
      await createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media, download: async () => ({ bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength }) })(task.payload)
      await prisma.taskOutbox.deleteMany({ where: { type: 'max:process' } })
    }
    expect(await prisma.memory.count()).toBe(2)
    expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max', originalStatus: 'stored' } })).toBe(2)
    await fixture.cleanup()
  })

  test('retains an encrypted retryable inbox after a transient third-image failure and reuses first assets', async () => {
    const fixture = await imageFixture('77127', 'transient-third')
    const attachments = ['1', '2', '3'].map((providerAttachmentId) => ({ kind: 'image' as const, providerAttachmentId }))
    const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: '77127', recipientId: '900', messageId: 'max-image-transient', occurredAt: '2026-09-15T10:00:00.000Z', text: 'retry me', attachments }
    await accept(event)
    const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    const calls = new Map<string, number>()
    const download = async (url: string) => { calls.set(url, (calls.get(url) ?? 0) + 1); if (url.endsWith('/3')) throw new MaxProviderError(); return { bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength } }
    const first = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media, download })
    await expect(first(task.payload)).rejects.toBeInstanceOf(MaxProviderError)
    expect(await prisma.memory.count()).toBe(0)
    expect((await prisma.maxInbox.findUniqueOrThrow({ where: { id: source.inboxId } })).encryptedPayload.byteLength).toBeGreaterThan(0)
    const retryDownload = async (url: string) => { calls.set(url, (calls.get(url) ?? 0) + 1); return { bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength } }
    const retry = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media, download: retryDownload })
    await expect(retry(task.payload)).resolves.toBe('done')
    expect(calls).toEqual(new Map([['https://i.oneme.ru/1', 1], ['https://i.oneme.ru/2', 1], ['https://i.oneme.ru/3', 2]]))
    expect(await prisma.memory.count()).toBe(1)
    await fixture.cleanup()
  })

  test('permanent validation failure on a later image leaves no Memory and cleans partial media', async () => {
    const fixture = await imageFixture('77128', 'permanent-third')
    const attachments = ['1', '2', '3'].map((providerAttachmentId) => ({ kind: 'image' as const, providerAttachmentId }))
    const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: '77128', recipientId: '900', messageId: 'max-image-invalid', occurredAt: '2026-09-15T10:00:00.000Z', text: 'invalid later', attachments }
    await accept(event)
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media, download: async (url) => { if (url.endsWith('/3')) throw new MaxMediaDownloadError(); return { bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength } } })
    await expect(process(task.payload)).resolves.toBe('done')
    expect(await prisma.memory.count()).toBe(0)
    expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max', deletedAt: { not: null } } })).toBe(2)
    expect(await prisma.taskOutbox.count({ where: { type: 'media:delete' } })).toBe(2)
    await fixture.cleanup()
  })

  test('ten separate processor instances download each attachment once and publish once', async () => {
    const fixture = await imageFixture('77129', 'concurrent-processors')
    const attachments = ['1', '2'].map((providerAttachmentId) => ({ kind: 'image' as const, providerAttachmentId }))
    const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: '77129', recipientId: '900', messageId: 'max-image-concurrent', occurredAt: '2026-09-15T10:00:00.000Z', text: 'concurrent', attachments }
    await accept(event)
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    const calls = new Map<string, number>()
    let releaseDownloads!: () => void
    let firstDownloadStarted!: () => void
    const downloadGate = new Promise<void>((resolve) => { releaseDownloads = resolve })
    const downloadStarted = new Promise<void>((resolve) => { firstDownloadStarted = resolve })
    const download = async (url: string) => {
      calls.set(url, (calls.get(url) ?? 0) + 1)
      firstDownloadStarted()
      await downloadGate
      return { bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength }
    }
    const processors = Array.from({ length: 10 }, () => createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media, download }))
    const processing = Promise.all(processors.map((process) => process(task.payload)))
    try {
      await downloadStarted
      releaseDownloads()
      await processing
    } finally {
      releaseDownloads()
    }
    expect(calls).toEqual(new Map([['https://i.oneme.ru/1', 1], ['https://i.oneme.ru/2', 1]]))
    expect(await prisma.memory.count()).toBe(1)
    expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max' } })).toBe(2)
    expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'saved' } })).toBe(1)
    await fixture.cleanup()
  })

  test('cleanup-first row locking makes publication fail without a Memory', async () => {
    const fixture = await imageFixture('77130', 'cleanup-first')
    let cleanupGate: ReturnType<typeof transactionQueryGate> | undefined
    let cleanup: Promise<unknown> | undefined
    let publication: Promise<unknown> | undefined
    let publisherPrisma: ReturnType<typeof createPrisma> | undefined
    try {
      const asset = await prisma.mediaAsset.create({ data: { familyId: fixture.familyId, uploaderId: fixture.userId, sourceKind: 'max', purpose: 'memory', mediaKind: 'photo', originalKey: `media-originals/${randomUUID()}`, declaredMime: 'image/png', byteSize: BigInt(pngFixture.byteLength), originalStatus: 'stored', verifiedMime: 'image/png', sha256: createHash('sha256').update(pngFixture).digest('hex') } })
      cleanupGate = transactionQueryGate(prisma)
      const cleanupMedia = createMediaService({ db: cleanupGate.db, env: fixture.env, familyAccess: createPrismaFamilyAccess(prisma), storage: fixture.storage })
      cleanup = cleanupMedia.discardTrustedSourceAssets({ sourceKind: 'max', assetIds: [asset.id], now: new Date() })
      await waitForGate(cleanupGate, 'cleanup-first')
      publisherPrisma = createPrisma(databaseUrl!)
      const publisher = createSourceMemoryPublisher(publisherPrisma, createPrismaFamilyAccess(publisherPrisma))
      publication = publisher.publish({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max:lock' } }, { id: randomUUID(), childId: fixture.childId, kind: 'photo', body: '', occurredAt: new Date(), mediaIds: [asset.id] })
      cleanupGate.release()
      await cleanup
      await expect(publication).rejects.toThrow()
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.taskOutbox.count({ where: { type: 'media:delete' } })).toBe(1)
    } finally {
      cleanupGate?.release()
      await Promise.allSettled([cleanup, publication].filter((value): value is Promise<unknown> => value !== undefined))
      await publisherPrisma?.$disconnect()
      await fixture.cleanup()
    }
  })

  test('publication-first row locking makes cleanup skip the attached asset', async () => {
    const fixture = await imageFixture('77131', 'publication-first')
    let publicationGate: ReturnType<typeof transactionQueryGate> | undefined
    let publication: Promise<unknown> | undefined
    let cleanup: Promise<unknown> | undefined
    try {
      const asset = await prisma.mediaAsset.create({ data: { familyId: fixture.familyId, uploaderId: fixture.userId, sourceKind: 'max', purpose: 'memory', mediaKind: 'photo', originalKey: `media-originals/${randomUUID()}`, declaredMime: 'image/png', byteSize: BigInt(pngFixture.byteLength), originalStatus: 'stored', verifiedMime: 'image/png', sha256: createHash('sha256').update(pngFixture).digest('hex') } })
      const memoryId = randomUUID()
      publicationGate = transactionQueryGate(prisma, 2)
      const publisher = createSourceMemoryPublisher(publicationGate.db, createPrismaFamilyAccess(prisma))
      publication = publisher.publish({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max:lock' } }, { id: memoryId, childId: fixture.childId, kind: 'photo', body: '', occurredAt: new Date(), mediaIds: [asset.id] })
      await waitForGate(publicationGate, 'publication-first')
      cleanup = fixture.media.discardTrustedSourceAssets({ sourceKind: 'max', assetIds: [asset.id], now: new Date() })
      publicationGate.release()
      await publication
      await cleanup
      expect(await prisma.memory.count({ where: { id: memoryId } })).toBe(1)
      expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).deletedAt).toBeNull()
      expect(await prisma.taskOutbox.count({ where: { type: 'media:delete' } })).toBe(0)
    } finally {
      publicationGate?.release()
      await Promise.allSettled([publication, cleanup].filter((value): value is Promise<unknown> => value !== undefined))
      await fixture.cleanup()
    }
  })

  test('lost publication cleans staged source media after a competing terminal transition', async () => {
    const fixture = await imageFixture('77140', 'lost-publication-cleanup')
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77140', recipientId: '900', messageId: 'max-image-lost-publication',
        occurredAt: '2026-09-15T10:00:00.000Z', text: 'lost race', attachments: [{ kind: 'image', providerAttachmentId: '1' }],
      }
      await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
      const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
      const gate = transactionQueryGate(prisma, 6, true)
      const process = createMaxTaskProcessor({
        runtime: { ...fixture.runtime, prisma: gate.db } as unknown as BackendRuntime,
        crypto, api: fixture.api(event), media: fixture.media,
        download: async () => ({ bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength }),
      })
      const running = process(task.payload)
      await waitForGate(gate, 'lost-publication')
      await prisma.maxSource.update({ where: { id: source.id }, data: { status: 'denied', rejectionCode: 'denied' } })
      gate.release()
      await expect(running).resolves.toBe('skipped')
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max', deletedAt: { not: null } } })).toBe(1)
      expect(await prisma.taskOutbox.count({ where: { type: 'media:delete' } })).toBe(1)
      expect((await prisma.family.findUniqueOrThrow({ where: { id: fixture.familyId } })).storageReservedBytes).toBe(0n)
    } finally {
      await fixture.cleanup()
    }
  })

  test('retrying a terminal source retries failed staged-media cleanup without published-source deletion', async () => {
    const fixture = await imageFixture('77142', 'terminal-cleanup-retry')
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77142', recipientId: '900', messageId: 'max-image-terminal-cleanup-retry',
        occurredAt: '2026-09-15T10:00:00.000Z', text: 'cleanup retry', attachments: [{ kind: 'image', providerAttachmentId: '1' }],
      }
      await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: true } })
      const attachment = source.attachments[0]!
      const bytes = BigInt(pngFixture.byteLength)
      const uploadId = randomUUID()
      await prisma.mediaAsset.create({ data: {
        id: attachment.plannedMediaId, familyId: fixture.familyId, uploaderId: fixture.userId, sourceKind: 'max', purpose: 'memory', mediaKind: 'photo',
        originalKey: `media-originals/${attachment.plannedMediaId}`, declaredMime: 'image/png', byteSize: bytes,
      } })
      await prisma.uploadReservation.create({ data: {
        id: uploadId, familyId: fixture.familyId, userId: fixture.userId, mediaId: attachment.plannedMediaId, bytes,
        expiresAt: new Date(Date.now() + 60_000),
      } })
      await prisma.family.update({ where: { id: fixture.familyId }, data: { storageReservedBytes: bytes } })
      await prisma.maxSource.update({ where: { id: source.id }, data: { status: 'denied', rejectionCode: 'denied' } })
      await prisma.maxInbox.update({ where: { id: source.inboxId }, data: {
        status: 'processed', processedAt: new Date(), encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0),
      } })
      const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
      let failCleanup = true
      const media = {
        discardTrustedSourceAssets: async (input: Parameters<typeof fixture.media.discardTrustedSourceAssets>[0]) => {
          if (failCleanup) { failCleanup = false; throw new Error('synthetic cleanup outage') }
          return fixture.media.discardTrustedSourceAssets(input)
        },
      } as unknown as ReturnType<typeof createMediaService>
      const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media })
      await expect(process(task.payload)).rejects.toThrow('synthetic cleanup outage')
      expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: attachment.plannedMediaId } })).deletedAt).toBeNull()
      await expect(process(task.payload)).resolves.toBe('skipped')
      const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: attachment.plannedMediaId } })
      const reservation = await prisma.uploadReservation.findUniqueOrThrow({ where: { id: uploadId } })
      expect(asset.originalStatus).toBe('failed')
      expect(asset.deletedAt).not.toBeNull()
      expect(reservation.releasedAt).not.toBeNull()
      expect((await prisma.family.findUniqueOrThrow({ where: { id: fixture.familyId } })).storageReservedBytes).toBe(0n)
      expect(await prisma.memory.count()).toBe(0)
    } finally {
      await fixture.cleanup()
    }
  })

  test('pending cleanup and finalization overlap with Family then MediaAsset lock order', async () => {
    const fixture = await imageFixture('77141', 'pending-lock-order')
    let finalizeGate: ReturnType<typeof transactionQueryGate> | undefined
    let finalizing: Promise<unknown> | undefined
    let cleaning: Promise<unknown> | undefined
    try {
      const assetId = randomUUID()
      const uploadId = randomUUID()
      const objectKey = `media-originals/${assetId}`
      const bytes = BigInt(pngFixture.byteLength)
      await prisma.mediaAsset.create({ data: {
        id: assetId, familyId: fixture.familyId, uploaderId: fixture.userId, sourceKind: 'max', purpose: 'memory', mediaKind: 'photo',
        originalKey: objectKey, declaredMime: 'image/png', byteSize: bytes,
      } })
      await prisma.uploadReservation.create({ data: {
        id: uploadId, familyId: fixture.familyId, userId: fixture.userId, mediaId: assetId, bytes,
        expiresAt: new Date(Date.now() + 60_000),
      } })
      await prisma.family.update({ where: { id: fixture.familyId }, data: { storageReservedBytes: bytes } })
      await fixture.storage.writeObject({ key: objectKey, body: new Blob([pngFixture]).stream(), contentLength: pngFixture.byteLength, contentType: 'image/png' })
      const scope = { familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max:pending-lock' } }
      finalizeGate = transactionQueryGate(prisma, 1, true)
      const finalizingMedia = createMediaService({ db: finalizeGate.db, env: fixture.env, familyAccess: createPrismaFamilyAccess(prisma), storage: fixture.storage })
      finalizing = finalizingMedia.finalize(scope, uploadId)
      await waitForGate(finalizeGate, 'pending-finalization')
      cleaning = fixture.media.discardTrustedSourceAssets({ sourceKind: 'max', assetIds: [assetId], now: new Date() })
      await waitForDatabaseLockWait(lockMonitor)
      finalizeGate.release()
      const overlap = await Promise.race([
        Promise.allSettled([finalizing, cleaning]),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('pending cleanup/finalization deadlock')), 5_000)),
      ])
      expect(overlap).toBeDefined()
      expect(overlap[1]!.status).toBe('fulfilled')
      if (overlap[0]!.status === 'rejected') expect(overlap[0]!.reason).toMatchObject({ kind: 'upload_expired' })
      const reservation = await prisma.uploadReservation.findUniqueOrThrow({ where: { id: uploadId } })
      const completed = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: assetId } })
      expect(reservation.releasedAt).not.toBeNull()
      expect(completed.deletedAt).not.toBeNull()
      expect(['failed', 'stored']).toContain(completed.originalStatus)
      expect((await prisma.family.findUniqueOrThrow({ where: { id: fixture.familyId } })).storageReservedBytes).toBe(0n)
      if (completed.originalStatus === 'stored') await createMediaTasks({ prisma, privateStorage: fixture.runtime.privateStorage, env: fixture.env }).deleteAsset({ mediaId: assetId })
      expect((await prisma.family.findUniqueOrThrow({ where: { id: fixture.familyId } })).storageUsedBytes).toBe(0n)
    } finally {
      finalizeGate?.release()
      await Promise.allSettled([finalizing, cleaning].filter((value): value is Promise<unknown> => value !== undefined))
      await fixture.cleanup()
    }
  })

  test('media deletion locks Family before MediaAsset and rereads the current row', async () => {
    const fixture = await imageFixture('77143', 'delete-lock-order')
    try {
      const asset = await prisma.mediaAsset.create({ data: {
        familyId: fixture.familyId, uploaderId: fixture.userId, sourceKind: 'max', purpose: 'memory', mediaKind: 'photo',
        originalKey: `media-originals/${randomUUID()}`, declaredMime: 'image/png', byteSize: BigInt(pngFixture.byteLength),
        originalStatus: 'stored', verifiedMime: 'image/png', sha256: createHash('sha256').update(pngFixture).digest('hex'), deletedAt: new Date(),
      } })
      await prisma.family.update({ where: { id: fixture.familyId }, data: { storageUsedBytes: BigInt(pngFixture.byteLength) } })
      await fixture.storage.writeObject({ key: asset.originalKey, body: new Blob([pngFixture]).stream(), contentLength: pngFixture.byteLength, contentType: 'image/png' })
      const gate = transactionQueryGate(prisma)
      const deleting = createMediaTasks({ prisma: gate.db, privateStorage: fixture.runtime.privateStorage, env: fixture.env }).deleteAsset({ mediaId: asset.id })
      const locked = await Promise.race([
        gate.locked.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
      ])
      gate.release()
      await deleting
      expect(locked).toBe(true)
      expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).storageDeletedAt).not.toBeNull()
      expect((await prisma.family.findUniqueOrThrow({ where: { id: fixture.familyId } })).storageUsedBytes).toBe(0n)
    } finally {
      await fixture.cleanup()
    }
  })

  test('media deletion removes deterministic photo derivatives even without variant rows', async () => {
    const fixture = await imageFixture('77144', 'orphaned-photo-derivatives')
    try {
      const asset = await prisma.mediaAsset.create({ data: {
        familyId: fixture.familyId, uploaderId: fixture.userId, sourceKind: 'max', purpose: 'memory', mediaKind: 'photo',
        originalKey: `media-originals/${randomUUID()}`, declaredMime: 'image/png', byteSize: BigInt(pngFixture.byteLength),
        originalStatus: 'stored', verifiedMime: 'image/png', sha256: createHash('sha256').update(pngFixture).digest('hex'), deletedAt: new Date(),
      } })
      const derivativeKeys = [asset.originalKey, asset.originalKey.replace('media-originals/', 'media-display/'), asset.originalKey.replace('media-originals/', 'media-preview/')]
      await prisma.family.update({ where: { id: fixture.familyId }, data: { storageUsedBytes: BigInt(pngFixture.byteLength) } })
      for (const key of derivativeKeys) await fixture.storage.writeObject({ key, body: new Blob([pngFixture]).stream(), contentLength: pngFixture.byteLength, contentType: 'image/png' })
      const tasks = createMediaTasks({ prisma, privateStorage: fixture.runtime.privateStorage, env: fixture.env })
      await tasks.deleteAsset({ mediaId: asset.id })
      for (const key of derivativeKeys) expect(await fixture.storage.headObject(key)).toBeNull()
      expect((await prisma.family.findUniqueOrThrow({ where: { id: fixture.familyId } })).storageUsedBytes).toBe(0n)
      await tasks.deleteAsset({ mediaId: asset.id })
      expect((await prisma.family.findUniqueOrThrow({ where: { id: fixture.familyId } })).storageUsedBytes).toBe(0n)
    } finally {
      await fixture.cleanup()
    }
  })

  test('image response delivery failure leaves publication durable and does not rerun processing', async () => {
    const fixture = await imageFixture('77132', 'delivery-independent')
    const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: '77132', recipientId: '900', messageId: 'max-image-delivery', occurredAt: '2026-09-15T10:00:00.000Z', text: 'delivery later', attachments: [{ kind: 'image', providerAttachmentId: '1' }] }
    await accept(event)
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    let downloads = 0
    const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: fixture.api(event), media: fixture.media, download: async () => { downloads += 1; return { bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength } } })
    await expect(process(task.payload)).resolves.toBe('done')
    const response = await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { kind: 'saved' } })
    const delivery = createMaxResponseDelivery({ prisma, api: { ...fixture.api(event), sendMessage: async () => { throw new Error('synthetic response outage') } } })
    await expect(delivery({ responseId: response.id })).rejects.toThrow('synthetic response outage')
    await expect(process(task.payload)).resolves.toBe('skipped')
    expect(downloads).toBe(1)
    expect(await prisma.memory.count()).toBe(1)
    expect((await prisma.maxSource.findFirstOrThrow()).status).toBe('published')
    await fixture.cleanup()
  })

  test('publishes one MAX video reference without private media and makes retries idempotent', async () => {
    const fixture = await imageFixture('77145', 'video-reference')
    let foreignFixture: Awaited<ReturnType<typeof imageFixture>> | undefined
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77145', recipientId: '900', messageId: 'max-video-one',
        occurredAt: '2026-09-15T10:00:00.000Z', text: 'video caption',
        attachments: [{ kind: 'video', providerAttachmentId: '123', durationSeconds: 7, width: 1280, height: 720 }],
      }
      await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
      const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
      let resolverCalls = 0
      const api = { ...fixture.api(event), getVideo: async () => {
        resolverCalls += 1
        return { width: null, height: null, durationMs: 7000, renditions: [{ url: 'https://maxvd123.okcdn.ru/3f8e5c?sig=opaque', width: 1280, height: 720, contentLength: 12 }] }
      } }
      const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api })
      await expect(process(task.payload)).resolves.toBe('done')
      const memory = await prisma.memory.findUniqueOrThrow({ where: { id: source.plannedMemoryId } })
      const reference = await prisma.maxVideoReference.findFirstOrThrow({ where: { memoryId: memory.id } })
      expect(memory).toMatchObject({ familyId: fixture.familyId, childId: fixture.childId, kind: 'video', body: 'video caption', status: 'published' })
      expect(reference).toMatchObject({ sourceId: source.id, memoryId: memory.id, familyId: fixture.familyId, attachmentPosition: 0, providerAttachmentId: '123', width: 1280, height: 720, durationMs: 7000 })
      expect(await prisma.mediaAsset.count()).toBe(0)
      expect(await prisma.memoryMedia.count()).toBe(0)
      expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'saved' } })).toBe(1)

      const posterTask = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: {
        type: 'max:video-poster', dedupeKey: `max-video-poster:${reference.id}`,
      } } })
      expect(posterTask.payload).toEqual({ referenceId: reference.id })
      const posterProcessor = createMaxVideoPosterProcessor({ prisma, familyAccess: createPrismaFamilyAccess(prisma),
        api: { ...api, getVideo: async () => ({ width: 1280, height: 720, durationMs: 7000,
          thumbnailUrl: 'https://pimg.mycdn.me/synthetic-poster.jpg?sig=opaque', renditions: [] }) },
        media: fixture.media, download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }),
      })
      await expect(posterProcessor(posterTask.payload)).resolves.toBe('done')
      await expect(posterProcessor(posterTask.payload)).resolves.toBe('done')
      const persistedReference = await prisma.maxVideoReference.findUniqueOrThrow({ where: { id: reference.id }, include: { thumbnailMedia: { include: { variants: true } } } })
      expect(persistedReference.thumbnailMedia).toMatchObject({ originalStatus: 'stored', renditionStatus: 'ready', deletedAt: null })
      expect(persistedReference.thumbnailMedia!.variants.map(({ variant }) => variant)).toContain('display')
      expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max' } })).toBe(1)
      const scope = { familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max-poster-check' } }
      const memoryRepository = new PrismaMemoryRepository(prisma, createPrismaIdempotencyExecutor(prisma))
      const memoryDto = await memoryRepository.get(scope, memory.id)
      expect(memoryDto.attachments[0]).toMatchObject({ posterState: 'ready', posterPath: `/api/v1/families/${fixture.familyId}/media/${persistedReference.thumbnailMedia!.id}/content?variant=display` })
      const privatePoster = await fixture.media.content(scope, persistedReference.thumbnailMedia!.id, 'display')
      const persistedPosterBytes = new Uint8Array(await new Response(privatePoster.body).arrayBuffer())
      expect(new TextDecoder().decode(persistedPosterBytes.slice(0, 4))).toBe('RIFF')
      expect(new TextDecoder().decode(persistedPosterBytes.slice(8, 12))).toBe('WEBP')
      const viewer = await prisma.user.create({ data: { displayName: 'Synthetic poster viewer' } })
      await prisma.familyMember.create({ data: { familyId: fixture.familyId, userId: viewer.id, role: 'viewer' } })
      const viewerPoster = await fixture.media.content({ familyId: fixture.familyId, principal: { userId: viewer.id, sessionId: 'poster-viewer' } }, persistedReference.thumbnailMedia!.id, 'display')
      expect(new Uint8Array(await new Response(viewerPoster.body).arrayBuffer())).toEqual(persistedPosterBytes)
      foreignFixture = await imageFixture('77299', 'foreign-poster')
      await expect(foreignFixture.media.content({ familyId: foreignFixture.familyId,
        principal: { userId: foreignFixture.userId, sessionId: 'foreign-poster' } }, persistedReference.thumbnailMedia!.id, 'display'))
        .rejects.toMatchObject({ kind: 'not_found' })
      await runBackgroundJob('media:pending:cleanup', fixture.runtime, new Date(Date.now() + 25 * 60 * 60 * 1_000))
      expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: persistedReference.thumbnailMedia!.id } })).deletedAt).toBeNull()
      await memoryRepository.delete(scope, memory.id, memory.version, new Date())
      expect((await prisma.mediaAsset.findUniqueOrThrow({ where: { id: persistedReference.thumbnailMedia!.id } })).deletedAt).not.toBeNull()
      await expect(fixture.media.content(scope, persistedReference.thumbnailMedia!.id, 'display')).rejects.toMatchObject({ kind: 'not_found' })
      expect(await prisma.taskOutbox.count({ where: { type: 'media:delete', dedupeKey: `media-delete:${persistedReference.thumbnailMedia!.id}` } })).toBe(1)

      await expect(process(task.payload)).resolves.toBe('skipped')
      expect(resolverCalls).toBe(1)
      expect(await prisma.memory.count()).toBe(1)
      expect(await prisma.maxVideoReference.count()).toBe(1)
      expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'saved' } })).toBe(1)
    } finally { await foreignFixture?.cleanup(); await fixture.cleanup() }
  })

  test('publishes alternating photos and videos as one ordered Memory of photos and MAX references', async () => {
    const fixture = await imageFixture('77150', 'mixed-four')
    try {
      await prisma.family.update({ where: { id: fixture.familyId }, data: { unreadTrackingActivatedAt: new Date('2026-09-14T00:00:00.000Z') } })
      const viewer = await prisma.user.create({ data: { displayName: 'Synthetic family viewer' } })
      await prisma.familyMember.create({ data: { familyId: fixture.familyId, userId: viewer.id, role: 'viewer', unreadBaselineOrdinal: 0n } })
      const memories = new MemoryService(
        createPrismaFamilyAccess(prisma),
        new PrismaMemoryRepository(prisma, createPrismaIdempotencyExecutor(prisma)),
        { assertReadyForPublication: async () => undefined },
        'max-mixed-feed-test-secret',
      )
      const viewerScope = { familyId: fixture.familyId, principal: { userId: viewer.id, sessionId: 'max-mixed-viewer' } }
      const authorScope = { familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max-mixed-author' } }
      const attachments: NonNullable<Extract<MaxInboundEvent, { kind: 'message_created' }>['attachments']> = [
        { kind: 'image', providerAttachmentId: '11' },
        { kind: 'video', providerAttachmentId: '22', durationSeconds: 1, width: 320, height: 240 },
        { kind: 'image', providerAttachmentId: '33' },
        { kind: 'video', providerAttachmentId: '44', durationSeconds: 1, width: 320, height: 240 },
      ]
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77150', recipientId: '900', messageId: 'max-mixed-four',
        occurredAt: '2023-07-14T18:43:00.123Z', text: 'one mixed caption', attachments,
      }
      const accepted = await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: true } })
      expect(source.attachments.sort((a, b) => a.position - b.position).map(({ position, providerKind, providerAttachmentId }) => ({ position, providerKind, providerAttachmentId }))).toEqual([
        { position: 0, providerKind: 'image', providerAttachmentId: '11' },
        { position: 1, providerKind: 'video', providerAttachmentId: '22' },
        { position: 2, providerKind: 'image', providerAttachmentId: '33' },
        { position: 3, providerKind: 'video', providerAttachmentId: '44' },
      ])
      const api = { ...fixture.api(event), getVideo: async () => ({ width: 320, height: 240, durationMs: 1000,
        renditions: [{ url: 'https://maxvd123.okcdn.ru/fixture?sig=private', width: 320, height: 240, contentLength: 12 }] }) }
      let videoDownloads = 0
      const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api, media: fixture.media,
        download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }),
        videoDownload: async () => { videoDownloads += 1; throw new Error('MAX video bytes must not be downloaded') },
      })
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('done')
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: source.id }, include: { attachments: true } })).toMatchObject({ status: 'published' })
      const memory = await prisma.memory.findUniqueOrThrow({ where: { id: source.plannedMemoryId }, include: { media: { orderBy: { position: 'asc' }, include: { asset: true } } } })
      expect(memory).toMatchObject({ kind: 'media', status: 'published', body: 'one mixed caption', familyId: fixture.familyId, childId: fixture.childId,
        occurredAt: new Date(event.occurredAt), sourcePublishedAt: new Date(event.occurredAt) })
      expect(memory.firstPublishedAt).toBeInstanceOf(Date)
      expect(typeof memory.firstPublishedOrdinal).toBe('bigint')
      expect(memory.media.map(({ position, asset }) => ({ position, kind: asset.mediaKind }))).toEqual([
        { position: 0, kind: 'photo' }, { position: 2, kind: 'photo' },
      ])
      const references = await prisma.maxVideoReference.findMany({ where: { sourceId: source.id }, orderBy: { attachmentPosition: 'asc' } })
      expect(references.map(({ attachmentPosition, providerAttachmentId }) => ({ attachmentPosition, providerAttachmentId }))).toEqual([
        { attachmentPosition: 1, providerAttachmentId: '22' }, { attachmentPosition: 3, providerAttachmentId: '44' },
      ])
      expect(memory.firstPublishedAt!.getTime()).toBeGreaterThan(new Date(event.occurredAt).getTime())
      const feed = await memories.list(viewerScope, { limit: 20 })
      expect(feed.items).toHaveLength(1)
      expect(feed.items[0]).toMatchObject({
        id: source.plannedMemoryId, familyId: fixture.familyId, childId: fixture.childId,
        author: { id: fixture.userId, name: 'MAX mixed-four' }, kind: 'media', body: event.text,
        occurredAt: event.occurredAt, sourcePublishedAt: event.occurredAt,
        firstPublishedAt: memory.firstPublishedAt!.toISOString(),
        likes: { count: 0, likedByMe: false },
        capabilities: { edit: false, delete: false, like: true },
      })
      expect(feed.items[0]!.attachments.map(({ id, kind }) => ({ id, kind }))).toEqual([
        { id: memory.media[0]!.mediaId, kind: 'photo' }, { id: references[0]!.id, kind: 'video' },
        { id: memory.media[1]!.mediaId, kind: 'photo' }, { id: references[1]!.id, kind: 'video' },
      ])
      const unread = await memories.list(viewerScope, { limit: 20, unreadOnly: true })
      expect(unread.items.map(({ id }) => id)).toEqual([source.plannedMemoryId])
      expect((await prisma.family.findUniqueOrThrow({ where: { id: fixture.familyId } })).publicationOrdinal).toBe(1n)
      expect(await prisma.maxVideoReference.count()).toBe(2)
      expect(await prisma.memory.count()).toBe(1)
      await expect(accept(event)).resolves.toMatchObject({ duplicate: true })
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('skipped')
      expect(await prisma.maxSource.count({ where: { messageId: event.messageId } })).toBe(1)
      expect(await prisma.memory.count()).toBe(1)
      expect(await prisma.memoryMedia.count({ where: { memoryId: memory.id } })).toBe(2)
      expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max' } })).toBe(2)
      expect(videoDownloads).toBe(0)
      expect((await memories.list(viewerScope, { limit: 20, unreadOnly: true })).items.map(({ id }) => id)).toEqual([memory.id])
      await memories.markSeen(viewerScope, { memoryIds: [memory.id], expectedMembershipEpoch: 1 })
      await memories.markSeen(viewerScope, { memoryIds: [memory.id], expectedMembershipEpoch: 1 })
      expect(await prisma.memorySeen.count({ where: { memoryId: memory.id, userId: viewer.id } })).toBe(1)
      expect((await memories.list(viewerScope, { limit: 20, unreadOnly: true })).items).toHaveLength(0)
      const liked = await memories.setLike(viewerScope, memory.id, true)
      expect(liked).toEqual({ count: 1, likedByMe: true })
      expect((await memories.get(viewerScope, memory.id)).likes).toEqual({ count: 1, likedByMe: true })
      const editedOccurredAt = '2024-02-03T12:34:56.789Z'
      const edited = await memories.update(authorScope, memory.id, {
        body: 'one mixed caption', occurredAt: editedOccurredAt, expectedVersion: memory.version,
      })
      expect(edited).toMatchObject({ id: memory.id, occurredAt: editedOccurredAt,
        sourcePublishedAt: event.occurredAt, firstPublishedAt: memory.firstPublishedAt!.toISOString() })
      expect(edited.attachments.map(({ id }) => id)).toEqual(feed.items[0]!.attachments.map(({ id }) => id))
      expect((await memories.list(viewerScope, { limit: 20, unreadOnly: true })).items).toHaveLength(0)
      expect(await prisma.memory.findUniqueOrThrow({ where: { id: memory.id }, select: { firstPublishedAt: true, firstPublishedOrdinal: true, sourcePublishedAt: true } })).toEqual({
        firstPublishedAt: memory.firstPublishedAt, firstPublishedOrdinal: memory.firstPublishedOrdinal, sourcePublishedAt: memory.sourcePublishedAt,
      })
    } finally { await fixture.cleanup() }
  })

  test('publishes MAX video batches and mixed orders at exact positions without storing video bytes', async () => {
    const fixture = await imageFixture('77160', 'video-reference-batches')
    const video = (id: string, width = 320) => ({ kind: 'video' as const, providerAttachmentId: id,
      durationSeconds: 1, width, height: width === 3840 ? 2160 : 240 })
    const photo = (id: string) => ({ kind: 'image' as const, providerAttachmentId: id })
    const cases = [
      { id: 'two-videos', attachments: [video('v1'), video('v2')] },
      { id: 'four-videos', attachments: [video('v3', 3840), video('v4'), video('v5'), video('v6')], concurrent: true },
      { id: 'photo-video-photo', attachments: [photo('p1'), video('v7'), photo('p2')] },
      { id: 'video-photo-video', attachments: [video('v8'), photo('p3'), video('v9')] },
    ] satisfies Array<{ id: string; attachments: NonNullable<Extract<MaxInboundEvent, { kind: 'message_created' }>['attachments']>; concurrent?: boolean }>
    try {
      for (const scenario of cases) {
        const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
          kind: 'message_created', senderId: '77160', recipientId: '900', messageId: `max-${scenario.id}`,
          occurredAt: '2023-07-14T18:43:00.123Z', text: scenario.id, attachments: scenario.attachments,
        }
        const accepted = await accept(event)
        const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: true } })
        let videoDownloads = 0
        const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, api: {
          ...fixture.api(event), getVideo: async () => ({ width: 3840, height: 2160, durationMs: 1000, renditions: [
            { url: 'https://maxvd123.okcdn.ru/limit?sig=synthetic', width: 3840, height: 2160, contentLength: 250_000_000 },
          ] }),
        }, media: fixture.media,
        download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }),
        videoDownload: async () => { videoDownloads += 1; throw new Error('MAX video bytes must not be downloaded') },
        })
        const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: {
          type: 'max:process', dedupeKey: `max-process:${accepted.inboxId}`,
        } } })
        if (scenario.concurrent) {
          const outcomes = await Promise.all([processor(task.payload), processor(task.payload)])
          expect(outcomes.sort()).toEqual(['done', 'skipped'])
        } else await expect(processor(task.payload)).resolves.toBe('done')
        const memory = await prisma.memory.findUniqueOrThrow({ where: { id: source.plannedMemoryId }, include: {
          media: { orderBy: { position: 'asc' }, select: { position: true, asset: { select: { mediaKind: true } } } },
        } })
        const referenceRows = await prisma.maxVideoReference.findMany({ where: { sourceId: source.id }, orderBy: { attachmentPosition: 'asc' } })
        const expectedVideos = scenario.attachments.flatMap((attachment, position) => attachment.kind === 'video' ? [position] : [])
        const expectedPhotos = scenario.attachments.flatMap((attachment, position) => attachment.kind === 'image' ? [position] : [])
        expect(memory.kind).toBe('media')
        expect(memory.occurredAt).toEqual(new Date(event.occurredAt))
        expect(memory.sourcePublishedAt).toEqual(new Date(event.occurredAt))
        expect(memory.media.map(({ position, asset }) => ({ position, kind: asset.mediaKind }))).toEqual(expectedPhotos.map((position) => ({ position, kind: 'photo' })))
        expect(referenceRows.map(({ attachmentPosition, width, height }) => ({ attachmentPosition, width, height }))).toEqual(expectedVideos.map((attachmentPosition) => ({
          attachmentPosition, width: 3840, height: 2160,
        })))
        expect(await prisma.maxVideoReference.count({ where: { sourceId: source.id } })).toBe(expectedVideos.length)
        expect(await prisma.taskOutbox.count({ where: { type: 'max:video-poster', dedupeKey: { in: referenceRows.map(({ id }) => `max-video-poster:${id}`) } } })).toBe(expectedVideos.length)
        expect(videoDownloads).toBe(0)
        expect(await prisma.memory.count({ where: { id: source.plannedMemoryId } })).toBe(1)
      }
    } finally { await fixture.cleanup() }
  })

  test('captures a live MAX post with five photos and three videos once in source order', async () => {
    const fixture = await imageFixture('77159', 'live-mixed-eight')
    const occurredAt = '2023-07-14T18:43:00.123Z'
    const providerAttachments = [
      { type: 'image', payload: { photo_id: 611, token: 'photo-token-611', url: 'https://i.oneme.ru/photo-611' } },
      { type: 'video', payload: { id: 612, token: 'video-token-612', url: 'https://v.oneme.ru/video-612', duration: 1, width: 320, height: 240 } },
      { type: 'image', payload: { photo_id: 613, token: 'photo-token-613', url: 'https://i.oneme.ru/photo-613' } },
      { type: 'video', payload: { id: 614, token: 'video-token-614', url: 'https://v.oneme.ru/video-614', duration: 1, width: 320, height: 240 } },
      { type: 'image', payload: { photo_id: 615, token: 'photo-token-615', url: 'https://i.oneme.ru/photo-615' } },
      { type: 'video', payload: { id: 616, token: 'video-token-616', url: 'https://v.oneme.ru/video-616', duration: 1, width: 320, height: 240 } },
      { type: 'image', payload: { photo_id: 617, token: 'photo-token-617', url: 'https://i.oneme.ru/photo-617' } },
      { type: 'image', payload: { photo_id: 618, token: 'photo-token-618', url: 'https://i.oneme.ru/photo-618' } },
    ]
    const raw = {
      update_type: 'message_created', timestamp: Date.parse(occurredAt), message: {
        sender: { user_id: 77159 }, recipient: { chat_id: 900, chat_type: 'dialog', user_id: 900 },
        body: { mid: 'max-live-mixed-eight', text: 'live mixed memory', attachments: providerAttachments },
      },
    }
    const body = JSON.stringify(raw)
    try {
      const [first, duplicate] = await Promise.all([
        webhook.request('/webhooks/max', { method: 'POST', headers, body }),
        webhook.request('/webhooks/max', { method: 'POST', headers, body }),
      ])
      expect(first.status).toBe(200)
      expect(duplicate.status).toBe(200)
      expect(await prisma.maxInbox.count()).toBe(1)
      expect(await prisma.maxSource.count()).toBe(1)
      expect(await prisma.maxOutgoingResponse.count()).toBe(1)

      const event = normalizeMaxUpdate(raw)
      if (event.kind !== 'message_created') throw new Error('mixed live fixture did not normalize to a message')
      const source = await prisma.maxSource.findUniqueOrThrow({
        where: { botId_recipientId_messageId: { botId: 900n, recipientId: 900n, messageId: 'max-live-mixed-eight' } },
        include: { attachments: { orderBy: { position: 'asc' } } },
      })
      expect(source).toMatchObject({ senderSubject: '77159', recipientId: 900n, messageId: 'max-live-mixed-eight' })
      expect(source.attachments.map(({ position, providerKind, providerAttachmentId }) => ({ position, providerKind, providerAttachmentId }))).toEqual([
        { position: 0, providerKind: 'image', providerAttachmentId: '611' },
        { position: 1, providerKind: 'video', providerAttachmentId: '612' },
        { position: 2, providerKind: 'image', providerAttachmentId: '613' },
        { position: 3, providerKind: 'video', providerAttachmentId: '614' },
        { position: 4, providerKind: 'image', providerAttachmentId: '615' },
        { position: 5, providerKind: 'video', providerAttachmentId: '616' },
        { position: 6, providerKind: 'image', providerAttachmentId: '617' },
        { position: 7, providerKind: 'image', providerAttachmentId: '618' },
      ])
      const memories = new MemoryService(
        createPrismaFamilyAccess(prisma),
        new PrismaMemoryRepository(prisma, createPrismaIdempotencyExecutor(prisma)),
        { assertReadyForPublication: async () => undefined },
        'max-live-mixed-feed-test-secret',
      )
      const processor = createMaxTaskProcessor({
        runtime: fixture.runtime, crypto, api: {
          ...fixture.api(event),
          getVideo: async () => ({ width: 320, height: 240, durationMs: 1000,
            renditions: [{ url: 'https://maxvd123.okcdn.ru/live-fixture?sig=synthetic', width: 320, height: 240, contentLength: 12 }] }),
        },
        media: fixture.media,
        download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }),
        videoDownload: async () => { throw new Error('MAX video bytes must not be downloaded') },
      })
      const task = await prisma.taskOutbox.findUniqueOrThrow({
        where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${source.inboxId}` } },
      })
      await expect(processor(task.payload)).resolves.toBe('done')
      const memory = await prisma.memory.findUniqueOrThrow({
        where: { id: source.plannedMemoryId },
        include: { media: { orderBy: { position: 'asc' }, include: { asset: true } } },
      })
      expect(memory).toMatchObject({
        id: source.plannedMemoryId, kind: 'media', status: 'published', body: 'live mixed memory',
        familyId: fixture.familyId, childId: fixture.childId,
        occurredAt: new Date(occurredAt), sourcePublishedAt: new Date(occurredAt),
      })
      expect(memory.media.map(({ position, asset }) => ({ position, kind: asset.mediaKind }))).toEqual([
        { position: 0, kind: 'photo' }, { position: 2, kind: 'photo' }, { position: 4, kind: 'photo' },
        { position: 6, kind: 'photo' }, { position: 7, kind: 'photo' },
      ])
      const videoReferences = await prisma.maxVideoReference.findMany({ where: { sourceId: source.id }, orderBy: { attachmentPosition: 'asc' } })
      expect(videoReferences.map(({ attachmentPosition, providerAttachmentId }) => ({ attachmentPosition, providerAttachmentId }))).toEqual([
        { attachmentPosition: 1, providerAttachmentId: '612' }, { attachmentPosition: 3, providerAttachmentId: '614' },
        { attachmentPosition: 5, providerAttachmentId: '616' },
      ])
      expect(await prisma.taskOutbox.count({ where: { type: 'max:video-poster' } })).toBe(3)
      const feed = await memories.list(
        { familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: 'max-live-mixed-feed' } },
        { limit: 20 },
      )
      expect(feed.items).toHaveLength(1)
      expect(feed.items[0]).toMatchObject({
        id: source.plannedMemoryId, kind: 'media', body: 'live mixed memory',
        occurredAt, sourcePublishedAt: occurredAt,
      })
      expect(feed.items[0]!.attachments.map(({ id, kind }) => ({ id, kind }))).toEqual([
        { id: memory.media[0]!.mediaId, kind: 'photo' }, { id: videoReferences[0]!.id, kind: 'video' },
        { id: memory.media[1]!.mediaId, kind: 'photo' }, { id: videoReferences[1]!.id, kind: 'video' },
        { id: memory.media[2]!.mediaId, kind: 'photo' }, { id: videoReferences[2]!.id, kind: 'video' },
        { id: memory.media[3]!.mediaId, kind: 'photo' }, { id: memory.media[4]!.mediaId, kind: 'photo' },
      ])
      expect(await prisma.memory.count()).toBe(1)
      expect(await prisma.memoryMedia.count({ where: { memoryId: memory.id } })).toBe(5)
      await expect(processor(task.payload)).resolves.toBe('skipped')
      expect(await prisma.memory.count()).toBe(1)
    } finally { await fixture.cleanup() }
  })

  test('preserves a previously stored private video when publishing its MAX reference', async () => {
    const fixture = await imageFixture('77153', 'mixed-out-of-order')
    const video = await mp4VideoFixture()
    let sourceId: string | undefined
    let preStoredMediaId: string | undefined
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77153', recipientId: '900', messageId: 'max-mixed-two',
        occurredAt: '2023-07-14T18:43:00.123Z', text: 'photo then video', attachments: [
          { kind: 'image', providerAttachmentId: '11' },
          { kind: 'video', providerAttachmentId: '22', durationSeconds: 1, width: 320, height: 240 },
        ],
      }
      const accepted = await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: true } })
      sourceId = source.id
      const later = source.attachments.find((item) => item.position === 1)!
      const preStored = await fixture.media.ingestTelegram({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: `max:${source.id}` } }, {
        assetId: later.plannedMediaId, sourceKind: 'max', kind: 'video', contentType: 'video/mp4', byteSize: video.bytes.byteLength,
        body: new Blob([video.bytes.slice().buffer as ArrayBuffer]).stream(),
      })
      preStoredMediaId = preStored.asset.id
      let videoDownloads = 0
      const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        api: { ...fixture.api(event), getVideo: async () => ({ width: 320, height: 240, durationMs: 1000,
          renditions: [{ url: 'https://maxvd123.okcdn.ru/prestored', width: 320, height: 240, contentLength: 12 }] }) },
        download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }),
        videoDownload: async () => { videoDownloads += 1; throw new Error('already stored video needs no download') },
      })
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('done')
      const memory = await prisma.memory.findUniqueOrThrow({ where: { id: source.plannedMemoryId }, include: { media: { orderBy: { position: 'asc' }, include: { asset: true } } } })
      expect(memory).toMatchObject({ kind: 'media', body: 'photo then video', familyId: fixture.familyId, childId: fixture.childId })
      expect(memory.media.map(({ position, asset }) => ({ position, kind: asset.mediaKind }))).toEqual([{ position: 0, kind: 'photo' }])
      expect(await prisma.maxVideoReference.findFirstOrThrow({ where: { sourceId: source.id } })).toMatchObject({ attachmentPosition: 1, providerAttachmentId: '22' })
      expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: preStored.asset.id } })).toMatchObject({ deletedAt: null, originalStatus: 'stored' })
      expect(videoDownloads).toBe(0)
      expect(await prisma.memory.count()).toBe(1)
    } finally {
      try {
        await video.cleanup()
        const mediaId = preStoredMediaId
        const ownedSourceId = sourceId
        if (mediaId && ownedSourceId) {
          const databaseUrlObject = new URL(databaseUrl!)
          const databaseName = decodeURIComponent(databaseUrlObject.pathname.slice(1))
          if (!new Set(['localhost', '127.0.0.1', '::1', '[::1]']).has(databaseUrlObject.hostname) || !databaseName.endsWith('_test')) {
            throw new Error('Refusing MAX video fixture cleanup outside a loopback *_test database')
          }
          await prisma.$transaction(async (tx) => {
            const [identity] = await tx.$queryRaw<Array<{ database_name: string }>>`SELECT current_database() AS database_name`
            if (identity?.database_name !== databaseName || !identity.database_name.endsWith('_test')) {
              throw new Error('Refusing MAX video fixture cleanup after database identity mismatch')
            }
            const asset = await tx.mediaAsset.findUnique({ where: { id: mediaId }, select: {
              familyId: true, sourceKind: true, mediaKind: true, legacyVideoRetainedAt: true,
            } })
            if (!asset) return
            if (asset.familyId !== fixture.familyId || asset.sourceKind !== 'max' || asset.mediaKind !== 'video' || asset.legacyVideoRetainedAt === null) {
              throw new Error('Refusing to clear a non-owned or unheld MAX video asset')
            }
            const attachment = await tx.maxSourceAttachment.findFirst({
              where: { plannedMediaId: mediaId, sourceId: ownedSourceId }, select: { id: true },
            })
            if (!attachment) throw new Error('Refusing to clean up a MAX video outside its synthetic source fixture')
            if (await tx.maxVideoLegacyRetention.findUnique({ where: { mediaId } })) {
              throw new Error('Refusing to delete a MAX video with a retention ledger row')
            }
            await tx.maxVideoReference.deleteMany({ where: { sourceId: ownedSourceId, familyId: fixture.familyId } })
            await tx.memoryMedia.deleteMany({ where: { mediaId, familyId: fixture.familyId } })
            await tx.maxSourceAttachment.updateMany({
              where: { plannedMediaId: mediaId, sourceId: ownedSourceId }, data: { mediaId: null },
            })
            await tx.$executeRawUnsafe('ALTER TABLE media_assets DISABLE TRIGGER media_assets_protect_retained_max_video')
            try {
              const cleared = await tx.mediaAsset.updateMany({
                where: { id: mediaId, familyId: fixture.familyId, sourceKind: 'max', mediaKind: 'video', legacyVideoRetainedAt: { not: null } },
                data: { legacyVideoRetainedAt: null },
              })
              if (cleared.count !== 1) throw new Error('Could not clear the owned synthetic MAX video hold')
            } finally {
              await tx.$executeRawUnsafe('ALTER TABLE media_assets ENABLE TRIGGER media_assets_protect_retained_max_video')
            }
            const removed = await tx.mediaAsset.deleteMany({
              where: { id: mediaId, familyId: fixture.familyId, sourceKind: 'max', mediaKind: 'video', legacyVideoRetainedAt: null },
            })
            if (removed.count !== 1) throw new Error('Could not remove the owned synthetic MAX video asset')
          })
        }
      } finally { await fixture.cleanup() }
    }
  })

  test('retries transient MAX video metadata resolution without duplicating stored photos', async () => {
    const fixture = await imageFixture('77151', 'mixed-retry')
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77151', recipientId: '900', messageId: 'max-mixed-retry',
        occurredAt: '2023-07-14T18:43:00.123Z', text: 'retry mixed', attachments: [
          { kind: 'image', providerAttachmentId: '11' }, { kind: 'image', providerAttachmentId: '22' },
          { kind: 'video', providerAttachmentId: '33', durationSeconds: 1, width: 320, height: 240 },
          { kind: 'video', providerAttachmentId: '44', durationSeconds: 1, width: 320, height: 240 },
        ],
      }
      const accepted = await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
      let photoCalls = 0
      let videoCalls = 0
      let failLater = true
      const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        api: { ...fixture.api(event), getVideo: async () => {
          videoCalls += 1
          if (failLater && videoCalls === 2) throw new MaxProviderError(undefined, true, 503)
          return { width: 320, height: 240, durationMs: 1000, renditions: [
            { url: 'https://maxvd123.okcdn.ru/fixture', width: 320, height: 240, contentLength: 12 },
          ] }
        } },
        download: async () => { photoCalls += 1; return { bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength } },
        videoDownload: async () => { throw new Error('MAX video bytes must not be downloaded') },
      })
      await expect(processor({ inboxId: accepted.inboxId })).rejects.toBeInstanceOf(MaxProviderError)
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.maxSourceAttachment.count({ where: { sourceId: source.id, status: 'stored' } })).toBe(2)
      failLater = false
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('done')
      expect({ photoCalls, videoCalls }).toEqual({ photoCalls: 2, videoCalls: 4 })
      expect(await prisma.memory.count()).toBe(1)
      expect(await prisma.memoryMedia.count({ where: { memoryId: source.plannedMemoryId } })).toBe(2)
      expect(await prisma.maxVideoReference.count({ where: { sourceId: source.id } })).toBe(2)
      expect(await prisma.maxSourceAttachment.count({ where: { sourceId: source.id } })).toBe(4)
    } finally { await fixture.cleanup() }
  })

  test('terminally rejects a permanent later mixed-video failure and cleans earlier private assets', async () => {
    const fixture = await imageFixture('77152', 'mixed-permanent')
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77152', recipientId: '900', messageId: 'max-mixed-permanent',
        occurredAt: '2023-07-14T18:43:00.123Z', text: 'invalid mixed', attachments: [
          { kind: 'image', providerAttachmentId: '11' },
          { kind: 'video', providerAttachmentId: '22', durationSeconds: 1, width: 320, height: 240 },
          { kind: 'video', providerAttachmentId: '33', durationSeconds: 1, width: 320, height: 240 },
        ],
      }
      const accepted = await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
      let videoCalls = 0
      const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        api: { ...fixture.api(event), getVideo: async () => {
          videoCalls += 1
          if (videoCalls === 2) throw new MaxMediaDownloadError()
          return { width: 320, height: 240, durationMs: 1000, renditions: [
            { url: 'https://maxvd123.okcdn.ru/fixture', width: 320, height: 240, contentLength: 12 },
          ] }
        } },
        download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }),
        videoDownload: async () => { throw new Error('MAX video bytes must not be downloaded') },
      })
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('done')
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ status: 'unsupported_media' })
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.memoryMedia.count()).toBe(0)
      expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max', deletedAt: { not: null } } })).toBe(1)
      expect(videoCalls).toBe(2)
      expect(await prisma.maxVideoReference.count({ where: { sourceId: source.id } })).toBe(0)
    } finally { await fixture.cleanup() }
  })

  test('terminally rejects malformed getVideo metadata after storing an earlier photo', async () => {
    const fixture = await imageFixture('77155', 'mixed-video-shape')
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77155', recipientId: '900', messageId: 'max-mixed-video-shape',
        occurredAt: '2023-07-14T18:43:00.123Z', text: 'invalid video metadata', attachments: [
          { kind: 'image', providerAttachmentId: '11' },
          { kind: 'video', providerAttachmentId: '22', durationSeconds: 1, width: 320, height: 240 },
        ],
      }
      const accepted = await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
      const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        api: { ...fixture.api(event), getVideo: async () => { throw new MaxProviderError() } },
        download: async () => ({ bytes: pngFixture, contentType: 'image/png', contentLength: pngFixture.byteLength }),
      })
      await expect(process({ inboxId: accepted.inboxId })).resolves.toBe('done')
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ status: 'unsupported_media' })
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max', deletedAt: { not: null } } })).toBe(1)
    } finally { await fixture.cleanup() }
  })

  test('terminally rejects malformed getMessage metadata and discards prior staged mixed media', async () => {
    const fixture = await imageFixture('77156', 'mixed-message-shape')
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77156', recipientId: '900', messageId: 'max-mixed-message-shape',
        occurredAt: '2023-07-14T18:43:00.123Z', text: 'invalid message metadata', attachments: [
          { kind: 'image', providerAttachmentId: '11' },
          { kind: 'video', providerAttachmentId: '22', durationSeconds: 1, width: 320, height: 240 },
        ],
      }
      const accepted = await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: true } })
      const photoId = source.attachments.find(({ position }) => position === 0)!.plannedMediaId
      await fixture.media.ingestTrustedPhoto({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: `max:${source.id}` } },
        { assetId: photoId, sourceKind: 'max', bytes: pngFixture })
      const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        api: { ...fixture.api(event), getMessage: async () => { throw new MaxProviderError() } },
        download: async () => { throw new Error('must not download after malformed message lookup') },
      })
      await expect(process({ inboxId: accepted.inboxId })).resolves.toBe('done')
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ status: 'unsupported_media' })
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ deletedAt: expect.any(Date) })
    } finally { await fixture.cleanup() }
  })

  test('discards staged mixed media when resolved attachment identity changes', async () => {
    const fixture = await imageFixture('77157', 'mixed-identity-changed')
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77157', recipientId: '900', messageId: 'max-mixed-identity-changed',
        occurredAt: '2023-07-14T18:43:00.123Z', text: 'changed', attachments: [
          { kind: 'image', providerAttachmentId: '11' },
          { kind: 'video', providerAttachmentId: '22', durationSeconds: 1, width: 320, height: 240 },
        ],
      }
      const accepted = await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: true } })
      const photoId = source.attachments.find(({ position }) => position === 0)!.plannedMediaId
      await fixture.media.ingestTrustedPhoto({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: `max:${source.id}` } },
        { assetId: photoId, sourceKind: 'max', bytes: pngFixture })
      const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        api: { ...fixture.api(event), getMessage: async () => {
          const resolved = await fixture.api(event).getMessage!(event.messageId)
          return { ...resolved, attachments: resolved.attachments.map((item, index) =>
            index === 0 ? { ...item, providerAttachmentId: 'different' } : item) }
        } },
        download: async () => { throw new Error('must not download mismatched attachment') },
      })
      await expect(process({ inboxId: accepted.inboxId })).resolves.toBe('done')
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ status: 'unsupported_media' })
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ deletedAt: expect.any(Date) })
    } finally { await fixture.cleanup() }
  })

  test('discards staged mixed media when planned attachment count is incomplete', async () => {
    const fixture = await imageFixture('77158', 'mixed-plan-incomplete')
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77158', recipientId: '900', messageId: 'max-mixed-plan-incomplete',
        occurredAt: '2023-07-14T18:43:00.123Z', text: 'incomplete plan', attachments: [
          { kind: 'image', providerAttachmentId: '11' },
          { kind: 'video', providerAttachmentId: '22', durationSeconds: 1, width: 320, height: 240 },
        ],
      }
      const accepted = await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: true } })
      const photoId = source.attachments.find(({ position }) => position === 0)!.plannedMediaId
      await fixture.media.ingestTrustedPhoto({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: `max:${source.id}` } },
        { assetId: photoId, sourceKind: 'max', bytes: pngFixture })
      await prisma.maxSourceAttachment.delete({ where: { sourceId_position: { sourceId: source.id, position: 1 } } })
      const process = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        api: fixture.api(event), download: async () => { throw new Error('must not download incomplete plan') },
      })
      await expect(process({ inboxId: accepted.inboxId })).resolves.toBe('done')
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ status: 'unsupported_media' })
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ deletedAt: expect.any(Date) })
    } finally { await fixture.cleanup() }
  })

  test('rejects mixed publication after a target membership is revoked without retargeting or fetching provider media', async () => {
    const fixture = await imageFixture('77154', 'mixed-revoked')
    try {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
        kind: 'message_created', senderId: '77154', recipientId: '900', messageId: 'max-mixed-revoked',
        occurredAt: '2023-07-14T18:43:00.123Z', text: 'revoked mixed', attachments: [
          { kind: 'image', providerAttachmentId: '11' },
          { kind: 'video', providerAttachmentId: '22', durationSeconds: 1, width: 320, height: 240 },
        ],
      }
      const accepted = await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId }, include: { attachments: true } })
      await expect(resolveMaxTarget(prisma, source)).resolves.toMatchObject({ kind: 'target', target: { familyId: fixture.familyId, childId: fixture.childId } })
      const photoId = source.attachments.find(({ position }) => position === 0)!.plannedMediaId
      await fixture.media.ingestTrustedPhoto({ familyId: fixture.familyId, principal: { userId: fixture.userId, sessionId: `max:${source.id}` } },
        { assetId: photoId, sourceKind: 'max', bytes: pngFixture })
      const successor = await prisma.user.create({ data: { displayName: 'Synthetic owner' } })
      await prisma.familyMember.create({ data: { familyId: fixture.familyId, userId: successor.id, role: 'full' } })
      await prisma.family.update({ where: { id: fixture.familyId }, data: { ownerUserId: successor.id } })
      await prisma.familyMember.update({ where: { familyId_userId: { familyId: fixture.familyId, userId: fixture.userId } }, data: { revokedAt: new Date() } })
      let providerCalls = 0
      const processor = createMaxTaskProcessor({ runtime: fixture.runtime, crypto, media: fixture.media,
        api: { ...fixture.api(event), getMessage: async () => { providerCalls += 1; throw new Error('must not resolve revoked source') } },
        download: async () => { providerCalls += 1; throw new Error('must not download revoked source') },
      })
      await expect(processor({ inboxId: accepted.inboxId })).resolves.toBe('done')
      expect(providerCalls).toBe(0)
      expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ status: 'denied', familyId: fixture.familyId, childId: fixture.childId })
      expect(await prisma.memory.count()).toBe(0)
      expect(await prisma.mediaAsset.findUniqueOrThrow({ where: { id: photoId } })).toMatchObject({ deletedAt: expect.any(Date) })
    } finally { await fixture.cleanup() }
  })

  test('denies MAX video before provider resolution for a viewer', async () => {
    const viewer = await maxFamily('77146', 'viewer')
    const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = {
      kind: 'message_created', senderId: viewer.subject, recipientId: '900', messageId: 'max-video-viewer',
      occurredAt: '2026-09-15T10:00:00.000Z', text: 'private video',
      attachments: [{ kind: 'video', providerAttachmentId: '123', durationSeconds: 7, width: 1280, height: 720 }],
    }
    await accept(event)
    const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
    const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
    let providerCalls = 0
    await expect(createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto, api: {
      getMe: async () => ({ userId: 900, username: 'OurMemoriesMaxBot', isBot: true }), getSubscriptions: async () => [], createSubscription: async () => ({ success: true }), deleteSubscription: async () => ({ success: true }), sendMessage: async () => undefined,
      createVideoUpload: async () => ({ url: 'https://upload.example.test/video', token: 'upload-token' }), sendVideoMessage: async () => ({ messageId: 'unused' }),
      getMessage: async () => { providerCalls += 1; throw new Error('provider must not be called') },
      getVideo: async () => { providerCalls += 1; throw new Error('provider must not be called') },
    } })(task.payload)).resolves.toBe('done')
    expect(providerCalls).toBe(0)
    expect(await prisma.memory.count()).toBe(0)
    expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ status: 'denied', rejectionCode: 'denied' })
  })

  test('image path denies viewer, revoked, inactive, and childless members before downloading', async () => {
    const viewer = await maxFamily('77133', 'viewer')
    const revoked = await maxFamilyWithMember('77134', 'full')
    await prisma.familyMember.update({ where: { familyId_userId: { familyId: revoked.familyId, userId: revoked.userId } }, data: { revokedAt: new Date() } })
    const inactive = await maxFamily('77135', 'full')
    await prisma.family.update({ where: { id: inactive.familyId }, data: { status: 'deleting' } })
    const childless = await maxFamily('77136', 'full', false)
    const ambiguous = await maxFamily('77139', 'full')
    const ambiguousDb = new Proxy(prisma, {
      get(target, property, receiver) {
        if (property !== 'externalIdentity') return Reflect.get(target, property, receiver)
        return new Proxy(target.externalIdentity, {
          get(identityTarget, identityProperty, identityReceiver) {
            if (identityProperty !== 'findUnique') return Reflect.get(identityTarget, identityProperty, identityReceiver)
            return async () => ({ user: { id: ambiguous.userId, familyMemberships: [{ familyId: ambiguous.familyId, role: 'full', family: { name: 'A', children: [{ id: ambiguous.childId }] } }, { familyId: randomUUID(), role: 'full', family: { name: 'B', children: [{ id: randomUUID() }] } }] } })
          },
        })
      },
    }) as typeof prisma
    let downloads = 0
    for (const [index, senderId] of [viewer.subject, revoked.subject, inactive.subject, childless.subject, ambiguous.subject].entries()) {
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId, recipientId: '900', messageId: `max-image-auth-${index}`, occurredAt: '2026-09-15T10:00:00.000Z', text: 'not allowed', attachments: [{ kind: 'image', providerAttachmentId: '1' }] }
      await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
      const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${source.inboxId}` } } })
      await createMaxTaskProcessor({ runtime: { prisma: senderId === ambiguous.subject ? ambiguousDb : prisma } as unknown as BackendRuntime, crypto, api: {
       getMe: async () => ({ userId: 900, username: 'OurMemoriesMaxBot', isBot: true }), getSubscriptions: async () => [], createSubscription: async () => ({ success: true }), deleteSubscription: async () => ({ success: true }), sendMessage: async () => undefined,
       createVideoUpload: async () => ({ url: 'https://upload.example.test/video', token: 'upload-token' }), sendVideoMessage: async () => ({ messageId: 'unused' }),
        getMessage: async () => ({ messageId: event.messageId, senderId, recipientId: event.recipientId, attachments: [{ kind: 'image' as const, providerAttachmentId: '1', url: 'https://i.oneme.ru/1' }] }),
      }, media: { discardTrustedSourceAssets: async () => undefined } as never,
      download: async () => { downloads += 1; return { bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength } } })(task.payload)
    }
    expect(downloads).toBe(0)
    expect(await prisma.memory.count()).toBe(0)
    expect(await prisma.maxSource.count({ where: { status: 'denied' } })).toBe(4)
    expect(await prisma.maxSource.count({ where: { choiceExpiresAt: { not: null }, familyId: null } })).toBe(1)
  })

  test('final membership revocation during image publication prevents Memory and cleans stored media', async () => {
    const fixture = await imageFixture('77137', 'revocation-image')
    let gate: ReturnType<typeof transactionQueryGate> | undefined
    let running: Promise<unknown> | undefined
    try {
      const member = await maxMember('77138', 'full')
      await prisma.familyMember.create({ data: { familyId: fixture.familyId, userId: member.userId, role: 'full' } })
      const event: Extract<MaxInboundEvent, { kind: 'message_created' }> = { kind: 'message_created', senderId: member.subject, recipientId: '900', messageId: 'max-image-revocation', occurredAt: '2026-09-15T10:00:00.000Z', text: 'race image', attachments: [{ kind: 'image', providerAttachmentId: '1' }] }
      await accept(event)
      const source = await prisma.maxSource.findFirstOrThrow({ where: { messageId: event.messageId } })
      const task = await prisma.taskOutbox.findFirstOrThrow({ where: { type: 'max:process' } })
      gate = transactionQueryGate(prisma, 6, false)
      const process = createMaxTaskProcessor({ runtime: { ...fixture.runtime, prisma: gate.db } as unknown as BackendRuntime, crypto, api: fixture.api(event), media: fixture.media, download: async () => ({ bytes: pngFixture, contentType: 'application/octet-stream', contentLength: pngFixture.byteLength }) })
      running = process(task.payload)
      await waitForGate(gate, 'final-revocation')
      await prisma.familyMember.update({ where: { familyId_userId: { familyId: fixture.familyId, userId: member.userId } }, data: { revokedAt: new Date() } })
      gate.release()
      await expect(running).resolves.toBe('done')
      expect(await prisma.memory.count()).toBe(0)
      expect((await prisma.maxSource.findUniqueOrThrow({ where: { id: source.id } })).status).toBe('denied')
      expect(await prisma.mediaAsset.count({ where: { sourceKind: 'max', deletedAt: { not: null } } })).toBe(1)
      expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'denied' } })).toBe(1)
      expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'unsupported_media' } })).toBe(0)
    } finally {
      gate?.release()
      await Promise.allSettled([running].filter((value): value is Promise<unknown> => value !== undefined))
      await fixture.cleanup()
    }
  })

  async function imageFixture(subject: string, label: string) {
    const user = await prisma.user.create({ data: { displayName: `MAX ${label}` } })
    await prisma.externalIdentity.create({ data: { userId: user.id, provider: 'max', subject } })
    const family = await prisma.$transaction(async (tx) => {
      const created = await tx.family.create({ data: { ownerUserId: user.id, name: `MAX ${label} family`, timezone: 'Europe/Moscow' } })
      await tx.familyMember.create({ data: { familyId: created.id, userId: user.id, role: 'full' } })
      return created
    })
    const child = await prisma.child.create({ data: { familyId: family.id, displayName: `${label} child` } })
    const storageRoot = `.max-image-${randomUUID()}`
    activeStorageRoots.add(storageRoot)
    const env = loadEnv({ DATABASE_URL: databaseUrl!, JWT_SECRET: '0123456789abcdef'.repeat(4), MAX_ENABLED: 'true', MAX_BOT_TOKEN: 'max:test-only-token', MAX_BOT_EXPECTED_USERNAME: 'OurMemoriesMaxBot', MAX_INBOX_ENCRYPTION_KEY: key, MAX_WEBHOOK_URL: 'https://api.example.test/webhooks/max', MAX_WEBHOOK_SECRET: webhookSecret, MAX_MINI_APP_URL: 'https://app.example.test', PRIVATE_STORAGE_LOCAL_ROOT: storageRoot })
    const privateStorage = createPrivateStorage(env)
    const media = createMediaService({ db: prisma, env, familyAccess: createPrismaFamilyAccess(prisma), storage: privateStorage.storage })
    const runtime = { env, prisma, privateStorage, child } as unknown as BackendRuntime
    return {
      runtime,
      media,
      env,
      storage: privateStorage.storage,
      familyId: family.id,
      userId: user.id,
      childId: child.id,
      api: (event: Extract<MaxInboundEvent, { kind: 'message_created' }>): MaxApiPort => ({
         getMe: async () => ({ userId: 900, username: 'OurMemoriesMaxBot', isBot: true }), getSubscriptions: async () => [], createSubscription: async () => ({ success: true }), deleteSubscription: async () => ({ success: true }), sendMessage: async () => undefined,
         createVideoUpload: async () => ({ url: 'https://upload.example.test/video', token: 'upload-token' }), sendVideoMessage: async () => ({ messageId: 'unused' }),
         getMessage: async () => ({ messageId: event.messageId, senderId: event.senderId, recipientId: event.recipientId, attachments: (event.attachments ?? []).map((attachment, index) => attachment.kind === 'image' ? { kind: 'image' as const, providerAttachmentId: attachment.providerAttachmentId, url: `https://i.oneme.ru/${index + 1}` } : attachment.kind === 'file' ? { kind: 'file' as const, providerAttachmentId: attachment.providerAttachmentId, filename: attachment.filename, declaredSize: attachment.declaredSize, url: `https://fd.oneme.ru/${index + 1}` } : attachment.kind === 'voice' ? { kind: 'voice' as const, providerAttachmentId: attachment.providerAttachmentId, url: `https://i.oneme.ru/${index + 1}` } : { kind: 'video' as const, providerAttachmentId: attachment.providerAttachmentId, currentToken: `token-${index}`, inboundDurationSeconds: attachment.durationSeconds, width: attachment.width, height: attachment.height }) }),
      }),
      cleanup: async () => { await rm(storageRoot, { recursive: true, force: true }); activeStorageRoots.delete(storageRoot) },
    }
  }

  function transactionQueryGate(_primaryDb: typeof prisma, gateQuery = 1, afterQuery = true) {
    const gateClient = createPrisma(databaseUrl!)
    activeGateClients.add(gateClient)
    let reportLock!: () => void
    let releaseLock!: () => void
    const locked = new Promise<void>((resolve) => { reportLock = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    let queryCount = 0
    const gated = new Proxy(gateClient, {
      get(target, property, receiver) {
        if (property !== '$transaction') return Reflect.get(target, property, receiver)
        return async <T>(callback: (tx: typeof prisma) => Promise<T>) => {
          const transaction = target.$transaction(async (tx) => callback(new Proxy(tx, {
            get(transactionTarget, transactionProperty, transactionReceiver) {
            if (transactionProperty !== '$queryRaw') return Reflect.get(transactionTarget, transactionProperty, transactionReceiver)
              return async (...args: Parameters<typeof tx.$queryRaw>) => {
                queryCount += 1
              const selected = queryCount === gateQuery
              if (selected && !afterQuery) { reportLock(); await release }
              const result = await tx.$queryRaw(...args)
              if (selected && afterQuery) { reportLock(); await release }
              return result
              }
            },
          }) as typeof prisma))
          activeGateTransactions.add(transaction)
          void transaction.finally(() => activeGateTransactions.delete(transaction)).catch(() => undefined)
          return transaction
        }
      },
    }) as typeof prisma
    const releaseGate = () => { releaseLock(); activeGateReleases.delete(releaseGate) }
    activeGateReleases.add(releaseGate)
    return { db: gated, locked, release: releaseGate }
  }

  async function waitForGate(gate: { locked: Promise<void> }, label: string) {
    await Promise.race([
      gate.locked,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} gate did not reach its barrier`)), 5_000)),
    ])
  }

  test('MAX keeps one publish family automatic when another membership is viewer-only', async () => {
    const actor = await maxFamily('78001', 'full')
    const other = await maxFamily('78002', 'full')
    await prisma.familyMember.create({ data: { familyId: other.familyId, userId: actor.userId, role: 'viewer' } })
    await processEvent({ kind: 'message_created', senderId: actor.subject, recipientId: '900', messageId: 'viewer-extra',
      occurredAt: new Date().toISOString(), text: 'Only A', hasAttachments: false })
    expect(await prisma.memory.findFirstOrThrow()).toMatchObject({ familyId: actor.familyId, childId: actor.childId })
    expect(await prisma.maxOutgoingResponse.count({ where: { kind: 'family_choice' } })).toBe(0)
    expect(await prisma.maxOutgoingResponse.findFirstOrThrow({ where: { kind: 'saved' } })).toMatchObject({ text: `Сохранено в семейную ленту «Family ${actor.subject}».` })
  })

  test('MAX binds two pending sources independently and ignores foreign and duplicate callbacks', async () => {
    const actor = await maxFamily('78003', 'full')
    const other = await maxFamily('78004', 'full')
    await prisma.familyMember.create({ data: { familyId: other.familyId, userId: actor.userId, role: 'full' } })
    for (const [messageId, text] of [['choice-1', 'First'], ['choice-2', 'Second']] as const) {
      await processEvent({ kind: 'message_created', senderId: actor.subject, recipientId: '900', messageId,
        occurredAt: new Date().toISOString(), text, hasAttachments: false })
    }
    expect(await prisma.memory.count()).toBe(0)
    const first = await prisma.maxSource.findFirstOrThrow({ where: { messageId: 'choice-1' } })
    const second = await prisma.maxSource.findFirstOrThrow({ where: { messageId: 'choice-2' } })
    const firstIndex = readCandidates(first.choiceCandidates).findIndex((candidate) => candidate.familyId === actor.familyId)
    const secondIndex = readCandidates(second.choiceCandidates).findIndex((candidate) => candidate.familyId === other.familyId)
    expect(firstIndex).toBeGreaterThanOrEqual(0)
    expect(secondIndex).toBeGreaterThanOrEqual(0)
    const processor = createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })
    const callback = async (sourceId: string, index: number, userId: string, callbackId: string) => {
      const accepted = await accept({ kind: 'family_choice', callbackId, payload: choicePayload(sourceId, index), userId, occurredAt: new Date().toISOString() })
      await processor({ inboxId: accepted.inboxId })
    }
    await callback(first.id, firstIndex, '999999', 'foreign-choice')
    expect((await prisma.maxSource.findUniqueOrThrow({ where: { id: first.id } })).familyId).toBeNull()
    await callback(second.id, secondIndex, actor.subject, 'second-choice')
    await callback(first.id, firstIndex, actor.subject, 'first-choice')
    await processor({ inboxId: second.inboxId })
    await processor({ inboxId: first.inboxId })
    expect((await prisma.memory.findMany({ orderBy: { body: 'asc' }, select: { body: true, familyId: true } }))).toEqual([
      { body: 'First', familyId: actor.familyId }, { body: 'Second', familyId: other.familyId },
    ])
    await callback(first.id, secondIndex, actor.subject, 'duplicate-choice')
    expect(await prisma.memory.count()).toBe(2)
    expect((await prisma.maxSource.findUniqueOrThrow({ where: { id: first.id } })).familyId).toBe(actor.familyId)
  })

  test('MAX expires an unchosen source and keeps an already selected target immutable', async () => {
    const actor = await maxFamily('78005', 'full')
    const other = await maxFamily('78006', 'full')
    await prisma.familyMember.create({ data: { familyId: other.familyId, userId: actor.userId, role: 'full' } })
    await processEvent({ kind: 'message_created', senderId: actor.subject, recipientId: '900', messageId: 'expiring-choice',
      occurredAt: new Date().toISOString(), text: 'Expired', hasAttachments: false })
    const expired = await prisma.maxSource.findFirstOrThrow({ where: { messageId: 'expiring-choice' } })
    await prisma.maxSource.update({ where: { id: expired.id }, data: { choiceExpiresAt: new Date(0) } })
    const processor = createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })
    await processor({ inboxId: expired.inboxId })
    expect(await prisma.memory.count()).toBe(0)
    expect(await prisma.maxSource.findUniqueOrThrow({ where: { id: expired.id } })).toMatchObject({ status: 'denied' })

    await processEvent({ kind: 'message_created', senderId: actor.subject, recipientId: '900', messageId: 'fixed-choice',
      occurredAt: new Date().toISOString(), text: 'Fixed', hasAttachments: false })
    const fixed = await prisma.maxSource.findFirstOrThrow({ where: { messageId: 'fixed-choice' } })
    const index = readCandidates(fixed.choiceCandidates).findIndex((candidate) => candidate.familyId === other.familyId)
    const accepted = await accept({ kind: 'family_choice', callbackId: 'fixed-callback', payload: choicePayload(fixed.id, index),
      userId: actor.subject, occurredAt: new Date().toISOString() })
    await processor({ inboxId: accepted.inboxId })
    await expect(Promise.resolve().then(() => prisma.maxSource.update({ where: { id: fixed.id }, data: { familyId: actor.familyId, childId: actor.childId } }))).rejects.toThrow()
    expect(await expireMaxTarget(prisma, fixed.id, fixed.inboxId, actor.subject, new Date(Date.now() + 16 * 60_000))).toBe('skipped')
    await processor({ inboxId: fixed.inboxId })
    expect(await prisma.memory.findFirstOrThrow()).toMatchObject({ familyId: other.familyId, childId: other.childId })
  })

  async function processEvent(event: Extract<MaxInboundEvent, { kind: 'message_created' }>) {
    await accept(event)
    const source = await prisma.maxSource.findUniqueOrThrow({ where: { botId_recipientId_messageId: { botId: 900n, recipientId: BigInt(event.recipientId), messageId: event.messageId } } })
    const task = await prisma.taskOutbox.findUniqueOrThrow({ where: { type_dedupeKey: { type: 'max:process', dedupeKey: `max-process:${source.inboxId}` } } })
    return createMaxTaskProcessor({ runtime: { prisma } as unknown as BackendRuntime, crypto })(task.payload)
  }

  async function maxMember(subject: string, role: 'full' | 'viewer') {
    const user = await prisma.user.create({ data: { displayName: subject } })
    await prisma.externalIdentity.create({ data: { userId: user.id, provider: 'max', subject } })
    return { userId: user.id, subject, role }
  }

  async function maxFamily(subject: string, role: 'full' | 'viewer', withChild = true) {
    if (role === 'full') {
      const member = await maxMember(subject, role)
      return maxFamilyForUser(member.userId, `Family ${subject}`, member.subject, role, withChild)
    }
    const owner = await maxMember(`${subject}9`, 'full')
    const family = await maxFamilyForUser(owner.userId, `Family ${subject}`, owner.subject, 'full', withChild)
    const member = await maxMember(subject, role)
    await prisma.familyMember.create({ data: { familyId: family.familyId, userId: member.userId, role } })
    return { ...family, userId: member.userId, subject: member.subject }
  }

  async function maxFamilyWithMember(subject: string, role: 'full' | 'viewer') {
    const owner = await maxFamily(`${subject}9`, 'full')
    const member = await maxMember(subject, role)
    await prisma.familyMember.create({ data: { familyId: owner.familyId, userId: member.userId, role } })
    return { ...owner, userId: member.userId, subject: member.subject }
  }

  async function maxFamilyForUser(userId: string, name: string, subject?: string, role: 'full' | 'viewer' = 'full', withChild = true) {
    const family = await prisma.$transaction(async (tx) => {
      const created = await tx.family.create({ data: { ownerUserId: userId, name, timezone: 'Europe/Moscow' } })
      await tx.familyMember.create({ data: { familyId: created.id, userId, role } })
      return created
    })
    const child = withChild ? await prisma.child.create({ data: { familyId: family.id, displayName: 'Matrix child' } }) : null
    return { userId, subject: subject ?? '', familyId: family.id, childId: child?.id ?? null }
  }
})

function token(label: string) {
  return `${label}_${randomUUID().replaceAll('-', '')}`.padEnd(32, 'x')
}

function hash(rawToken: string) {
  return createHash('sha256').update(rawToken).digest('hex')
}

async function mp4VideoFixture() {
  const root = await mkdtemp(join(process.env.TEMP ?? process.env.TMP ?? '.', 'max-mixed-video-'))
  const output = join(root, 'video.mp4')
  try {
    const ffmpeg = Bun.spawn([process.env.FFMPEG_PATH ?? 'ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi',
      '-i', 'color=c=blue:s=320x240:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', output], { stdout: 'ignore', stderr: 'ignore' })
    if (await ffmpeg.exited !== 0) throw new Error('Could not create the synthetic MP4 fixture')
    const bytes = new Uint8Array(await Bun.file(output).arrayBuffer())
    return { bytes, cleanup: () => rm(root, { recursive: true, force: true }) }
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

function videoStream(bytes: Uint8Array) {
  return { body: new Blob([bytes.slice().buffer as ArrayBuffer]).stream(), contentType: 'video/mp4' as const,
    contentLength: bytes.byteLength, failure: () => null }
}

async function oggVoiceFixture() {
  const root = await mkdtemp(join(process.env.TEMP ?? process.env.TMP ?? '.', 'max-native-audio-'))
  const output = join(root, 'voice.ogg')
  try {
    const ffmpeg = Bun.spawn([process.env.FFMPEG_PATH ?? 'ffmpeg',
      '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:a', 'libopus', '-y', output,
    ], { stdout: 'ignore', stderr: 'ignore' })
    if (await ffmpeg.exited !== 0) throw new Error('Could not create the synthetic OGG voice fixture')
    const bytes = new Uint8Array(await Bun.file(output).arrayBuffer())
    return { bytes, cleanup: () => rm(root, { recursive: true, force: true }) }
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

function invite(
  familyId: string,
  createdBy: string,
  rawToken: string,
  overrides: Partial<{ expiresAt: Date; acceptedAt: Date; acceptedBy: string; revokedAt: Date }> = {},
) {
  return {
    familyId, role: 'viewer' as const, tokenHash: hash(rawToken), createdBy,
    expiresAt: new Date('2026-09-16T10:00:00.000Z'), ...overrides,
  }
}
