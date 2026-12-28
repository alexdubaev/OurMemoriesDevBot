import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import type { DbClient } from '../../../db'
import type { PrismaTransactionClient } from '../../../idempotency'
import type { FamilyAccess, FamilyScope } from '../../families'
import type { GiftSharing, GuestChange } from '../application/ports'
import { GiftFailure } from '../domain/errors'
import { lockScope } from './prisma-gift-repository'

const missing = () => new GiftFailure('not_found', 'Вишлист недоступен')
const conflict = () => new GiftFailure('conflict', 'Статус подарка изменился. Обновите список.')
const hash = (token: string) => createHash('sha256').update(token).digest('hex')

// Same distant marker as the permanent free wishlist in the existing NOT NULL column.
// Only new circles carry this marker. Never reissue or extend a legacy invitation.
const permanent = new Date('9999-12-31T00:00:00Z')
const circleToken = (secret: string, id: string) => createHmac('sha256', secret)
  .update('gift-circle:v1:' + id).digest('base64url')

export class PrismaGiftSharing implements GiftSharing {
  constructor(
    private readonly db: DbClient,
    private readonly access: FamilyAccess,
    private readonly storage: import('../../../storage').PrivateStorage,
    private readonly wishlistEventsEnabled: boolean,
    private readonly invitationSecret: string | undefined,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async owner<T>(scope: FamilyScope, execute: (tx: PrismaTransactionClient) => Promise<T>) {
    await this.access.requireOwner(scope)
    return this.db.$transaction(async (tx) => {
      if (!(await lockScope(tx, scope)).isOwner) throw missing()
      return execute(tx)
    })
  }

  create(scope: FamilyScope, childId?: string, group = false) {
    return this.owner(scope, async (tx) => {
      const familyId = scope.familyId
      const child = await tx.child.findFirst({
        where: { familyId, deletedAt: null, ...(childId ? { id: childId } : {}) }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true },
      })
      if (!child) throw missing()
      const createdAt = this.now()
      await tx.giftShare.deleteMany({ where: { familyId, identityId: null, expiresAt: { lte: createdAt } } })
      if (group) {
        if (!this.wishlistEventsEnabled || !this.invitationSecret) throw missing()
        // Serialize opening the share sheet on two devices even when no circle exists yet.
        const active = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM children WHERE id=${child.id}::uuid AND family_id=${familyId}::uuid
            AND deleted_at IS NULL FOR NO KEY UPDATE`
        if (!active.length) throw missing()
        const previous = await tx.giftCircle.findFirst({
          where: { familyId, childId: child.id, expiresAt: permanent },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true, tokenHash: true },
        })
        if (previous) {
          const token = circleToken(this.invitationSecret, previous.id)
          if (hash(token) === previous.tokenHash) return { token }
        }
        const id = randomUUID()
        const token = circleToken(this.invitationSecret, id)
        await tx.giftCircle.create({ data: {
          id, familyId, childId: child.id, tokenHash: hash(token), createdAt, expiresAt: permanent,
        } })
        return { token }
      }
      const token = randomBytes(32).toString('base64url')
      await tx.giftShare.create({ data: {
        familyId, childId: child.id, tokenHash: hash(token), createdAt,
        expiresAt: new Date(createdAt.getTime() + 7 * 86400_000),
      } })
      return { token }
    })
  }

  list(scope: FamilyScope, childId?: string) {
    return this.owner(scope, async (tx) => {
      const groups = !this.wishlistEventsEnabled ? [] : await tx.giftCircle.findMany({
        where: { familyId: scope.familyId, ...(childId ? { childId } : {}) },
        select: { id: true, createdAt: true, expiresAt: true, _count: { select: { guests: true } } },
        orderBy: { createdAt: 'desc' },
      })
      const rows = await tx.giftShare.findMany({
        where: { familyId: scope.familyId, circleId: null, ...(childId ? { childId } : {}), OR: [{ identityId: { not: null } }, { expiresAt: { gt: this.now() } }] },
        orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true, expiresAt: true, identity: { select: { user: { select: { displayName: true } } } } },
      })
      return { shares: [...groups.map(({ id, createdAt, expiresAt, _count }) => ({
        id, group: true, name: 'Общая ссылка · гостей ' + _count.guests,
        createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString(),
      })), ...rows.map(({ id, createdAt, expiresAt, identity }) => ({
        id, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString(),
        name: identity ? identity.user.displayName?.trim() || 'Гость' : null,
      }))] }
    })
  }

  revoke(scope: FamilyScope, id: string) {
    return this.owner(scope, async (tx) => {
      const circle = !this.wishlistEventsEnabled ? [] : await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM gift_circles WHERE id=${id}::uuid AND family_id=${scope.familyId}::uuid FOR UPDATE`
      if (circle.length) {
        const ids = await tx.giftShare.findMany({ where: { circleId: id }, select: { id: true } })
        await tx.gift.updateMany({
          where: { familyId: scope.familyId, guestReservation: { shareId: { in: ids.map(g => g.id) } } },
          data: { version: { increment: 1 } },
        })
        await tx.giftCircle.delete({ where: { id } })
        return
      }
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM gift_shares WHERE id=${id}::uuid AND family_id=${scope.familyId}::uuid AND circle_id IS NULL FOR UPDATE`
      if (!rows.length) throw missing()
      await tx.gift.updateMany({
        where: { familyId: scope.familyId, guestReservation: { shareId: id } }, data: { version: { increment: 1 } },
      })
      await tx.giftShare.delete({ where: { id } })
    })
  }

  async preview(identityId: string, token: string, giftId: string) {
    // Never accept a media id or issue a reusable signed URL. Check the live grant for each read.
    const [row] = await this.db.$queryRaw<Array<{ key: string }>>`
      SELECT v.object_key AS key FROM gift_shares s
      LEFT JOIN gift_circles r ON r.id=s.circle_id AND r.family_id=s.family_id AND r.child_id=s.child_id
      JOIN families f ON f.id=s.family_id AND f.status='active'
      JOIN children c ON c.family_id=f.id AND c.id=s.child_id AND c.deleted_at IS NULL
      JOIN gifts g ON g.family_id=f.id AND g.child_id=c.id AND g.bought_at IS NULL
      JOIN media_assets a ON a.id=g.photo_media_id AND a.family_id=f.id AND a.purpose='gift'
        AND a.media_kind='photo' AND a.original_status='stored' AND a.deleted_at IS NULL
      JOIN media_variants v ON v.media_id=a.id AND v.family_id=f.id AND v.variant='preview' AND v.mime='image/webp'
      WHERE s.identity_id=${identityId}::uuid AND g.id=${giftId}::uuid
        AND ((s.circle_id IS NULL AND s.token_hash=${hash(token)}) OR r.token_hash=${hash(token)})`
    if (!row || !row.key.startsWith('media-preview/')) throw missing()
    const preview = await this.storage.readObject({ key: row.key })
    if (!preview) throw missing()
    return preview.body
  }

  visit(identityId: string, token: string, change?: GuestChange) {
    return this.db.$transaction(async (tx) => {
      // A group link admits one independent grant per identity. Its deadline only limits new entries.
      const [circle] = !this.wishlistEventsEnabled ? [] : await tx.$queryRaw<Array<{ id: string; familyId: string; childId: string; expires: Date }>>`
        SELECT r.id, r.family_id AS "familyId", r.child_id AS "childId", r.expires_at AS expires
        FROM gift_circles r JOIN families f ON f.id=r.family_id AND f.status='active'
          JOIN children c ON c.id=r.child_id AND c.family_id=f.id AND c.deleted_at IS NULL
        WHERE r.token_hash=${hash(token)} FOR UPDATE OF r`
      let grant = hash(token)
      if (circle) {
        grant = hash(token + ':' + identityId)
        if (!await tx.giftShare.findUnique({ where: { tokenHash: grant } })) {
          if (change || circle.expires <= this.now() || await tx.giftShare.count({ where: { circleId: circle.id } }) >= 100) throw missing()
          await tx.giftShare.create({ data: {
            tokenHash: grant, familyId: circle.familyId, childId: circle.childId, circleId: circle.id,
            identityId, expiresAt: circle.expires,
          } })
        }
      }
      // Serialize first acceptance and revocation. Never grant membership or trust a client family id.
      const [share] = await tx.$queryRaw<Array<{
        id: string; familyId: string; childId: string; identityId: string | null; expiresAt: Date
      }>>`
        SELECT s.id, s.family_id AS "familyId", s.child_id AS "childId",
          s.identity_id AS "identityId", s.expires_at AS "expiresAt"
        FROM gift_shares s JOIN families f ON f.id=s.family_id
          JOIN children c ON c.id=s.child_id AND c.family_id=f.id
        WHERE s.token_hash=${grant} AND f.status='active' AND c.deleted_at IS NULL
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
        if (gift.holder || (booking && booking.shareId !== share.id)
          || await tx.giftPledge.findFirst({ where: { giftId } })) throw conflict()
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
          plan: { select: { pledges: { take: 1, select: { id: true } } } },
        },
      })
      return { gifts: rows.map(({ guestReservation, reservedByUserId, plan, ...gift }) => ({
        ...gift, status: guestReservation?.shareId === share.id ? 'mine' as const
          : guestReservation || reservedByUserId || plan?.pledges.length ? 'taken' as const : 'free' as const,
      })) }
    })
  }
}
