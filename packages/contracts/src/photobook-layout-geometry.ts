import type { PhotoBookCrop, PhotoBookPage, PhotoBookTheme } from './photobooks'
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
export const engine = 'memoly-1'
export const fontVersion = 'dejavu-2_37_3'
export const point = 25.4 / 72
export const millimetres = (points: number) => points * point
export const points = (mm: number) => mm / point
export const styles = {
  classic: { paper: '#fcf8f0', ink: '#292924', accent: '#845133', font: 'serif', inset: 3, gap: 5 },
  minimal: { paper: '#ffffff', ink: '#25282b', accent: '#396464', font: 'sans', inset: 12, gap: 7 },
} as const

export function safeBox(theme: PhotoBookTheme, number: number): Box {
  const inset = styles[theme].inset
  return { x: (number % 2 ? 15 : 10) + inset, y: 10 + inset, width: 175 - 2 * inset, height: 180 - 2 * inset }
}

export type Photo = {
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
  const spread = group.length === 3 && page % 2 === 0 && !story.photos.slice(1).some(p => p.breakBefore)
    && (layout === 'spread' || layout === 'auto')
  if (spread) return { spread, chunks: [group.slice(0, 1), group.slice(1)] }
  const chunks: Photo[][] = []
  const max = layout === 'single' ? 1 : layout === 'pair' ? 2 : 4
  let start = 0
  while (start < group.length) {
    let count = Math.min(max, group.length - start)
    if (max === 4 && group.length - start === 5) count = 3
    for (let i = 1; i < count; i++) {
      if (story.photos[start + i].breakBefore) {
        count = i
        break
      }
    }
    chunks.push(group.slice(start, start + count))
    start += count
  }
  if (!chunks.length) chunks.push([])
  return { spread, chunks }
}

function grid(photos: Photo[], box: Box, gap: number, columns: number) {
  const rows = Math.ceil(photos.length / columns)
  const width = (box.width - gap * (columns - 1)) / columns
  const height = (box.height - gap * (rows - 1)) / rows
  return photos.map((photo, i) => fit(photo, {
    x: box.x + i % columns * (width + gap), y: box.y + Math.floor(i / columns) * (height + gap), width, height,
  }))
}

function triptych(photos: Photo[], box: Box, gap: number, across: boolean) {
  const width = across ? box.width : (box.width - gap) * .55
  const height = across ? (box.height - gap) * .55 : box.height
  const x = across ? 0 : width + gap
  const y = across ? height + gap : 0
  const rest = { x: box.x + x, y: box.y + y, width: box.width - x, height: box.height - y }
  return [fit(photos[0], { ...box, width, height }), ...grid(photos.slice(1), rest, gap, across ? 2 : 1)]
}

export function compose(photos: Photo[], box: Box, gap: number, spread: boolean, previous?: string) {
  const variants = new Map<string, Frame[]>()
  switch (photos.length) {
    case 1:
      variants.set('hero', [fit(photos[0], box)])
      break
    case 2:
      variants.set('pair', grid(photos, box, gap, 2))
      if (!spread) variants.set('stack', grid(photos, box, gap, 1))
      break
    case 3:
      variants.set('left', triptych(photos, box, gap, false))
      variants.set('top', triptych(photos, box, gap, true))
      variants.set('row', grid(photos, box, gap, 3))
      break
    case 4:
      variants.set('grid', grid(photos, box, gap, 2))
      break
    default:
      variants.set('text', [])
  }
  const score = ([name, frames]: [string, Frame[]]) =>
    frames.reduce((area, frame) => area + frame.width * frame.height, 0) * (previous === name ? .98 : 1)
  return [...variants].sort((a, b) => score(b) - score(a) || a[0].localeCompare(b[0]))[0]
}
