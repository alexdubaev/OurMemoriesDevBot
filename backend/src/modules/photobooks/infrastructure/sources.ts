import { createHash } from 'node:crypto'
import { albumDateSchema, type PhotoBookChapter, type PhotoBookSource, type PhotoBookStory } from '@web-app-demo/contracts'
import type { PrismaTransactionClient as Tx } from '../../../idempotency'
import type { Prisma } from '../../../generated/prisma/client'
import { age, type Projection, type Reference } from '../application/selection'
import { changed, missing, type Access } from '../application/access'

const identity = { select: { familyDisplayName: true, user: { select: { displayName: true } } } } as const
const comments = {
  where: { deletedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { authorMembership: identity },
} satisfies Prisma.MemoryCommentFindManyArgs
const media = { orderBy: { position: 'asc' }, include: { asset: true } } as const
const memoryInclude = {
  authorMembership: identity, comments, media,
  childTags: { where: { child: { deletedAt: null } }, orderBy: { id: 'asc' } },
} satisfies Prisma.MemoryInclude
type Story = Prisma.MemoryGetPayload<{ include: typeof memoryInclude }>
type Asset = Story['media'][number]['asset']
type Author = Story['authorMembership']
const name = (a: Author) => a.familyDisplayName?.trim() || a.user.displayName?.trim() || null
const fingerprint = (fields: unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const monthTitles = ['Первый', 'Второй', 'Третий', 'Четвёртый', 'Пятый', 'Шестой', 'Седьмой', 'Восьмой', 'Девятый', 'Десятый', 'Одиннадцатый', 'Двенадцатый']

function textComments(rows: Pick<Story['comments'][number], 'id'|'body'|'authorMembership'>[]) {
  return rows.map(row => ({ id: row.id, text: row.body, author: name(row.authorMembership) }))
}

// Never persist bodies or storage keys in a selection. Rebuild only its original
// associations on every read so later posts cannot silently enter the book.
export async function project(tx: Tx, access: Access, source: PhotoBookSource, frozen?: Reference[]): Promise<Projection> {
  const { familyId, timezone } = access
  const allowed = frozen && new Map(frozen.map(ref => [ref.occurrence, ref.fingerprint]))
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const result: Projection = { title: '', coverId: null, chapters: [], refs: [], originals: new Map(), comments: new Map() }
  function discussion(rows: Pick<Story['comments'][number], 'id'|'version'|'body'|'authorMembership'>[], memoryId: string | null, entryId: string | null) {
    for (const comment of rows) {
      result.comments.set(comment.id, { occurrence: 'comment:' + comment.id, memoryId, entryId, mediaId: null,
        fingerprint: fingerprint([comment.id, memoryId, entryId, comment.version, comment.body, name(comment.authorMembership)]) })
    }
    return textComments(rows)
  }
  const seen = new Set<string>()
  const register = (ref: Reference) => {
    if (allowed && allowed.get(ref.occurrence) !== ref.fingerprint) throw changed()
    result.refs.push(ref)
  }
  async function children(ids: string[]) {
    const rows = await tx.child.findMany({ where: { familyId, id: { in: ids }, deletedAt: null }, select: { id: true, birthDate: true, version: true } })
    if (rows.length !== ids.length) throw missing()
    return rows.length === 1 ? rows[0] : undefined
  }
  let child: Awaited<ReturnType<typeof children>>
  function append(chapter: PhotoBookChapter, occurrence: string, asset: Asset, memory: Story | null, metadata: unknown[], entryId: string | null) {
    if (allowed && !allowed.has(occurrence)) return
    if (asset.familyId !== familyId || asset.mediaKind !== 'photo' || asset.purpose !== 'memory' || asset.deletedAt || asset.storageDeletedAt) return
    if (!memory && (asset.sourceKind !== 'upload' || asset.renditionStatus !== 'ready' || asset.originalStatus !== 'stored')) return
    const storyId = chapter.id + ':' + (memory?.id ?? 'direct')
    let story = chapter.stories.find(s => s.id === storyId)
    if (!story) {
      story = { id: storyId, photos: [] }
      if (memory) {
        const value = local.format(memory.occurredAt)
        story.date = { precision: 'day', value }
        story.age = child && memory.childTags.some(t => t.childId === child!.id) ? age(child.birthDate, value) : null
        story.text = memory.body || null
        story.author = name(memory.authorMembership)
        story.comments = discussion(memory.comments, memory.id, null)
      } else if (chapter.date?.precision === 'day' && !chapter.stories.length) {
        story.date = chapter.date
        story.age = age(child?.birthDate, chapter.date.value)
      }
      chapter.stories.push(story)
    }
    story.photos.push({ id: occurrence, ...(seen.has(asset.id) ? { repeat: true } : {}) })
    seen.add(asset.id)
    const memoryVersion = memory && [memory.id, memory.version, memory.childTagsVersion, memory.occurredAt,
      memory.body, name(memory.authorMembership), memory.childTags.map(t => [t.childId, t.attachmentId])]
    register({ occurrence, entryId, mediaId: asset.id, memoryId: memory?.id ?? null,
      fingerprint: fingerprint([metadata, timezone, child, memoryVersion, asset.id, asset.sha256, asset.originalKey, String(asset.byteSize)]) })
    result.originals.set(occurrence, { key: asset.originalKey, hash: asset.sha256, pending: asset.originalStatus === 'pending' })
    chapter.coverId ??= occurrence
    result.coverId ??= occurrence
  }

  if (source.source === 'feed') {
    child = await children(source.childIds)
    const from = new Date(source.from)
    const to = new Date(source.to)
    // Keep microsecond precision, including the last millisecond before a DST boundary.
    const ids = frozen ? [...new Set(frozen.map(r => r.memoryId).filter(id => id !== null))] : null
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM memories WHERE family_id = ${familyId}::uuid AND status = 'published' AND deleted_at IS NULL
      AND (${ids}::uuid[] IS NULL OR id = ANY(${ids}::uuid[]))
      AND occurred_at >= (${source.from}::date::timestamp AT TIME ZONE ${timezone})
      AND occurred_at < ((${source.to}::date + 1)::timestamp AT TIME ZONE ${timezone})
      ORDER BY occurred_at, id FOR SHARE`
    const memories = await tx.memory.findMany({ where: { familyId, id: { in: rows.map(r => r.id) }, status: 'published', deletedAt: null },
      include: memoryInclude, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] })
    const fmt = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
    result.title = fmt.formatRange(from, to)
    result.datedTitle = true
    const chapter: PhotoBookChapter = { id: 'feed', stories: [] }
    for (const memory of memories) {
      if (source.childIds.length && !(source.includeUntagged && !memory.childTags.length) &&
          !memory.childTags.some(tag => source.childIds.includes(tag.childId))) continue
      for (const attachment of memory.media) append(chapter, attachment.mediaId, attachment.asset, memory, [attachment.position], null)
    }
    if (chapter.stories.length) result.chapters.push(chapter)
  } else {
    const album = await tx.album.findFirst({ where: { id: source.albumId, familyId, deletedAt: null } })
    if (!album) throw missing()
    child = await children(album.childId ? [album.childId] : [])
    result.title = album.title
    const ids = frozen ? [...new Set(frozen.map(r => r.entryId).filter(id => id !== null))] : source.entryIds
    const entries = await tx.albumEntry.findMany({
      where: { familyId, albumId: album.id, deletedAt: null, ...(ids.length || frozen ? { id: { in: ids } } : {}) },
      orderBy: [album.kind === 'year' ? { monthNumber: 'asc' } : { orderKey: 'asc' }, { id: 'asc' }],
      include: { comments, sources: { where: { familyId, sourceKind: 'private_storage', kind: 'photo' },
        orderBy: [{ position: 'asc' }, { id: 'asc' }], include: { albumPhoto: { include: { media: true } } } } },
    })
    if (ids.length && entries.length !== ids.length) throw missing()
    const memoryIds = [...new Set(entries.flatMap(e => e.sources.map(s => s.memoryId).filter(id => id !== null)))]
    const memories = await tx.memory.findMany({ where: { familyId, id: { in: memoryIds }, status: 'published', deletedAt: null }, include: memoryInclude })
    const byId = new Map(memories.map(m => [m.id, m]))
    for (const entry of entries) {
      const current = entry.comments.filter(c => c.discussionGeneration === entry.discussionGeneration)
      const month = entry.monthNumber ? monthTitles[entry.monthNumber - 1] + ' месяц' : null
      const title = month && entry.title && entry.title !== month ? month + ' · ' + entry.title : month ?? entry.title
      const chapter: PhotoBookChapter = { id: entry.id, title, caption: entry.caption, quote: entry.childQuote, stories: [],
        date: albumDateSchema.parse({ precision: entry.datePrecision, value: entry.dateValue }) }
      const metadata = [album.id, album.title, album.childId, album.kind, entry.id, entry.version, entry.title, entry.caption,
        entry.orderKey, entry.monthNumber, entry.childQuote, entry.dateValue, entry.datePrecision, entry.discussionGeneration]
      const used = new Set<string>()
      for (const link of entry.sources) {
        if (used.has(link.sourceId)) continue
        const memory = link.memoryId ? byId.get(link.memoryId) : null
        const attachment = memory?.media.find(m => m.mediaId === link.sourceId)
        const asset = link.memoryId ? attachment?.asset : link.albumPhoto?.media
        if (!asset || asset.id !== link.sourceId || (!!link.memoryId === !!link.albumPhotoMediaId)) continue
        used.add(asset.id)
        append(chapter, link.id, asset, memory ?? null, [metadata, link.id, link.position, attachment?.position], entry.id)
        if (!result.originals.has(link.id)) continue
        if (entry.monthCoverSourceId === link.id) chapter.coverId = link.id
        if (album.coverSourceId === link.id) result.coverId = link.id
      }
      if (!chapter.stories.length && !entry.sources.length && (entry.caption || entry.childQuote) && (!allowed || allowed.has(entry.id))) {
        chapter.textOnly = true
        register({ occurrence: entry.id, entryId: entry.id, mediaId: null, memoryId: null, fingerprint: fingerprint(metadata) })
      }
      if (chapter.stories.length || chapter.textOnly) {
        const first: PhotoBookStory | undefined = chapter.stories[0]
        if (first && current.length) first.comments = [...(first.comments ?? []), ...discussion(current, null, entry.id)]
        result.chapters.push(chapter)
      }
    }
  }
  if (frozen && result.refs.length !== frozen.length) throw changed()
  // Group interleaved album links before slicing a page. Otherwise a single
  // story could be split around an unrelated story when cursors are joined.
  if (source.source === 'album') {
    const byId = new Map(result.refs.map(ref => [ref.occurrence, ref]))
    result.refs = result.chapters.flatMap(chapter => chapter.textOnly ? [byId.get(chapter.id)!]
      : chapter.stories.flatMap(story => story.photos.map(photo => byId.get(photo.id)!)))
  }
  return result
}
