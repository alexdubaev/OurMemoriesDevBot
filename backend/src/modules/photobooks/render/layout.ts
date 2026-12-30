import { photoBookLayout, type PhotoBookContent, type PhotoBookPlan, type PhotoBookVolume } from '@web-app-demo/contracts'
import { type ReadPhoto, PhotoBookRenderError } from './common'
import { inspect, type Photo } from './photos'
import { metrics } from './type'

const { stories, planPages } = photoBookLayout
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
  return planPages(content, groups, photos, limits.maxPages ?? 200, metrics)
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
      const plan = planPages(content, stories({ ...content, chapters: subset }), selected, maxPages, metrics)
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
