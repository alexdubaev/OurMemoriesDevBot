import {
  avatarDelegationSchema,
  avatarDelegationTargetSchema,
  changeAvatarDelegationSchema,
  delegatedAvatarEditSchema,
  type AvatarCrop,
  type AvatarDelegation,
  type AvatarDelegationTarget,
} from '@web-app-demo/contracts'

import type { AuthenticatedTransport } from '@/platform/api'
import { describeAvatarFile } from './upload'

export type { AvatarDelegation, AvatarDelegationTarget }

const path = '/api/uploads/avatar/delegation'

export function fetchAvatarDelegation(
  transport: AuthenticatedTransport, target: AvatarDelegationTarget, signal?: AbortSignal,
) {
  return transport.request(path, avatarDelegationSchema, {
    method: 'POST', body: avatarDelegationTargetSchema.parse(target), signal,
  })
}

export function setAvatarDelegation(
  transport: AuthenticatedTransport, target: AvatarDelegationTarget, current: AvatarDelegation, granted: boolean,
) {
  return transport.request(path + '/permission', avatarDelegationSchema, {
    method: 'POST', body: changeAvatarDelegationSchema.parse({ ...target, revision: current.revision, granted }),
  })
}

/** Pass the snapshot from when the editor opened. Never refresh it to retry a conflicting save. */
export async function saveDelegatedAvatar(
  transport: AuthenticatedTransport, target: AvatarDelegationTarget, current: AvatarDelegation,
  crop: AvatarCrop, file?: File,
): Promise<void> {
  const { avatar, revision } = current
  const edit = delegatedAvatarEditSchema.parse({
    ...target, revision, avatarCrop: crop,
    expected: avatar ? { id: avatar.id, updatedAt: avatar.updatedAt } : null,
  })
  if (!file) {
    await transport.request(path + '/crop', avatarDelegationSchema, { method: 'POST', body: edit })
    return
  }
  const description = describeAvatarFile(file)
  if (!description.ok) throw new Error('Проверьте размер и формат фотографии')
  const form = new FormData()
  form.set('edit', JSON.stringify(edit))
  form.set('photo', new File([file], 'photo', { type: description.contentType }))
  await transport.request(path + '/replace', avatarDelegationSchema, { method: 'POST', rawBody: form })
}
