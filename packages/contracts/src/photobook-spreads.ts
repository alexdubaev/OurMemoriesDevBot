import type { PhotoBookSpread, PhotoBookPage } from './photobooks'
import type { stories } from './photobook-layout-stories'
import { fit, paginate, pixels, type Box, type Photo, type Frame } from './photobook-layout-geometry'

type Story = ReturnType<typeof stories>[number]
type Chunk = { photos: Photo[]; edit?: PhotoBookSpread; align?: boolean; paired?: boolean }

// Partition exactly once, in source order. A manual composition consumes only
// consecutive slots from this story, even after a selection change.
export function studioChunks(group: Photo[], story: Story, start: number) {
  const ordinary = paginate(group, story, start)
  const chunks: Chunk[] = []
  if (!story.photos.some(p => p.spread)) {
    chunks.push(...ordinary.chunks.map(photos => ({ photos })))
    return { chunks, spread: ordinary.spread }
  }
  for (let i = 0; i < group.length;) {
    const edit = story.photos[i].spread
    let end = i + 1
    while (end < group.length && !story.photos[end].spread && (!edit || end - i < edit.count)) end++
    const photos = group.slice(i, end)
    if (edit && photos.length === edit.count && (edit.mode === 'page' || photos[edit.focus].width >= 2)) {
      chunks.push({ photos, edit })
    } else {
      const part = { ...story, photos: story.photos.slice(i, end), body: [], layout: story.layout === 'spread' ? 'auto' as const : story.layout }
      chunks.push(...paginate(photos, part, start).chunks.map(photos => ({ photos })))
    }
    i = end
  }
  // Prefer the next free page. At the end take the preceding one. Never
  // separate another panorama, or borrow from the next memory.
  for (const [i, chunk] of [...chunks].entries()) {
    if (chunk.edit?.mode !== 'page' || chunk.paired) continue
    const next = chunks[i + 1]
    const other = next ?? chunks[i - 1]
    if (!other || other.paired || other.edit?.mode === 'wide' || other.edit?.side === chunk.edit.side) continue
    const first = next ? i : i - 1
    const left = chunk.edit.side === 'left' ? chunk : other
    chunks[first] = left
    chunks[first + 1] = left === chunk ? other : chunk
    left.align = true
    chunk.paired = other.paired = true
  }
  return { chunks, spread: false }
}

// Crop the continuous photograph once in oriented source pixels. The two
// halves meet at the same integer column, including with a manual crop.
export function panorama(photos: Photo[], edit: PhotoBookSpread, pages: PhotoBookPage[], boxes: Box[], gap: number) {
  const hero = photos[edit.focus]
  const source = hero.source ?? { width: Math.round(hero.width / hero.crop.width), height: Math.round(hero.height / hero.crop.height) }
  const area = pixels(hero.crop, source.width, source.height)
  const column = edit.side === 'left' ? 1 : 0
  const rest = photos.filter(p => p !== hero)
  const strip = rest.length ? boxes[column].width * .49 : 0
  const space = strip ? strip + gap : 0
  const outer = boxes[0].x + (column === 0 ? space : 0)
  const left = pages[0].width - outer
  const width = left + boxes[1].x + boxes[1].width - (column === 1 ? space : 0)
  const y = Math.max(...boxes.map(b => b.y))
  const height = Math.min(...boxes.map(b => b.y + b.height)) - y
  const ratio = Math.min(area.width / width, area.height / height)
  const w = Math.max(2, Math.round(width * ratio))
  const h = Math.max(1, Math.round(height * ratio))
  const split = Math.max(1, Math.min(w - 1, Math.round(w * left / width)))
  const x = area.left + Math.floor((area.width - w) / 2)
  const top = area.top + Math.floor((area.height - h) / 2)
  const scale = Math.min(width / w, height / h)
  const part = (at: number, size: number): Frame => ({
    photoId: hero.id, x: at ? 0 : pages[0].width - size * scale, y: y + (height - h * scale) / 2,
    width: size * scale, height: h * scale, ppi: 25.4 / scale,
    crop: {
      x: (x + at) / source.width, y: top / source.height,
      width: Math.min(size / source.width, 1 - (x + at) / source.width),
      height: Math.min(h / source.height, 1 - top / source.height),
    },
  })
  pages[0].frames.push(part(0, split))
  pages[1].frames.push(part(split, w - split))
  const cell = (height + gap) / Math.max(1, rest.length) - gap
  rest.forEach((photo, i) => pages[column].frames.push(fit(photo, {
    x: boxes[column].x + (column ? boxes[column].width - strip : 0),
    y: y + i * (cell + gap), width: strip, height: cell,
  })))
}
