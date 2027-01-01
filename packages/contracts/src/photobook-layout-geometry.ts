import type { PhotoBookCrop, PhotoBookPage, PhotoBookPlacement, PhotoBookTheme } from './photobooks'
import type { stories } from './photobook-layout-stories'

export type Frame = PhotoBookPage['frames'][number]
export type Line = PhotoBookPage['lines'][number]
export type Box = Pick<Frame, 'x' | 'y' | 'width' | 'height'>
export class PhotoBookRenderError extends Error {
  readonly code: 'quality' | 'unsupported' | 'too_large' | 'unavailable'
  constructor(code: PhotoBookRenderError['code']) {
    super(code)
    this.code = code
  }
}
export const engine = 'memoly-2'
export const fontVersion = 'dejavu-2_37_3-noto-emoji-1'
export const point = 25.4 / 72
export const millimetres = (points: number) => points * point
export const points = (mm: number) => mm / point
export const styles = {
  classic: { paper: '#fcf8f0', ink: '#292924', accent: '#845133', font: 'serif', inset: 3, gap: 5 },
  minimal: { paper: '#ffffff', ink: '#25282b', accent: '#396464', font: 'sans', inset: 12, gap: 7 },
} as const

export const formats = {
  square: { width: 200, height: 200 },
  portrait: { width: 200, height: 250 },
  landscape: { width: 250, height: 200 },
} as const

export function safeBox(theme: PhotoBookTheme, { number, width, height }: PhotoBookPage): Box {
  const inset = styles[theme].inset
  return { x: (number % 2 ? 15 : 10) + inset, y: 10 + inset, width: width - 25 - 2 * inset, height: height - 20 - 2 * inset }
}

export type Photo = {
  source?: { width: number; height: number }
  id: string
  width: number
  height: number
  crop: PhotoBookCrop
  scale: number
}
export const full = { x: 0, y: 0, width: 1, height: 1 }
export function pixels(crop: PhotoBookCrop, width: number, height: number) {
  const left = Math.min(width - 1, Math.round(crop.x * width))
  const top = Math.min(height - 1, Math.round(crop.y * height))
  return {
    left, top,
    width: Math.max(1, Math.round((crop.x + crop.width) * width) - left),
    height: Math.max(1, Math.round((crop.y + crop.height) * height) - top),
  }
}

export function fit(photo: Photo, box: Box): Frame {
  const ratio = Math.min(box.width / photo.width, box.height / photo.height) * photo.scale
  const width = ratio * photo.width
  const height = ratio * photo.height
  const ppi = Math.min(photo.width * 25.4 / width, photo.height * 25.4 / height)
  return {
    photoId: photo.id, crop: photo.crop, x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2, width, height, ppi: Math.round(ppi * 1e8) / 1e8,
  }
}

type Story = ReturnType<typeof stories>[number]

export function paginate(group: Photo[], story: Story, page: number) {
  const { layout } = story
  // Keep the opening narrative spread. A photo-only trio belongs together.
  const narrative = story.body.some(row => row.role === 'story' && row.text?.trim())
  const spread = group.length === 3 && page % 2 === 0 && !story.photos.slice(1).some(p => p.breakBefore)
    && (layout === 'spread' || (layout === 'auto' && narrative))
  if (spread) return { spread, chunks: [group.slice(0, 1), group.slice(1)] }
  const chunks: Photo[][] = []
  const max = layout === 'single' ? 1 : layout === 'pair' ? 2 : 4
  let start = 0
  while (start < group.length) {
    let end = start + 1
    while (end < group.length && !story.photos[end].breakBefore) end++
    // Distribute a continuous run evenly. Put larger groups in the middle
    // and leave a lighter opening/closing edge when there is room.
    const length = end - start
    const sheets = Math.ceil(length / max)
    const base = Math.floor(length / sheets)
    const extra = length % sheets
    const first = Math.floor((sheets - extra) / 2)
    for (let i = 0; i < sheets; i++) {
      const remaining = end - start
      const count = layout === 'auto' ? base + Number(i >= first && i < first + extra)
        : max === 4 && remaining === max + 1 ? max - 1 : Math.min(max, remaining)
      chunks.push(group.slice(start, start + count))
      start += count
    }
  }
  if (!chunks.length) chunks.push([])
  return { spread, chunks }
}

