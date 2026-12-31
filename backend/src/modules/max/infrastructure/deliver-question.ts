import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { DbClient } from '../../../db'
import { lockBotTarget } from '../../../bot-family-target'
import { legacyIds } from '../application/question-catalog'
import { pickPrompt, questionContext } from '../application/question-picker'
import { activeSchedule, maxContact, nextDelivery, setSchedule } from '../application/question-schedule'
import type { MaxApiPort } from '../application/ports'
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
export async function sendNext(tx: Tx, current: Current, api: MaxApiPort,
  now: Date, manual: boolean, signal?: AbortSignal) {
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
  const card = {
    userId: contact.subject,
    text: [row.child.displayName, prompt.text, prompt.hint].filter(Boolean).join('\n\n'),
    buttons: [{ text: 'Ответить', payload: 'mq:reply:' + turn }, { text: 'Другой вопрос', payload: 'mq:next:' + turn }],
  }
  try {
    await api.sendMessage({ ...card, questionCard: prompt.id, text: row.child.displayName + ' · ' + family.name }, signal)
  } catch (error) {
    // The provider can explicitly reject a picture. Never resend on an ambiguous network failure.
    if (!(error instanceof MaxProviderError)) throw error
    if (error.status === 400) await api.sendMessage(card, signal)
    else if (error.status === 429) throw error
    else if (error.status === 403) {
      await setSchedule(tx, { ...row, turn }, 0, null, null)
      return 'Бот недоступен'
    } else return 'Не удалось подтвердить доставку'
  }
  return 'Отправили новый вопрос'
}

export async function deliverQuestion(db: DbClient, api: MaxApiPort, username: string,
  payload: unknown, now: Date, signal?: AbortSignal) {
  const turn = (payload as { turn?: string } | null)?.turn
  if (typeof turn !== 'string' || !await activeSchedule(db, turn)) return 'skipped' as const
  const me = await api.getMe(signal)
  if (!me.isBot || me.username.toLowerCase() !== username.toLowerCase()) return 'skipped' as const
  return db.$transaction(async tx => {
    const current = await lockedQuestion(tx, turn, String(me.userId))
    if (!current || current.row.dueAt! > now) return 'skipped' as const
    await sendNext(tx, current, api, now, false, signal)
    return 'done' as const
  }, { timeout: 25000 })
}
