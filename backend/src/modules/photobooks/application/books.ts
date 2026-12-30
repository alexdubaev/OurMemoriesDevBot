import type { CreatePhotoBookJobRequest, CreatePhotoBookRequest } from '@web-app-demo/contracts'
import type { FamilyScope } from '../../families'
import { AppError } from '../../../http/errors'
import { missing } from './access'
import type { PhotoBookRepository, PhotoBookStorage } from './ports'

async function privateRead<T>(fn: () => Promise<T>) {
  try { return await fn() } catch (error) {
    if (error instanceof AppError) throw missing()
    throw error
  }
}

// Idempotency receipts contain identifiers only. Even on a replay we resolve
// the resource under the caller's current membership and current source ACL.
export function createPhotoBookService(repository: PhotoBookRepository, storage: PhotoBookStorage) {
  return {
    select: repository.select,
    shelf: repository.shelf,
    open: repository.book,
    update: repository.update,
    job: repository.job,
    edition: repository.edition,
    share: repository.share,
    remove: repository.remove,
    async create(scope: FamilyScope, input: CreatePhotoBookRequest, key: string) {
      const { response, replayed } = await repository.create(scope, input, key)
      return { book: await repository.book(scope, response), replayed }
    },
    async start(scope: FamilyScope, id: string, input: CreatePhotoBookJobRequest, key: string) {
      const { response, replayed } = await repository.start(scope, id, input, key)
      return { job: await repository.job(scope, id, response), replayed }
    },
    // Never hold database locks across file I/O. Revalidate the release grant
    // after reading, before any private bytes cross the HTTP boundary.
    async photo(scope: FamilyScope, id: string, photoId: string, revision?: number) {
      const check = () => privateRead(() => repository.photo(scope, id, revision))
      const projection = await check()
      const bytes = await storage.thumbnail(projection, photoId)
      const current = await check()
      if (projection.originals.get(photoId)?.hash !== current.originals.get(photoId)?.hash) throw missing()
      return bytes
    },
    async file(scope: FamilyScope, id: string, fileId: string) {
      const check = () => privateRead(() => repository.artifact(scope, id, fileId))
      const file = await check()
      const result = await storage.read(file)
      const current = await check()
      if (current.key !== file.key || current.hash !== file.hash) throw missing()
      return { ...result, kind: file.kind }
    },
  }
}

export type PhotoBookService = ReturnType<typeof createPhotoBookService>
