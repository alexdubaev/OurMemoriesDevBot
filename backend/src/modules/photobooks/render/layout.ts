import { compose, paginate } from './composition'
import type { PhotoBookContent, PhotoBookPage, PhotoBookPlan, PhotoBookVolume } from '@web-app-demo/contracts'
import { type ReadPhoto, styles, safeBox, engine, fontVersion, PhotoBookRenderError } from './common'
import { fit, inspect, type Photo } from './photos'
import { stories } from './stories'
import { type Paragraph, typeset, textHeight, place, takeRows } from './type'

export type PhotoBookLimits = { maxPhotos?: number; maxPages?: number }

export async function layoutPhotoBook(content: PhotoBookContent, read: ReadPhoto, limits: PhotoBookLimits = {}): Promise<PhotoBookPlan> {
  const groups = stories(content)
  if (groups.reduce((n, s) => n + s.photos.length, 0) > (limits.maxPhotos ?? 300)) {
    throw new PhotoBookRenderError('too_large')
  }
  const photos: Photo[] = []
  for (const story of groups) {
    for (const p of story.photos) photos.push(await inspect(p.id, read, p.crop, p.scale))
  }
  return planPages(content, groups, photos, limits.maxPages ?? 200)
}

function planPages(content: PhotoBookContent, groups: ReturnType<typeof stories>, all: Photo[], maxPages: number): PhotoBookPlan {
  const { theme, settings, edits } = content
  const style = styles[theme]
  const pages: PhotoBookPage[] = []
  const warnings: PhotoBookPlan['warnings'] = []

  function add(kind: PhotoBookPage['kind'], template: string, chapterId?: string, storyId?: string) {
    if (kind !== 'back' && pages.length > maxPages) throw new PhotoBookRenderError('too_large')
    const page: PhotoBookPage = {
      number: pages.length, kind, template, chapterId, storyId,
      width: 200, height: 200, background: style.paper, frames: [], lines: [],
    }
    pages.push(page)
    return { page, box: safeBox(theme, page.number) }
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
      const [template, frames] = compose(chunk, photoBox, style.gap, spread, pages[page.number - 1]?.template)
      page.template = template
      page.frames = frames
      const bottom = page.frames.length ? Math.max(...page.frames.map(f => f.y + f.height)) : box.y
      place(part, page, { ...box, y: bottom + gap }, warnings, part.length <= 4 && !rows.length)
      textPages(rows, story.chapterId, story.id)
    }
  }

  const closing = typeset([{ role: 'closing', text: settings.text ? edits.closing : null }], width, theme)
  if (textHeight(closing) > 50) textPages(closing)
  const back = add('back', 'closing')
  const last = all[all.length - 1]
  back.page.frames.push(fit(last, { x: 65, y: 58 - textHeight(closing) / 2, width: 70, height: 84 }))
  place(closing, back.page, { ...back.box, y: 150 - textHeight(closing) / 2 }, warnings, true)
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

// Proposals use the exact same layout as the eventual explicit selection.
// Inspect each original once. Only dimensions and crop rectangles survive the read.
export async function splitPhotoBook(content: PhotoBookContent, read: ReadPhoto, limits: PhotoBookLimits = {}): Promise<PhotoBookVolume[]> {
  const maxPhotos = limits.maxPhotos ?? 300
  const maxPages = limits.maxPages ?? 200
  const groups = stories(content)
  const photos: Photo[] = []
  const offsets = [0]
  for (const group of groups) {
    if (group.photos.length > maxPhotos) throw new PhotoBookRenderError('too_large')
    for (const p of group.photos) photos.push(await inspect(p.id, read, p.crop, p.scale))
    offsets.push(photos.length)
  }
  if (!photos.length) throw new PhotoBookRenderError('unavailable')

  function candidate(start: number, end: number): PhotoBookVolume | undefined {
    const selected = photos.slice(offsets[start], offsets[end])
    const parts = groups.slice(start, end)
    const allowed = new Set(parts.map(p => p.id))
    const chapters = new Set(parts.map(p => p.chapterId))
    const subset = content.chapters.filter(c => chapters.has(c.id)).map(c => ({
      ...c, stories: c.stories.filter(s => allowed.has(s.id)),
    }))
    try {
      const plan = planPages(content, stories({ ...content, chapters: subset }), selected, maxPages)
      return {
        photoIds: selected.map(p => p.id), chapterIds: [...chapters],
        storyIds: parts.map(p => p.id), pageCount: plan.pages.length - 2,
      }
    } catch (error) {
      if (error instanceof PhotoBookRenderError && error.code === 'too_large') return undefined
      throw error
    }
  }

  const volumes: PhotoBookVolume[] = []
  let start = 0
  while (start < groups.length) {
    let end = start
    while (end < groups.length && offsets[end + 1] - offsets[start] <= maxPhotos) end++
    let first = start + 1
    while (first <= end && offsets[first] === offsets[start]) first++
    if (first > end) throw new PhotoBookRenderError('too_large')
    let volume = candidate(start, end)
    if (!volume) {
      // The photo limit alone may overlook long text and explicit page breaks.
      let high = end - 1
      while (first <= high) {
        const mid = Math.floor((first + high) / 2)
        const fit = candidate(start, mid)
        if (fit) {
          volume = fit
          end = mid
          first = mid + 1
        } else high = mid - 1
      }
    }
    if (!volume) throw new PhotoBookRenderError('too_large')
    if (end < groups.length && groups[end - 1].chapterId === groups[end].chapterId) {
      let boundary = end - 1
      while (boundary > start && groups[boundary - 1].chapterId === groups[end].chapterId) boundary--
      if (offsets[boundary] > offsets[start]) {
        const intact = candidate(start, boundary)
        if (intact) {
          volume = intact
          end = boundary
        }
      }
    }
    volumes.push(volume)
    start = end
  }
  return volumes
}
