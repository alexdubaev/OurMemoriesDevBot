import {
  photoBookPlanSchema, photoBookSchema, photoBookShelfSchema, photoBookSourceSchema, photoBookSettingsSchema,
  type CreatePhotoBookRequest, type UpdatePhotoBookRequest, type PhotoBookShelfItem, type PhotoBook as DTO,
} from '@web-app-demo/contracts'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { PhotoBook, PhotoBookRevision } from '../../../generated/prisma/client'
import { AppError } from '../../../http/errors'
import { changed, conflict, invalid, missing, type Access } from '../application/access'
import { membership } from './access'
import { checkBookFormat, displayTitle } from '../application/revisions'
import { files, invalidate, jobDto, enqueue, stopJobs } from './jobs'
import { version, storeVersion, locked, verified, reviewIds, copySettings, contentFor, keyOf, saveEdition } from './revisions'
import { selection } from './selections'
import { choose } from '../application/selection'

async function fromChoice(tx: Tx, access: Access, choice: CreatePhotoBookRequest | NonNullable<UpdatePhotoBookRequest['choice']>) {
  const { projection, source } = await selection(tx, access, choice.selectionId)
  return { projection: choose(projection, choice), source }
}

export async function create(tx: Tx, access: Access, input: CreatePhotoBookRequest) {
  checkBookFormat({ settings: input.settings, edits: input.edits ?? {} })
  const { projection, source } = await fromChoice(tx, access, input)
  const book = await tx.photoBook.create({ data: { familyId: access.familyId, authorId: access.userId, accessStamp: access.stamp } })
  const row = await storeVersion(tx, book, projection, source, { theme: input.theme, settings: input.settings, edits: input.edits ?? {} })
  await enqueue(tx, row, projection.refs.filter(r => r.mediaId).length)
  return book.id
}

export async function update(tx: Tx, access: Access, id: string, input: UpdatePhotoBookRequest) {
  const book = await locked(tx, access, id)
  if (input.expectedRevision !== book.revision) throw conflict()
  const row = await version(tx, book)
  if (input.lastPage !== undefined && Object.keys(input).length === 2) {
    if (access.stamp !== book.accessStamp || !row.plan || input.lastPage >= photoBookPlanSchema.parse(row.plan).pages.length) throw invalid()
    await verified(tx, access, row)
    await tx.photoBook.update({ where: { id }, data: { lastPage: input.lastPage } })
    return
  }
  if (!input.choice && book.accessStamp !== access.stamp) throw changed()
  const { projection, source } = input.choice ? await fromChoice(tx, access, input.choice)
    : { projection: await verified(tx, access, row), source: photoBookSourceSchema.parse(row.source) }
  const previous = copySettings(row)
  const options = { ...previous }
  if (input.theme) options.theme = input.theme
  if (input.settings) options.settings = input.settings
  if (input.edits) options.edits = input.edits
  else if (input.choice) options.edits = {
    format: options.edits.format, title: options.edits.title, subtitle: options.edits.subtitle, dedication: options.edits.dedication, closing: options.edits.closing,
  }
  checkBookFormat(options, previous)
  if (!row.editionId) {
    await stopJobs(tx, keyOf(row), 'stale')
    await tx.photoBookRevision.deleteMany({ where: keyOf(row) })
  } else {
    await stopJobs(tx, { ...keyOf(row), state: { in: ['running', 'queued'] } }, 'cancelled')
  }
  const updated = await tx.photoBook.update({ where: { id }, data: {
    revision: { increment: 1 }, lastPage: input.lastPage ?? 0, accessStamp: access.stamp,
    ...(book.accessStamp !== access.stamp ? { sharedEditionId: null } : {}),
  } })
  const revision = await storeVersion(tx, updated, projection, source, options)
  await enqueue(tx, revision, projection.refs.filter(r => r.mediaId).length)
}

export async function readable(tx: Tx, access: Access, book: PhotoBook, editionId?: string) {
  const own = access.userId === book.authorId
  if (own && !access.full) throw missing()
  if (!own) {
    if (!book.sharedEditionId || (editionId && editionId !== book.sharedEditionId)) throw missing()
    const author = await membership(tx, book.familyId, book.authorId)
    if (!author?.full || author.stamp !== book.accessStamp) throw missing()
    editionId = book.sharedEditionId
  }
  const row = editionId ? await tx.photoBookRevision.findFirst({ where: { familyId: access.familyId, bookId: book.id, editionId } })
    : await version(tx, book)
  if (!row) throw missing()
  return { own, row }
}

