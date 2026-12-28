import { createHmac, randomUUID } from 'node:crypto'
import sharp from 'sharp'
import {
  giftEventPageSchema, giftInvitationPageSchema,
  type GiftEventAction, type GiftEventCard, type GiftInvitationAction,
} from '@web-app-demo/contracts'
import type { DbClient } from '../../../db'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { FamilyAccess, FamilyScope } from '../../families'
import { assertMayEditGifts } from '../domain/gift-rules'
import { conflict, invalid, unavailable } from '../domain/gift-event-rules'
import { lockScope } from './prisma-gift-repository'
import { lockSource, prepareItems, readGifts, sourceFilter, type LockedList } from './event-list'
import { changePurchase } from './event-purchase'
import { digest, ownerKey } from './wishlist-store'

type Family = { scope: FamilyScope; access: FamilyAccess; secret: string }
type Free = { session: string }
type Edit = Exclude<GiftEventAction, { action: 'open' } | { giftId: string }>
type Mutation = Exclude<GiftInvitationAction | GiftEventAction, { action: 'open' }>

const invitationToken = (secret: string, nonce: string) => createHmac('sha256', secret)
  .update('gift-invitation:v1:' + nonce).digest('base64url')

async function raster(data: string | null) {
  if (!data) return null
  try {
    const input = Buffer.from(data.slice('data:image/jpeg;base64,'.length), 'base64')
    if (input.length > 450 * 1024 || input[0] !== 255 || input[1] !== 216 || input[2] !== 255) throw invalid()
    const img = sharp(input, { limitInputPixels: 16_000_000, failOn: 'error', pages: 1 })
    if ((await img.metadata()).format !== 'jpeg') throw invalid()
    const output = await img.rotate().resize(1080, 1080, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 }).toBuffer()
    if (output.length > 450 * 1024) throw invalid()
    return 'data:image/jpeg;base64,' + output.toString('base64')
  } catch { throw invalid() }
}

async function once(tx: Tx, actor: string, input: Mutation, execute: () => Promise<string | null>) {
  const requestId = input.requestId
  const fingerprint = digest(JSON.stringify(input))
  // Callers already hold the same list lock. Replay only the resource ID,
  // then project live state after repeating all scope and access checks.
  const stored = await tx.giftRequest.findUnique({ where: { actor_requestId: { actor, requestId } } })
  if (stored) {
    if (stored.fingerprint !== fingerprint) throw conflict()
    return stored.eventId
  }
  const eventId = await execute()
  await tx.giftRequest.create({ data: { actor, requestId, fingerprint, eventId } })
  return eventId
}

async function issue(tx: Tx, eventId: string, secret: string) {
  const nonce = randomUUID()
  const tokenHash = digest(invitationToken(secret, nonce))
  await tx.giftInvitation.upsert({ where: { eventId }, create: { eventId, nonce, tokenHash }, update: { nonce, tokenHash } })
}

async function editEvent(tx: Tx, source: LockedList, input: Edit, secret: string) {
  const filter = sourceFilter(source)
  const current = input.eventId ? await tx.giftEvent.findFirst({ where: { ...filter, id: input.eventId } }) : null
  if (input.eventId && !current) throw unavailable()
  if (current?.version !== input.expectedVersion) throw conflict()
  if (input.action === 'save') {
    if (current && (current.state === 'closed' || current.state === 'archived')) throw conflict()
    if (current?.state === 'published' && !input.publish) throw conflict()
    if (input.publish && !input.items.length) throw invalid()
    if (!current && source.row && await tx.giftEvent.findFirst({ where: filter })) throw conflict()
    const timezone = source.timezone ?? input.timezone ?? current?.timezone
    if (!timezone) throw invalid()
    try { new Intl.DateTimeFormat('ru', { timeZone: timezone }) } catch { throw invalid() }
    const ids = input.items.map(item => item.giftId)
    await prepareItems(tx, source, ids)
    if (input.publish && !await tx.giftPlan.findFirst({
      where: { giftId: { in: ids }, giftedAt: null, ownerHash: source.ownerHash,
        ...(source.row ? {} : { familyGift: { boughtAt: null, familyId: source.familyId, childId: source.childId } }) },
      select: { giftId: true },
    })) throw invalid()
    const previous = current?.card as GiftEventCard | undefined
    const photo = previous?.photo === input.card.photo ? input.card.photo : await raster(input.card.photo)
    const data = {
      timezone, card: { ...input.card, photo }, photoConsent: !!photo && input.photoConsent,
      state: input.publish ? 'published' : 'draft',
    }
    const event = current
      ? await tx.giftEvent.update({ where: { id: current.id }, data: { ...data, version: { increment: 1 } } })
      : await tx.giftEvent.create({ data: { ...filter, ...data } })
    if (current) await tx.giftEventItem.deleteMany({ where: { eventId: event.id } })
    if (input.items.length) await tx.giftEventItem.createMany({
      data: input.items.map(item => ({ eventId: event.id, giftId: item.giftId, priority: item.priority })),
    })
    // An ordinary design edit must never reactivate a previously revoked invitation.
    if (input.publish && current?.state !== 'published') await issue(tx, event.id, secret)
    return event.id
  }
  if (!current || current.state === 'archived') throw conflict()
  const eventId = current.id
  if (input.action === 'reissue' || input.action === 'revoke') {
    if (current.state !== 'published') throw conflict()
    if (input.action === 'reissue') await issue(tx, eventId, secret)
  }
  if (input.action !== 'reissue') await tx.giftInvitation.deleteMany({ where: { eventId } })
  const state = input.action === 'close' ? 'closed' : input.action === 'archive' ? 'archived' : current.state
  await tx.giftEvent.update({ where: { id: eventId }, data: { state, version: { increment: 1 } } })
  return eventId
}

