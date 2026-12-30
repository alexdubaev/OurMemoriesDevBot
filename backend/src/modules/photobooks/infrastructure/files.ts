import { createHash } from 'node:crypto'
import sharp from 'sharp'
import type { PrivateStorage } from '../../../storage'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { Projection } from '../application/selection'
import { missing, type Access } from '../application/access'
import { selection } from './selections'
import { locked, verified, version } from './revisions'
import { readable } from './books'
import { liveFiles } from './jobs'
import type { PhotoBookStorage } from '../application/ports'

export const checksum = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
export const contentType = (kind: string) => kind === 'pdf' ? 'application/pdf' : kind === 'print' ? 'application/zip' : 'image/jpeg'
export class OriginalFailure extends Error {
  constructor(readonly code: 'pending'|'unavailable'|'too_large') { super(code) }
}
export async function original(storage: PrivateStorage, projection: Projection, id: string) {
  const ref = projection.originals.get(id)
  if (ref?.status === 'pending') throw new OriginalFailure('pending')
  if (ref?.status !== 'stored' || !ref.hash || !projection.refs.some(r => r.occurrence === id)) throw new OriginalFailure('unavailable')
  const result = await storage.readObject({ key: ref.key })
  if (!result) throw new OriginalFailure('unavailable')
  const data = new Uint8Array(await new Response(result.body).arrayBuffer())
  if (checksum(data) !== ref.hash) throw new OriginalFailure('unavailable')
  return data
}

export async function thumbnail(storage: PrivateStorage, projection: Projection, photoId: string) {
  try {
    const data = await original(storage, projection, photoId)
    return await sharp(data).rotate().resize(720, 720, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer()
  } catch {
    throw missing()
  }
}

export async function photoSource(tx: Tx, access: Access, id: string, revision?: number) {
  if (revision === undefined) return (await selection(tx, access, id)).projection
  const book = await locked(tx, access, id, false)
  if (book.authorId !== access.userId || book.accessStamp !== access.stamp || !access.full || revision !== book.revision) throw missing()
  return verified(tx, access, await version(tx, book))
}

export async function artifact(tx: Tx, access: Access, id: string, fileId: string) {
  const book = await locked(tx, access, id, false)
  const file = await tx.photoBookArtifact.findFirst({ where: {
    id: fileId, familyId: access.familyId, authorId: book.authorId, ...liveFiles(), job: { familyId: access.familyId, bookId: id, state: 'ready' },
  }, include: { job: true } })
  if (!file?.job) throw missing()
  const { job } = file
  if (book.authorId === access.userId) {
    if (!access.full || book.accessStamp !== access.stamp) throw missing()
    const row = await version(tx, book, job.revision)
    if (book.revision !== row.revision && !row.editionId) throw missing()
    await verified(tx, access, row)
  } else {
    if (job.kind !== 'preview') throw missing()
    const { row } = await readable(tx, access, book)
    if (job.revision !== row.revision) throw missing()
    await verified(tx, access, row)
  }
  return { key: file.objectKey, kind: job.kind, hash: file.sha256 }
}

export function createPhotoBookStorage(storage: PrivateStorage): PhotoBookStorage {
  return {
    thumbnail: (projection, photoId) => thumbnail(storage, projection, photoId),
    async read(file) {
      const result = await storage.readObject({ key: file.key })
      if (!result) throw missing()
      const bytes = new Uint8Array(await new Response(result.body).arrayBuffer())
      if (checksum(bytes) !== file.hash) throw missing()
      return { bytes, contentType: contentType(file.kind) }
    },
  }
}
