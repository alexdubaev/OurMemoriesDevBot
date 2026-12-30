import { redactIntroductionDrafts } from '../../../intro-privacy'
import { createHash, createHmac } from 'node:crypto'

import {
  childResponseSchema,
  createInviteResponseSchema,
  familyResponseSchema,
  MAX_FAMILY_CHILDREN,
} from '@web-app-demo/contracts'
import type {
  AcceptInviteResponse,
  AvatarCrop,
  ChildResponse,
  CompleteChildProfileRequest,
  CreateChildRequest,
  CreateFamilyRequest,
  CreateInviteRequest,
  CreateInviteResponse,
  FamilyDto,
  FamilyHomeQuery,
  FamilyHomeResponse,
  FamilyInviteDto,
  FamilyMemberDto,
  FamilyMeResponse,
  FamilyUsage,
  FamilyResponse,
  InvitePreviewResponse,
  UpdateChildRequest,
  UpdateFamilyRequest,
  UpdateMemberRoleRequest,
} from '@web-app-demo/contracts'

import type { DbClient } from '../../../db'
import type { IdempotencyExecutor, JsonObject } from '../../../idempotency'
import { insertTask } from '../../../outbox/store'
import { FamilyFailure } from '../domain/errors'
import { isBirthDateOnOrBeforeFamilyToday } from '../domain/family-date'
import { decodeFamilyHomeCursor, encodeFamilyHomeCursor } from './family-home-cursor'
import type { FamilyAccess, FamilyCreatePrincipal, FamilyScope, PersistenceErrorClassifier } from './ports'

type Principal = FamilyScope['principal']
type TransactionClient = Parameters<Parameters<DbClient['$transaction']>[0]>[0]

// A protected send can hold the family lock for 15 s, including when a
// previously committed removal is being confirmed again after a lost reply.
const membershipTransitionOptions = { timeout: 20_000 } as const

export class FamilyService {
  constructor(
    private readonly db: DbClient,
    private readonly access: FamilyAccess,
    private readonly persistenceErrors: PersistenceErrorClassifier,
    private readonly idempotency: IdempotencyExecutor<TransactionClient>,
    private readonly idempotencySecret: string,
    private readonly familyQuotaBytes: number,
    private readonly now: () => Date = () => new Date(),
    private readonly multiFamilyActivation: 'off' | 'on' = 'off',
    private readonly introductionEnabled = false,
  ) {}

  async getMe(user: {
    id: string
    email: string | null
    displayName: string | null
    role: 'user' | 'admin'
    createdAt: string
  }): Promise<FamilyMeResponse> {
    const memberships = await this.db.familyMember.findMany({
      where: { userId: user.id, revokedAt: null, family: { status: 'active' } },
      include: { family: true },
      take: 2,
    })
    if (memberships.length > 1) {
      throw new FamilyFailure('conflict', 'Обновите приложение для работы с несколькими семьями')
    }
    const membership = memberships[0]
    return {
      user,
      activeFamily: membership ? {
        id: membership.family.id,
        name: membership.family.name,
        role: membership.role,
        isOwner: membership.family.ownerUserId === user.id,
      } : null,
      limits: { activeFamiliesMaximum: 1 },
    }
  }

