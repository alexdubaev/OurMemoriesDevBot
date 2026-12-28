import type { GiftEventAction, GiftInvitationAction } from '@web-app-demo/contracts'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import { conflict, invalid, unavailable } from '../domain/gift-event-rules'
import { prepareItems, type LockedList } from './event-list'
import { freeItems } from './wishlist-store'

type Purchase = Extract<GiftEventAction | GiftInvitationAction, { giftId: string }>
type Manager = { userId: string | null }
type Visitor = { guestHash: string }

export async function changePurchase(tx: Tx, source: LockedList, input: Purchase, actor: Manager | Visitor) {
  const { giftId } = input
  await prepareItems(tx, source, [giftId])
  const plan = await tx.giftPlan.findUniqueOrThrow({ where: { giftId }, include: { pledges: true } })
  if (plan.ownerHash !== source.ownerHash) throw unavailable()
  const gift = source.row ? null : await tx.gift.findUniqueOrThrow({ where: { id: giftId }, include: { guestReservation: true } })
  const free = source.row && freeItems(source.row).find(item => item.id === giftId)
  const taken = !!(gift?.guestReservation || gift?.reservedByUserId || free?.holder)
  const version = source.row?.version ?? gift!.version
  if (input.expectedVersion !== version || gift?.boughtAt || plan.giftedAt) throw conflict()
  if (input.action !== 'gift' && plan.purchasedAt) throw conflict()
  const whole = plan.pledges.some(p => p.amount === null)
  const total = plan.pledges.reduce((sum, p) => sum + Number(p.amount), 0)

  if ('guestHash' in actor) {
    if (taken) throw conflict()
    const { guestHash } = actor
    const mine = plan.pledges.find(p => p.guestHash === guestHash)
    if (input.action === 'cancel') {
      if (!mine) throw conflict()
      await tx.giftPledge.delete({ where: { id: mine.id } })
    } else if (input.action === 'reserve') {
      if (plan.pledges.length) throw conflict()
      await tx.giftPledge.create({ data: { giftId, guestHash, name: input.name } })
    } else if (input.action === 'pledge') {
      if (!plan.target || whole || total - Number(mine?.amount ?? 0) + input.amount > Number(plan.target)) throw conflict()
      const data = { amount: BigInt(input.amount), name: input.name }
      if (mine) await tx.giftPledge.update({ where: { id: mine.id }, data })
      else await tx.giftPledge.create({ data: { giftId, guestHash, ...data } })
    } else throw invalid()
  } else if (input.action === 'configure') {
    const target = input.plan?.target ?? null
    if (plan.pledges.some(p => p.amount !== null) && target !== Number(plan.target)) throw conflict()
    await tx.giftPlan.update({ where: { giftId }, data: {
      target: target === null ? null : BigInt(target),
      organizer: input.plan?.organizer ?? null, contact: input.contactConsent ? input.plan?.contact ?? null : null,
    } })
    if (free) free.priority = input.priority
  } else if (input.action === 'release') {
    if (!plan.pledges.some(p => p.id === input.pledgeId)) throw unavailable()
    await tx.giftPledge.delete({ where: { id: input.pledgeId } })
  } else if (input.action === 'purchase') {
    if (taken || (!whole && (!plan.target || total !== Number(plan.target)))) throw conflict()
    await tx.giftPlan.update({ where: { giftId }, data: { purchasedAt: new Date() } })
  } else if (input.action === 'gift') {
    if (!plan.purchasedAt) throw conflict()
    await tx.giftPlan.update({ where: { giftId }, data: { giftedAt: new Date() } })
  } else throw invalid()

  if (source.row) {
    source.row = await tx.freeWishlist.update({ where: { ownerHash: source.row.ownerHash }, data: {
      ...(input.action === 'configure' ? { items: freeItems(source.row) } : {}), version: { increment: 1 },
    } })
  } else {
    // Mirror gifted entries in legacy family history without inventing a family
    // account for a visitor. The ledger remains the source of participants.
    const history = input.action === 'gift' && 'userId' in actor
      ? { reservedByUserId: actor.userId, reservedAt: plan.purchasedAt, boughtAt: new Date() }
      : {}
    await tx.gift.update({ where: { id: giftId }, data: {
      ...history, ...(input.action === 'configure' ? { priority: input.priority } : {}), version: { increment: 1 },
    } })
  }
}
