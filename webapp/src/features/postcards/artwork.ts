import type { Template } from './catalog'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

type Context = CanvasRenderingContext2D

// The art is always local and selected by a catalogue ID, never by recipient data.
export async function artwork(t: Template, thumbnail: boolean) {
  const img = new Image()
  img.decoding = 'async'
  img.src = '/assets/postcards/' + t.id + (thumbnail ? '-small' : '') + '.webp'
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
  if (t.id === 'birthday-4') {
    // The top edge includes both flags and balloons. Continue the stationery at
    // the foot of the page, preserving the original painting at its native ratio.
    ctx.drawImage(img, 0, 0, 1080, 1350)
    const blend = ctx.createLinearGradient(0, 1235, 0, 1370)
    blend.addColorStop(0, t.paper + '00')
    blend.addColorStop(0.85, t.paper)
    ctx.fillStyle = blend
    ctx.fillRect(0, 1235, 1080, height - 1235)
    ctx.save()
    ctx.globalAlpha = 0.62
    ctx.drawImage(img, 0, img.height * 0.13, img.width * 0.58, img.height * 0.26, 0, 1350, 1080, extra)
    ctx.restore()
    return
  }
  // Reflect blank stock or sky between the untouched ends of the painting.
  // Never stretch the figures, ornaments, real photograph or lettering.
  const seam = t.layout === 'bottom' ? 1060 : t.layout === 'center' ? 675 : 210
  const factor = img.height / 1350
  const band = t.id === 'birthday-5' ? 23 : Math.min(96, seam - 5)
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

export function stagePortrait(ctx: Context, photo: HTMLImageElement) {
  const aspect = photo.width / photo.height
  if (aspect >= 1 || aspect < 0.7) {
    paintPhoto(ctx, photo, { x: 290, y: 242, width: 500, height: 394 })
    return
  }
  const x = 540, y = 436, rx = 193, ry = 215
  ctx.save()
  const frame = (extra: number, color: string) => {
    ctx.beginPath()
    ctx.ellipse(x, y, rx + extra, ry + extra, 0, 0, 2 * Math.PI)
    ctx.fillStyle = color
    ctx.fill()
  }
  ctx.shadowColor = '#5427104a'
  ctx.shadowBlur = 20
  ctx.shadowOffsetY = 7
  frame(14, '#714320')
  ctx.shadowColor = 'transparent'
  frame(11, '#fff0bd')
  frame(7, '#ac6735')
  frame(5, '#f5cb7e')
  frame(0, '#fff3d4')
  ctx.clip()
  const scale = Math.max(rx * 2 / photo.width, ry * 2 / photo.height)
  const width = photo.width * scale
  const height = photo.height * scale
  ctx.drawImage(photo, x - width / 2, y - height / 2, width, height)
  ctx.restore()
}