async function ensureSelected(tx: Tx, source: LockedList, eventId: string, giftId: string) {
  const found = await tx.giftEventItem.findFirst({
    where: { eventId, giftId, event: sourceFilter(source) }, select: { giftId: true },
  })
  if (!found) throw unavailable()
}

export class PrismaGiftEvents {
  constructor(private readonly db: DbClient) {}

  async manage(actor: Family | Free, input: GiftEventAction) {
    const family = 'scope' in actor ? actor : null
    if (family) await family.access.requireMember(family.scope)
    const secret = 'scope' in actor ? actor.secret : actor.session
    const scope = family?.scope
    if (Boolean(scope) !== Boolean(input.childId)) throw invalid()
    return this.db.$transaction(async tx => {
      const member = scope && await lockScope(tx, scope)
      if (member && input.action !== 'open') assertMayEditGifts(member)
      const manager = !member || member.role === 'full'
      const source = await lockSource(tx, {
        familyId: scope?.familyId ?? null, childId: input.childId ?? null,
        ownerHash: scope ? null : ownerKey(secret),
      })
      const key = digest('manager:' + (scope ? member!.userId + ':' + input.childId : source.row!.linkHash))
      const eventId = input.action === 'open' ? input.eventId : await once(tx, key, input, async () => {
        if ('giftId' in input) {
          if (input.eventId) await ensureSelected(tx, source, input.eventId, input.giftId)
          await changePurchase(tx, source, input, { userId: member?.userId ?? null })
          return input.eventId ?? null
        }
        return editEvent(tx, source, input, secret)
      })
      const where = { ...sourceFilter(source), ...(!manager && { state: 'published' }) }
      const summaries = await tx.giftEvent.findMany({
        where, orderBy: { id: 'desc' },
        select: { id: true, card: true, state: true, version: true,
          invitation: { select: { eventId: true } }, _count: { select: { items: true } } },
      })
      const events = summaries.map(({ id, version, state, card, _count, invitation }) => {
        const { title, date } = card as GiftEventCard
        return { id, version, state, title, date, count: _count.items, active: !!invitation }
      })
      const selected = eventId && await tx.giftEvent.findFirst({
        where: { ...where, id: eventId },
        include: { invitation: true, items: { select: { giftId: true, priority: true } } },
      })
      if (eventId && !selected) throw unavailable()
      const current = selected ? selected.card as GiftEventCard : null
      const event = selected && current ? {
        ...events.find(e => e.id === selected.id), items: selected.items, timezone: selected.timezone,
        card: { ...current, photo: manager || selected.photoConsent ? current.photo : null },
        token: manager && selected.invitation ? invitationToken(secret, selected.invitation.nonce) : null,
        photoConsent: selected.photoConsent,
      } : null
      const page = await readGifts(tx, source, { ...(input.action === 'open' ? input : {}), scope, manager, eventId: eventId ?? undefined })
      return giftEventPageSchema.parse({ events, event, ...page })
    })
  }

  visit(session: string, input: GiftInvitationAction) {
    return this.db.$transaction(async tx => {
      const tokenHash = digest(input.token)
      const grant = await tx.giftInvitation.findUnique({ where: { tokenHash }, select: {
        event: { select: { id: true, familyId: true, childId: true, ownerHash: true } },
      } })
      if (!grant) throw unavailable()
      const source = await lockSource(tx, grant.event)
      const eventId = grant.event.id
      const event = await tx.giftEvent.findFirst({ where: {
        ...sourceFilter(source), id: eventId, state: 'published', invitation: { tokenHash },
      } })
      if (!event) throw unavailable()
      const guestHash = digest('visitor:' + session + ':' + (source.childId ?? source.row!.linkHash))
      if (input.action !== 'open') {
        await ensureSelected(tx, source, eventId, input.giftId)
        await once(tx, guestHash, input, async () => {
          await changePurchase(tx, source, input, { guestHash })
          return eventId
        })
      }
      const data = await readGifts(tx, source, { ...(input.action === 'open' ? input : {}), eventId, visitor: guestHash })
      const card = event.card as GiftEventCard
      return giftInvitationPageSchema.parse({
        card: { ...card, photo: event.photoConsent ? card.photo : null }, nextCursor: data.nextCursor,
        gifts: data.gifts.map(({ id, title, url, price, version, priority, plan, status, mine }) =>
          ({ id, title, url, price, version, priority, plan, status, mine })),
      })
    })
  }
}