async function view(tx: Tx, access: Access, book: PhotoBook, row: PhotoBookRevision, own: boolean, summary = false): Promise<DTO> {
  const id = book.id
  const outdated = own && access.stamp !== book.accessStamp
  const projection = outdated || row.stale ? null : await verified(tx, access, row).catch(async error => {
    if (!(error instanceof AppError) || error.status !== 409) throw error
    if (own) await invalidate(tx, row)
    return null
  })
  const source = photoBookSourceSchema.parse(row.source)
  if (!projection) {
    if (!own) throw missing()
    const title = 'Проверить книгу'
    const chapters = outdated || summary ? [] : await reviewIds(tx, access, row)
    const job = await tx.photoBookJob.findFirst({ where: keyOf(row), orderBy: { createdAt: 'desc' } })
    return photoBookSchema.parse({ id, role: 'author', title, revision: row.revision, source, plan: null, pages: [], warnings: [],
      content: { title, chapters, edits: {}, theme: row.theme, settings: photoBookSettingsSchema.parse(row.settings) },
      job: job ? await jobDto(tx, { ...job, state: 'stale', processed: 0, total: 0, error: 'unavailable' }) : null,
      lastPage: 0, editions: [], sharedEditionId: null })
  }
  const content = contentFor(row, projection)
  const title = displayTitle(content)
  const plan = photoBookPlanSchema.safeParse(row.plan).data ?? null
  const volumes = !plan && row.plan && typeof row.plan === 'object' && 'volumes' in row.plan ? row.plan.volumes : undefined
  const pages = plan ? await files(tx, row) : []
  if (!own) {
    if (!plan || pages.length !== plan.pages.length) throw missing()
    const pageText = plan.pages.map(page => page.lines.map(line => line.text).join('\n'))
    return photoBookSchema.parse({ role: 'reader', title, id, editionId: row.editionId, pages, pageText })
  }
  const current = await tx.photoBookJob.findFirst({ where: keyOf(row), orderBy: { createdAt: 'desc' } })
  const editions = await tx.photoBookRevision.findMany({
    where: { familyId: access.familyId, bookId: id, editionId: { not: null }, stale: false },
    select: { editionId: true, revision: true, savedAt: true }, orderBy: { revision: 'desc' },
  })
  return photoBookSchema.parse({ id, role: 'author', title, revision: row.revision, source, content, plan, pages, volumes,
    warnings: plan?.warnings ?? [],
    lastPage: Math.min(book.lastPage, Math.max(0, pages.length - 1)), sharedEditionId: book.sharedEditionId,
    editions: editions.map(e => ({ editionId: e.editionId, revision: e.revision, createdAt: e.savedAt!.toISOString() })),
    job: current ? await jobDto(tx, current) : null })

}

export async function getBook(tx: Tx, access: Access, id: string, editionId?: string) {
  const book = await locked(tx, access, id, false)
  const { own, row } = await readable(tx, access, book, editionId)
  return view(tx, access, book, row, own)
}

export async function shelf(tx: Tx, access: Access, albumId?: string) {
  const books = await tx.photoBook.findMany({ where: { familyId: access.familyId,
    OR: [{ authorId: access.userId }, { sharedEditionId: { not: null } }] }, orderBy: { updatedAt: 'desc' } })
  const items: PhotoBookShelfItem[] = []
  for (const candidate of books) {
    try {
      const book = await locked(tx, access, candidate.id, false)
      const { own, row } = await readable(tx, access, book)
      const source = photoBookSourceSchema.parse(row.source)
      if (albumId && (source.source !== 'album' || source.albumId !== albumId)) continue
      const dto = await view(tx, access, book, row, own, true)
      const state = dto.pages.length ? 'ready' : dto.role === 'author' && dto.job?.state === 'stale' ? 'check'
        : dto.role === 'author' && ['cancelled', 'failed'].includes(dto.job?.state ?? '') ? 'failed' : 'building'
      items.push({ id: dto.id, role: dto.role, title: dto.title, coverFileId: dto.pages[0] ?? null, state })
    } catch (error) {
      if (!(error instanceof AppError) || error.status !== 404) throw error
    }
  }
  return photoBookShelfSchema.parse({ items })
}

export async function edition(tx: Tx, access: Access, id: string, revision: number) {
  const book = await locked(tx, access, id)
  if (book.revision !== revision || book.accessStamp !== access.stamp) throw conflict()
  const row = await version(tx, book)
  await verified(tx, access, row)
  return saveEdition(tx, row)
}

export async function share(tx: Tx, access: Access, id: string, editionId: string | null) {
  const book = await locked(tx, access, id)
  if (editionId) {
    if (access.stamp !== book.accessStamp) throw changed()
    const { row } = await readable(tx, access, book, editionId)
    await verified(tx, access, row)
    if (!row.plan || (await files(tx, row)).length !== photoBookPlanSchema.parse(row.plan).pages.length) throw changed()
  }
  await tx.photoBook.update({ where: { id }, data: { sharedEditionId: editionId } })
}

export async function remove(tx: Tx, access: Access, id: string) {
  const where = { id, familyId: access.familyId, authorId: access.userId }
  if (await tx.photoBook.count({ where })) {
    await locked(tx, access, id)
    await stopJobs(tx, { familyId: access.familyId, bookId: id }, 'cancelled')
    await tx.photoBook.deleteMany({ where })
  }
  return { deletedId: id }
}
