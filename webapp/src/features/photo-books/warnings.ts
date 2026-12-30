import type { PhotoBookAuthor, PhotoBookWarning } from '@web-app-demo/contracts'
import type { Target } from './Pages'

// Resolve warnings only against the current author's content.
export function symbolTarget(book: PhotoBookAuthor, warning: PhotoBookWarning): Target | undefined {
  const { symbol } = warning
  const page = book.plan?.pages[warning.page]
  if (!symbol || !page) return
  const has = (text?: string | null) => !!text?.includes(symbol)
  const edits = book.content.edits
  if ([edits.title ?? book.content.title, edits.subtitle, edits.dedication, edits.closing].some(has) &&
    page.lines.some(line => ['title', 'subtitle', 'dedication', 'closing'].includes(line.role))) return { type: 'cover' }
  for (const chapter of book.content.chapters) {
    const edit = edits.chapters?.find(item => item.id === chapter.id)
    if ([edit?.title ?? chapter.title, edit?.caption ?? chapter.caption, edit?.quote ?? chapter.quote].some(has) &&
      page.lines.some(line => line.targetId === chapter.id)) return { type: 'chapter', id: chapter.id }
    for (const story of chapter.stories) {
      const storyEdit = edits.stories?.find(item => item.id === story.id)
      if (has(storyEdit?.text ?? story.text) && page.lines.some(line => line.targetId === story.id))
        return { type: 'story', id: story.id }
      for (const photo of story.photos) {
        const caption = edits.photos?.find(item => item.id === photo.id)?.caption ?? photo.caption
        if (has(caption) && page.lines.some(line => line.targetId === photo.id)) return { type: 'photo', id: photo.id }
      }
      if (story.comments?.some(comment => has(comment.text) && page.lines.some(line => line.targetId === comment.id)))
        return { type: 'comments' }
    }
  }
}
