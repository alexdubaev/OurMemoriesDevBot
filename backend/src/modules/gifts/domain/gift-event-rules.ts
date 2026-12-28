import type { GiftEventPage, GiftPriority } from '@web-app-demo/contracts'
import { GiftFailure } from './errors'

export const unavailable = () => new GiftFailure('not_found', 'Приглашение больше не действует. Попросите организатора прислать новое')
export const conflict = () => new GiftFailure('conflict', 'Список изменился. Обновите его и подтвердите действие ещё раз.')
export const invalid = () => new GiftFailure('invalid_input', 'Проверьте параметры события или подарка')

type Participant = { id: string; name: string; guestHash: string; amount: bigint | null }
type Plan = {
  target: bigint | null; organizer: string | null; contact: string | null; purchasedAt: Date | null
  giftedAt: Date | null; pledges: Participant[]
}

export function toPledge({ id, name, amount }: Participant) {
  return { id, name, amount: amount === null ? null : Number(amount) }
}

export function statusOf(plan: Plan | null, taken: boolean, gifted: boolean, visitor?: string) {
  const members = plan?.pledges ?? []
  const mine = members.find(p => p.guestHash === visitor)
  const pledged = members.reduce((total, p) => total + Number(p.amount), 0)
  const target = Number(plan?.target)
  const status: GiftEventPage['gifts'][number]['status'] = gifted || plan?.giftedAt ? 'gifted'
    : plan?.purchasedAt ? 'purchased'
    : taken || members.some(p => p.amount === null) || (target && pledged >= target) ? 'taken'
    : pledged > 0 ? 'sharing' : 'free'
  return {
    status,
    mine: mine ? toPledge(mine) : null,
    plan: plan?.target ? {
      target, organizer: plan.organizer!, contact: plan.contact, pledged, remaining: target - pledged,
      participants: members.filter(p => p.amount !== null).length,
    } : null,
  }
}

const priorityRank = { high: 0, normal: 1, low: 2 }
const availability = { free: 0, sharing: 0, taken: 1, purchased: 1, gifted: 2 }
type Item = { status: keyof typeof availability; priority: GiftPriority }

export function itemOrder(a: Item, b: Item) {
  return availability[a.status] - availability[b.status] || priorityRank[a.priority] - priorityRank[b.priority]
}

export function pageOf<T extends { id: string }>(items: T[], cursor?: string, limit = 30) {
  const start = cursor ? items.findIndex(item => item.id === cursor) + 1 : 0
  if (cursor && !start) throw conflict()
  const gifts = items.slice(start, start + limit)
  return { gifts, nextCursor: start + gifts.length < items.length ? gifts.at(-1)!.id : null }
}
