import { createHash, randomBytes } from 'node:crypto'
import type { DbClient } from '../../../db'
import type { PrismaTransactionClient } from '../../../idempotency'
import type { FamilyAccess, FamilyScope } from '../../families'
import type { GiftSharing, GuestChange } from '../application/ports'
import { GiftFailure } from '../domain/errors'
import { lockScope } from './prisma-gift-repository'

const missing = () => new GiftFailure('not_found', 'Вишлист недоступен')
const conflict = () => new GiftFailure('conflict', 'Статус подарка изменился. Обновите список.')
const hash = (token: string) => createHash('sha256').update(token).digest('hex')

export class PrismaGiftSharing implements GiftSharing {
  constructor(
    private readonly db: DbClient,
    private readonly access: FamilyAccess,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async owner<T>(scope: FamilyScope, execute: (tx: PrismaTransactionClient) => Promise<T>) {
    await this.access.requireOwner(scope)
    return this.db.$transaction(async (tx) => {
      if (!(await lockScope(tx, scope)).isOwner) throw missing()
      return execute(tx)
    })
  }

  create(scope: FamilyScope, childId?: string) {
    return this.owner(scope, async (tx) => {
      const familyId = scope.familyId
      const child = await tx.child.findFirst({
        where: { familyId, deletedAt: null, ...(childId ? { id: childId } : {}) }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true },
      })
      if (!child) throw missing()
      const token = randomBytes(32).toString('base64url')
      const createdAt = this.now()
      await tx.giftShare.deleteMany({ where: { familyId, identityId: null, expiresAt: { lte: createdAt } } })
      await tx.giftShare.create({ data: {
        familyId, childId: child.id, tokenHash: hash(token), createdAt,
        expiresAt: new Date(createdAt.getTime() + 7 * 86400_000),
      } })
      return { token }
    })
  }

  list(scope: FamilyScope, childId?: string) {
    return this.owner(scope, async (tx) => {
      const rows = await tx.giftShare.findMany({
        where: { familyId: scope.familyId, ...(childId ? { childId } : {}), OR: [{ identityId: { not: null } }, { expiresAt: { gt: this.now() } }] },
        orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true, expiresAt: true, identity: { select: { user: { select: { displayName: true } } } } },
      })
      return { shares: rows.map(({ id, createdAt, expiresAt, identity }) => ({
        id, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString(),
        name: identity ? identity.user.displayName?.trim() || 'Гость' : null,
      })) }
    })
  }

  revoke(scope: FamilyScope, id: string) {
    return this.owner(scope, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM gift_shares WHERE id=${id}::uuid AND family_id=${scope.familyId}::uuid FOR UPDATE`
      if (!rows.length) throw missing()
      await tx.gift.updateMany({
        where: { familyId: scope.familyId, guestReservation: { shareId: id } }, data: { version: { increment: 1 } },
      })
      await tx.giftShare.delete({ where: { id } })
    })
  }

  visit(identityId: string, token: string, change?: GuestChange) {
    return this.db.$transaction(async (tx) => {
      // Serialize first acceptance and revocation. Never grant membership or trust a client family id.
      const [share] = await tx.$queryRaw<Array<{
        id: string; familyId: string; childId: string; identityId: string | null; expiresAt: Date
      }>>`
        SELECT s.id, s.family_id AS "familyId", s.child_id AS "childId",
          s.identity_id AS "identityId", s.expires_at AS "expiresAt"
        FROM gift_shares s JOIN families f ON f.id=s.family_id
          JOIN children c ON c.id=s.child_id AND c.family_id=f.id
        WHERE s.token_hash=${hash(token)} AND f.status='active' AND c.deleted_at IS NULL
        FOR SHARE OF f,c FOR UPDATE OF s`
      if (!share) throw missing()
      const now = this.now()
      if (!share.identityId) {
        if (change || share.expiresAt <= now) throw missing()
        await tx.giftShare.update({ where: { id: share.id }, data: { identityId } })
      } else if (share.identityId !== identityId) throw missing()

      const { familyId, childId } = share
      if (change) {
        const { giftId, action, expectedVersion } = change
        // Family and guest writers take the same row lock before inspecting either kind of booking.
        const [gift] = await tx.$queryRaw<Array<{ version: number; holder: string | null }>>`
          SELECT version, reserved_by_user_id AS holder FROM gifts WHERE id=${giftId}::uuid
            AND family_id=${familyId}::uuid AND child_id=${childId}::uuid AND bought_at IS NULL FOR UPDATE`
        if (!gift) throw missing()
        const booking = await tx.guestReservation.findUnique({ where: { giftId } })
        if (gift.holder || (booking && booking.shareId !== share.id)) throw conflict()
        if (Boolean(booking) !== (action === 'reserve')) {
          if (gift.version !== expectedVersion) throw conflict()
          if (booking) await tx.guestReservation.delete({ where: { giftId } })
          else await tx.guestReservation.create({ data: { giftId, shareId: share.id, reservedAt: now } })
          await tx.gift.update({ where: { id: giftId }, data: { version: { increment: 1 } } })
        }
      }
      const rows = await tx.gift.findMany({
        where: { familyId, childId, boughtAt: null }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        select: {
          id: true, title: true, url: true, price: true, version: true,
          reservedByUserId: true, guestReservation: { select: { shareId: true } },
        },
      })
      return { gifts: rows.map(({ guestReservation, reservedByUserId, ...gift }) => ({
        ...gift, status: guestReservation?.shareId === share.id ? 'mine' as const
          : guestReservation || reservedByUserId ? 'taken' as const : 'free' as const,
      })) }
    })
  }
}