// A shared edge for rows, columns and panorama details. Allocate space by
// aspect ratio before applying manual scale, without cropping a neighbour.
export function stripLayout(photos: Photo[], box: Box, gap: number, row: boolean) {
  const span = row ? 'width' : 'height'
  const depth = row ? 'height' : 'width'
  const length = photos.reduce((sum, p) => sum + p[span] / p[depth], 0)
  const gutters = gap * (photos.length - 1)
  const size = Math.min(box[depth], (box[span] - gutters) / length)
  let cursor = (box[span] - size * length - gutters) / 2
  return photos.map(photo => {
    const extent = size * photo[span] / photo[depth]
    const slot = row ? { ...box, x: box.x + cursor, width: extent } : { ...box, y: box.y + cursor, height: extent }
    cursor += extent + gap
    return fit(photo, slot)
  })
}

function grid(photos: Photo[], box: Box, gap: number, columns: number) {
  const rows = Math.ceil(photos.length / columns)
  const width = (box.width - gap * (columns - 1)) / columns
  const height = (box.height - gap * (rows - 1)) / rows
  return photos.map((photo, i) => fit(photo, {
    x: box.x + i % columns * (width + gap), y: box.y + Math.floor(i / columns) * (height + gap), width, height,
  }))
}

// Work in the same coordinates for a row and a column. The strip has a
// common depth d, so its span is d * sum(aspect ratios) + internal gutters.
// Fit the largest such rectangle together with the main photo, without cropping.
function aligned(photos: Photo[], box: Box, gap: number, horizontal: boolean, last: boolean) {
  const size = horizontal ? 'height' : 'width'
  const span = horizontal ? 'width' : 'height'
  const main = photos[last ? photos.length - 1 : 0]
  const strip = last ? photos.slice(0, -1) : photos.slice(1)
  const ratio = main[size] / main[span]
  const sum = strip.reduce((total, p) => total + p[span] / p[size], 0)
  const gutters = gap * (strip.length - 1)
  const length = Math.min(box[span], (box[size] - gap + gutters / sum) / (ratio + 1 / sum))
  // Extreme panoramas may not even leave room for the gaps in this direction.
  if (length <= gutters) return
  const depth = (length - gutters) / sum
  const large = length * ratio
  const start = Math.max(0, (box[size] - large - gap - depth) / 2)
  let cursor = (box[span] - length) / 2
  function slot(photo: Photo, offset: number, width: number, height: number) {
    return fit(photo, horizontal
      ? { x: box.x + cursor, y: box.y + offset, width: height, height: width }
      : { x: box.x + offset, y: box.y + cursor, width, height })
  }
  const hero = slot(main, start + (last ? depth + gap : 0), large, length)
  const small = strip.map(photo => {
    const extent = depth * photo[span] / photo[size]
    const frame = slot(photo, start + (last ? 0 : large + gap), depth, extent)
    cursor += extent + gap
    return frame
  })
  return last ? [...small, hero] : [hero, ...small]
}

