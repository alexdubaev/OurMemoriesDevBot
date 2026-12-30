import type {
  CreatePhotoBookJobRequest, CreatePhotoBookRequest, PhotoBook, PhotoBookDeleted, PhotoBookEdition, PhotoBookJob,
  PhotoBookSelection, PhotoBookSelectionQuery, PhotoBookShelf, PhotoBookSource, UpdatePhotoBookRequest,
} from '@web-app-demo/contracts'
import type { FamilyScope } from '../../families'
import type { Projection } from './selection'

type Receipt = { response: string; replayed: boolean }
type PrivateFile = { key: string; kind: string; hash: string }

export interface PhotoBookRepository {
  select(scope: FamilyScope, source: PhotoBookSource | string, query: PhotoBookSelectionQuery): Promise<PhotoBookSelection>
  shelf(scope: FamilyScope, albumId?: string): Promise<PhotoBookShelf>
  book(scope: FamilyScope, id: string, edition?: string): Promise<PhotoBook>
  create(scope: FamilyScope, input: CreatePhotoBookRequest, key: string): Promise<Receipt>
  update(scope: FamilyScope, id: string, input: UpdatePhotoBookRequest): Promise<PhotoBook>
  remove(scope: FamilyScope, id: string): Promise<PhotoBookDeleted>
  start(scope: FamilyScope, id: string, input: CreatePhotoBookJobRequest, key: string): Promise<Receipt>
  job(scope: FamilyScope, id: string, jobId: string, cancel?: boolean): Promise<PhotoBookJob>
  edition(scope: FamilyScope, id: string, revision: number): Promise<PhotoBookEdition>
  share(scope: FamilyScope, id: string, editionId: string | null): Promise<PhotoBook>
  photo(scope: FamilyScope, id: string, revision?: number): Promise<Projection>
  artifact(scope: FamilyScope, id: string, fileId: string): Promise<PrivateFile>
}

export interface PhotoBookStorage {
  thumbnail(projection: Projection, photoId: string): Promise<Uint8Array>
  read(file: PrivateFile): Promise<{ bytes: Uint8Array; contentType: string }>
}
