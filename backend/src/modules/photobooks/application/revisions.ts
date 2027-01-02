import type { PhotoBookContent, PhotoBookEdits } from '@web-app-demo/contracts'
import type { Projection } from './selection'
import { invalid } from './access'

// During the reader rollout an older recovery image must still understand
// every new record. After recovery, accept existing formatting on a full
// draft save, but never introduce a new setting or move it to another ID.
export function checkBookFormat(next: Pick<PhotoBookContent, 'settings' | 'edits'>, previous?: Pick<PhotoBookContent, 'settings' | 'edits'>) {
  function check(value: unknown, stored: unknown) {
    if (value !== undefined && JSON.stringify(value) !== JSON.stringify(stored)) throw invalid()
  }
  check(next.settings.titlePage, previous?.settings.titlePage)
  for (const key of ['chapters', 'stories', 'photos'] as const) {
    for (const entry of next.edits[key] ?? []) {
      const stored = previous?.edits[key]?.find(item => item.id === entry.id)
      check(entry.captionStyle, stored?.captionStyle)
      if ('photoOrder' in entry && key === 'chapters') check(entry.photoOrder,
        stored && 'photoOrder' in stored ? stored.photoOrder : undefined)
    }
  }
}

export function validateEdits({ chapters, refs }: Projection, edits: PhotoBookEdits) {
  const check = (ids: string[] | undefined, available: Set<string>) => {
    if (ids?.some(id => !available.has(id))) throw invalid()
  }
  const photos = new Set(refs.filter(r => r.mediaId).map(r => r.occurrence))
  check(edits.removedIds, photos)
  check(edits.photos?.map(photo => photo.id), photos)
  check(edits.chapterOrder, new Set(chapters.map(c => c.id)))
  for (const edit of edits.chapters ?? []) {
    const chapter = chapters.find(c => c.id === edit.id)
    if (!chapter) throw invalid()
    check(edit.photoOrder, new Set(chapter.stories.flatMap(s => s.photos.map(p => p.id))))
    check(edit.storyOrder, new Set(chapter.stories.map(s => s.id)))
  }
  const stories = chapters.flatMap(chapter => chapter.stories)
  for (const edit of edits.stories ?? []) {
    const story = stories.find(s => s.id === edit.id)
    if (!story) throw invalid()
    check(edit.photoOrder, new Set(story.photos.map(p => p.id)))
    check(edit.commentIds, new Set(story.comments?.map(c => c.id)))
  }
  const removed = new Set(edits.removedIds)
  const visible = stories.flatMap(s => s.photos).filter(p => !removed.has(p.id))
  if (!visible.length || (edits.coverId && !visible.some(photo => photo.id === edits.coverId))) throw invalid()
}

export function displayTitle(content: PhotoBookContent) {
  if (!content.settings.title) return 'Фотокнига'
  if (!content.settings.dates && content.datedTitle && !content.edits.title) return 'Наши моменты'
  return (content.edits.title ?? content.title) || 'Фотокнига'
}
