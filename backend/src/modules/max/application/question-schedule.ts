import { randomUUID } from 'node:crypto'
import type { QuestionDeliveryAction } from '@web-app-demo/contracts'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { DbClient } from '../../../db'
import { pilotStopPrefix } from '../../../max-notifications-pilot'
import { insertTask } from '../../../outbox/store'
import type { FamilyAccess, FamilyScope } from '../../families'
import { MemoryFailure } from '../../memories'
import { localHour, today } from './local-time'

export const deliveryType = 'max:little-question'
export const conflict = () => new MemoryFailure('conflict', 'Настройки изменились. Откройте их ещё раз.')
type TurnKey = { familyId: string; userId: string; childId: string; epoch: number; turn: string }
export type Schedule = { turn: string; identityId: string; bot: string; time: string; since: string }

export function nextDelivery(now: Date, zone: string, days: number, time: string) {
  const date = new Date(Date.parse(today(now, zone)) + days * 86_400_000).toISOString().slice(0, 10)
  const hour = localHour(date, zone, Number(time.slice(0, 2)))
  return new Date(hour.getTime() + Number(time.slice(3)) * 60000)
}

export async function activeSchedule(db: Pick<Tx, 'taskOutbox'>, turn: string) {
  const task = await db.taskOutbox.findUnique({
    where: { type_dedupeKey: { type: deliveryType, dedupeKey: turn } },
    select: { status: true, payload: true },
  })
  if (!task || (task.status !== 'pending' && task.status !== 'processing')) return null
  const p = task.payload as Schedule | null
  return p?.turn === turn && p.identityId && p.bot && p.since && p.time ? p : null
}

// The timed task is also the explicit opt-in. Old in-app intervals alone never authorize a message.
export async function setSchedule(tx: Tx, row: TurnKey, days: number, dueAt: Date | null,
  settings: Omit<Schedule, 'turn'> | null, promptId: string | null = null, seen?: string) {
  const turn = randomUUID()
  const changed = await tx.littleQuestion.updateMany({
    where: { familyId: row.familyId, userId: row.userId, childId: row.childId, turn: row.turn,
      member: { membershipEpoch: row.epoch, role: 'full', revokedAt: null, family: { status: 'active' } },
      child: { deletedAt: null } },
    data: { turn, intervalDays: days, dueAt, promptId, ...(seen ? { seenIds: { push: seen } } : {}) },
  })
  if (!changed.count) throw conflict()
  await tx.taskOutbox.updateMany({ where: { type: deliveryType, dedupeKey: row.turn, status: 'pending' },
    data: { status: 'skipped', payload: {}, processedAt: new Date() } })
  if (days && dueAt && settings) await insertTask(tx, { type: deliveryType, dedupeKey: turn,
    scheduledFor: dueAt, payload: { ...settings, turn } })
  return turn
}

export async function maxContact(tx: Tx, userId: string, expected?: Schedule) {
  const ids = await tx.externalIdentity.findMany({ where: { userId, provider: 'max', user: { controlState: 'active' } },
    select: { id: true, subject: true }, take: 2 })
  const identity = ids.length === 1 ? ids[0] : null
  if (!identity || !/^[1-9]\d{0,18}$/.test(identity.subject) || BigInt(identity.subject) > 9223372036854775807n ||
      (expected && identity.id !== expected.identityId)) return null
  const welcome = await tx.maxOutgoingResponse.findFirst({
    where: { kind: 'welcome', destinationUserId: BigInt(identity.subject), deliveredAt: { not: null },
      inbox: { eventKind: 'bot_started', status: 'processed' } },
    orderBy: { createdAt: 'desc' }, select: { createdAt: true, buttons: true, inbox: { select: { botId: true } } },
  })
  if (!welcome) return null
  const bot = String(welcome.inbox.botId)
  if (expected && expected.bot !== bot) return null
  const since = expected?.since ?? (welcome.buttons as { pilotStartedAt?: string } | null)?.pilotStartedAt ?? welcome.createdAt.toISOString()
  const stops = await tx.maxInbox.findMany({ where: { botId: welcome.inbox.botId, eventKind: 'bot_stopped',
    eventKey: { startsWith: pilotStopPrefix(bot, identity.subject) } }, select: { eventKey: true } })
  if (!Number.isFinite(Date.parse(since)) || stops.some(s => Date.parse(s.eventKey.split('|').at(-1)!) >= Date.parse(since))) return null
  return { identityId: identity.id, subject: identity.subject, bot }
}

export function questionPreferences(db: DbClient, access: FamilyAccess, live: boolean, clock = () => new Date()) {
  return async (scope: FamilyScope, childId: string, command: QuestionDeliveryAction) => {
    await access.requireFull(scope)
    const { familyId, principal: { userId } } = scope
    const key = { userId, familyId, childId }
    return db.$transaction(async tx => {
      const member = await tx.familyMember.findFirst({ where: { userId, familyId, role: 'full', revokedAt: null,
        user: { controlState: 'active' }, family: { status: 'active', children: { some: { id: childId, deletedAt: null } } } },
        select: { membershipEpoch: true, family: { select: { timezone: true } } } })
      if (!member) throw new MemoryFailure('not_found', 'Профиль недоступен')
      const timezone = member.family.timezone
      const initial = { intervalDays: 0, promptId: null, turn: randomUUID(), epoch: member.membershipEpoch, dueAt: null }
      await tx.littleQuestion.createMany({ data: [{ ...key, ...initial, position: 0 }], skipDuplicates: true })
      await tx.littleQuestion.updateMany({ where: { ...key, epoch: { lt: member.membershipEpoch } }, data: initial })
      const row = await tx.littleQuestion.findUniqueOrThrow({ where: { familyId_userId_childId: key } })
      if (row.epoch !== member.membershipEpoch) throw conflict()
      const contact = live ? await maxContact(tx, userId) : null
      const connected = !!contact
      if (command.action === 'preferences') {
        const job = await activeSchedule(tx, row.turn)
        const valid = job && contact && await maxContact(tx, userId, job)
        return { turn: row.turn, timezone, days: valid ? row.intervalDays : 0, time: job?.time ?? '19:00', connected }
      }
      if (row.turn !== command.turn) throw conflict()
      if (command.days && !contact) throw new MemoryFailure('invalid_input', 'Сначала запустите бота memoLy в MAX.')
      const now = clock()
      const slot = command.days ? nextDelivery(now, timezone, 0, command.time) : null
      const due = slot && slot <= now ? nextDelivery(now, timezone, 1, command.time) : slot
      const turn = await setSchedule(tx, row, command.days, due, contact && {
        identityId: contact.identityId, bot: contact.bot, time: command.time, since: now.toISOString(),
      })
      return { turn, timezone, days: command.days, time: command.time, connected }
    })
  }
}
