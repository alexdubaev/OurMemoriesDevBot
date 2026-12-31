import { createHash } from 'node:crypto'
import type { MaxSource } from '../../../generated/prisma/client'
import type { DbClient } from '../../../db'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import { insertTask } from '../../../outbox/store'
import { choiceWindowMs } from '../../../bot-family-target'
import { MemoryFailure } from '../../memories'
import type { MaxApiPort, MaxInboundEvent } from '../application/ports'
import { promptById } from '../application/question-picker'
import { setSchedule } from '../application/question-schedule'
import { dispatchQuestion, lockedQuestion, planNext } from './deliver-question'

const timeoutType = 'max:question-timeout'
const closed = { status: 'processed' as const, processedAt: new Date(0),
  encryptedPayload: Buffer.alloc(0), encryptionIv: Buffer.alloc(0), encryptionAuthTag: Buffer.alloc(0) }
const expired = 'Этот вопрос уже закрыт'
const keyOf = (bot: string, subject: string) => createHash('sha256').update(bot + ':' + subject).digest('hex') + ':'
type Draft = { kind: 'little-question'; turn: string; confirmed: boolean; offered?: boolean }
type Message = Extract<MaxInboundEvent, { kind: 'message_created' }>
export function questionDraft(source: MaxSource) {
  const d = source.choiceCandidates as Draft | null
  return d?.kind === 'little-question' ? d : null
}

async function endWindow(tx: Tx, bot: string, subject: string, turn?: string) {
  await tx.taskOutbox.updateMany({ where: { type: timeoutType, status: 'pending',
    dedupeKey: { startsWith: keyOf(bot, subject) }, ...(turn ? { payload: { path: ['turn'], equals: turn } } : {}) },
    data: { status: 'skipped', payload: {}, processedAt: new Date() } })
}

// Record the reply before acknowledging the callback. A fast follow-up can arrive
// before the background worker has sent the instructions.
export async function beginAnswer(tx: Tx, bot: string, event: Extract<MaxInboundEvent, { kind: 'family_choice' }>,
  inboxId: string, now: Date) {
  const turn = /^mq:reply:([a-f0-9-]{36})$/.exec(event.payload)?.[1]
  if (!turn || !((await lockedQuestion(tx, turn, bot, event.userId))?.row.promptId)) return
  await endWindow(tx, bot, event.userId)
  await insertTask(tx, { type: timeoutType, dedupeKey: keyOf(bot, event.userId) + inboxId,
    scheduledFor: new Date(now.getTime() + choiceWindowMs), payload: { turn, start: event.occurredAt } })
}

// Capture at webhook ingress, before any ordinary auto-save or immediate acknowledgement.
// A queued or stale answer must never fall back to the automatic family/child resolver.
export async function captureQuestion(tx: Tx, bot: string, event: Message, now: Date) {
  if (event.isChannel || event.forwardedFrom || event.giftPreview || event.text?.trim() === '/start') return null
  if (event.questionTurn) return { kind: 'little-question', turn: event.questionTurn, confirmed: false } as const
  const window = await tx.taskOutbox.findFirst({ where: { type: timeoutType, status: 'pending',
    dedupeKey: { startsWith: keyOf(bot, event.senderId) }, scheduledFor: { gt: now } },
    orderBy: { createdAt: 'desc' }, select: { payload: true } })
  const data = window?.payload as { turn: string; start: string } | undefined
  if (!data || Date.parse(event.occurredAt) < Date.parse(data.start)) return null
  return { kind: 'little-question', turn: data.turn, confirmed: false } as const
}

export async function discardAnswer(tx: Tx, sourceId: string, now: Date, onlyExpired = false) {
  const source = await tx.maxSource.findUnique({ where: { id: sourceId } })
  const draft = source && questionDraft(source)
  if (!source || !draft || draft.confirmed) return false
  const changed = await tx.maxSource.updateMany({ where: { id: sourceId, status: 'accepted', familyId: null,
    ...(onlyExpired ? { choiceExpiresAt: { lte: now } } : {}) }, data: { status: 'denied', rejectionCode: 'question_discarded' } })
  if (!changed.count) return false
  await tx.maxInbox.updateMany({ where: { id: source.inboxId, status: 'accepted' }, data: { ...closed, processedAt: now } })
  return true
}

export async function expireQuestion(db: DbClient, payload: unknown, now: Date) {
  const sourceId = (payload as { sourceId?: string })?.sourceId
  if (sourceId) await db.$transaction(tx => discardAnswer(tx, sourceId, now, true))
  return 'done' as const
}

