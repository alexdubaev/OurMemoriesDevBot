import { createHash, randomUUID } from 'node:crypto'
import type { AvatarContentType, AvatarDelegation, AvatarDelegationTarget, ChangeAvatarDelegation, DelegatedAvatarEdit } from '@web-app-demo/contracts'
import { avatarCropSchema } from '@web-app-demo/contracts'

import { acquireUserAvatarMutationLock, type DbClient } from '../../../db'
import type { PrismaTransactionClient } from '../../../idempotency'
import type { TaskDeferrer } from '../../../background-tasks'
import { createStorageObjectKey, type PrivateStorage } from '../../../storage'
import { normalizeAvatarImage } from '../../../storage/normalize-avatar-image'
import { UploadsFailure } from '../domain/errors'

type Actor = { id: string; sessionId: string }
type Scope = AvatarDelegationTarget
type LockedScope = {
  tx: PrismaTransactionClient
  key: string
  ready: { id: string; updatedAt: Date; objectKey: string; avatarCrop: unknown } | null
}

const forbidden = () => new UploadsFailure('forbidden', 'Avatar delegation unavailable')
const conflict = () => new UploadsFailure('conflict', 'Avatar or permission changed')
const hash = (value: string) => createHash('sha256').update(value).digest('hex')

async function storageOperation<T>(operation: () => Promise<T>) {
  try {
    return await operation()
  } catch {
    throw new UploadsFailure('storage_unavailable', 'Avatar storage unavailable')
  }
}

export class AvatarDelegations {
  constructor(
    private readonly db: DbClient,
    private readonly storage: PrivateStorage,
    private readonly tasks: TaskDeferrer,
  ) {}

  async status(actor: Actor, target: Scope) {
    return this.locked(actor, target, (scope) => this.read(scope, actor.id === target.memberId))
  }

  async change(actor: Actor, request: ChangeAvatarDelegation) {
    if (actor.id !== request.memberId) throw forbidden()
    return this.locked(actor, request, async (scope) => {
      const current = await this.read(scope, true)
      if (current.revision !== request.revision) throw conflict()
      if (current.granted === request.granted) return current

      // Storage objects are immutable. A gap or a failed replacement denies access.
      // Keep a fresh denial nonce too, so a replay of the first grant fails after revocation.
      await storageOperation(() => this.storage.deleteObject(scope.key))
      return this.writeMarker(scope, request.granted)
    })
  }

  private async writeMarker(scope: LockedScope, granted: boolean) {
    const marker = (granted ? '1' : '0') + randomUUID()
    await storageOperation(() => this.storage.writeObject({
      key: scope.key, contentType: 'application/octet-stream',
      body: new Blob([marker]).stream(), contentLength: marker.length,
    }))
    return this.snapshot(scope, marker)
  }

  async crop(actor: Actor, edit: DelegatedAvatarEdit) {
    return this.locked(actor, edit, async (scope) => {
      await this.checkEdit(actor, edit, scope)
      const { ready, tx } = scope
      if (!ready) throw conflict()
      const avatar = await tx.userAvatar.update({
        where: { id: ready.id },
        data: {
          avatarCrop: edit.avatarCrop,
          updatedAt: new Date(Math.max(Date.now(), ready.updatedAt.getTime() + 1)),
        },
      })
      return this.saved(edit, avatar)
    })
  }

  async replace(actor: Actor, edit: DelegatedAvatarEdit, file: Blob, contentType: AvatarContentType) {
    await this.locked(actor, edit, (scope) => this.checkEdit(actor, edit, scope))
    // Keep decoding and the (possibly slow) upload outside the locks, so revocation can win.
    const bytes = new Uint8Array(await file.arrayBuffer())
    try {
      await normalizeAvatarImage(bytes, contentType)
    } catch {
      throw new UploadsFailure('rejected', 'Invalid avatar image')
    }
    const objectKey = createStorageObjectKey({ namespace: 'avatars' })
    await storageOperation(() => this.storage.writeObject({
      key: objectKey, contentLength: file.size, body: file.stream(), contentType,
    }))
    let publishing = false
    try {
      const { result, previous } = await this.locked(actor, edit, async (scope) => {
        await this.checkEdit(actor, edit, scope)
        const { ready, tx } = scope
        if (ready) await tx.userAvatar.delete({ where: { id: ready.id } })
        const now = new Date()
        const avatar = await tx.userAvatar.create({ data: {
          userId: edit.memberId, state: 'ready', readyAt: now, expiresAt: now,
          avatarCrop: edit.avatarCrop, contentType, byteSize: file.size, objectKey,
        } })
        publishing = true
        return { result: this.saved(edit, avatar), previous: ready?.objectKey }
      })
      if (previous) this.tasks.defer(() => this.storage.deleteObject(previous))
      return result
    } catch (error) {
      // On an ambiguous COMMIT the new object may already be live. Never delete it then.
      if (!publishing) await storageOperation(() => this.storage.deleteObject(objectKey))
      throw error
    }
  }

