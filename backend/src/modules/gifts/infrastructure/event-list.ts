import type { GiftEventPage, GiftPriority } from '@web-app-demo/contracts'
import type { FreeWishlist, Gift, GiftEvent } from '../../../generated/prisma/client'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { FamilyScope } from '../../families'
import { conflict, itemOrder, pageCursor, pageOf, pageOffset, statusOf, toPledge, unavailable } from '../domain/gift-event-rules'
import { project } from './prisma-gift-repository'
import { freeItems, lockFreeList } from './wishlist-store'

type Source =
  | { familyId: string; childId: string; ownerHash: null; timezone: string; row: null }
  | { familyId: null; childId: null; ownerHash: string; timezone: null; row: FreeWishlist }

export async function lockSource(tx: Tx, input: Pick<GiftEvent, 'familyId' | 'childId' | 'ownerHash'>): Promise<Source> {
  const { familyId, childId, ownerHash } = input
  if (ownerHash) {
    const row = await lockFreeList(tx, ownerHash)
    if (!row) throw unavailable()
    return { familyId: null, childId: null, ownerHash, timezone: null, row }
  }
  if (!familyId || !childId) throw unavailable()
  // The child row serializes all events of this list, including token rotation.
  // Legacy reservation writers also lock the specific gift before changing it.
  const [family] = await tx.$queryRaw<{ timezone: string }[]>`
    SELECT f.timezone FROM families f JOIN children c ON c.family_id=f.id
    WHERE f.status='active' AND f.id=${familyId}::uuid AND c.id=${childId}::uuid AND c.deleted_at IS NULL
    FOR SHARE OF f FOR UPDATE OF c`
  if (!family) throw unavailable()
  return { familyId, childId, ownerHash: null, timezone: family.timezone, row: null }
}

export function sourceFilter({ familyId, childId, ownerHash }: Source) {
  return { familyId, childId, ownerHash }
}