  async getFamilies(principal: FamilyCreatePrincipal, query: FamilyHomeQuery): Promise<FamilyHomeResponse> {
    const { userId } = principal
    const { response, activeIds } = await this.db.$transaction(async (tx) => {
      // The aggregate is one bounded DB value; the indexed user membership scan never
      // materializes every family card in the API process.
      const snapshots = await tx.$queryRaw<Array<{ snapshot: string; activeCount: bigint }>>`
        SELECT COALESCE(md5(string_agg(
                 jsonb_build_array(f.id, normalize(f.name, NFC), f.owner_user_id,
                   m.role::text, m.membership_epoch, m.family_display_name)::text,
                 ',' ORDER BY (CASE WHEN f.owner_user_id = ${userId}::uuid THEN 0 ELSE 1 END),
                   normalize(f.name, NFC) COLLATE "C", f.id
               )), md5('')) AS snapshot,
               COUNT(*) AS "activeCount"
          FROM family_members m
          JOIN families f ON f.id = m.family_id
         WHERE m.user_id = ${userId}::uuid AND m.revoked_at IS NULL AND f.status = 'active'
      `
      const { snapshot, activeCount } = snapshots[0]!
      const after = query.cursor
        ? decodeFamilyHomeCursor(query.cursor, userId, snapshot, this.idempotencySecret, this.now())
        : null
      const afterRank = after?.rank ?? null
      const afterName = after?.name ?? null
      const afterFamilyId = after?.familyId ?? null
      const pageKeys = await tx.$queryRaw<Array<{ familyId: string; rank: number; sortName: string }>>`
        SELECT f.id AS "familyId",
               CASE WHEN f.owner_user_id = ${userId}::uuid THEN 0 ELSE 1 END AS rank,
               normalize(f.name, NFC) AS "sortName"
          FROM family_members m
          JOIN families f ON f.id = m.family_id
         WHERE m.user_id = ${userId}::uuid AND m.revoked_at IS NULL AND f.status = 'active'
           AND (${afterRank}::integer IS NULL OR
             (CASE WHEN f.owner_user_id = ${userId}::uuid THEN 0 ELSE 1 END,
               normalize(f.name, NFC) COLLATE "C", f.id) >
             (${afterRank}::integer, ${afterName}::text COLLATE "C", ${afterFamilyId}::uuid))
         ORDER BY rank, normalize(f.name, NFC) COLLATE "C", f.id
         LIMIT ${query.limit + 1}
      `
      const visibleKeys = pageKeys.slice(0, query.limit)
      const memberships = visibleKeys.length ? await tx.familyMember.findMany({
        where: { userId, revokedAt: null, familyId: { in: visibleKeys.map((key) => key.familyId) } },
        select: {
          role: true, familyDisplayName: true, membershipEpoch: true,
          family: {
            select: {
              id: true, name: true, ownerUserId: true, unreadTrackingActivatedAt: true,
              children: { ...oldestLiveChild, select: { displayName: true, birthDate: true, sex: true, avatarMediaId: true, avatarCrop: true } },
            },
          },
        },
      }) : []
      const byFamilyId = new Map(memberships.map((membership) => [membership.family.id, membership]))
      const activeIds = visibleKeys.filter((key) => byFamilyId.get(key.familyId)?.family.unreadTrackingActivatedAt)
        .map((key) => key.familyId)
      const ownedFamily = await tx.family.findFirst({
        where: { ownerUserId: userId, status: { not: 'deleted' } },
        select: { id: true, status: true },
      })
      const admitted = this.multiFamilyActivation === 'off' && principal.externalIdentity
        ? await tx.pilotAdmission.findFirst({
          where: {
            provider: principal.externalIdentity.provider,
            subject: principal.externalIdentity.subject,
            revokedAt: null,
          },
          select: { id: true },
        }) : null
      const items = visibleKeys.map((key) => {
        const { family, role, familyDisplayName, membershipEpoch } = byFamilyId.get(key.familyId)!
        const child = family.children[0]
        const isOwner = family.ownerUserId === userId
        const ready = !!child && isCompletedChild(child)
        const full = role === 'full'
        return {
          familyId: family.id,
          name: family.name,
          displaySubtitle: familyDisplayName ?? child?.displayName ?? null,
          childAvatarMediaId: child?.avatarMediaId ?? null,
          childAvatarCrop: child && validAvatarCrop(child.avatarCrop) ? child.avatarCrop : null,
          isOwner,
          role,
          setupStatus: ready ? 'ready' as const : 'needs_child' as const,
          capabilities: {
            canCreateInvite: full && ready,
            canManageMembers: isOwner,
            canEditChild: isOwner,
            canPublishNote: full && ready,
            canPublishPhoto: full && ready,
            canPublishVoice: full && ready,
            canPublishVideo: full && ready,
            canUploadChildAvatar: isOwner,
          },
          unreadCount: null,
          unreadState: 'not_enabled' as const,
          membershipEpoch,
        }
      })
      const last = visibleKeys.at(-1)
      const response: FamilyHomeResponse = {
        version: 1,
        ownFamilyId: ownedFamily?.id ?? null,
        ownFamilyStatus: ownedFamily?.status === 'deleting' ? 'deleting' : ownedFamily ? 'active' : null,
        canCreateOwnFamily: !ownedFamily && (this.multiFamilyActivation === 'on' ||
          (!!admitted && activeCount === 0n)),
        items,
        nextCursor: pageKeys.length > query.limit && last
          ? encodeFamilyHomeCursor({ rank: last.rank === 0 ? 0 : 1, name: last.sortName, familyId: last.familyId },
            userId, snapshot, this.idempotencySecret, this.now())
          : null,
      }
      return { activeIds, response }
    }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
    if (activeIds.length === 0) return response

    try {
      // One indexed, grouped query for the current page; a counter failure never hides family cards.
      const rows = await this.db.$queryRaw<Array<{ familyId: string; membershipEpoch: number; unreadCount: bigint }>>`
        SELECT fm.family_id AS "familyId", fm.membership_epoch AS "membershipEpoch",
               COUNT(m.id) AS "unreadCount"
          FROM family_members fm
          JOIN families f ON f.id = fm.family_id
          LEFT JOIN memories m ON m.family_id = fm.family_id
           AND m.first_published_ordinal > COALESCE(fm.unread_baseline_ordinal, 0)
           AND m.first_published_ordinal <= f.publication_ordinal
           AND m.status = 'published' AND m.deleted_at IS NULL AND m.author_id <> ${userId}::uuid
           AND NOT EXISTS (
             SELECT 1 FROM memory_seen s
              WHERE s.family_id = fm.family_id AND s.user_id = fm.user_id
                AND s.membership_epoch = fm.membership_epoch AND s.memory_id = m.id
           )
         WHERE fm.user_id = ${userId}::uuid AND fm.revoked_at IS NULL
           AND f.status = 'active' AND f.unread_tracking_activated_at IS NOT NULL
           AND fm.family_id = ANY(${activeIds}::uuid[])
         GROUP BY fm.family_id, fm.membership_epoch
      `
      const counts = new Map(rows.map((row) => [row.familyId, { epoch: row.membershipEpoch, count: Number(row.unreadCount) }]))
      if ([...counts.values()].some((result) => !Number.isSafeInteger(result.count))) throw new Error('Unread count exceeds safe integer range')
      return { ...response, items: response.items.map((item) => {
        if (!activeIds.includes(item.familyId)) return item
        const current = counts.get(item.familyId)
        return current?.epoch === item.membershipEpoch
          ? { ...item, unreadCount: current.count, unreadState: 'ready' as const }
          : { ...item, unreadCount: null, unreadState: 'unavailable' as const }
      }) }
    } catch {
      return { ...response, items: response.items.map((item) => activeIds.includes(item.familyId)
        ? { ...item, unreadCount: null, unreadState: 'unavailable' as const }
        : item) }
    }
  }

  async createFamily(
    principal: FamilyCreatePrincipal,
    input: CreateFamilyRequest,
    idempotencyKey: string,
  ): Promise<FamilyResponse> {
    const payloadHash = hashPayload(input)
    try {
      return (await this.idempotency.run({
        actorUserId: principal.userId,
        operation: 'family.create',
        key: idempotencyKey,
        payloadHash,
        now: this.now(),
        execute: async (tx) => {
          await tx.$queryRaw`
            SELECT id FROM users WHERE id = ${principal.userId}::uuid FOR UPDATE
          `
          const [account] = await tx.$queryRaw<Array<{ state: string }>>`
            SELECT control_state::text AS state FROM users WHERE id = ${principal.userId}::uuid
          `
          if (!account || account.state !== 'active') {
            throw new FamilyFailure('forbidden', 'Удалённый аккаунт не может создавать семью')
          }
          if (this.multiFamilyActivation === 'off') {
            const admitted = principal.externalIdentity && await tx.pilotAdmission.findFirst({
              where: {
                provider: principal.externalIdentity.provider,
                subject: principal.externalIdentity.subject,
                revokedAt: null,
              },
              select: { id: true },
            })
            if (!admitted) {
              throw new FamilyFailure('forbidden', 'Создание семьи доступно участникам пилота')
            }
          }

          const ownedFamily = await tx.family.findFirst({
            where: { ownerUserId: principal.userId, status: { not: 'deleted' } },
            select: { id: true },
          })
          if (ownedFamily) {
            throw new FamilyFailure('already_in_family', 'У вас уже есть своя семья')
          }
          if (this.multiFamilyActivation === 'off') {
            const existing = await tx.familyMember.findFirst({
              where: { userId: principal.userId, revokedAt: null, family: { status: 'active' } },
              select: { familyId: true },
            })
            if (existing) {
              throw new FamilyFailure('already_in_family', 'Вы уже состоите в активной семье')
            }
          }

          const family = await tx.family.create({
            data: {
              ownerUserId: principal.userId,
              name: input.name,
              timezone: input.timezone,
              unreadTrackingActivatedAt: this.multiFamilyActivation === 'on' ? this.now() : null,
            },
          })
          await tx.familyMember.create({
            data: {
              familyId: family.id,
              userId: principal.userId,
              role: 'full',
              unreadBaselineOrdinal: this.multiFamilyActivation === 'on' ? 0n : null,
            },
          })
          const response: FamilyResponse = { family: familyDto(family), child: null }
          return {
            resourceId: family.id,
            response,
            responseSnapshot: response,
          }
        },
        restore: (responseSnapshot) => storedFamilyResponse(responseSnapshot),
        payloadConflict: () => new FamilyFailure(
          'idempotency_conflict',
          'Этот Idempotency-Key уже использован с другими данными',
        ),
      })).response
    } catch (error) {
      if (this.persistenceErrors.isUniqueConstraint(error)) {
        const ownedFamily = await this.db.family.findFirst({
          where: { ownerUserId: principal.userId, status: { not: 'deleted' } },
          select: { id: true },
        })
        if (ownedFamily) throw new FamilyFailure('already_in_family', 'У вас уже есть своя семья')
      }
      throw error
    }
  }

  async updateFamily(scope: FamilyScope, input: UpdateFamilyRequest): Promise<FamilyResponse> {
    await this.access.requireOwner(scope)
    const transactionResult = await this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM families
         WHERE id = ${scope.familyId}::uuid AND status = 'active'
         FOR UPDATE
      `
      if (!locked[0]) throw new FamilyFailure('not_found', 'Семья не найдена')
      const family = await tx.family.findFirst({
        where: { id: scope.familyId, status: 'active' },
        include: {
          children: input.timezone === undefined
            ? oldestLiveChild
            : { where: oldestLiveChild.where, orderBy: oldestLiveChild.orderBy },
        },
      })
      const child = family?.children[0]
      if (!family) throw new FamilyFailure('not_found', 'Семья не найдена')
      if (input.child && !child) throw new FamilyFailure('not_found', 'Профиль ребёнка не найден')
      const resultingBirthDate = input.child?.birthDate === undefined
        ? child?.birthDate?.toISOString().slice(0, 10)
        : input.child.birthDate
      // A legacy edit can change the first child's birthday and the timezone together.
      // Check the resulting date for that child, and the saved dates for all other live children.
      const timezone = input.timezone ?? family.timezone
      const now = this.now()
      const futureBirthday = family.children.some((row, index) => {
        const date = index === 0 ? resultingBirthDate : row.birthDate?.toISOString().slice(0, 10)
        return date != null && !isBirthDateOnOrBeforeFamilyToday(date, timezone, now)
      })
      if (futureBirthday) {
        throw new FamilyFailure('conflict', 'Дата рождения не может быть в будущем')
      }

      const avatarMediaId = input.child?.avatarMediaId
      const avatarCrop = input.child?.avatarCrop
      if ((avatarMediaId === undefined) !== (avatarCrop === undefined)) {
        throw new FamilyFailure('conflict', 'Для смены аватара нужны фотография и кадрирование')
      }
      const replacementAvatar = avatarMediaId === undefined ? null : await tx.mediaAsset.findFirst({
        where: {
          id: avatarMediaId,
          familyId: scope.familyId,
          purpose: 'child_avatar',
          mediaKind: 'photo',
          originalStatus: 'stored',
          renditionStatus: 'ready',
          deletedAt: null,
        },
        select: { id: true, width: true, height: true },
      })
      if (avatarMediaId !== undefined && !replacementAvatar) {
        throw new FamilyFailure('conflict', 'Аватар ребёнка должен быть готовым private photo этой семьи')
      }
      if (replacementAvatar && avatarCrop && !isSquarePixelCrop(avatarCrop, replacementAvatar.width, replacementAvatar.height)) {
        throw new FamilyFailure('conflict', 'Кадрирование аватара должно быть квадратным')
      }

      let updatedChild = child
      if (input.child && child) {
        const updated = await tx.child.updateMany({
          where: { id: child.id, version: input.child.expectedVersion },
          data: {
            ...(input.child.displayName === undefined
              ? {}
              : { displayName: input.child.displayName }),
            ...(input.child.birthDate === undefined
              ? {}
              : {
                  birthDate: input.child.birthDate === null
                    ? null
                    : new Date(`${input.child.birthDate}T00:00:00.000Z`),
                }),
            ...(avatarMediaId === undefined ? {} : { avatarMediaId, avatarCrop }),
            version: { increment: 1 },
          },
        })
        if (updated.count === 0) {
          const photoOnlyUpdate = input.name === undefined
            && input.timezone === undefined
            && input.child.displayName === undefined
            && input.child.birthDate === undefined
            && avatarMediaId !== undefined
          if (photoOnlyUpdate) {
            await retireUnreferencedUploadedAvatar(tx, {
              familyId: scope.familyId,
              mediaId: avatarMediaId,
              uploaderId: scope.principal.userId,
              now: this.now(),
            })
            return { kind: 'version_conflict' as const }
          }
          throw new FamilyFailure('version_conflict', 'Профиль ребёнка изменён другим участником')
        }
        updatedChild = await tx.child.findUniqueOrThrow({ where: { id: child.id } })

        if (avatarMediaId !== undefined && child.avatarMediaId && child.avatarMediaId !== avatarMediaId) {
          const retired = await tx.mediaAsset.updateMany({
            where: {
              id: child.avatarMediaId,
              familyId: scope.familyId,
              purpose: 'child_avatar',
              deletedAt: null,
            },
            data: { deletedAt: this.now() },
          })
          if (retired.count === 1) {
            await insertTask(tx, {
              type: 'media:delete',
              dedupeKey: `media-delete:${child.avatarMediaId}`,
              payload: { mediaId: child.avatarMediaId },
              scheduledFor: this.now(),
            })
          }
        }
      }
      const updatedFamily = input.name === undefined && input.timezone === undefined
        ? family
        : await tx.family.update({
            where: { id: family.id },
            data: {
              ...(input.name === undefined ? {} : { name: input.name }),
              ...(input.timezone === undefined ? {} : { timezone: input.timezone }),
            },
          })
      return {
        kind: 'ok' as const,
        response: { family: familyDto(updatedFamily), child: updatedChild ? childDto(updatedChild) : null },
      }
    })
    if (transactionResult.kind === 'version_conflict') {
      throw new FamilyFailure('version_conflict', 'Профиль ребёнка изменён другим участником')
    }
    return transactionResult.response
  }

  async completeChildProfile(
    scope: FamilyScope,
    input: CompleteChildProfileRequest,
  ): Promise<FamilyResponse> {
    await this.access.requireOwner(scope)
    return this.db.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM families
         WHERE id = ${scope.familyId}::uuid AND status = 'active'
         FOR UPDATE
      `
      if (!locked[0]) throw new FamilyFailure('not_found', 'Семья не найдена')
      const [family, avatar, currentChild] = await Promise.all([
        tx.family.findUniqueOrThrow({ where: { id: scope.familyId } }),
        tx.mediaAsset.findFirst({
          where: {
            id: input.avatarMediaId,
            familyId: scope.familyId,
            purpose: 'child_avatar',
            mediaKind: 'photo',
            originalStatus: 'stored',
            renditionStatus: 'ready',
            deletedAt: null,
          },
          select: { id: true, width: true, height: true },
        }),
        tx.child.findFirst({ where: { familyId: scope.familyId, ...oldestLiveChild.where }, orderBy: oldestLiveChild.orderBy }),
      ])
      if (!avatar) {
        throw new FamilyFailure('conflict', 'Аватар ребёнка должен быть готовым private photo этой семьи')
      }
      if (!isBirthDateOnOrBeforeFamilyToday(input.birthDate, family.timezone, this.now())) {
        throw new FamilyFailure('conflict', 'Дата рождения не может быть в будущем')
      }
      if (!isSquarePixelCrop(input.avatarCrop, avatar.width, avatar.height)) {
        throw new FamilyFailure('conflict', 'Кадрирование аватара должно быть квадратным')
      }
      const data = {
        displayName: input.name,
        birthDate: new Date(`${input.birthDate}T00:00:00.000Z`),
        sex: input.sex,
        avatarMediaId: input.avatarMediaId,
        avatarCrop: input.avatarCrop,
      }
      let child
      if (currentChild) {
        if (input.expectedVersion === null) {
          throw new FamilyFailure('version_conflict', 'Для изменения профиля нужна его текущая версия')
        }
        const updated = await tx.child.updateMany({
          where: { id: currentChild.id, version: input.expectedVersion },
          data: { ...data, version: { increment: 1 } },
        })
        if (updated.count === 0) {
          throw new FamilyFailure('version_conflict', 'Профиль ребёнка изменён другим участником')
        }
        child = await tx.child.findUniqueOrThrow({ where: { id: currentChild.id } })
      } else {
        if (input.expectedVersion !== null) {
          throw new FamilyFailure('version_conflict', 'Профиль ребёнка ещё не создан')
        }
        child = await tx.child.create({ data: { familyId: scope.familyId, ...data } })
      }

      if (currentChild?.avatarMediaId && currentChild.avatarMediaId !== input.avatarMediaId) {
        const retired = await tx.mediaAsset.updateMany({
          where: {
            id: currentChild.avatarMediaId,
            familyId: scope.familyId,
            purpose: 'child_avatar',
            deletedAt: null,
          },
          data: { deletedAt: this.now() },
        })
        if (retired.count === 1) {
          await insertTask(tx, {
            type: 'media:delete',
            dedupeKey: `media-delete:${currentChild.avatarMediaId}`,
            payload: { mediaId: currentChild.avatarMediaId },
            scheduledFor: this.now(),
          })
        }
      }
      return { family: familyDto(family), child: childDto(child) }
    })
  }

  /** `includeChildren` is the client's children opt-in; without it the legacy shape is kept. */
  async getFamily(scope: FamilyScope, includeChildren = false): Promise<FamilyResponse> {
    await this.access.requireMember(scope)
    const family = await this.db.family.findFirst({
      where: { id: scope.familyId, status: 'active' },
      include: { children: oldestLiveChild },
    })
    if (!family) throw new FamilyFailure('not_found', 'Семья не найдена')
    const response: FamilyResponse = { family: familyDto(family), child: family.children[0] ? childDto(family.children[0]) : null }
    if (!includeChildren) return response
    const children = await this.db.child.findMany({
      where: { familyId: scope.familyId, deletedAt: null },
      orderBy: childOrder,
      take: MAX_FAMILY_CHILDREN,
    })
    return { ...response, children: children.map(childDto) }
  }

  async createChild(scope: FamilyScope, input: CreateChildRequest, idempotencyKey: string): Promise<ChildResponse> {
    await this.access.requireOwner(scope)
    return (await this.idempotency.run({
      actorUserId: scope.principal.userId,
      operation: `family.child.create:${scope.familyId}`,
      key: idempotencyKey,
      payloadHash: hashPayload(input),
      now: this.now(),
      execute: async (tx) => {
        const family = await lockActiveFamily(tx, scope.familyId)
        const liveChildren = await tx.child.count({ where: { familyId: scope.familyId, deletedAt: null } })
        if (liveChildren >= MAX_FAMILY_CHILDREN) {
          throw new FamilyFailure('conflict', `В семье уже ${MAX_FAMILY_CHILDREN} детей`)
        }
        if (!isBirthDateOnOrBeforeFamilyToday(input.birthDate, family.timezone, this.now())) {
          throw new FamilyFailure('conflict', 'Дата рождения не может быть в будущем')
        }
        await requireUsableAvatar(tx, scope.familyId, input.avatarMediaId, input.avatarCrop, null)
        const child = await tx.child.create({ data: {
          familyId: scope.familyId,
          displayName: input.name,
          birthDate: new Date(`${input.birthDate}T00:00:00.000Z`),
          sex: input.sex,
          avatarMediaId: input.avatarMediaId,
          avatarCrop: input.avatarCrop,
        } })
        const response: ChildResponse = { child: childDto(child) }
        return { resourceId: child.id, response, responseSnapshot: response }
      },
      restore: (responseSnapshot) => {
        const parsed = childResponseSchema.safeParse(responseSnapshot)
        if (!parsed.success) unavailableIdempotencyResult()
        return parsed.data
      },
      payloadConflict: () => new FamilyFailure(
        'idempotency_conflict',
        'Этот Idempotency-Key уже использован с другими данными',
      ),
    })).response
  }

  async updateChild(scope: FamilyScope, childId: string, input: UpdateChildRequest): Promise<ChildResponse> {
    await this.access.requireOwner(scope)
    const result = await this.db.$transaction(async (tx) => {
      const family = await lockActiveFamily(tx, scope.familyId)
      const child = await tx.child.findFirst({ where: { id: childId, familyId: scope.familyId, deletedAt: null } })
      if (!child) throw childNotFound()
      if (input.birthDate !== undefined && !isBirthDateOnOrBeforeFamilyToday(input.birthDate, family.timezone, this.now())) {
        throw new FamilyFailure('conflict', 'Дата рождения не может быть в будущем')
      }
      if (input.avatarMediaId !== undefined && input.avatarCrop !== undefined) {
        await requireUsableAvatar(tx, scope.familyId, input.avatarMediaId, input.avatarCrop, child.id)
      }
      const updated = await tx.child.updateMany({
        where: { id: child.id, familyId: scope.familyId, deletedAt: null, version: input.expectedVersion },
        data: {
          ...(input.name === undefined ? {} : { displayName: input.name }),
          ...(input.birthDate === undefined ? {} : { birthDate: new Date(`${input.birthDate}T00:00:00.000Z`) }),
          ...(input.sex === undefined ? {} : { sex: input.sex }),
          ...(input.avatarMediaId === undefined ? {} : { avatarMediaId: input.avatarMediaId, avatarCrop: input.avatarCrop }),
          version: { increment: 1 },
        },
      })
      if (updated.count === 0) {
        const photoOnly = input.avatarMediaId !== undefined && input.name === undefined
          && input.birthDate === undefined && input.sex === undefined
        if (!photoOnly) throw childVersionConflict()
        // Same as the legacy path: a photo uploaded only for this lost edit must not linger.
        await retireUnreferencedUploadedAvatar(tx, {
          familyId: scope.familyId, mediaId: input.avatarMediaId!, uploaderId: scope.principal.userId, now: this.now(),
        })
        return { kind: 'version_conflict' as const }
      }
      if (input.avatarMediaId !== undefined && child.avatarMediaId && child.avatarMediaId !== input.avatarMediaId) {
        await retireReplacedAvatar(tx, scope.familyId, child.avatarMediaId, this.now())
      }
      return { kind: 'ok' as const, child: await tx.child.findUniqueOrThrow({ where: { id: child.id } }) }
    })
    if (result.kind === 'version_conflict') throw childVersionConflict()
    return { child: childDto(result.child) }
  }

  /**
   * Soft-deletes a profile created by mistake. Allowed only while nothing points at the child:
   * no tags on live publications, no live albums or gifts, no unexpired MAX video upload in
   * flight, and never the last live child. Writers lock the family/child rows, so the checks
   * cannot race them.
   */
  async deleteChild(scope: FamilyScope, childId: string, expectedVersion: number): Promise<void> {
    await this.access.requireOwner(scope)
    await this.db.$transaction(async (tx) => {
      await lockActiveFamily(tx, scope.familyId)
      const rows = await tx.$queryRaw<Array<{ version: number; deletedAt: Date | null; avatarMediaId: string | null }>>`
        SELECT version, deleted_at AS "deletedAt", avatar_media_id AS "avatarMediaId" FROM children
         WHERE id = ${childId}::uuid AND family_id = ${scope.familyId}::uuid
         FOR UPDATE
      `
      const child = rows[0]
      if (!child) throw childNotFound()
      if (child.deletedAt) {
        if (child.version === expectedVersion + 1) return
        throw childNotFound()
      }
      if (child.version !== expectedVersion) throw childVersionConflict()
      const liveChildren = await tx.child.count({ where: { familyId: scope.familyId, deletedAt: null } })
      if (liveChildren <= 1) throw new FamilyFailure('conflict', 'Нельзя удалить единственного ребёнка семьи')
      const tag = await tx.memoryChildTag.findFirst({
        where: { familyId: scope.familyId, childId, memory: { deletedAt: null } },
        select: { id: true },
      })
      if (tag) throw new FamilyFailure('conflict', 'Ребёнок отмечен в публикациях. Сначала снимите отметки')
      const album = await tx.album.findFirst({ where: { familyId: scope.familyId, childId, deletedAt: null }, select: { id: true } })
      if (album) throw new FamilyFailure('conflict', 'У ребёнка есть альбомы. Сначала удалите их')
      const gift = await tx.gift.findFirst({ where: { familyId: scope.familyId, childId }, select: { id: true } })
      if (gift) throw new FamilyFailure('conflict', 'У ребёнка есть подарки в списке желаний. Сначала удалите их')
      const at = this.now()
      const upload = await tx.maxVideoUploadSession.findFirst({
        where: { familyId: scope.familyId, childId, state: { in: [...activeUploadStates] }, expiresAt: { gt: at } },
        select: { id: true },
      })
      if (upload) throw new FamilyFailure('conflict', 'Для ребёнка загружается видео. Дождитесь окончания загрузки')
      await tx.child.update({ where: { id: childId }, data: { deletedAt: at, version: { increment: 1 } } })
      await redactIntroductionDrafts(tx, [scope.familyId], childId)
      if (child.avatarMediaId) await retireReplacedAvatar(tx, scope.familyId, child.avatarMediaId, at)
    })
  }

  async listMembers(scope: FamilyScope): Promise<{ items: FamilyMemberDto[] }> {
    await this.access.requireMember(scope)
    const family = await this.db.family.findUnique({
      where: { id: scope.familyId },
      select: { ownerUserId: true },
    })
    if (!family) throw new FamilyFailure('not_found', 'Семья не найдена')
    const members = await this.db.familyMember.findMany({
      where: { familyId: scope.familyId, revokedAt: null },
      include: { user: { select: { displayName: true, avatars: { where: { state: 'ready' }, select: { id: true, avatarCrop: true }, take: 1 } } } },
      orderBy: { joinedAt: 'asc' },
    })
    return {
      items: members.map((member) => memberDto(member, family.ownerUserId)),
    }
  }

  async createInvite(
    scope: FamilyScope,
    input: CreateInviteRequest,
    idempotencyKey: string,
  ): Promise<CreateInviteResponse> {
    await this.access.requireFull(scope)
    const payloadHash = hashPayload(input)
    const operation = `family.invite.create:${scope.familyId}`
    return (await this.idempotency.run({
      actorUserId: scope.principal.userId,
      operation,
      key: idempotencyKey,
      payloadHash,
      now: this.now(),
      execute: async (tx, idempotencyRecordId) => {
        const [issuerAccount] = await tx.$queryRaw<Array<{ control_state: string }>>`
          SELECT control_state::text FROM users WHERE id = ${scope.principal.userId}::uuid FOR NO KEY UPDATE
        `
        if (!issuerAccount || issuerAccount.control_state !== 'active') throw new FamilyFailure('not_found', 'Семья не найдена')
        const activeFamily = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM families WHERE id = ${scope.familyId}::uuid AND status = 'active' FOR UPDATE
        `
        if (!activeFamily.length) throw new FamilyFailure('not_found', 'Семья не найдена')
        const issuer = await tx.$queryRaw<Array<{ role: 'full' | 'viewer' }>>`
          SELECT role::text AS role
            FROM family_members
           WHERE family_id = ${scope.familyId}::uuid
             AND user_id = ${scope.principal.userId}::uuid
             AND revoked_at IS NULL
           FOR UPDATE
        `
        if (!issuer[0]) throw new FamilyFailure('not_found', 'Семья не найдена')
        if (issuer[0].role !== 'full') {
          throw new FamilyFailure('forbidden', 'Для этого действия нужен полный доступ')
        }
        const rawToken = deriveInviteToken(
          this.idempotencySecret,
          scope.principal.userId,
          scope.familyId,
          idempotencyRecordId,
          payloadHash,
        )
        const family = await tx.family.findFirst({
          where: { id: scope.familyId },
          select: { id: true, children: { ...oldestLiveChild, select: { displayName: true, birthDate: true, sex: true, avatarMediaId: true, avatarCrop: true } } },
        })
        if (!family) throw new FamilyFailure('not_found', 'Семья не найдена')
        if (!family.children[0] || !isCompletedChild(family.children[0])) {
          // The MAX introduction allows a named profile without a portrait, sex or birthday.
          // Require its author's actual first publication in this family under the same membership.
          const intro = this.introductionEnabled && await tx.maxIntroduction.findUnique({
            where: { userId: scope.principal.userId, finished: true }, select: { draft: true },
          })
          const draft = intro && intro.draft as { firstMemoryId?: string; epoch?: number; familyId?: string }
          if (!draft || !draft.firstMemoryId || !draft.epoch || draft.familyId !== scope.familyId || !await tx.memory.findFirst({
            where: { id: draft.firstMemoryId, familyId: scope.familyId, authorId: scope.principal.userId,
              status: 'published', deletedAt: null, authorMembership: { membershipEpoch: draft.epoch, role: 'full', revokedAt: null },
              childTags: { some: { child: { deletedAt: null, displayName: { not: '' } } } } }, select: { id: true },
          })) throw new FamilyFailure('conflict', 'Сначала завершите профиль ребёнка')
        }
        const now = this.now()
        const invite = await tx.familyInvite.create({
          data: {
            familyId: scope.familyId,
            role: input.role,
            inviteeDisplayName: input.inviteeDisplayName ?? null,
            tokenHash: hashInviteToken(rawToken),
            createdAt: now,
            expiresAt: new Date(now.getTime() + 72 * 60 * 60 * 1000),
            createdBy: scope.principal.userId,
          },
        })
        const response = inviteDto(invite, rawToken)
        return {
          resourceId: invite.id,
          response,
          responseSnapshot: inviteSnapshot(response),
        }
      },
      restore: (responseSnapshot, idempotencyRecordId) => {
        const invite = storedInviteResponse(responseSnapshot)
        return {
          ...invite,
          rawToken: deriveInviteToken(
          this.idempotencySecret,
          scope.principal.userId,
          scope.familyId,
          idempotencyRecordId,
          payloadHash,
          ),
        }
      },
      payloadConflict: () => new FamilyFailure(
        'idempotency_conflict',
        'Этот Idempotency-Key уже использован с другими данными',
      ),
    })).response
  }

  async getUsage(scope: FamilyScope): Promise<FamilyUsage> {
    await this.access.requireMember(scope)
    const family = await this.db.family.findFirst({ where: { id: scope.familyId, status: 'active' }, select: { storageUsedBytes: true } })
    if (!family) throw new FamilyFailure('not_found', 'Семья не найдена')
    return { usedBytes: Number(family.storageUsedBytes), quotaBytes: this.familyQuotaBytes }
  }

  async listInvites(scope: FamilyScope): Promise<{ items: FamilyInviteDto[] }> {
    const actor = await this.access.requireMember(scope)
    if (!actor.isOwner && actor.role !== 'full') {
      throw new FamilyFailure('forbidden', 'Для просмотра приглашений нужен полный доступ')
    }
    const invites = await this.db.familyInvite.findMany({
      where: {
        familyId: scope.familyId,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: this.now() },
        ...(actor.isOwner ? {} : { createdBy: scope.principal.userId }),
      },
      orderBy: { createdAt: 'desc' },
    })
    return { items: invites.map(pendingInviteDto) }
  }

  async previewInvite(principal: Principal, rawToken: string): Promise<InvitePreviewResponse> {
    const invite = await this.db.familyInvite.findUnique({
      where: { tokenHash: hashInviteToken(rawToken) },
      include: { family: true },
    })
    if (!invite) throw new FamilyFailure('not_found', 'Приглашение не найдено')
    if (invite.family.status !== 'active') throw new FamilyFailure('invite_revoked', 'Приглашение отозвано')
    if (invite.revokedAt) throw new FamilyFailure('invite_revoked', 'Приглашение отозвано')
    if (invite.acceptedAt) {
      const acceptedByCurrentMember = invite.acceptedBy === principal.userId && await this.db.familyMember.findFirst({
        where: {
          familyId: invite.familyId,
          userId: principal.userId,
          revokedAt: null,
          family: { status: 'active' },
        },
        select: { userId: true },
      })
      if (!acceptedByCurrentMember) {
        throw new FamilyFailure('invite_used', 'Приглашение уже использовано')
      }
    } else if (invite.expiresAt <= this.now()) {
      throw new FamilyFailure('invite_expired', 'Срок действия приглашения истёк')
    }
    return {
      family: { id: invite.family.id, name: invite.family.name },
      role: invite.role,
      expiresAt: invite.expiresAt.toISOString(),
    }
  }

  async acceptInvite(principal: Principal, rawToken: string): Promise<AcceptInviteResponse> {
    const tokenHash = hashInviteToken(rawToken)
    try {
      return await this.db.$transaction(async (tx) => {
        const target = await tx.familyInvite.findUnique({
          where: { tokenHash }, select: { id: true, familyId: true },
        })
        if (!target) throw new FamilyFailure('not_found', 'Приглашение не найдено')
        await tx.$queryRaw`
          SELECT id FROM users WHERE id = ${principal.userId}::uuid FOR UPDATE
        `
        const [account] = await tx.$queryRaw<Array<{ state: string }>>`
          SELECT control_state::text AS state FROM users WHERE id = ${principal.userId}::uuid
        `
        if (!account || account.state !== 'active') {
          throw new FamilyFailure('forbidden', 'Удалённый аккаунт не может вступать в семью')
        }
        const families = await tx.$queryRaw<Array<{
          status: 'active' | 'deleting' | 'deleted'
          publicationOrdinal: bigint
          unreadTrackingActivatedAt: Date | null
        }>>`
          SELECT status::text AS status,
                 publication_ordinal AS "publicationOrdinal",
                 unread_tracking_activated_at AS "unreadTrackingActivatedAt"
            FROM families WHERE id = ${target.familyId}::uuid FOR UPDATE
        `
        const family = families[0]
        if (!family || family.status !== 'active') {
          throw new FamilyFailure('invite_revoked', 'Приглашение отозвано')
        }
        const rows = await tx.$queryRaw<Array<{
          id: string
          familyId: string
          role: 'full' | 'viewer'
          inviteeDisplayName: string | null
          expiresAt: Date
          acceptedBy: string | null
          revokedAt: Date | null
        }>>`
          SELECT i.id,
                 i.family_id AS "familyId",
                 i.role::text AS role,
                 i.invitee_display_name AS "inviteeDisplayName",
                 i.expires_at AS "expiresAt",
                 i.accepted_by AS "acceptedBy",
                 i.revoked_at AS "revokedAt"
            FROM family_invites i
           WHERE i.id = ${target.id}::uuid AND i.token_hash = ${tokenHash}
           FOR UPDATE OF i
        `
        const invite = rows[0]
        if (!invite) throw new FamilyFailure('not_found', 'Приглашение не найдено')
        if (invite.revokedAt) throw new FamilyFailure('invite_revoked', 'Приглашение отозвано')
        if (invite.acceptedBy) {
          if (invite.acceptedBy !== principal.userId) {
            throw new FamilyFailure('invite_used', 'Приглашение уже использовано')
          }
          return inviteResponse(tx, invite.familyId, principal.userId)
        }
        if (invite.expiresAt <= this.now()) {
          throw new FamilyFailure('invite_expired', 'Срок действия приглашения истёк')
        }

        const targetMembership = await tx.familyMember.findUnique({
          where: { familyId_userId: { familyId: invite.familyId, userId: principal.userId } },
          select: { revokedAt: true },
        })
        if (targetMembership && !targetMembership.revokedAt) {
          return inviteResponse(tx, invite.familyId, principal.userId)
        }
        if (this.multiFamilyActivation === 'off') {
          const activeMembership = await tx.familyMember.findFirst({
            where: { userId: principal.userId, revokedAt: null, family: { status: 'active' } },
            select: { familyId: true },
          })
          if (activeMembership && activeMembership.familyId !== invite.familyId) {
            throw new FamilyFailure('already_in_family', 'Вы уже состоите в активной семье')
          }
        }

        await tx.familyMember.upsert({
          where: { familyId_userId: { familyId: invite.familyId, userId: principal.userId } },
          update: {
            role: invite.role,
            familyDisplayName: invite.inviteeDisplayName,
            revokedAt: null,
            joinedAt: this.now(),
            version: { increment: 1 },
            membershipEpoch: { increment: 1 },
            unreadBaselineOrdinal: family.unreadTrackingActivatedAt ? family.publicationOrdinal : null,
          },
          create: {
            familyId: invite.familyId,
            userId: principal.userId,
            role: invite.role,
            familyDisplayName: invite.inviteeDisplayName,
            unreadBaselineOrdinal: family.unreadTrackingActivatedAt ? family.publicationOrdinal : null,
          },
        })
        await tx.familyInvite.update({
          where: { id: invite.id },
          data: { acceptedBy: principal.userId, acceptedAt: this.now() },
        })
        return inviteResponse(tx, invite.familyId, principal.userId)
      })
    } catch (error) {
      if (this.persistenceErrors.isUniqueConstraint(error)) {
        const activeMembership = await this.db.familyMember.findFirst({
          where: { userId: principal.userId, revokedAt: null, family: { status: 'active' } },
          select: { familyId: true },
        })
        if (this.multiFamilyActivation === 'off' && activeMembership) {
          throw new FamilyFailure('already_in_family', 'Вы уже состоите в активной семье')
        }
      }
      throw error
    }
  }

  async revokeInvite(scope: FamilyScope, inviteId: string) {
    const actor = await this.access.requireMember(scope)
    if (!actor.isOwner && actor.role !== 'full') {
      throw new FamilyFailure('forbidden', 'Для этого действия нужен полный доступ')
    }
    const issuerScope = actor.isOwner ? {} : { createdBy: scope.principal.userId }
    const invite = await this.db.familyInvite.findFirst({
      where: { id: inviteId, familyId: scope.familyId, ...issuerScope },
      select: { acceptedAt: true, revokedAt: true },
    })
    if (!invite || invite.acceptedAt) {
      throw new FamilyFailure('not_found', 'Приглашение не найдено')
    }
    if (invite.revokedAt) return

    const result = await this.db.familyInvite.updateMany({
      where: {
        id: inviteId,
        familyId: scope.familyId,
        ...issuerScope,
        revokedAt: null,
        acceptedAt: null,
      },
      data: { revokedAt: this.now() },
    })
    if (result.count === 0) {
      const concurrentlyRevoked = await this.db.familyInvite.findFirst({
        where: { id: inviteId, familyId: scope.familyId, ...issuerScope, revokedAt: { not: null } },
        select: { id: true },
      })
      if (!concurrentlyRevoked) throw new FamilyFailure('not_found', 'Приглашение не найдено')
    }
  }

  async updateMemberRole(scope: FamilyScope, userId: string, input: UpdateMemberRoleRequest) {
    const actor = await this.access.requireMember(scope)
    if (input.role !== undefined && !actor.isOwner) {
      throw new FamilyFailure('forbidden', 'Уровень доступа меняет только создатель семьи')
    }
    if (input.role === undefined && !actor.isOwner && actor.role !== 'full') {
      throw new FamilyFailure('forbidden', 'Для этого действия нужен полный доступ')
    }
    return this.db.$transaction(async (tx) => {
      // Control snapshots and revocations lock the family before changing access.
      // Re-read the editor after waiting, including edits to another member's alias.
      await lockActiveFamily(tx, scope.familyId)
      const editor = await tx.familyMember.findFirst({
        where: { familyId: scope.familyId, userId: scope.principal.userId, revokedAt: null },
        select: { role: true, family: { select: { ownerUserId: true } } },
      })
      if (!editor) throw new FamilyFailure('not_found', 'Семья не найдена')
      const family = editor.family
      if (family.ownerUserId !== scope.principal.userId) {
        if (input.role !== undefined) throw new FamilyFailure('forbidden', 'Уровень доступа меняет только создатель семьи')
        if (editor.role !== 'full') throw new FamilyFailure('forbidden', 'Для этого действия нужен полный доступ')
      }
      if (family.ownerUserId === userId) {
        throw new FamilyFailure('forbidden', 'Создателя семьи нельзя изменять через этот экран')
      }
      const updated = await tx.familyMember.updateMany({
        where: { familyId: scope.familyId, userId, revokedAt: null, version: input.expectedVersion },
        data: {
          ...(input.role === undefined ? {} : { role: input.role }),
          ...(input.familyDisplayName === undefined
            ? {}
          : { familyDisplayName: input.familyDisplayName }),
          version: { increment: 1 },
        },
      })
      if (updated.count === 0) {
        const exists = await tx.familyMember.count({ where: { familyId: scope.familyId, userId, revokedAt: null } })
        if (exists) throw new FamilyFailure('version_conflict', 'Данные участника изменены другим пользователем')
        throw new FamilyFailure('not_found', 'Участник не найден')
      }
      if (input.role === 'viewer') {
        await tx.familyInvite.updateMany({
          where: { familyId: scope.familyId, createdBy: userId, acceptedAt: null, revokedAt: null },
          data: { revokedAt: this.now() },
        })
      }
      const member = await tx.familyMember.findUniqueOrThrow({
        where: { familyId_userId: { familyId: scope.familyId, userId } },
        include: { user: { select: { displayName: true, avatars: { where: { state: 'ready' }, select: { id: true, avatarCrop: true }, take: 1 } } } },
      })
      return { membership: memberDto(member, family.ownerUserId) }
    }, membershipTransitionOptions)
  }

  async removeMember(scope: FamilyScope, userId: string, expectedVersion: number) {
    const removingSelf = scope.principal.userId === userId
    if (removingSelf) {
      const ownMembership = await this.db.familyMember.findUnique({
        where: { familyId_userId: { familyId: scope.familyId, userId } },
        select: { revokedAt: true, version: true, family: { select: { status: true } } },
      })
      if (!ownMembership || ownMembership.family.status !== 'active') {
        throw new FamilyFailure('not_found', 'Семья не найдена')
      }
      if (ownMembership.revokedAt) {
        if (ownMembership.version === expectedVersion + 1) {
          await this.cancelControlAccessSnapshot(scope.familyId, userId, expectedVersion)
          return
        }
        throw new FamilyFailure('version_conflict', 'Данные участника изменены другим пользователем')
      }
      await this.access.requireMember(scope)
    } else {
      await this.access.requireOwner(scope)
    }

    const family = await this.db.family.findUnique({
      where: { id: scope.familyId },
      select: { ownerUserId: true },
    })
    if (!family) throw new FamilyFailure('not_found', 'Семья не найдена')
    if (family.ownerUserId === userId) {
      throw new FamilyFailure('conflict', 'Создателя семьи нельзя удалить')
    }
    const member = await this.db.familyMember.findUnique({
      where: { familyId_userId: { familyId: scope.familyId, userId } },
      select: { revokedAt: true, version: true },
    })
    if (!member) throw new FamilyFailure('not_found', 'Участник не найден')
    if (member.revokedAt) {
      if (member.version === expectedVersion + 1) {
        await this.cancelControlAccessSnapshot(scope.familyId, userId, expectedVersion)
        return
      }
      throw new FamilyFailure('version_conflict', 'Данные участника изменены другим пользователем')
    }

    const revokedAt = this.now()
    const revoked = await this.db.$transaction(async (tx) => {
      // Serialize membership changes and control snapshots, while allowing
      // foreign key checks for deliveries in unrelated families.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`
      const [lockedFamily] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status::text AS status FROM families WHERE id = ${scope.familyId}::uuid FOR UPDATE
      `
      if (!lockedFamily || lockedFamily.status !== 'active') throw new FamilyFailure('not_found', 'Семья не найдена')
      const revoked = await tx.familyMember.updateMany({
        where: { familyId: scope.familyId, userId, revokedAt: null, version: expectedVersion },
        data: { revokedAt, version: { increment: 1 } },
      })
      if (revoked.count === 0) {
        const currentMember = await tx.familyMember.findUnique({
          where: { familyId_userId: { familyId: scope.familyId, userId } },
          select: { revokedAt: true, version: true },
        })
        if (!currentMember) throw new FamilyFailure('not_found', 'Участник не найден')
        if (currentMember.revokedAt && currentMember.version === expectedVersion + 1) {
          await tx.controlAccessSnapshot.updateMany({
            where: { familyId: scope.familyId, userId, cancelledAt: null },
            data: { cancelledAt: revokedAt },
          })
          return false
        }
        throw new FamilyFailure('version_conflict', 'Данные участника изменены другим пользователем')
      }
      await tx.controlAccessSnapshot.updateMany({
        where: { familyId: scope.familyId, userId, cancelledAt: null },
        data: { cancelledAt: revokedAt },
      })
      await tx.familyInvite.updateMany({
        where: { familyId: scope.familyId, createdBy: userId, acceptedAt: null, revokedAt: null },
        data: { revokedAt: this.now() },
      })
      // A removed member can no longer act on the wishlist: free their unbought reservations so
      // others can take them. Bought gifts keep the holder's name in «Подарено».
      await tx.gift.updateMany({
        where: { familyId: scope.familyId, reservedByUserId: userId, boughtAt: null },
        data: { reservedByUserId: null, reservedAt: null, version: { increment: 1 } },
      })
      return true
    }, membershipTransitionOptions)
    if (revoked) {
      try {
        console.info('Family membership revoked', {
          event: 'family_member_revoked',
          actorUserId: scope.principal.userId,
          targetUserId: userId,
          familyId: scope.familyId,
          action: removingSelf ? 'self_leave' : 'owner_remove',
          version: expectedVersion + 1,
          timestamp: revokedAt.toISOString(),
        })
      } catch {
        // Diagnostic logging must not change a committed access revocation.
      }
    }
  }

  private async cancelControlAccessSnapshot(familyId: string, userId: string, expectedVersion: number) {
    await this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR NO KEY UPDATE`
      await tx.$queryRaw`SELECT id FROM families WHERE id = ${familyId}::uuid FOR UPDATE`
// Restore or re-entry can change the epoch while the retry waits on the user.
      const current = await tx.familyMember.findUnique({
        where: { familyId_userId: { familyId, userId } },
        select: { revokedAt: true, version: true, family: { select: { status: true } } },
      })
      if (!current || current.family.status !== 'active') {
        throw new FamilyFailure('not_found', 'Участник не найден')
      }
      if (!current.revokedAt || current.version !== expectedVersion + 1) {
        throw new FamilyFailure('version_conflict', 'Данные участника изменены другим пользователем')
      }
      await tx.controlAccessSnapshot.updateMany({
        where: { familyId, userId, cancelledAt: null },
        data: { cancelledAt: this.now() },
      })
    }, membershipTransitionOptions)
  }

}

function hashInviteToken(rawToken: string) {
  return createHash('sha256').update(rawToken).digest('hex')
}

async function retireUnreferencedUploadedAvatar(
  tx: TransactionClient,
  input: { familyId: string; mediaId: string; uploaderId: string; now: Date },
) {
  const referencedChild = await tx.child.findFirst({
    where: { familyId: input.familyId, avatarMediaId: input.mediaId },
    select: { id: true },
  })
  if (referencedChild) return

  const retired = await tx.mediaAsset.updateMany({
    where: {
      id: input.mediaId,
      familyId: input.familyId,
      uploaderId: input.uploaderId,
      sourceKind: 'upload',
      purpose: 'child_avatar',
      mediaKind: 'photo',
      originalStatus: 'stored',
      deletedAt: null,
      storageDeletedAt: null,
    },
    data: { deletedAt: input.now },
  })
  if (retired.count !== 1) return

  await insertTask(tx, {
    type: 'media:delete',
    dedupeKey: `media-delete:${input.mediaId}`,
    payload: { mediaId: input.mediaId },
    scheduledFor: input.now,
  })
}

async function lockActiveFamily(tx: TransactionClient, familyId: string) {
  const locked = await tx.$queryRaw<Array<{ timezone: string }>>`
    SELECT timezone FROM families
     WHERE id = ${familyId}::uuid AND status = 'active'
     FOR UPDATE
  `
  if (!locked[0]) throw new FamilyFailure('not_found', 'Семья не найдена')
  return locked[0]
}

/** A ready private `child_avatar` photo of this family, not used by another child, square crop. */
async function requireUsableAvatar(
  tx: TransactionClient,
  familyId: string,
  mediaId: string,
  crop: { x: number; y: number; width: number; height: number },
  ownChildId: string | null,
) {
  const avatar = await tx.mediaAsset.findFirst({
    where: {
      id: mediaId, familyId, purpose: 'child_avatar', mediaKind: 'photo',
      originalStatus: 'stored', renditionStatus: 'ready', deletedAt: null,
    },
    select: { width: true, height: true, avatarForChildren: { select: { id: true } } },
  })
  if (!avatar) throw new FamilyFailure('conflict', 'Аватар ребёнка должен быть готовым private photo этой семьи')
  if (avatar.avatarForChildren.some(({ id }) => id !== ownChildId)) {
    throw new FamilyFailure('conflict', 'Эта фотография уже используется в профиле другого ребёнка')
  }
  if (!isSquarePixelCrop(crop, avatar.width, avatar.height)) {
    throw new FamilyFailure('conflict', 'Кадрирование аватара должно быть квадратным')
  }
}

async function retireReplacedAvatar(tx: TransactionClient, familyId: string, mediaId: string, now: Date) {
  const retired = await tx.mediaAsset.updateMany({
    where: { id: mediaId, familyId, purpose: 'child_avatar', deletedAt: null },
    data: { deletedAt: now },
  })
  if (retired.count === 1) {
    await insertTask(tx, {
      type: 'media:delete',
      dedupeKey: `media-delete:${mediaId}`,
      payload: { mediaId },
      scheduledFor: now,
    })
  }
}

function childNotFound() {
  return new FamilyFailure('not_found', 'Профиль ребёнка не найден')
}

function childVersionConflict() {
  return new FamilyFailure('version_conflict', 'Профиль ребёнка изменён другим участником')
}

function hashPayload(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

function deriveInviteToken(
  secret: string,
  actorUserId: string,
  familyId: string,
  idempotencyRecordId: string,
  payloadHash: string,
) {
  return createHmac('sha256', secret)
    .update(['family-invite-v1', actorUserId, familyId, idempotencyRecordId, payloadHash].join('\0'))
    .digest()
    .subarray(0, 24)
    .toString('base64url')
}

function inviteDto(
  invite: {
    id: string
    role: 'full' | 'viewer'
    inviteeDisplayName: string | null
    expiresAt: Date
  },
  rawToken: string,
): CreateInviteResponse {
  return {
    id: invite.id,
    rawToken,
    role: invite.role,
    inviteeDisplayName: invite.inviteeDisplayName,
    expiresAt: invite.expiresAt.toISOString(),
  }
}

function storedFamilyResponse(responseSnapshot: unknown): FamilyResponse {
  const parsed = familyResponseSchema.safeParse(responseSnapshot)
  if (!parsed.success) unavailableIdempotencyResult()
  return parsed.data
}

const storedInviteResponseSchema = createInviteResponseSchema.omit({ rawToken: true })

function inviteSnapshot(response: CreateInviteResponse): JsonObject {
  return {
    id: response.id,
    role: response.role,
    inviteeDisplayName: response.inviteeDisplayName,
    expiresAt: response.expiresAt,
  }
}

function storedInviteResponse(responseSnapshot: unknown) {
  const parsed = storedInviteResponseSchema.safeParse(responseSnapshot)
  if (!parsed.success) unavailableIdempotencyResult()
  return parsed.data
}

function unavailableIdempotencyResult(): never {
  throw new FamilyFailure('conflict', 'Результат запроса больше недоступен')
}

function familyDto(family: { id: string; name: string; timezone: string; ownerUserId: string }): FamilyDto {
  return {
    id: family.id,
    name: family.name,
    timezone: family.timezone,
    ownerUserId: family.ownerUserId,
  }
}

/** Order of children everywhere a list is shown: birth date (unknown last), then creation. */
const childOrder = [
  { birthDate: { sort: 'asc' as const, nulls: 'last' as const } },
  { createdAt: 'asc' as const },
  { id: 'asc' as const },
]

/** An upload in these states may still publish a video for the child. */
const activeUploadStates = ['reserved', 'uploaded', 'processing', 'message_sent'] as const

/** Legacy single-child views (home card, `child`, setup, invites) use the oldest live child. */
const oldestLiveChild = {
  where: { deletedAt: null },
  orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  take: 1,
}

function childDto(child: {
  id: string
  displayName: string
  birthDate: Date | null
  sex: string | null
  avatarMediaId: string | null
  avatarCrop: unknown
  version: number
}) {
  const sex: 'boy' | 'girl' | null = child.sex === 'boy' || child.sex === 'girl' ? child.sex : null
  const avatarCrop = validAvatarCrop(child.avatarCrop) ? child.avatarCrop : null
  return {
    id: child.id,
    name: child.displayName,
    birthDate: child.birthDate?.toISOString().slice(0, 10) ?? null,
    sex,
    avatarMediaId: child.avatarMediaId,
    avatarCrop,
    version: child.version,
    isComplete: child.displayName.trim().length > 0 && child.birthDate !== null && sex !== null && child.avatarMediaId !== null && avatarCrop !== null,
  }
}

function isCompletedChild(child: { displayName: string; birthDate: Date | null; sex: string | null; avatarMediaId: string | null; avatarCrop: unknown }) {
  return child.displayName.trim().length > 0 && child.birthDate !== null &&
    (child.sex === 'boy' || child.sex === 'girl') && child.avatarMediaId !== null && validAvatarCrop(child.avatarCrop)
}

function isSquarePixelCrop(crop: { x: number; y: number; width: number; height: number }, width: number | null, height: number | null) {
  if (!width || !height) return false
  return Math.abs(crop.width * width - crop.height * height) < 0.01
}

function pendingInviteDto(invite: {
  id: string
  role: 'full' | 'viewer'
  inviteeDisplayName: string | null
  expiresAt: Date
  createdAt: Date
}): FamilyInviteDto {
  return {
    id: invite.id,
    role: invite.role,
    inviteeDisplayName: invite.inviteeDisplayName,
    expiresAt: invite.expiresAt.toISOString(),
    createdAt: invite.createdAt.toISOString(),
  }
}

function validAvatarCrop(value: unknown): value is { x: number; y: number; width: number; height: number } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const crop = value as Record<string, unknown>
  const [x, y, width, height] = [crop.x, crop.y, crop.width, crop.height]
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number' ||
    !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return false
  }
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1 && y + height <= 1
}

