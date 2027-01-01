// Geometry, pagination and text policy are identical for the editor and server.
// Only the metrics provider differs. The server always measures the embedded fonts.
import type { PhotoBookContent, PhotoBookPage, PhotoBookPlan } from './photobooks'
import { compose, fit, type Photo, styles, formats, safeBox, engine, fontVersion, PhotoBookRenderError } from './photobook-layout-geometry'
import { panorama, studioChunks } from './photobook-spreads'
import { stories } from './photobook-layout-stories'
import { type Paragraph, type TextMetrics, typeset as measure, textHeight, place, takeRows } from './photobook-layout-text'

export { stories, formats, type TextMetrics }
export { type Photo, PhotoBookRenderError, engine, fontVersion, styles, millimetres, points, full, pixels } from './photobook-layout-geometry'

export function planPages(content: PhotoBookContent, groups: ReturnType<typeof stories>, all: Photo[], maxPages: number, metrics: TextMetrics): PhotoBookPlan {
  // A continuation or the next event may already occupy the facing page.
  // Only split an automatic collage if the measured plan really left it free.
  const candidates = new Map<number, { photo: Photo; featured: boolean }>()
  const original = composeBook(content, groups, all, maxPages, metrics, candidates)
  const split = new Set<Photo>()
  for (const [number, { photo, featured }] of candidates) {
    const next = original.pages[number + 1]
    // A chosen focal point stays on its own sheet at the outside edge.
    // Inside the book, fill a reserved leaf before the next spread instead.
    if (next.template === 'spacer' || (!featured && next.kind === 'back' && number < maxPages)) split.add(photo)
  }
  const plan = split.size ? composeBook(content, groups, all, maxPages, metrics, undefined, split) : original
  // With no title page, a run of independent single photos can strand a
  // blank side before the first panorama. Reserve the front endpaper instead.
  // Recompose with the correct binding margins; never move a pinned layout.
  const blank = plan.pages.findIndex(p => p.template === 'spacer')
  if (blank > 1 && plan.pages[blank + 1]?.template === 'panorama-left' &&
      plan.pages.slice(1, blank).every(p => p.template === 'hero' && p.frames.length === 1 &&
        !content.edits.photos?.some(edit => edit.id === p.frames[0].photoId && edit.spread))) {
    return composeBook(content, groups, all, maxPages, metrics, undefined, split, true)
  }
  return plan
}

