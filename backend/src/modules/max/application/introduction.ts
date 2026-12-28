import { randomUUID } from 'node:crypto'
import { MAX_FAMILY_CHILDREN, introDraftSchema, type IntroDraft, type IntroAction, type IntroView } from '@web-app-demo/contracts'
import { z } from 'zod'
import type { DbClient } from '../../../db'
import type { PrismaTransactionClient } from '../../../idempotency'
import type { FamilyAccess, FamilyScope } from '../../families'
import { createSourceMemoryPublisher, MemoryFailure } from '../../memories'
import { parseGiftShare } from './gift-share'
import { firstPublication, metric, recordVisit } from './intro-metrics'
import { awake, localHour, today } from './local-time'

const stored = introDraftSchema.extend({ firstMemoryId: z.uuid().optional() })
const stale = () => new MemoryFailure('conflict', 'Шаг уже изменился. Обновите переписку.')
const unavailable = () => new MemoryFailure('not_found', 'Профиль недоступен')
const day = 86400_000

async function catalog(db: DbClient, userId: string) {
  const members = await db.familyMember.findMany({
    where: { userId, revokedAt: null, family: { status: 'active' } },
    select: { membershipEpoch: true, role: true, family: { select: {
      id: true, name: true, timezone: true, ownerUserId: true,
      children: { where: { deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true, displayName: true, birthDate: true } },
    } } },
  })
  return members.map(({ membershipEpoch, role, family }) => ({
    epoch: membershipEpoch, id: family.id, name: family.name, timezone: family.timezone,
    full: role === 'full', owner: family.ownerUserId === userId,
    children: family.children.map(child => ({ id: child.id, name: child.displayName, birth: child.birthDate?.toISOString().slice(0, 10) ?? null })),
  }))
}

