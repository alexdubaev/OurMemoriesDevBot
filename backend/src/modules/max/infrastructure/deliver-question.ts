import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { DbClient } from '../../../db'
import { lockBotTarget } from '../../../bot-family-target'
import { legacyIds } from '../application/question-catalog'
import { pickPrompt, questionContext } from '../application/question-picker'
import { activeSchedule, maxContact, nextDelivery, setSchedule } from '../application/question-schedule'
import type { MaxApiPort, MaxSendMessageInput } from '../application/ports'
import { MaxProviderError } from './max-api'

// A callback is only a capability for the exact turn, account, bot and membership epoch.
// Always re-read the binding after taking the same locks used by ordinary MAX capture.
export async function lockedQuestion(tx: Tx, turn: string, bot: string, sender?: string) {
  const schedule = await activeSchedule(tx, turn)
  if (!schedule || schedule.bot !== bot) return null
  const identity = await tx.externalIdentity.findFirst({ where: { id: schedule.identityId, provider: 'max' } })
  if (!identity || (sender && identity.subject !== sender)) return null
  const key = await tx.littleQuestion.findFirst({ where: { turn, userId: identity.userId } })
  if (!key || !await lockBotTarget(tx, key.userId, { ...key, name: '' })) return null
  const row = await tx.littleQuestion.findFirst({ where: { turn, userId: key.userId, childId: key.childId, familyId: key.familyId,
    member: { membershipEpoch: key.epoch, role: 'full', revokedAt: null }, child: { deletedAt: null } },
    include: { member: { select: { family: { select: { name: true, timezone: true } } } },
      child: { select: { displayName: true, birthDate: true } } } })
  if (!row?.intervalDays || !row.dueAt) return null
  const contact = await maxContact(tx, row.userId, schedule)
  if (!contact || contact.subject !== identity.subject || contact.bot !== bot) return null
  return { row, contact, schedule, family: row.member.family }
}

type Current = NonNullable<Awaited<ReturnType<typeof lockedQuestion>>>
type Intent = { turn: string; bot: string; message: MaxSendMessageInput; fallback?: string; notice: string }

// Commit the consumed turn, callback or confirmation claim before contacting MAX.
// If the provider accepted a request but we lost its response, never replay the send.
export async function dispatchQuestion(db: DbClient, api: MaxApiPort, intent: Intent, signal?: AbortSignal) {
  const { turn, bot, message, fallback } = intent
  return db.$transaction(async tx => {
    const current = await lockedQuestion(tx, turn, bot, message.userId)
    if (!current?.row.promptId) return 'Этот вопрос уже закрыт'
    try {
      await api.sendMessage(message, signal)
    } catch (error) {
      if (!(error instanceof MaxProviderError)) throw error
      if (error.status === 400 && fallback) {
        const { userId, buttons } = message
        await api.sendMessage({ userId, buttons, text: fallback }, signal)
      } else if (error.status === 403) {
        await setSchedule(tx, current.row, 0, null, null)
        return 'Бот недоступен'
      } else return 'Не удалось подтвердить доставку'
    }
    return intent.notice
  }, { timeout: 25000 })
}

export async function planNext(tx: Tx, current: Current, now: Date, manual: boolean): Promise<Intent | string> {
  const { row, family, schedule, contact } = current
  const prior = [...legacyIds.slice(0, row.position), ...row.seenIds]
  const next = pickPrompt(prior, questionContext(now, family.timezone, row.child.birthDate))
  const due = manual && row.dueAt! > now ? row.dueAt! : nextDelivery(now, family.timezone, row.intervalDays, schedule.time)
  if (!next && manual) return 'Больше подходящих вопросов пока нет'
  // Missed slots never produce a burst of old questions.
  const late = !manual && now.getTime() - row.dueAt!.getTime() > 60 * 60_000
  const prompt = late ? undefined : next
  const turn = await setSchedule(tx, row, row.intervalDays, due, schedule, prompt?.id ?? null, prompt?.id)
  if (!prompt) return 'Пока нет новых вопросов'
  return {
    turn, bot: schedule.bot, notice: 'Отправили новый вопрос',
    fallback: [row.child.displayName, prompt.text, prompt.hint].filter(Boolean).join('\n\n'),
    message: { userId: contact.subject, questionCard: prompt.id, text: row.child.displayName + ' · ' + family.name,
      buttons: [{ text: 'Ответить', payload: 'mq:reply:' + turn }, { text: 'Другой вопрос', payload: 'mq:next:' + turn }] },
  }
}

export async function deliverQuestion(db: DbClient, api: MaxApiPort, username: string,
  payload: unknown, now: Date, signal?: AbortSignal) {
  const turn = (payload as { turn?: string } | null)?.turn
  if (typeof turn !== 'string' || !await activeSchedule(db, turn)) return 'skipped' as const
  const me = await api.getMe(signal)
  if (!me.isBot || me.username.toLowerCase() !== username.toLowerCase()) return 'skipped' as const
  const intent = await db.$transaction(async tx => {
    const current = await lockedQuestion(tx, turn, String(me.userId))
    if (!current || current.row.dueAt! > now) return null
    return planNext(tx, current, now, false)
  })
  if (!intent) return 'skipped' as const
  if (typeof intent !== 'string') await dispatchQuestion(db, api, intent, signal)
  return 'done' as const
}
