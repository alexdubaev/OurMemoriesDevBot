import type { PhotoBookChapter, PhotoBookChoice, PhotoBookContent, PhotoBookSelectionQuery } from '@web-app-demo/contracts'
import { invalid, missing, changed } from './access'

export type Reference = {
  occurrence: string; entryId: string | null; memoryId: string | null; mediaId: string | null; fingerprint: string
}
export type Projection = Pick<PhotoBookContent, 'title'|'chapters'|'coverId'|'datedTitle'> & {
  refs: Reference[]
  comments: Map<string, Reference>
  originals: Map<string, { key: string; hash: string | null; status: 'pending'|'stored'|'failed' }>
}

export function age(birth: Date | null | undefined, day: string) {
  const event = new Date(day)
  if (!birth || birth > event) return null
  let months = (event.getUTCFullYear() - birth.getUTCFullYear()) * 12 + event.getUTCMonth() - birth.getUTCMonth()
  const last = new Date(Date.UTC(event.getUTCFullYear(), event.getUTCMonth() + 1, 0)).getUTCDate()
  if (event.getUTCDate() < Math.min(birth.getUTCDate(), last)) months--
  const plural = new Intl.PluralRules('ru')
  function format(n: number, one: string, few: string, many: string) {
    return n + ' ' + ({ one, few, many } as Record<string, string>)[plural.select(n)]
  }
  if (!months) return format(Math.floor((+event - +birth) / 86_400_000), 'день', 'дня', 'дней')
  const years = Math.floor(months / 12)
  return [years && format(years, 'год', 'года', 'лет'), months % 12 && format(months % 12, 'месяц', 'месяца', 'месяцев')].filter(Boolean).join(' ')
}

export function subset(projection: Projection, selected: Set<string>): Projection {
  const chapters: PhotoBookChapter[] = []
  for (const chapter of projection.chapters) {
    const stories = chapter.stories.flatMap(story => {
      const photos = story.photos.filter(photo => selected.has(photo.id))
      return photos.length ? [{ ...story, photos }] : []
    })
    if (!stories.length && !(chapter.textOnly && selected.has(chapter.id))) continue
    const coverId = chapter.coverId && selected.has(chapter.coverId) ? chapter.coverId : stories[0]?.photos[0]?.id ?? null
    chapters.push({ ...chapter, stories, coverId })
  }
  const coverId = projection.coverId && selected.has(projection.coverId) ? projection.coverId : chapters.find(c => c.coverId)?.coverId ?? null
  return { ...projection, chapters, coverId, refs: projection.refs.filter(ref => selected.has(ref.occurrence)) }
}

export function choose(projection: Projection, choice: PhotoBookChoice) {
  const ids = new Set(choice.mode === 'all' ? choice.excludedIds : choice.selectedIds)
  const valid = new Set(projection.refs.map(r => r.occurrence))
  for (const id of ids) if (!valid.has(id)) throw changed()
  const selected = choice.mode === 'explicit' ? ids : new Set(projection.refs.filter(r => r.mediaId && !ids.has(r.occurrence)).map(r => r.occurrence))
  const result = subset(projection, selected)
  if (!result.coverId) throw invalid('За эти даты нет фотографий')
  return result
}

export function page(projection: Projection, query: PhotoBookSelectionQuery, selectionId: string) {
  const { cursor, limit } = query
  const offset = cursor ? Number(cursor.slice(37)) : 0
  if (cursor && (cursor !== selectionId + ':' + offset || !Number.isSafeInteger(offset) || offset < 1 || offset > projection.refs.length)) throw missing()
  const { refs } = projection
  const portion = subset(projection, new Set(refs.slice(offset, offset + limit).map(r => r.occurrence)))
  return {
    selectionId, chapters: portion.chapters, title: projection.title, coverId: projection.coverId ?? null,
    photoCount: refs.filter(r => r.mediaId).length, storyCount: projection.chapters.reduce((n, c) => n + c.stories.length, 0),
    nextCursor: offset + limit < refs.length ? selectionId + ':' + (offset + limit) : null,
  }
}
