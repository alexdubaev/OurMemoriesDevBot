import type { PhotoBookChapter, PhotoBookEdits, PhotoBookStory, PhotoBookSelection } from '@web-app-demo/contracts'

export function photoIds(chapters: PhotoBookChapter[]) {
  return chapters.flatMap(chapter => chapter.stories.flatMap(story => story.photos.map(photo => photo.id)))
}

export function toggleIds(items: Set<string>, ids: string[], add: boolean) {
  const next = new Set(items)
  for (const id of ids) {
    if (add) next.add(id)
    else next.delete(id)
  }
  return next
}

export function selectionDelta(previous: readonly string[], next: readonly string[], known: ReadonlySet<string>) {
  const added = next.filter(id => !previous.includes(id))
  const removed = previous.filter(id => !next.includes(id))
  // A removed photo must remain excluded if it later returns to the source.
  return { added, removed, exclude: [...added.filter(id => !known.has(id)), ...removed] }
}
export function eventDate(date?: PhotoBookChapter['date']) {
  if (!date?.value || date.precision === 'year') return date?.value ?? ''
  return new Intl.DateTimeFormat('ru-RU', {
    year: 'numeric', month: 'long', day: date.precision === 'day' ? 'numeric' : undefined, timeZone: 'UTC',
  }).format(new Date(date.value))
}

type ReviewPage = {
  number: number; chapterId?: string; storyId?: string
  frames: { photoId: string }[]; lines: { targetId?: string }[]
}

export function affectedPages(edits: PhotoBookEdits, selection: PhotoBookSelection, ids: string[], pages: ReviewPage[]) {
  const kept = retainedEdits(edits, selection, ids)
  const dropped = new Set(edits.photos?.filter(photo => !ids.includes(photo.id)).map(photo => photo.id))
  const stories = new Set<string>()
  const chapters = new Set<string>()
  for (const id of edits.chapterOrder ?? []) if (!kept.chapterOrder?.includes(id)) chapters.add(id)
  for (const chapter of edits.chapters ?? []) {
    const next = kept.chapters?.find(c => c.id === chapter.id)
    if (!next || next.storyOrder?.length !== chapter.storyOrder?.length) chapters.add(chapter.id)
  }
  for (const story of edits.stories ?? []) {
    const next = kept.stories?.find(s => s.id === story.id)
    const changedLayout = story.layout && story.layout !== 'auto' &&
      pages.some(page => page.storyId === story.id && page.frames.some(frame => !ids.includes(frame.photoId)))
    if (!next || changedLayout || next.commentIds?.length !== story.commentIds?.length ||
      next.photoOrder?.length !== story.photoOrder?.length) stories.add(story.id)
  }
  const affected = pages.filter(page =>
    (!page.number && edits.coverId && !ids.includes(edits.coverId)) ||
    (page.chapterId && chapters.has(page.chapterId)) || (page.storyId && stories.has(page.storyId)) ||
    (page.storyId && page.frames.some(frame => dropped.has(frame.photoId))) ||
    page.lines.some(line => line.targetId && dropped.has(line.targetId)))
  if (affected.length) return affected.map(page => page.number)
  // An excluded or hidden item can have no currently printable page.
  return dropped.size || chapters.size || stories.size || (edits.coverId && !ids.includes(edits.coverId)) ? [-1] : []
}