// A leading or trailing photograph shares a straight inner edge with a strip
// of smaller photographs. Keep source order, crops and the author's scale.
function accent(photos: Photo[], box: Box, gap: number, horizontal: boolean, last: boolean, share: number) {
  if (photos.length >= 3) {
    const frames = aligned(photos, box, gap, horizontal, last)
    if (frames) return frames
  }
  const main = { ...box }, strip = { ...box }
  const size = horizontal ? 'height' : 'width'
  const axis = horizontal ? 'y' : 'x'
  main[size] = (box[size] - gap) * share
  strip[size] = box[size] - gap - main[size]
  if (last) main[axis] += strip[size] + gap
  else strip[axis] += main[size] + gap
  const hero = fit(photos[last ? photos.length - 1 : 0], main)
  const others = last ? photos.slice(0, -1) : photos.slice(1)
  const small = grid(others, strip, gap, horizontal ? others.length : 1)
  // Centre the whole composition, keeping the gutter constant even for panoramas.
  const depth = Math.max(...small.map(f => f[size]))
  const start = box[axis] + (box[size] - hero[size] - depth - gap) / 2
  hero[axis] = last ? start + depth + gap : start
  for (const f of small) f[axis] = last ? start + depth - f[size] : start + hero[size] + gap
  // Align a pair on a diagonal. Keep a trio's two details close to each other.
  const cross = horizontal ? 'x' : 'y'
  const span = horizontal ? 'width' : 'height'
  if (small.length === 1) {
    const offset = (f: Frame) => Math.min(box[span] * .12, (box[span] - f[span]) / 2)
    hero[cross] += (last ? 1 : -1) * offset(hero)
    small[0][cross] += (last ? -1 : 1) * offset(small[0])
  } else {
    const used = small.reduce((length, f) => length + f[span] + gap, -gap)
    let cursor = box[cross] + (box[span] - used) / 2
    for (const f of small) {
      f[cross] = cursor
      cursor += f[span] + gap
    }
  }
  return last ? [...small, hero] : [hero, ...small]
}

// The index addresses a slot among the details in reading order. Swapping the
// pictures keeps the same slot on the chosen side without moving the captions.
function flanked(photos: Photo[], box: Box, gap: number, hero: number, single: number, left: boolean): Frame[] {
  const others = photos.filter((_, i) => i !== hero)
  const [detail] = others.splice(single, 1)
  const main = photos[hero]
  const ratio = (p: Photo) => p.height / p.width
  const gutters = gap * (others.length - 1)
  const total = others.reduce((sum, p) => sum + ratio(p), 0)
  const depth = Math.max(ratio(detail), total, 1.9 * ratio(main))
  const usable = box.width - gap * 2
  // Match the taller column to the main image, allowing for the internal gutter.
  const width = Math.min((box.height - gutters) / depth,
    (usable * ratio(main) - Math.min(gutters, usable * ratio(main) / 2)) / (2 * ratio(main) + depth))
  const height = Math.min(box.height, (usable - 2 * width) * ratio(main))
  const large = height / ratio(main)
  const x = box.x + (box.width - large) / 2
  const middle = box.y + box.height / 2
  const a = x - gap - width
  const b = x + large + gap
  const frames = new Map<Photo, Frame>()
  frames.set(main, fit(main, { x, y: middle - height / 2, width: large, height }))
  frames.set(detail, fit(detail, { x: left ? a : b, y: box.y, width, height: box.height }))
  let y = middle - (total * width + gutters) / 2
  for (const p of others) {
    const h = width * ratio(p)
    frames.set(p, fit(p, { x: left ? b : a, y, width, height: h }))
    y += h + gap
  }
  return photos.map(photo => frames.get(photo)!)
}

