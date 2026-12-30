import type { PhotoBookChapter, PhotoBookEdits, PhotoBookSelection } from '@web-app-demo/contracts'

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
export function eventDate(date?: PhotoBookChapter['date']) {
  if (!date?.value || date.precision === 'year') return date?.value ?? ''
  return new Intl.DateTimeFormat('ru-RU', {
    year: 'numeric', month: 'long', day: date.precision === 'day' ? 'numeric' : undefined, timeZone: 'UTC',
  }).format(new Date(date.value))
}

// A composition refresh must never reset all edits or retain an unavailable reference.
export function retainedEdits(edits: PhotoBookEdits, selection: PhotoBookSelection, ids: string[]): PhotoBookEdits {
  const chapters = selection.chapters.filter(c => ids.includes(c.id) || photoIds([c]).some(id => ids.includes(id)))
  const stories = chapters.flatMap(c => c.stories).filter(s => s.photos.some(p => ids.includes(p.id)))
  const chapterIds = chapters.map(c => c.id)
  const storyIds = stories.map(s => s.id)
  const comments = stories.flatMap(s => s.comments?.map(c => c.id) ?? [])
  const removed = edits.removedIds?.filter(id => ids.includes(id))
  return {
    ...edits, coverId: edits.coverId && ids.includes(edits.coverId) ? edits.coverId : null,
    removedIds: removed,
    chapterOrder: edits.chapterOrder?.filter(id => chapterIds.includes(id)),
    chapters: edits.chapters?.filter(c => chapterIds.includes(c.id)).map(c => ({ ...c, storyOrder: c.storyOrder?.filter(id => storyIds.includes(id)) })),
    stories: edits.stories?.filter(s => storyIds.includes(s.id)).map(s => ({
      ...s, photoOrder: s.photoOrder?.filter(id => ids.includes(id)), commentIds: s.commentIds?.filter(id => comments.includes(id)),
    })),
    photos: edits.photos?.filter(photo => ids.includes(photo.id)),
  }
}