// A composition refresh must never reset all edits or retain an unavailable reference.
export function retainedEdits(edits: PhotoBookEdits, selection: PhotoBookSelection, ids: string[], prior?: PhotoBookChapter[]): PhotoBookEdits {
  const chapters = selection.chapters.filter(c => ids.includes(c.id) || photoIds([c]).some(id => ids.includes(id)))
  const stories = chapters.flatMap(c => c.stories).filter(s => s.photos.some(p => ids.includes(p.id)))
  const chapterIds = chapters.map(c => c.id)
  const storyIds = stories.map(s => s.id)
  let photos = edits.photos
  for (const story of prior?.flatMap(chapter => chapter.stories) ?? []) {
    const current = stories.find(s => s.id === story.id)
    if (!current) continue
    const order = edits.stories?.find(s => s.id === story.id)?.photoOrder
    photos = reanchor(photos, positions(story.photos, order).filter(id => !edits.removedIds?.includes(id)),
      positions(current.photos, order).filter(id => ids.includes(id)))
  }
  return {
    ...edits, coverId: edits.coverId && ids.includes(edits.coverId) ? edits.coverId : null,
    // The selection already excludes removed photos. Re-selecting one restores it.
    removedIds: [],
    chapterOrder: edits.chapterOrder?.filter(id => chapterIds.includes(id)),
    chapters: edits.chapters?.filter(c => chapterIds.includes(c.id)).map(c => ({
      ...c, storyOrder: c.storyOrder?.filter(id => storyIds.includes(id) && chapters.find(item => item.id === c.id)?.stories.some(s => s.id === id)),
    })),
    stories: edits.stories?.filter(s => storyIds.includes(s.id)).map(s => {
      const story = stories.find(item => item.id === s.id)!
      return {
        ...s, photoOrder: s.photoOrder?.filter(id => ids.includes(id) && story.photos.some(photo => photo.id === id)),
        commentIds: s.commentIds?.filter(id => story.comments?.some(comment => comment.id === id)),
      }
    }),
    photos: photos?.filter(photo => ids.includes(photo.id)),
  }
}

export function update<T extends { id: string }>(list: T[] | undefined, edit: T) {
  return list?.some(item => item.id === edit.id) ? list.map(item => item.id === edit.id ? { ...item, ...edit } : item) : [...list ?? [], edit]
}
export function positions<T extends { id: string }>(items: T[], order?: string[]) {
  const values = items.map(i => i.id)
  return order ? [...order.filter(id => values.includes(id)), ...values.filter(id => !order.includes(id))] : values
}
// Move a recipe with its slots. Keep the hero when reordering within a group,
// and shrink the group rather than consuming another photo on removal.
export function reanchor(photos: PhotoBookEdits['photos'], before: string[], after: string[], replace = false) {
  if (!photos?.some(p => p.spread && before.includes(p.id))) return photos
  const retained = new Set(after)
  let result = photos.map(p => p.spread && before.includes(p.id) ? { ...p, spread: undefined } : p)
  for (const { id, spread } of photos) {
    const start = before.indexOf(id)
    if (!spread || start < 0) continue
    const old = before.slice(start, start + spread.count)
    const members = old.filter(value => retained.has(value))
    const offset = replace || before.length === after.length ? start : Math.min(...members.map(v => after.indexOf(v)))
    const count = replace ? old.length : members.length
    const anchor = after[offset]
    if (!anchor || !count || offset + count > after.length) continue
    if (!replace && spread.mode === 'wide' && !retained.has(old[spread.focus]!)) continue
    const moved = after.slice(offset, offset + count).indexOf(old[spread.focus]!)
    const focus = !replace && moved >= 0 ? moved : Math.min(spread.focus, count - 1)
    result = update(result, { id: anchor, spread: { ...spread, count, focus } })
  }
  return result
}

export function swapPhotos(edits: PhotoBookEdits, story: PhotoBookStory, a: string, b: string): PhotoBookEdits {
  const order = positions(story.photos, edits.stories?.find(s => s.id === story.id)?.photoOrder)
  const from = order.indexOf(a)
  const to = order.indexOf(b)
  if (from < 0 || to < 0 || from === to || new Set(order).size !== order.length) return edits
  const photoOrder = [...order]
  photoOrder[from] = b
  photoOrder[to] = a
  // Keep the page break and layout at their original positions.
  // Manual scale, captions and crops belong to the photograph itself.
  const slot = (id: string, source: string) => {
    const item = edits.photos?.find(p => p.id === source)
    return { id, breakBefore: item?.breakBefore, featured: item?.featured, placement: item?.placement, spread: item?.spread }
  }
  const photos = edits.photos?.some(p => (p.id === a || p.id === b) && (p.featured || p.breakBefore || p.spread))
    ? update(update(edits.photos, slot(a, b)), slot(b, a)) : edits.photos
  return { ...edits, photos, stories: update(edits.stories, { id: story.id, photoOrder }) }
}
