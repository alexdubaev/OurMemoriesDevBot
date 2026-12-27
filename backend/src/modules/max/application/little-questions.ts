import { randomUUID } from 'node:crypto'
import type { LittleQuestionAction } from '@web-app-demo/contracts'
import type { DbClient } from '../../../db'
import type { FamilyAccess, FamilyScope } from '../../families'
import { createSourceMemoryPublisher, MemoryFailure } from '../../memories'

const prompts = [
  'Как вы ласково называете малыша дома?',
  'Что сегодня получилось впервые?',
  'От чего вы сегодня вместе смеялись?',
  'Какая песенка помогает заснуть?',
  'Чем запомнилась последняя прогулка?',
  'Что сейчас больше всего хочется рассматривать?',
  'Как проходит ваше утро?',
  'Какой маленький момент этой недели хочется запомнить?',
  'Что сегодня вызвало улыбку?',
  'Какая игрушка сейчас самая любимая?',
  'Как вы прощаетесь перед сном?',
  'Чему вы сами научились за этот месяц?',
]
const stale = () => new MemoryFailure('conflict', 'Вопрос уже изменился. Откройте переписку заново.')

/** MAX dialogue engine. Only explicit replies consume a turn, never unrelated incoming messages. */
export function littleQuestions(db: DbClient, access: FamilyAccess, clock = () => new Date()) {
  const publisher = createSourceMemoryPublisher(db, access)
  return async (scope: FamilyScope, childId: string, command: LittleQuestionAction) => {
    await access.requireFull(scope)
    const { familyId, principal: { userId } } = scope
    const key = { userId, familyId, childId }
    const now = clock()
    const member = await db.familyMember.findFirst({
      where: { userId, familyId, revokedAt: null, role: 'full', family: { status: 'active',
        children: { some: { id: childId, deletedAt: null } } } }, select: { membershipEpoch: true },
    })
    if (!member) throw new MemoryFailure('not_found', 'Профиль недоступен')
    const epoch = member.membershipEpoch
    const where = { familyId_userId_childId: key }
    const initial = { position: 0, epoch, intervalDays: 0, dueAt: null, turn: randomUUID() }
    let row = await db.littleQuestion.findUnique({ where })
    if (!row) {
      await db.littleQuestion.createMany({ data: [{ ...key, ...initial }], skipDuplicates: true })
      row = await db.littleQuestion.findUniqueOrThrow({ where })
    }
    if (row.epoch !== epoch) {
      if (row.epoch > epoch) throw stale()
      await db.littleQuestion.updateMany({ where: { ...key, epoch: row.epoch, member: { membershipEpoch: epoch } }, data: initial })
      row = await db.littleQuestion.findUniqueOrThrow({ where })
      if (row.epoch !== epoch) throw stale()
    }
    const guard = { ...key, epoch, turn: row.turn }
    if ('turn' in command && command.turn !== row.turn) throw stale()
    const ready = row.dueAt && row.dueAt <= now
    const question = prompts[row.position]!
    const days = row.intervalDays
    const advance = {
      position: (row.position + 1) % prompts.length, turn: randomUUID(),
      dueAt: days ? new Date(now.getTime() + days * 86400_000) : null,
    }
    if (command.action === 'answer') {
      if (!ready) throw stale()
      const { attachment, text } = command
      if (!attachment && !text) throw new MemoryFailure('invalid_input', 'Добавьте ответ')
      if (attachment && !await db.mediaAsset.findFirst({ where: {
        id: attachment.mediaId, familyId, uploaderId: userId, purpose: 'memory', mediaKind: attachment.kind,
        sourceKind: 'upload', deletedAt: null, originalStatus: 'stored',
      } })) throw new MemoryFailure('not_found', 'Вложение недоступно')
      await publisher.publish(scope, {
        id: randomUUID(), childIds: [childId], body: [question, text].filter(Boolean).join('\n'),
        occurredAt: now, kind: attachment?.kind ?? 'note', mediaIds: attachment ? [attachment.mediaId] : [],
      }, async tx => {
        const updated = await tx.littleQuestion.updateMany({
          where: { ...guard, member: { membershipEpoch: epoch }, child: { deletedAt: null } }, data: advance,
        })
        if (!updated.count) throw stale()
      })
    } else if (command.action !== 'open') {
      if (command.action === 'skip' && !ready) throw stale()
      const data = command.action === 'schedule'
        ? { intervalDays: command.days, turn: randomUUID(), dueAt: command.days ? now : null }
        : { ...(ready ? advance : { turn: randomUUID() }), dueAt: now }
      if (!(await db.littleQuestion.updateMany({ where: { ...guard, member: { membershipEpoch: epoch } }, data })).count) throw stale()
    }
    const current = await db.littleQuestion.findUniqueOrThrow({ where })
    return { turn: current.turn, days: current.intervalDays, dueAt: current.dueAt?.toISOString() ?? null,
      question: current.dueAt && current.dueAt <= now ? prompts[current.position]! : null }
  }
}
