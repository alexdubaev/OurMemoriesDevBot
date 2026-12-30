import type { Box, Frame } from './common'
import { fit, type Photo } from './photos'
import type { stories } from './stories'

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