function composeBook(content: PhotoBookContent, groups: ReturnType<typeof stories>, all: Photo[], maxPages: number,
  metrics: TextMetrics, candidates?: Map<number, { photo: Photo; featured: boolean }>, split?: Set<Photo>, endpaper = false): PhotoBookPlan {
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
  if (endpaper) add('story', 'spacer')

  let offset = 0
  let lastFocus: string | undefined
  for (const story of groups) {
    const group = all.slice(offset, offset + story.photos.length)
    offset += group.length
    const heading = typeset(story.headingRows, width, theme)
    const { spread, chunks } = studioChunks(group, story, pages.length)
    if (story.layout === 'spread' && !spread && !chunks.some(c => c.edit)) warnings.push({ code: 'layout_changed', page: pages.length })
    let overflow: typeof heading = []
    if (split) {
      for (let i = chunks.length - 1; i >= 0; i--) {
        const chunk = chunks[i].photos
        if (!split.has(chunk[0])) continue
        const lastFeatured = story.photos.some(p => p.featured && p.id === chunk.at(-1)?.id)
        const cut = lastFeatured ? chunk.length - 1 : Math.floor(chunk.length / 2)
        chunks.splice(i, 1, { photos: chunk.slice(0, cut) }, { photos: chunk.slice(cut) })
      }
    }
    for (const [i, { photos: chunk, edit, align, paired }] of chunks.entries()) {
      const last = i === chunks.length - 1
      const alone = edit?.mode === 'page' && !paired
      if (align || edit?.mode === 'wide' || alone) {
        const parity = alone && edit.side === 'right' ? 1 : 0
        if (pages.length % 2 !== parity) add('story', 'spacer')
      }
      if (edit?.mode === 'wide') {
        const pair = ['panorama-left', 'panorama-right'].map(name => add('story', name, story.chapterId, story.id))
        if (!i && heading.length) {
          place(heading, pair[0].page, pair[0].box, warnings)
          const height = textHeight(heading) + style.gap
          pair[0].box.y += height
          pair[0].box.height -= height
        }
        const blocks: Paragraph[] = chunk.map(photo => ({
          role: 'caption', targetId: photo.id, text: story.photos.find(p => p.id === photo.id)?.caption,
        }))
        if (last) blocks.push(...story.body)
        const rows = typeset(blocks, width, theme)
        const { page, box } = pair[1]
        const part = takeRows(rows, box.height * .35)
        box.height -= textHeight(part)
        place(part, page, { ...box, y: box.y + box.height }, warnings, part.length <= 4 && !rows.length)
        if (part.length) box.height -= 7
        panorama(chunk, edit, pair.map(p => p.page), pair.map(p => p.box), style.gap)
        textPages(rows, story.chapterId, story.id)
        continue
      }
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
      const rows = [...overflow, ...typeset(blocks, width, theme)]
      overflow = []
      const available = chunk.length ? box.height * .35 : box.height
      const part = takeRows(rows, available)
      const gap = part.length && chunk.length ? 7 : 0
      const photoBox = { ...box, height: box.height - textHeight(part) - gap }
      const previous = pages[page.number - 1]?.template
      const focus = story.photos.find(p => p.featured && chunk.some(photo => photo.id === p.id))
      if (page.number % 2 === 0 && story.layout === 'auto' && !edit && !paired && chunk.length >= 2) {
        candidates?.set(page.number, { photo: chunk[0], featured: !!focus })
      }
      const featured = chunk.findIndex(photo => photo.id === focus?.id)
      // Size controls shrink an individual frame, never rearrange its neighbours.
      const [template, slots] = compose(chunk.map(photo => ({ ...photo, scale: 1 })), photoBox, style.gap, spread,
        chunk.length === 3 && story.layout === 'auto' ? lastFocus : previous, story.layout === 'auto', featured, focus?.placement)
      if (template.startsWith('focus-')) lastFocus = template
      page.template = template
      page.frames = slots.map((slot, i) => chunk[i].scale === 1 ? slot : fit(chunk[i], slot))
      const bottom = page.frames.length ? Math.max(...page.frames.map(f => f.y + f.height)) : box.y
      place(part, page, { ...box, y: bottom + gap }, warnings, part.length <= 4 && !rows.length)
      if (paired && align) overflow = rows
      else textPages(rows, story.chapterId, story.id)
      // No donor exists in this story. Keep the requested side and reserve
      // the facing page instead of pulling the next event into the opening.
      if (alone && edit.side === 'left' && pages.length === page.number + 1 && story !== groups.at(-1)) add('story', 'spacer')
    }
  }

  const closing = typeset([{ role: 'closing', text: settings.text ? edits.closing : null }], width, theme)
  if (textHeight(closing) > 50) textPages(closing)
  if (!closing.length && settings.text && title && edits.closing == null) {
    // Use the existing title only when no closing was specified. Do not
    // invent a message or add interior pages for a long fallback title.
    const compact = title.replace(/\s+/gu, ' ').trim()
    const rows = (size: number) => typeset([{ role: 'closing', text: compact, size }], width, theme)
    const normal = rows(22)
    closing.push(...(textHeight(normal) > 75 ? rows(12) : normal))
  }
  const back = add('back', 'closing')
  // The outside back belongs to the closing text, never to the last story photo.
  place(closing, back.page, { ...back.box, x: (trim.width - width) / 2,
    y: (trim.height - textHeight(closing)) / 2 }, warnings, true)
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
