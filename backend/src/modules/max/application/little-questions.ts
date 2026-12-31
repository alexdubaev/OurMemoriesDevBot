import { randomUUID } from 'node:crypto'
import type { LittleQuestionAction } from '@web-app-demo/contracts'
import type { DbClient } from '../../../db'
import type { FamilyAccess, FamilyScope } from '../../families'
import { createSourceMemoryPublisher, MemoryFailure } from '../../memories'
import { activeSchedule } from './question-schedule'
import { legacyIds } from './question-catalog'
import { awake, nextQuestion } from './local-time'
import { eligible, pickPrompt, promptById, questionContext } from './question-picker'

const stale = () => new MemoryFailure('conflict', 'Вопрос уже изменился. Откройте переписку заново.')

/** MAX dialogue engine. Only explicit replies consume a turn, never unrelated incoming messages. */
export function littleQuestions(db: DbClient, access: FamilyAccess, clock = () => new Date()) {
  const publisher = createSourceMemoryPublisher(db, access)
  return async (scope: FamilyScope, childId: string, command: LittleQuestionAction, withHints = false) => {
    await access.requireFull(scope)
    const { familyId, principal: { userId } } = scope
    const key = { userId, familyId, childId }
    const now = clock()
    const member = await db.familyMember.findFirst({
      where: { userId, familyId, revokedAt: null, role: 'full', family: { status: 'active',
        children: { some: { id: childId, deletedAt: null } } } }, select: { membershipEpoch: true, family: { select: {
        timezone: true, children: { where: { id: childId, deletedAt: null }, select: { birthDate: true } },
      } } },
    })
    const child = member?.family.children[0]
    if (!member || !child) throw new MemoryFailure('not_found', 'Профиль недоступен')
    const context = questionContext(now, member.family.timezone, child.birthDate)
    const epoch = member.membershipEpoch
    const where = { familyId_userId_childId: key }
    // Rejoining clears the pending turn and schedule, but retains delivered IDs for this adult and child.
    const initial = { promptId: null, epoch, intervalDays: 0, dueAt: null, turn: randomUUID() }
    let row = await db.littleQuestion.findUnique({ where })
    if (!row) {
      await db.littleQuestion.createMany({ data: [{ ...key, ...initial, position: 0 }], skipDuplicates: true })
      row = await db.littleQuestion.findUniqueOrThrow({ where })
    }
    if (row.epoch !== epoch) {
      if (row.epoch > epoch) throw stale()
      await db.littleQuestion.updateMany({ where: { ...key, epoch: row.epoch, member: { membershipEpoch: epoch } }, data: initial })
      row = await db.littleQuestion.findUniqueOrThrow({ where })
      if (row.epoch !== epoch) throw stale()
    }
    if (await activeSchedule(db, row.turn)) throw stale()
    const guard = { ...key, epoch, turn: row.turn }
    if ('turn' in command && command.turn !== row.turn) throw stale()
    // Quiet hours gate scheduled delivery, never a pending reply or a manual request.
    const ready = row.dueAt && row.dueAt <= now &&
      (row.promptId !== null || row.intervalDays === 0 || awake(now, member.family.timezone))
    const active = promptById(row.promptId)
    const days = row.intervalDays
    const advance = {
      promptId: null, turn: randomUUID(),
      dueAt: days ? nextQuestion(now, member.family.timezone, days) : null,
    }
    if (command.action === 'answer') {
      if (!ready || !active) throw stale()
      const { attachment, text } = command
      if (!attachment && !text) throw new MemoryFailure('invalid_input', 'Добавьте ответ')
      if (attachment && !await db.mediaAsset.findFirst({ where: {
        id: attachment.mediaId, familyId, uploaderId: userId, purpose: 'memory', mediaKind: attachment.kind,
        sourceKind: 'upload', deletedAt: null, originalStatus: 'stored',
      } })) throw new MemoryFailure('not_found', 'Вложение недоступно')
      await publisher.publish(scope, {
        id: randomUUID(), childIds: [childId], body: [active.text, text].filter(Boolean).join('\n'),
        occurredAt: now, kind: attachment?.kind ?? 'note', mediaIds: attachment ? [attachment.mediaId] : [],
      }, async tx => {
        const updated = await tx.littleQuestion.updateMany({
          where: { ...guard, member: { membershipEpoch: epoch }, child: { deletedAt: null } }, data: advance,
        })
        if (!updated.count) throw stale()
      })
    } else {
      if (command.action === 'skip' && (!ready || !active)) throw stale()
      const schedule = command.action === 'schedule' ? command.days : days
      const keep = ready && active && eligible(active, context) ? active : null
      const tomorrow = command.action === 'schedule' && schedule === 1 && !keep
      const offer = command.action === 'ask' || command.action === 'skip' ||
        (command.action === 'open' && ready && !keep) || (command.action === 'schedule' && schedule > 0 && !keep && !tomorrow)
      // Before history was introduced, position counted answered or skipped questions in the old cycle.
      const history = [...legacyIds.slice(0, row.position), ...row.seenIds]
      const next = offer ? pickPrompt(history, context) : keep
      // Only a delivered question joins history. Concurrent opens converge on the first successful write.
      if (command.action !== 'open' || (offer && (next || row.promptId))) {
        const paused = command.action === 'schedule' && !schedule
        const write = await db.littleQuestion.updateMany({
          where: { ...guard, member: { membershipEpoch: epoch }, child: { deletedAt: null } },
          data: {
            turn: randomUUID(), intervalDays: schedule, dueAt: paused ? null : tomorrow ? nextQuestion(now, member.family.timezone, 1) : now,
            promptId: paused ? null : next?.id ?? null,
            ...(offer && next ? { seenIds: { push: next.id } } : {}),
          },
        })
        if (!write.count && command.action !== 'open') throw stale()
      }
    }
    const current = await db.littleQuestion.findUniqueOrThrow({ where })
    if (current.epoch !== epoch) throw stale()
    const prompt = promptById(current.promptId)
    const question = prompt?.text ?? null
    // A scheduled question waiting for daylight still has an eligible prompt.
    const exhausted = !question && !!current.dueAt && current.dueAt <= now &&
      !pickPrompt([...legacyIds.slice(0, current.position), ...current.seenIds], context)
    return { turn: current.turn, days: current.intervalDays, dueAt: exhausted ? null : current.dueAt?.toISOString() ?? null,
      question, ...(withHints && prompt ? { hint: prompt.hint } : {}), exhausted, needsBirthDate: context.months === null }
  }
}
