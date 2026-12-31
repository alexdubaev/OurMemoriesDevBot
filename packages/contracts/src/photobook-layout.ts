// Geometry, pagination and text policy are identical for the editor and server.
// Only the metrics provider differs. The server always measures the embedded fonts.
import type { PhotoBookContent, PhotoBookPage, PhotoBookPlan } from './photobooks'
import { compose, paginate, fit, type Photo, styles, formats, safeBox, engine, fontVersion, PhotoBookRenderError } from './photobook-layout-geometry'
import { stories } from './photobook-layout-stories'
import { type Paragraph, type TextMetrics, typeset as measure, textHeight, place, takeRows } from './photobook-layout-text'

export { stories, formats, type TextMetrics }
export { type Photo, PhotoBookRenderError, engine, fontVersion, styles, millimetres, points, full, pixels } from './photobook-layout-geometry'

export function planPages(content: PhotoBookContent, groups: ReturnType<typeof stories>, all: Photo[], maxPages: number, metrics: TextMetrics): PhotoBookPlan {
  const typeset = (blocks: Paragraph[], width: number, theme: PhotoBookContent['theme']) => measure(blocks, width, theme, metrics)
  const { theme, settings, edits } = content
  const style = styles[theme]
  const trim = formats[edits.format ?? 'square']
  const pages: PhotoBookPage[] = []
  const warnings: PhotoBookPlan['warnings'] = []

  function add(kind: PhotoBookPage['kind'], template: string, chapterId?: string, storyId?: string) {
    if (kind !== 'back' && pages.length > maxPages) throw new PhotoBookRenderError('too_large')
    const page: PhotoBookPage = {
      number: pages.length, kind, template, chapterId, storyId,
      ...trim, background: style.paper, frames: [], lines: [],
    }
    pages.push(page)
    return { page, box: safeBox(theme, page) }
  }
  const cover = all.find(p => p.id === (edits.coverId ?? content.coverId)) ?? all[0]
  if (!cover) throw new PhotoBookRenderError('unavailable')
  const title = settings.title ? edits.title ?? (content.datedTitle && !settings.dates ? 'Наши моменты' : content.title) : ''
  const front = add('front', 'cover')
  const width = front.box.width
  const headline = (size: number) => typeset([
    { role: 'title', text: title, size },
    { role: 'subtitle', text: settings.title ? edits.subtitle : null, size: Math.min(13, size) },
  ], width, theme)
  let coverRows = headline(26)
  if (textHeight(coverRows) > 46) coverRows = headline(15)
  if (textHeight(coverRows) > 95) coverRows = headline(11)
  const band = textHeight(coverRows) + (coverRows.length ? 9 : 0)
  front.page.frames.push(fit(cover, { ...front.box, height: front.box.height - band }))
  place(coverRows, front.page, { ...front.box, y: front.box.y + front.box.height - band + 7 }, warnings, true)

  const dedication = settings.dedication ? edits.dedication : null
  const opening = typeset([dedication?.trim()
    ? { role: 'dedication', text: dedication } : { role: 'title', text: title, size: 23 }], width, theme)
  function textPages(rows: ReturnType<typeof typeset>, chapter?: string, story?: string, titlePage = false) {
    while (rows.length) {
      const first = titlePage
      const { page, box } = add(first ? 'title' : 'story', first ? 'title' : 'continuation', chapter, story)
      const part = takeRows(rows, box.height)
      const center = first && !rows.length && part.length <= 8
      place(part, page, { ...box, y: box.y + (center ? (box.height - textHeight(part)) / 2 : 0) }, warnings, center)
      titlePage = false
    }
  }
  textPages(opening, undefined, undefined, true)

  let offset = 0
  let lastFocus: string | undefined
  for (const story of groups) {
    const group = all.slice(offset, offset + story.photos.length)
    offset += group.length
    const heading = typeset(story.headingRows, width, theme)
    const { spread, chunks } = paginate(group, story, pages.length)
    if (story.layout === 'spread' && !spread) warnings.push({ code: 'layout_changed', page: pages.length })
    for (const [i, chunk] of chunks.entries()) {
      const last = i === chunks.length - 1
      const { page, box } = add('story', last ? 'pair' : 'hero', story.chapterId, story.id)
      if (!i && heading.length) {
        place(heading, page, box, warnings)
        const height = textHeight(heading) + style.gap
        box.y += height
        box.height -= height
      }
      const blocks: Paragraph[] = chunk.map(photo => ({
        role: 'caption', targetId: photo.id, text: story.photos.find(p => p.id === photo.id)?.caption,
      }))
      if (last) blocks.push(...story.body)
      const rows = typeset(blocks, width, theme)
      const available = chunk.length ? box.height * .35 : box.height
      const part = takeRows(rows, available)
      const gap = part.length && chunk.length ? 7 : 0
      const photoBox = { ...box, height: box.height - textHeight(part) - gap }
      const previous = pages[page.number - 1]?.template
      const focus = story.photos.find(p => p.featured && chunk.some(photo => photo.id === p.id))
      const featured = chunk.findIndex(photo => photo.id === focus?.id)
      // Size controls shrink an individual frame, never rearrange its neighbours.
      const [template, slots] = compose(chunk.map(photo => ({ ...photo, scale: 1 })), photoBox, style.gap, spread,
        chunk.length === 3 && story.layout === 'auto' ? lastFocus : previous, story.layout === 'auto', featured, focus?.placement)
      if (template.startsWith('focus-')) lastFocus = template
      page.template = template
      page.frames = slots.map((slot, i) => chunk[i].scale === 1 ? slot : fit(chunk[i], slot))
      const bottom = page.frames.length ? Math.max(...page.frames.map(f => f.y + f.height)) : box.y
      place(part, page, { ...box, y: bottom + gap }, warnings, part.length <= 4 && !rows.length)
      textPages(rows, story.chapterId, story.id)
    }
  }

  const closing = typeset([{ role: 'closing', text: settings.text ? edits.closing : null }], width, theme)
  if (textHeight(closing) > 50) textPages(closing)
  const back = add('back', 'closing')
  const last = all[all.length - 1]
  // Centre the photograph and closing lines together, clear of the spine on either side.
  const gap = closing.length ? style.gap : 0
  const image = fit(last, { x: 15, y: 15, width: trim.width - 30, height: trim.height - 30 - textHeight(closing) - gap })
  back.page.frames.push(image)
  place(closing, back.page, { ...back.box, x: (trim.width - width) / 2, y: image.y + image.height + gap }, warnings, true)
  for (const page of pages) {
    for (const { ppi, photoId } of page.frames) {
      if (ppi < 200) warnings.push({ page: page.number, photoId, code: ppi < 150 ? 'blocked_ppi' : 'low_ppi' })
    }
  }
  return {
    profile: 'DEMO-200', engine, fonts: fontVersion, theme, pages, warnings,
    print: { blank: (pages.length - 2) % 2 !== 0, spine: 8, bleed: 3 },
  }
}