export function introduction(db: DbClient, access: FamilyAccess, clock = () => new Date()) {
  const publisher = createSourceMemoryPublisher(db, access)
  return async (principal: FamilyScope['principal'], input: IntroAction): Promise<IntroView> => {
    const { userId } = principal
    const now = clock()
    // Read the guarded turn before the catalog. A concurrent confirmation commits
    // the child and its new turn together, so an older catalog cannot invalidate it.
    let row = await db.maxIntroduction.findUnique({ where: { userId } })
    if (!row) {
      const phase = (await catalog(db, userId)).length ? 'regular' : 'welcome'
      await db.maxIntroduction.createMany({ data: [{ userId, turn: randomUUID(), draft: { phase } }], skipDuplicates: true })
      row = await db.maxIntroduction.findUniqueOrThrow({ where: { userId } })
    }
    if ('turn' in input && input.turn !== row.turn) throw stale()
    let families = await catalog(db, userId)
    const regular = families.length > 0
    const initial: IntroDraft = { phase: regular ? 'regular' : 'welcome' }
    const { firstMemoryId, ...saved } = stored.parse(row.draft)
    const guard = { userId, turn: row.turn }
    let draft: IntroDraft = saved
    let product: IntroView['product']
    const current = families.find(f => f.id === draft.familyId)
    const child = current?.children.find(c => c.id === draft.childId)
    const lost = draft.familyId && (!current?.full || current.epoch !== draft.epoch || (draft.childId && !child))
    const write = async (tx: PrismaTransactionClient, next: IntroDraft,
      options: { finish?: { firstId?: string }; enabled?: boolean } = {}): Promise<void> => {
      if (tx === db) return db.$transaction(inner => write(inner, next, options))
      if (next.familyId && input.action === 'begin') {
        // Serialize a new binding with deletion. Later steps already have a guarded, bound turn.
        await tx.$queryRaw`SELECT id FROM families WHERE id = ${next.familyId}::uuid FOR SHARE`
        const valid = await tx.familyMember.findFirst({ where: {
          familyId: next.familyId, userId, membershipEpoch: next.epoch, role: 'full', revokedAt: null,
          family: { status: 'active', ...(next.childId ? { children: { some: { id: next.childId, deletedAt: null } } } : {}) },
        } })
        if (!valid) throw unavailable()
      }
      await tx.$queryRaw`SELECT user_id FROM max_introductions WHERE user_id = ${userId}::uuid FOR UPDATE`
      const latest = await tx.maxIntroduction.findFirst({ where: guard })
      if (!latest) throw stale()
      const completed = Boolean(latest.finished || options.finish)
      const reminders = !completed && latest.reminderCount < 2 && (options.enabled ?? latest.reminders)
      await tx.maxIntroduction.update({ where: { userId }, data: {
        turn: randomUUID(), draft: { ...next, firstMemoryId: options.finish ? options.finish.firstId : next.familyId === draft.familyId ? firstMemoryId : undefined },
        finished: completed, reminders,
        dueAt: reminders ? new Date(now.getTime() + (latest.reminderCount ? 3 : 1) * day) : null,
      } })
      draft = next
    }
    if (lost) {
      await write(db, { phase: 'regular' }, { enabled: false })
      if (input.action !== 'open') throw unavailable()
    }
    if (input.action === 'open') await recordVisit(db, userId, regular, now)
    const zone = current?.timezone ?? row.timezone
    if (input.action === 'open' || input.action === 'reminderShown' || input.action === 'cardSeen') {
      if (input.action === 'cardSeen' && !families.some(f => f.id === input.familyId)) throw unavailable()
      const first = !row.finished || input.action === 'cardSeen' ? await firstPublication(db, userId) : null
      if (first && !row.finished) {
        await db.maxIntroduction.updateMany({ where: { ...guard, finished: false },
          data: { finished: true, reminders: false, dueAt: null } })
      }
      if (input.action === 'cardSeen' && first?.id === input.memoryId && first.familyId === input.familyId &&
        !first.deletedAt && first.status === 'published') await metric(db, userId, 'card', first.familyId, first.id)
      if (input.action === 'reminderShown' && !first && !row.finished && row.reminders && row.reminderCount < 2 &&
          row.dueAt && row.dueAt <= now && row.dueAt.toISOString() === input.dueAt && awake(now, zone)) {
        const more = row.reminderCount === 0
        await db.maxIntroduction.updateMany({
          where: { ...guard, finished: false, reminders: true, reminderCount: row.reminderCount, dueAt: row.dueAt },
          data: { reminderCount: { increment: 1 }, reminders: more, dueAt: more ? new Date(now.getTime() + 3 * day) : null },
        })
      }
    } else if (input.action === 'demo' || input.action === 'decline' || input.action === 'error') {
      await metric(db, userId, input.action)
    } else if (input.action === 'product') {
      const parsed = parseGiftShare(input.message)
      if (!parsed) throw new MemoryFailure('invalid_input', 'Не удалось распознать один товар')
      product = { shop: parsed.shop, url: parsed.url }
    } else if (input.action === 'feed' || input.action === 'accepted' || input.action === 'invited') {
      const familyId = input.familyId
      const family = families.find(f => f.id === familyId)
      if (!family) throw unavailable()
      const issued = input.action === 'invited'
      const invite = await db.familyInvite.findFirst({ where: { familyId, ...(issued ? { createdBy: userId } : { acceptedBy: userId }) },
        orderBy: { createdAt: 'desc' }, select: { id: true } })
      if (invite) await metric(db, userId, input.action, familyId, input.action === 'feed' ? 'first' : invite.id)
    } else if (input.action === 'reminders' && !row.finished) {
      const enabled = input.enabled && row.reminderCount < 2
      const result = await db.maxIntroduction.updateMany({ where: { ...guard, finished: false,
        ...(enabled ? { reminderCount: row.reminderCount } : {}) }, data: {
        reminders: enabled, timezone: input.timezone,
        dueAt: enabled ? new Date(now.getTime() + (row.reminderCount ? 3 : 1) * day) : null,
      } })
      if (!result.count) throw stale()
      if (!input.enabled) await metric(db, userId, 'decline')
    } else if (input.action === 'reset') {
      await write(db, initial, { enabled: false })
    } else if (input.action === 'begin') {
      const family = families.find(f => f.id === input.familyId)
      const selected = family?.children.find(c => c.id === input.childId)
      if ((input.familyId && !family?.full) || (input.childId && !selected) || (family && !selected && !family.owner)) throw unavailable()
      await write(db, { phase: selected ? 'memory' : 'name', childId: selected?.id, familyId: family?.id, epoch: family?.epoch })
      await metric(db, userId, 'dialogue', undefined, 'once')
      if (selected) await metric(db, userId, 'profile', family?.id, selected.id)
    } else if (input.action === 'name' && draft.phase === 'name') {
      await write(db, { ...draft, phase: 'birth', name: input.name })
    } else if (input.action === 'birth' && draft.phase === 'birth') {
      if (input.birth && current && input.birth > today(now, current.timezone)) throw new MemoryFailure('invalid_input', 'Проверьте дату рождения')
      await write(db, { ...draft, phase: 'confirm', birth: input.birth })
      if (!input.birth) await metric(db, userId, 'skip')
    } else if (input.action === 'edit' && ['birth', 'confirm'].includes(draft.phase)) {
      await write(db, { ...draft, phase: 'name' })
    } else if (input.action === 'confirm' && draft.phase === 'confirm' && draft.name) {
      const familyId = input.familyId
      if (draft.familyId && draft.familyId !== familyId) throw unavailable()
      await access.requireOwner({ principal, familyId })
      const name = draft.name
      const birth = draft.birth
      const newFamily = !draft.familyId
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM families WHERE id = ${familyId}::uuid FOR UPDATE`
        const target = await tx.family.findFirst({ where: { id: familyId, status: 'active', ownerUserId: userId,
          members: { some: { userId, role: 'full', revokedAt: null, user: { controlState: 'active' } } } },
          select: { timezone: true, members: { where: { userId }, select: { membershipEpoch: true } },
            children: { where: { deletedAt: null }, select: { displayName: true, id: true, birthDate: true } } } })
        if (!target || (birth && birth > today(now, target.timezone))) throw unavailable()
        const epoch = target.members[0]!.membershipEpoch
        if (draft.epoch && draft.epoch !== epoch) throw unavailable()
        const existing = target.children.find(c => c.displayName.normalize().toLowerCase() === name.normalize().toLowerCase()
          && (!birth || !c.birthDate || c.birthDate.toISOString().slice(0, 10) === birth))
        if (existing || target.children.length >= MAX_FAMILY_CHILDREN) throw stale()
        const profile = await tx.child.create({ data: { familyId, displayName: name, birthDate: birth ? new Date(birth) : null } })
        await write(tx, { phase: 'memory', familyId, childId: profile.id, epoch })
        if (newFamily && !target.children.length && await tx.idempotencyRecord.findFirst({
          where: { actorUserId: userId, operation: 'family.create', key: input.turn, resourceId: familyId }, select: { id: true },
        })) await metric(tx, userId, 'family', familyId, 'once')
        await metric(tx, userId, 'profile', familyId, profile.id)
      })
    } else if (input.action === 'draft' && current && child && ['memory', 'review'].includes(draft.phase)) {
      if ((!input.text && !input.attachment) || input.date > today(now, current.timezone)) throw new MemoryFailure('invalid_input', 'Проверьте дату и содержание')
      if (input.attachment && !await db.mediaAsset.findFirst({ where: { id: input.attachment.mediaId, familyId: current.id,
        uploaderId: userId, originalStatus: 'stored', sourceKind: 'upload', purpose: 'memory', mediaKind: input.attachment.kind,
        deletedAt: null, memories: { none: {} }, albumPhoto: { is: null } } })) throw unavailable()
      await write(db, { ...draft, phase: 'review', text: input.text, date: input.date, attachment: input.attachment, deferred: false })
    } else if (input.action === 'save' && draft.phase === 'review' && current && child && draft.date) {
      const familyId = current.id
      const attachment = draft.attachment
      const occurredAt = localHour(draft.date, current.timezone, 12)
      const id = randomUUID()
      await publisher.publish({ principal, familyId }, { id, childIds: [child.id], body: draft.text ?? '',
        occurredAt: occurredAt > now ? now : occurredAt, mediaIds: attachment ? [attachment.mediaId] : [], kind: attachment?.kind ?? 'note' },
      async tx => {
        if (!await tx.familyMember.findFirst({ where: { familyId, userId, membershipEpoch: current.epoch, role: 'full', revokedAt: null } })) throw unavailable()
        if (attachment && !await tx.mediaAsset.findFirst({ where: { id: attachment.mediaId, uploaderId: userId, sourceKind: 'upload', familyId } })) throw unavailable()
        const first = await firstPublication(tx, userId)
        const isFirst = first ? first.id === id : !row.finished
        await write(tx, { phase: 'card', familyId, epoch: current.epoch, childId: child.id, memoryId: id },
          { finish: { firstId: isFirst ? id : first?.familyId === familyId ? first.id : undefined } })
        await metric(tx, userId, isFirst ? 'first' : 'repeat', familyId, id)
      })
    } else if (input.action === 'noQuestions' && draft.phase === 'card') {
      await write(db, { ...draft, noQuestions: true })
      await metric(db, userId, 'decline')
    } else if (input.action === 'shown' && draft.phase === 'card' && draft.memoryId) {
      if (draft.memoryId === firstMemoryId) await metric(db, userId, 'card', draft.familyId, draft.memoryId)
    } else if (input.action === 'again' && draft.phase === 'card' || input.action === 'cancel' && draft.phase === 'review') {
      await write(db, { phase: 'memory', familyId: draft.familyId, childId: draft.childId, epoch: draft.epoch })
      if (input.action === 'cancel') await metric(db, userId, 'decline')
    } else if (input.action === 'skip' && draft.phase === 'memory' || input.action === 'defer' && draft.phase === 'card') {
      await write(db, { ...draft, deferred: true })
      await metric(db, userId, 'skip')
    } else throw stale()

    const latest = await db.maxIntroduction.findUniqueOrThrow({ where: { userId } })
    const { firstMemoryId: first, ...state } = stored.parse(latest.draft)
    if (state.familyId) {
      // Another request may have selected or created a profile during this open.
      if (state.familyId !== saved.familyId || state.childId !== saved.childId || state.epoch !== saved.epoch) {
        families = await catalog(db, userId)
      }
      const selected = families.find(f => f.id === state.familyId)
      if (!selected?.full || selected.epoch !== state.epoch || (state.childId && !selected.children.some(c => c.id === state.childId))) throw unavailable()
    }
    let hint: IntroView['hint']
    if (state.phase === 'card' && state.memoryId) {
      const record = await db.memory.findFirst({ where: { id: state.memoryId, familyId: state.familyId, authorId: userId,
        status: 'published', deletedAt: null, childTags: { some: { childId: state.childId } },
        authorMembership: { membershipEpoch: state.epoch, role: 'full', revokedAt: null, family: { status: 'active' } } },
        select: { body: true, occurredAt: true, media: { take: 1, select: { mediaId: true, asset: { select: { mediaKind: true } } } } } })
      if (record) {
        const media = record.media[0]
        const familyId = state.familyId
        const memories = { familyId, deletedAt: null, status: 'published' as const, childTags: { some: { childId: state.childId } } }
        if (await db.memory.count({ where: { ...memories, kind: 'photo' }, take: 2 }) >= 2 &&
          !await db.album.findFirst({ where: { familyId, deletedAt: null }, select: { id: true } })) hint = 'album'
        else if (await db.memory.count({ where: { ...memories, kind: 'voice' }, take: 2 }) >= 2) hint = 'voice'
        state.text = record.body
        state.date = today(record.occurredAt, families.find(f => f.id === state.familyId)!.timezone)
        if (media && (media.asset.mediaKind === 'photo' || media.asset.mediaKind === 'voice')) state.attachment = { mediaId: media.mediaId, kind: media.asset.mediaKind }
      } else {
        state.phase = 'regular'
        delete state.memoryId
      }
    }
    const reminderAt = input.action === 'open' && !lost && latest.turn === row.turn && !latest.finished &&
      latest.reminders && latest.reminderCount < 2 && latest.dueAt && latest.dueAt <= now && awake(now, zone)
      ? latest.dueAt.toISOString() : undefined
    return { ...state, hint, turn: latest.turn, reminders: latest.reminders, reminderDue: Boolean(reminderAt), reminderAt,
      remindersAvailable: !latest.finished && latest.reminderCount < 2, first: !latest.finished || Boolean(first && state.memoryId === first),
      families: families.map(f => ({ id: f.id, name: f.name, full: f.full, owner: f.owner, children: f.children, timezone: f.timezone })), product }
  }
}