  private saved(edit: DelegatedAvatarEdit, avatar: { id: string; updatedAt: Date }): AvatarDelegation {
    return {
      granted: true, revision: edit.revision,
      avatar: { id: avatar.id, updatedAt: avatar.updatedAt.toISOString(), avatarCrop: edit.avatarCrop },
    }
  }

  private async checkEdit(actor: Actor, edit: DelegatedAvatarEdit, scope: LockedScope) {
    if (actor.id !== edit.ownerId) throw forbidden()
    const current = await this.read(scope)
    if (!current.granted || edit.revision !== current.revision) throw forbidden()
    if (current.avatar?.id !== edit.expected?.id || current.avatar?.updatedAt !== edit.expected?.updatedAt) {
      throw conflict()
    }
  }

  private async read(scope: LockedScope, initialize = false) {
    const bytes = await storageOperation(() => this.storage.readRange(scope.key, { start: 0, end: 37 }))
    // Never use a reusable "absent" revision as a precondition for granting access.
    if (!bytes && initialize) return this.writeMarker(scope, false)
    const marker = bytes ? new TextDecoder().decode(bytes) : ''
    if (bytes && !/^[01][a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(marker)) {
      throw forbidden()
    }
    return this.snapshot(scope, marker)
  }

  private snapshot({ key, ready }: LockedScope, marker: string): AvatarDelegation {
    const granted = marker.startsWith('1')
    const crop = avatarCropSchema.safeParse(ready?.avatarCrop)
    return {
      granted,
      revision: hash(JSON.stringify([key, marker])),
      avatar: granted && ready ? {
        id: ready.id, updatedAt: ready.updatedAt.toISOString(), avatarCrop: crop.success ? crop.data : null,
      } : null,
    }
  }

  private locked<T>(actor: Actor, target: Scope, run: (scope: LockedScope) => Promise<T>) {
    const { ownerId, memberId, familyId } = target
    if (ownerId === memberId || (actor.id !== ownerId && actor.id !== memberId)) throw forbidden()
    return this.db.$transaction(async (tx) => {
      await acquireUserAvatarMutationLock(tx, memberId)
      const users = await tx.$queryRaw<Array<{ id: string; control_version: number }>>`
        SELECT id, control_version FROM users
        WHERE id IN (${memberId}::uuid, ${ownerId}::uuid) AND control_state = 'active'
        ORDER BY id FOR SHARE`
      const sessions = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM auth_sessions WHERE id = ${actor.sessionId}::uuid AND user_id = ${actor.id}::uuid
          AND revoked_at IS NULL AND expires_at > clock_timestamp() FOR SHARE`
      const [family] = await tx.$queryRaw<Array<{ control_version: number }>>`
        SELECT control_version FROM families WHERE id = ${familyId}::uuid
          AND status = 'active' AND owner_user_id = ${ownerId}::uuid FOR SHARE`
      if (users.length !== 2 || !sessions.length || !family) throw forbidden()
      const members = await tx.$queryRaw<Array<{ user_id: string; membership_epoch: number; joined_at: Date }>>`
        SELECT user_id, membership_epoch, joined_at FROM family_members
        WHERE family_id = ${familyId}::uuid AND user_id IN (${memberId}::uuid, ${ownerId}::uuid)
          AND revoked_at IS NULL AND (user_id <> ${ownerId}::uuid OR role = 'full')
        ORDER BY user_id FOR SHARE`
      if (members.length !== 2) throw forbidden()
      const digest = hash(JSON.stringify(['avatar-delegation-v1', familyId, ownerId, memberId,
        family.control_version, users, members]))
      const ready = await tx.userAvatar.findUnique({
        where: { userId_state: { userId: memberId, state: 'ready' } },
        select: { id: true, updatedAt: true, avatarCrop: true, objectKey: true },
      })
      return run({ tx, ready, key: 'avatar-delegations/' + digest })
    }, { timeout: 15_000 })
  }
}
