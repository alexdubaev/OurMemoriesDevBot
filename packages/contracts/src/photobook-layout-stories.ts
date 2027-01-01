import type { PhotoBookContent, PhotoBookStory } from './photobooks'
import type { Paragraph } from './photobook-layout-text'

function dateText(date: PhotoBookStory['date']) {
  if (!date || date.precision === 'unknown') return ''
  if (date.precision === 'year') return date.value
  const day = date.precision === 'day'
  return new Intl.DateTimeFormat('ru-RU', {
    day: day ? 'numeric' : undefined, month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(date.value)).replace(/ г\.$/, ' года')
}

const normal = (text?: string | null) => text?.trim().replace(/\s+/gu, ' ')
function ordered<T extends { id: string }>(source: T[], order?: string[]) {
  if (!order?.length) return source
  const index = new Map(order.map((id, i) => [id, i]))
  return [...source].sort((a, b) => (index.get(a.id) ?? Infinity) - (index.get(b.id) ?? Infinity))
}

export function stories({ settings, edits, chapters }: PhotoBookContent) {
  const removed = new Set(edits.removedIds)
  const captions = settings.text && settings.captions
  return ordered(chapters, edits.chapterOrder).flatMap(chapter => {
    const section = edits.chapters?.find(c => c.id === chapter.id)
    const heading = settings.text ? section?.title ?? chapter.title : null
    const caption = captions && !section?.hidden ? section?.caption ?? chapter.caption : null
    const quote = captions && !section?.hidden ? section?.quote ?? chapter.quote : null
    let first = true
    const items: PhotoBookStory[] = chapter.stories.length || !chapter.textOnly
      ? chapter.stories : [{ id: chapter.id, photos: [] }]
    return ordered(items, section?.storyOrder).flatMap(story => {
      const edit = edits.stories?.find(s => s.id === story.id)
      const photos = ordered(story.photos.filter(p => !removed.has(p.id)), edit?.photoOrder).map(p => {
        const override = edits.photos?.find(item => item.id === p.id)
        return {
          id: p.id, breakBefore: override?.breakBefore, featured: override?.featured, placement: override?.placement,
          crop: override?.crop ?? undefined, scale: override?.scale,
          caption: captions && !override?.hidden ? override?.caption ?? p.caption : null,
        }
      })
      // A story whose only image also appears earlier still owns its family text.
      if (!photos.length && story.photos.length && !chapter.textOnly) return []
      const headingRows: Paragraph[] = []
      const body: Paragraph[] = []
      if (first) {
        headingRows.push({ role: 'chapter', text: heading, targetId: chapter.id })
        if (settings.dates && chapter.date?.value && chapter.date.value !== story.date?.value) {
          headingRows.push({ role: 'date', text: dateText(chapter.date), targetId: chapter.id })
        }
        body.push({ role: 'caption', text: caption, targetId: chapter.id }, { role: 'quote', text: quote, targetId: chapter.id })
      }
      const date = [
        settings.dates && !edit?.hideDate && dateText(story.date),
        settings.age && story.date?.precision === 'day' && story.age,
      ].filter(Boolean).join(' · ')
      body.push({ role: 'date', text: date, targetId: story.id })
      const text = edit?.text ?? story.text
      if (settings.text && settings.publications && !edit?.hidden && !(first && caption && normal(caption) === normal(text))) {
        body.push({ role: 'story', text, targetId: story.id })
      }
      if (settings.text && settings.author) body.push({ role: 'author', text: story.author, targetId: story.id })
      if (settings.text && settings.comments) {
        for (const comment of story.comments ?? []) {
          if (!edit?.commentIds?.includes(comment.id)) continue
          body.push({ role: 'comment', text: comment.text, targetId: comment.id })
          if (edit.creditComments) body.push({ role: 'author', text: comment.author, targetId: comment.id })
        }
      }
      if (!photos.length && ![...headingRows, ...body].some(block => block.text?.trim())) return []
      first = false
      return [{ id: story.id, chapterId: chapter.id, headingRows, body, photos, layout: edit?.layout ?? 'auto' }]
    })
  })
}
