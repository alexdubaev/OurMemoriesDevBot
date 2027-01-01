import { randomUUID } from 'node:crypto'
import {
  photoBookContentSchema, photoBookEditsSchema, photoBookPlanSchema, photoBookSettingsSchema, photoBookSourceSchema,
  type PhotoBookEdits, type PhotoBookContent, type PhotoBookSettings, type PhotoBookSource, type PhotoBookTheme,
} from '@web-app-demo/contracts'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import { Prisma, type PhotoBook, type PhotoBookRevision } from '../../../generated/prisma/client'
import { AppError } from '../../../http/errors'
import { project } from './sources'
import { changed, missing, type Access } from '../application/access'
import { validateEdits } from '../application/revisions'
import type { Projection } from '../application/selection'

export type Identity = Pick<PhotoBookRevision, 'familyId'|'bookId'|'revision'>
export const keyOf = ({ familyId, bookId, revision }: Identity) => ({ familyId, bookId, revision })
const revisionWhere = (row: Identity) => ({ familyId_bookId_revision: keyOf(row) })

export async function locked(tx: Tx, access: Access, id: string, write = true) {
  const lock = write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`
  const [book] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM photo_books WHERE family_id = ${access.familyId}::uuid AND id = ${id}::uuid ${lock}`)
  if (!book) throw missing()
  const row = await tx.photoBook.findUniqueOrThrow({ where: { id } })
  if (write && (access.userId !== row.authorId || !access.full)) throw missing()
  return row
}

export async function version(tx: Tx, book: PhotoBook, revision = book.revision) {
  const row = await tx.photoBookRevision.findUnique({ where: revisionWhere({ familyId: book.familyId, bookId: book.id, revision }) })
  if (!row) throw missing()
  return row
}

export async function storeVersion(tx: Tx, book: PhotoBook, projection: Projection, source: PhotoBookSource,
  options: { theme: PhotoBookTheme; settings: PhotoBookSettings; edits: PhotoBookEdits }) {
  validateEdits(projection, options.edits)
  const key = { familyId: book.familyId, bookId: book.id, revision: book.revision }
  const row = await tx.photoBookRevision.create({ data: { ...key, ...options, source } })
  const selected = new Set((options.edits.stories ?? []).flatMap(s => s.commentIds ?? []))
  const refs = [...projection.refs, ...Array.from(selected, id => projection.comments.get(id)!)]
  await tx.photoBookSource.createMany({ data: refs.map(({ occurrence, entryId, mediaId, memoryId, fingerprint }, position) =>
    ({ ...key, position, occurrence, entryId, mediaId, memoryId, fingerprint })) })
  return row
}

export function contentFor(row: PhotoBookRevision, projection: Projection): PhotoBookContent {
  const { title, chapters, coverId, datedTitle } = projection
  const content = photoBookContentSchema.parse({ title, chapters, coverId, datedTitle, theme: row.theme, settings: row.settings, edits: row.edits })
  // Keep the entire frozen selection for access checks. Only the book layout
  // coalesces identical originals, and only within the same chapter.
  const removed = new Set(content.edits.removedIds)
  const featured = new Set(content.edits.photos?.filter(p => p.featured).map(p => p.id))
  for (const chapter of content.chapters) {
    const retained = new Map<string, string>()
    const copies = new Map<string, string>()
    const photos = chapter.stories.flatMap(story => story.photos)
    const priority = (id: string) => removed.has(id) ? 0 : featured.has(id) ? 2 : 1
    for (const { id } of photos) {
      const hash = projection.originals.get(id)?.hash
      if (!hash) continue
      const previous = retained.get(hash)
      if (!previous || priority(id) > priority(previous)) retained.set(hash, id)
    }
    for (const { id } of photos) {
      const hash = projection.originals.get(id)?.hash
      const keep = hash && retained.get(hash)
      if (keep && id !== keep) copies.set(id, keep)
    }
    if (!copies.size) continue
    for (const story of chapter.stories) story.photos = story.photos.filter(p => !copies.has(p.id))
    // Excluding the visible copy in a later edit must not bring a hidden copy back.
    for (const id of copies.keys()) removed.add(id)
    if (chapter.coverId) chapter.coverId = copies.get(chapter.coverId) ?? chapter.coverId
    if (content.coverId) content.coverId = copies.get(content.coverId) ?? content.coverId
    if (content.edits.coverId) content.edits.coverId = copies.get(content.edits.coverId) ?? content.edits.coverId
  }
  if (removed.size) content.edits.removedIds = [...removed]
  return content
}

export async function verified(tx: Tx, access: Access, row: PhotoBookRevision) {
  if (row.stale || access.familyId !== row.familyId) throw changed()
  const refs = await tx.photoBookSource.findMany({ where: keyOf(row), orderBy: { position: 'asc' } })
  const source = photoBookSourceSchema.parse(row.source)
  try {
    const projection = await project(tx, access, source, refs.filter(ref => !ref.occurrence.startsWith('comment:')))
    for (const ref of refs) {
      if (!ref.occurrence.startsWith('comment:')) continue
      if (projection.comments.get(ref.occurrence.slice(8))?.fingerprint !== ref.fingerprint) throw changed()
    }
    if (!projection.coverId) throw changed()
    return projection
  } catch (error) {
    if (error instanceof AppError && error.status === 404) throw changed()
    throw error
  }
}

// Review mode exposes only the intersection of live and previously chosen
// occurrences. Never copy old captions, changed records or new posts into it.
export async function reviewIds(tx: Tx, access: Access, row: PhotoBookRevision) {
  const source = photoBookSourceSchema.parse(row.source)
  const current = await project(tx, access, source).catch(error => {
    if (error instanceof AppError && error.status === 404) return null
    throw error
  })
  if (!current) return []
  const refs = await tx.photoBookSource.findMany({ where: keyOf(row), select: { occurrence: true, fingerprint: true } })
  const before = new Map(refs.map(ref => [ref.occurrence, ref.fingerprint]))
  for (const id of photoBookEditsSchema.parse(row.edits).removedIds ?? []) before.delete(id)
  const allowed = new Set(current.refs.filter(ref => before.get(ref.occurrence) === ref.fingerprint).map(ref => ref.occurrence))
  return current.chapters.flatMap(chapter => {
    const stories = chapter.stories.flatMap(story => {
      const photos = story.photos.filter(photo => allowed.has(photo.id)).map(({ id }) => ({ id }))
      return photos.length ? [{ id: story.id, photos }] : []
    })
    return stories.length ? [{ id: chapter.id, stories }] : []
  })
}

export function copySettings(row: PhotoBookRevision) {
  return { edits: photoBookEditsSchema.parse(row.edits), settings: photoBookSettingsSchema.parse(row.settings),
    theme: row.theme as PhotoBookTheme }
}

export async function saveEdition(tx: Tx, row: PhotoBookRevision) {
  if (row.stale || !photoBookPlanSchema.safeParse(row.plan).success) throw changed()
  const saved = row.editionId ? row : await tx.photoBookRevision.update({
    where: revisionWhere(row), data: { editionId: randomUUID(), savedAt: new Date() },
  })
  return { editionId: saved.editionId!, revision: saved.revision, createdAt: saved.savedAt!.toISOString() }
}