// A manual emphasis wins over the automatic template. Keep frame identifiers in
// reading order so captions, gestures and subsequent swaps still address the same photo.
function emphasize(photos: Photo[], box: Box, gap: number, featured: number, placement?: PhotoBookPlacement): [string, Frame[]] {
  // Old four-frame drafts could strand one detail opposite a column of two.
  if (typeof placement === 'object' && photos.length === 4) {
    placement = placement.single === 'left' ? 'right' : 'left'
  }
  if (typeof placement === 'object' && photos.length > 2 && placement.index < photos.length - 1) {
    return ['focus-center', flanked(photos, box, gap, featured, placement.index, placement.single === 'left')]
  }
  const edge = typeof placement === 'string' ? placement : undefined
  const last = edge ? edge === 'right' || edge === 'bottom' : featured === photos.length - 1
  const ordered = photos.filter((_, i) => i !== featured)
  ordered.splice(last ? ordered.length : 0, 0, photos[featured])
  let best: [string, Frame[]] | undefined
  let max = -1
  for (const across of edge ? [edge === 'top' || edge === 'bottom'] : [false, true]) {
    for (const share of photos.length > 2 ? [.6] : [.6, .66, .72]) {
      const frames = accent(ordered, box, gap, across, last, share)
      const main = frames.splice(last ? frames.length - 1 : 0, 1)[0]
      const area = (f: Frame) => f.width * f.height
      const limit = area(main) / 1.65
      const dominant = frames.every(f => area(f) <= limit)
      if (photos.length > 2 && !dominant && best) continue
      for (const f of frames) {
        if (area(f) <= limit) continue
        const scale = Math.sqrt(limit / area(f))
        f.x += f.width * (1 - scale) / 2
        f.y += f.height * (1 - scale) / 2
        f.width *= scale
        f.height *= scale
        f.ppi /= scale
      }
      const score = photos.length > 2 && !dominant ? 0 : frames.reduce((sum, f) => sum + area(f), 1.3 * area(main))
      if (score > max) {
        frames.splice(featured, 0, main)
        best = [across ? (last ? 'focus-bottom' : 'focus-top') : (last ? 'focus-right' : 'focus-left'), frames]
        max = score
      }
    }
  }
  return best!
}

export function compose(photos: Photo[], box: Box, gap: number, spread: boolean, previous?: string, auto = false, featured = -1, placement?: PhotoBookPlacement) {
  if (photos.length > 1 && featured >= 0) return emphasize(photos, box, gap, featured, placement)
  const variants = new Map<string, Frame[]>()
  switch (photos.length) {
    case 1:
      variants.set('hero', [fit(photos[0], box)])
      break
    case 2:
      variants.set('pair', stripLayout(photos, box, gap, true))
      if (!spread || photos.every(p => p.width > p.height)) variants.set('stack', stripLayout(photos, box, gap, false))
      break
    case 3:
      variants.set('left', accent(photos, box, gap, false, false, .55))
      variants.set('top', accent(photos, box, gap, true, false, .55))
      variants.set('row', grid(photos, box, gap, 3))
      break
    case 4:
      variants.set('grid', grid(photos, box, gap, 2))
      break
    default:
      variants.set('text', [])
  }
  const area = (frame: Frame) => frame.width * frame.height
  const score = (frames: Frame[]) => frames.reduce((sum, frame) => sum + area(frame), 0)
  const repeat = (name: string) => previous === name ? (auto ? .82 : .98) : 1
  let best = [...variants].sort(([a, x], [b, y]) => score(y) * repeat(b) - score(x) * repeat(a) || a.localeCompare(b))[0]
  if (!auto || spread || photos.length <= 2) return best

  // Favour a clear focal point over a regular grid, but avoid tiny secondary
  // pictures or a mostly empty page when the aspect ratios are incompatible.
  // Three equal details span the main side at roughly 1/3 scale, so a
  // 1+3 composition naturally needs about nine times a detail's area.
  const limit = photos.length === 4 ? 12 : 5
  let bestScore = score(best[1]) * repeat(best[0]) * (photos.length === 3 ? .75 : .89)
  for (const horizontal of [false, true]) {
    for (const last of [false, true]) {
      const name = horizontal ? (last ? 'focus-bottom' : 'focus-top') : (last ? 'focus-right' : 'focus-left')
      const frames = accent(photos, box, gap, horizontal, last, .56)
      const hero = frames[last ? frames.length - 1 : 0]
      const sizes = frames.filter(f => f !== hero).map(area)
      if (area(hero) < 1.45 * Math.max(...sizes) || area(hero) > limit * Math.min(...sizes)) continue
      const ratio = area(hero) / Math.max(...sizes)
      const hierarchy = ratio >= 1.9 && ratio <= 3 ? 1.1 : 1
      const value = score(frames) * repeat(name) * hierarchy
      // Mirrored layouts may differ by a rounding error. Prefer the first
      // photograph in a tie, independently of summation order.
      if (value > bestScore + 1e-6) {
        best = [name, frames]
        bestScore = value
      }
    }
  }
  return best
}