function memberDto(
  member: {
    familyId: string
    userId: string
    role: 'full' | 'viewer'
    familyDisplayName: string | null
    joinedAt: Date
    version: number
    user: { displayName: string | null; avatars: Array<{ id: string; avatarCrop: unknown }> }
  },
  ownerUserId: string,
): FamilyMemberDto {
  return {
    userId: member.userId,
    avatarPath: member.user.avatars[0]
      ? `/api/v1/families/${member.familyId}/media/avatars/${member.userId}/${member.user.avatars[0].id}/content`
      : null,
    avatarCrop: member.user.avatars[0] && validAvatarCrop(member.user.avatars[0].avatarCrop) ? member.user.avatars[0].avatarCrop : null,
    displayName: member.user.displayName,
    familyDisplayName: member.familyDisplayName,
    role: member.role,
    isOwner: member.userId === ownerUserId,
    joinedAt: member.joinedAt.toISOString(),
    version: member.version,
  }
}

async function inviteResponse(
  tx: Parameters<Parameters<DbClient['$transaction']>[0]>[0],
  familyId: string,
  userId: string,
): Promise<AcceptInviteResponse> {
  const family = await tx.family.findUniqueOrThrow({ where: { id: familyId } })
  const member = await tx.familyMember.findFirst({
    where: { familyId, userId, revokedAt: null },
    include: { user: { select: { displayName: true, avatars: { where: { state: 'ready' }, select: { id: true, avatarCrop: true }, take: 1 } } } },
  })
  if (!member) throw new FamilyFailure('invite_used', 'Приглашение уже использовано')
  return {
    family: familyDto(family),
    membership: memberDto(member, family.ownerUserId),
  }
}
