import { getTemplate, type Template } from './catalog'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

type Context = CanvasRenderingContext2D

// The first 22 designs kept their stable IDs so saved invitations still resolve.
// Version both sizes, including occasion covers, to avoid mixing editions in browser caches.
export function postcardArtworkUrl(id: string, thumbnail = false) {
  const t = getTemplate(id)
  return '/assets/postcards/' + t.id + (thumbnail ? '-small' : '') + '.webp' + (t.layout === 'invitation' ? '?art=clouds1' : '')
}

// The art is always local and selected by a catalogue ID, never by recipient data.
export async function artwork(t: Template, thumbnail: boolean) {
  const img = new Image()
  img.decoding = 'async'
  img.src = postcardArtworkUrl(t.id, thumbnail)
  try {
    await img.decode()
  } catch {
    throw new Error('Не удалось загрузить оформление. Проверьте соединение и откройте открытку снова.')
  }
  return img
}

export function paintPaper(ctx: Context, img: HTMLImageElement, t: Template, height: number) {
  const extra = height - 1350
  if (extra <= 0) {
    ctx.drawImage(img, 0, 0, 1080, height)
    return
  }
  if (t.layout === 'invitation') {
    // Preserve the full illustrated upper half. Only the empty sheet below it
    // grows for print and story, without mirroring characters or ornaments.
    const edge = Math.round(img.height * 0.68)
    ctx.drawImage(img, 0, 0, img.width, edge, 0, 0, 1080, 918)
    ctx.drawImage(img, 0, edge, img.width, img.height - edge, 0, 918, 1080, height - 918)
    return
  }
  // Reflect blank stock or sky between the untouched ends of the painting.
  // Never stretch the figures, ornaments, real photograph or lettering.
  const seam = t.layout === 'bottom' ? 1060 : 210
  const factor = img.height / 1350
  const band = 96
  const repeats = Math.ceil(extra / (2 * band))
  const step = extra / (2 * repeats)
  ctx.drawImage(img, 0, 0, img.width, seam * factor, 0, 0, 1080, seam + 1)
  for (let n = 0; n < repeats; n++) {
    ctx.save()
    ctx.translate(0, seam + (n * 2 + 1) * step)
    for (const flip of [-1, 1]) {
      ctx.save()
      ctx.scale(1, flip)
      ctx.drawImage(img, 0, (seam - band) * factor, img.width, band * factor, 0, 0, 1080, step + 1)
      ctx.restore()
    }
    ctx.restore()
  }
  ctx.drawImage(img, 0, seam * factor, img.width, img.height - seam * factor, 0, seam + extra, 1080, 1350 - seam)
}

export function paintPhoto(ctx: Context, photo: HTMLImageElement, area: Box) {
  const scale = Math.min(area.width / photo.width, area.height / photo.height)
  const width = photo.width * scale
  const height = photo.height * scale
  const x = area.x + (area.width - width) / 2
  const y = area.y + (area.height - height) / 2
  ctx.save()
  ctx.shadowColor = '#47241036'
  ctx.shadowBlur = 17
  ctx.shadowOffsetY = 8
  ctx.fillStyle = '#fff9ec'
  ctx.fillRect(x - 9, y - 9, width + 18, height + 18)
  ctx.restore()
  ctx.drawImage(photo, x, y, width, height)
}