export async function prepareItems(tx: Tx, source: Source, ids: string[]) {
  if (!ids.length) return
  const allowed = source.row
    ? new Set(freeItems(source.row).map(i => i.id))
    : new Set((await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM gifts WHERE family_id=${source.familyId}::uuid AND child_id=${source.childId}::uuid
      AND id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`).map(i => i.id))
  if (ids.some(id => !allowed.has(id))) throw unavailable()
  if (new Set(ids).size !== ids.length) throw conflict()
  await tx.giftPlan.createMany({ skipDuplicates: true, data: ids.map(giftId => ({
    giftId, ownerHash: source.ownerHash, familyGiftId: source.row ? null : giftId,
  })) })
}

export type LockedList = Source
type Page = { cursor?: string; limit?: number }
type Options = Page & { eventId?: string; visitor?: string; scope?: FamilyScope; manager?: boolean }
type DisplayGift = GiftEventPage['gifts'][number]

/** Page in SQL before resolving family members or loading individual commitments. */
async function familyPage(tx: Tx, source: Source, { eventId, cursor, limit = 30, visitor }: Options) {
  const start = pageOffset(cursor)
  const result = await tx.$queryRaw<{ id: string; priority: GiftPriority; fingerprint: string }[]>`
    WITH scoped AS (
      SELECT g.id, g.created_at, COALESCE(i.priority,g.priority) AS priority,
        CASE WHEN g.bought_at IS NOT NULL OR p.gifted_at IS NOT NULL THEN 2
             WHEN g.reserved_by_user_id IS NOT NULL OR r.gift_id IS NOT NULL OR p.purchased_at IS NOT NULL
              OR sums.whole OR sums.total >= p.target THEN 1 ELSE 0 END AS occupied
      FROM gifts g
      LEFT JOIN gift_event_items i ON i.gift_id=g.id AND i.event_id=${eventId ?? null}::uuid
      LEFT JOIN guest_reservations r ON r.gift_id=g.id
      LEFT JOIN gift_plans p ON p.family_gift_id=g.id
      LEFT JOIN LATERAL (
        SELECT bool_or(amount IS NULL) AS whole, sum(amount) AS total FROM gift_pledges WHERE gift_id=g.id
      ) sums ON true
      WHERE g.family_id=${source.familyId}::uuid AND g.child_id=${source.childId}::uuid
        AND (${eventId ?? null}::uuid IS NULL OR i.event_id IS NOT NULL)
        AND (${!!visitor}::boolean = false OR (g.bought_at IS NULL AND p.gifted_at IS NULL))
    ), ranked AS (
      SELECT id, priority, row_number() OVER (ORDER BY occupied,
        CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
        created_at DESC, id DESC) AS position FROM scoped
    ), ordering AS (
      SELECT encode(sha256(convert_to(string_agg(id::text, ',' ORDER BY position), 'UTF8')), 'hex') AS fingerprint
      FROM ranked
    )
    SELECT id, priority, fingerprint FROM ranked CROSS JOIN ordering
    WHERE position > ${start} ORDER BY position LIMIT ${limit + 1}`
  if (cursor && (!result[0] || cursor !== pageCursor(start, result[0].fingerprint))) throw conflict()
  const ids = result.slice(0, limit).map(item => item.id)
  const rows = await tx.gift.findMany({ where: { id: { in: ids }, familyId: source.familyId!, childId: source.childId! },
    include: { guestReservation: true, plan: { include: { pledges: { orderBy: { id: 'asc' } } } } } })
  const byId = new Map(rows.map(row => [row.id, row]))
  return { rows: result.slice(0, limit).map(({ id, priority }) => ({ row: byId.get(id)!, priority })).filter(x => x.row),
    nextCursor: result.length > limit ? pageCursor(start + limit, result[0]!.fingerprint) : null }
}

function fields(item: Pick<Gift, 'id' | 'title' | 'url' | 'price'>, priority: GiftPriority, version: number) {
  return { id: item.id, title: item.title, url: item.url, price: item.price, priority, version }
}

export async function readGifts(tx: Tx, source: Source, options: Options) {
  const { eventId, manager, scope, visitor } = options
  if (!source.row) {
    const { rows, nextCursor } = await familyPage(tx, source, options)
    const details = scope ? await project(tx, scope, rows.map(item => item.row)) : []
    const gifts: DisplayGift[] = rows.map(({ row, priority }, index) => ({
      ...fields(row, priority, row.version),
      ...statusOf(row.plan, !!row.reservedByUserId || !!row.guestReservation, !!row.boughtAt, visitor),
      basePriority: row.priority as GiftPriority, familyGift: details[index] ?? null, freePhoto: null,
      pledges: manager ? row.plan?.pledges.map(toPledge) ?? [] : [],
    }))
    return { gifts, nextCursor }
  }
  const free = source.row
  const plans = await tx.giftPlan.findMany({ where: { ownerHash: source.ownerHash, ...(eventId && { events: { some: { eventId } } }) },
    include: { pledges: { orderBy: { id: 'asc' } }, events: { where: { eventId: eventId ?? nullEventId } } } })
  const byId = new Map(plans.map(plan => [plan.giftId, plan]))
  const items = freeItems(free).reverse().flatMap<DisplayGift>(item => {
    const plan = byId.get(item.id)
    if (eventId && !plan) return []
    const state = statusOf(plan ?? null, !!item.holder, false, visitor)
    if (visitor && state.status === 'gifted') return []
    const basePriority = item.priority ?? 'normal'
    return [{ ...fields(item, (plan?.events[0]?.priority as GiftPriority | null) ?? basePriority, free.version),
      ...state, basePriority, familyGift: null, freePhoto: visitor ? null : item.photo,
      pledges: manager ? plan?.pledges.map(toPledge) ?? [] : [] }]
  })
  return pageOf(items.sort(itemOrder), options.cursor, options.limit)
}

const nullEventId = '00000000-0000-0000-0000-000000000000'