export async function processQuestionCallback(db: DbClient, api: MaxApiPort, bot: string, inboxId: string,
  event: Extract<MaxInboundEvent, { kind: 'family_choice' }>, signal?: AbortSignal) {
  const now = new Date()
  const result = await db.$transaction(async tx => {
    const changed = await tx.maxInbox.updateMany({ where: { id: inboxId, status: 'accepted' }, data: { ...closed, processedAt: now } })
    if (!changed.count) return null
    const match = /^mq:(reply|next|save|cancel|close):([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(event.payload)
    if (!match) return expired
    const [, action, id] = match
    const subject = event.userId
    if (action === 'save' || action === 'cancel') {
      const source = await tx.maxSource.findFirst({ where: { id, botId: BigInt(bot), senderSubject: subject, status: 'accepted', familyId: null } })
      const draft = source && questionDraft(source)
      if (!source || !draft?.offered || !source.choiceExpiresAt || source.choiceExpiresAt <= now) return expired
      const current = await lockedQuestion(tx, draft.turn, bot, subject)
      await endWindow(tx, bot, subject, draft.turn)
      if (!current || action === 'cancel') {
        await discardAnswer(tx, source.id, now)
        return 'Ответ не опубликован'
      }
      const { userId, familyId, childId } = current.row
      const saved = await tx.maxSource.updateMany({ where: { id, status: 'accepted', familyId: null, choiceExpiresAt: { gt: now } },
        data: { userId, familyId, childId, choiceCandidates: { ...draft, confirmed: true } } })
      if (!saved.count) return expired
      await insertTask(tx, { type: 'max:process', dedupeKey: 'max-answer:' + id, payload: { inboxId: source.inboxId } })
      return 'Сохраняем ответ'
    }
    const current = await lockedQuestion(tx, id!, bot, subject)
    if (!current?.row.promptId) return expired
    if (action === 'next') {
      await endWindow(tx, bot, subject, id)
      return planNext(tx, current, now, true)
    }
    if (action === 'close') {
      await endWindow(tx, bot, subject, id)
      return 'Ответ отменён'
    }
    const pending = await tx.taskOutbox.findFirst({ where: { type: timeoutType, status: 'pending',
      dedupeKey: keyOf(bot, subject) + inboxId, scheduledFor: { gt: now } } })
    if (!pending) return expired
    return { turn: id!, bot, notice: 'Жду ваш ответ', message: { userId: subject,
      text: 'Пришлите текст, фото или голосовое сообщение в течение 15 минут. Перед публикацией я попрошу подтверждение.',
      buttons: [{ text: 'Отменить', payload: 'mq:close:' + id }] } }
  })
  const notice = result && typeof result !== 'string' ? await dispatchQuestion(db, api, result, signal) : result
  if (notice) await api.notifyCallback?.(event.callbackId, notice, signal).catch(() => undefined)
}

export async function prepareAnswer(db: DbClient, api: MaxApiPort, source: MaxSource, event: Message, draft: Draft, signal?: AbortSignal) {
  const result = await db.$transaction(async tx => {
    const current = await lockedQuestion(tx, draft.turn, String(source.botId), source.senderSubject)
    const prompt = current && promptById(current.row.promptId)
    const attachments = event.attachments ?? []
    const supported = attachments.length === 0 ? !!event.text?.trim() :
      attachments.length === 1 && (attachments[0]?.kind === 'voice' || attachments[0]?.kind === 'image')
    const body = [prompt?.text, event.text].filter(Boolean).join('\n')
    if (!current || !prompt || !supported || [...body].length > 8000 || !source.choiceExpiresAt || source.choiceExpiresAt <= new Date()) {
      return { kind: 'deny' as const, text: !current || !prompt ? expired : 'Ответ не сохранён. Нажмите «Ответить» и пришлите текст, одно фото или голосовое сообщение.' }
    }
    if (draft.confirmed) {
      if (!matches(source, current.row)) return { kind: 'deny' as const, text: expired }
      return { kind: 'ready' as const, body, childIds: [current.row.childId] }
    }
    if (draft.offered) return { kind: 'waiting' as const }
    const claim = await tx.maxSource.updateMany({ where: { id: source.id, status: 'accepted', familyId: null,
      choiceCandidates: { equals: draft }, choiceExpiresAt: { gt: new Date() } },
      data: { choiceCandidates: { ...draft, offered: true } } })
    if (!claim.count) return { kind: 'waiting' as const }
    const kind = attachments[0]?.kind === 'image' ? 'фотографию' : attachments[0]?.kind === 'voice' ? 'голосовое сообщение' : 'ответ'
    const excerpt = event.text ? '\n\n' + event.text.slice(0, 180) + (event.text.length > 180 ? '…' : '') : ''
    return { kind: 'offer' as const, message: { userId: event.senderId,
      text: 'Сохранить ' + kind + ' в ленту «' + current.family.name + '»?\n' + current.row.child.displayName + ' · ' + prompt.text + excerpt,
      buttons: [{ text: 'Сохранить ответ', payload: 'mq:save:' + source.id }, { text: 'Отменить', payload: 'mq:cancel:' + source.id }] } }
  })
  if (result.kind !== 'offer') return result
  await dispatchQuestion(db, api, { bot: String(source.botId), turn: draft.turn, message: result.message, notice: '' }, signal)
  return { kind: 'waiting' as const }
}

function matches(source: MaxSource, q: { familyId: string; userId: string; childId: string }) {
  return source.familyId === q.familyId && source.userId === q.userId && source.childId === q.childId
}

// Runs inside the Memory transaction. Concurrent confirmations cannot publish two answers.
export async function finishAnswer(tx: Tx, source: MaxSource) {
  const draft = questionDraft(source)
  if (!draft) return
  const current = await lockedQuestion(tx, draft.turn, String(source.botId), source.senderSubject)
  if (!draft.confirmed || !current?.row.promptId || !matches(source, current.row)) {
    throw new MemoryFailure('forbidden', 'Ответ уже недоступен')
  }
  const { row, schedule } = current
  await setSchedule(tx, row, row.intervalDays, row.dueAt, schedule)
}
