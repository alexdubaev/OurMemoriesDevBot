import '@fontsource/nunito/600.css'
import '@fontsource/nunito/900.css'
import '@fontsource/comfortaa/700.css'

import { artwork, paintPaper, paintPhoto, stagePortrait, type Box } from './artwork'
import { getTemplate, type PostcardData, type Template } from './catalog'
import { localImage } from './photo'
import { paintQr, png } from './qr'
import { fonts, overflowIssue, print, titleLines, typeset } from './typeset'

export const sizes = { chat: [1080, 1350], story: [1080, 1920], a5: [1748, 2480] } as const
export type Format = keyof typeof sizes
type Context = CanvasRenderingContext2D

function mark(ctx: Context, t: Template, x: number, y: number) {
  ctx.textAlign = 'center'
  print(ctx, 'memoLy', x, y, '700 27px Comfortaa', t.accent)
}

function code(ctx: Context, t: Template, url: string, cx: number, cy: number, size = 265) {
  const x = Math.round(cx - size / 2)
  const y = Math.round(cy - (size + 112) / 2)
  const face = size <= 220 ? 26 : 29
  paintQr(ctx, url, x, y, size)
  ctx.textAlign = 'center'
  print(ctx, 'Список желаний', cx, y + size + 42, '900 ' + face + 'px Nunito', t.accent)
  print(ctx, 'Наведите камеру', cx, y + size + 82, '600 ' + face + 'px Nunito', t.ink)
  print(ctx, 'на QR-код', cx, y + size + 116, '600 ' + face + 'px Nunito', t.ink)
}

// The signature designs have an irregular area of unpainted paper. The lettering
// must stay between the curtains, above the candles or inside the night sky.
function signature(ctx: Context, data: PostcardData, t: Template, extra: number, photo?: HTMLImageElement) {
  if (t.id === 'birthday-1') {
    const noPortrait = !photo
    const stage = noPortrait ? typeset(ctx, { ...data, message: '', date: '', age: '' }, t,
      { x: 288, y: 242, width: 504, height: 408 }, { titleSize: 115, detailSize: 36, labelSize: 27, tracking: 1 }) : null
    if (noPortrait && !stage) return false
    const body = stage ? { ...data, title: '', occasion: '' } : data
    const column = data.url ? 392 : 540
    const width = data.url ? 632 : 908
    const paint = typeset(ctx, body, t, { x: column - width / 2, y: 826, width, height: 424 + extra },
      { titleSize: 148, titleColor: t.accent, detailColor: t.ink, detailSize: 47, bodySize: stage ? 54 : 40, tracking: 5, gap: 20 })
    if (!paint && photo && data.url) {
      // For a longer dedication move the code into the stage alongside the portrait.
      const full = typeset(ctx, data, t, { x: 78, y: 805, width: 924, height: 456 + extra })
      if (!full) return false
      paintPhoto(ctx, photo, { x: 306, y: 265, width: 212, height: 292 })
      code(ctx, t, data.url, 655, 419, 213)
      full()
      mark(ctx, t, 540, 1291 + extra)
      return true
    }
    if (!paint) return false
    if (photo) {
      const lines = titleLines(ctx, data.title, t, width)
      if (!lines || lines.length > 2) {
        paintPhoto(ctx, photo, { x: 290, y: 242, width: 500, height: 394 })
      } else stagePortrait(ctx, photo)
    }
    stage?.()
    paint()
    mark(ctx, t, column, 1286 + extra)
    if (data.url) code(ctx, t, data.url, 878, 1050 + extra / 2, 256)
    return true
  }
  if (t.id === 'birthday-4') {
    const extended = extra > 300
    const paint = typeset(ctx, extended ? { ...data, message: '' } : data, t, { x: 73, y: 133, width: 592, height: 400 },
      { align: 'left', titleSize: 138, titleColor: t.accent, detailColor: t.ink, bodySize: 40, detailSize: 51, gap: 12 })
    if (!paint && !extended) {
      const header = typeset(ctx, { ...data, message: '' }, t, { x: 66, y: 143, width: 589, height: 388 }, { align: 'left' })
      const noteHeight = extra + 313
      const note = typeset(ctx, { templateId: t.id, title: '', occasion: '', message: data.message }, t,
        { x: 65, y: 960, width: 950, height: noteHeight }, { align: 'left', bodySize: 41 })
      if (!header || !note) return false
      const edge = ctx.createLinearGradient(0, 856, 0, 978)
      edge.addColorStop(0, t.paper + '00')
      edge.addColorStop(1, t.paper)
      ctx.fillStyle = edge
      ctx.fillRect(0, 856, 1080, 494 + extra)
      header()
      note()
      if (photo) paintPhoto(ctx, photo, { x: 270, y: 580, width: 214, height: 270 })
      if (data.url) code(ctx, t, data.url, 144, 731, 212)
      mark(ctx, t, 540, 1291 + extra)
      return true
    }
    if (!paint) return false
    if (extended) {
      const area = { x: 65, y: 1360, width: data.url ? 616 : 950, height: extra - 138 }
      const note = typeset(ctx, { ...data, title: '', date: '', age: '', occasion: '' }, t, area, { bodySize: 53 })
      if (!note) return false
      note()
      if (data.url) code(ctx, t, data.url, 863, 1600, 261)
      if (photo) paintPhoto(ctx, photo, { x: 36, y: 610, width: 198, height: 358 })
      mark(ctx, t, area.x + area.width / 2, 1820)
    } else {
      if (photo) paintPhoto(ctx, photo, { x: 49, y: 555, width: 187, height: 206 })
      if (data.url) code(ctx, t, data.url, 145, photo ? 956 : 789, 212)
      mark(ctx, t, 145, extra > 0 ? 1395 : photo ? 1172 : 1045)
    }
    paint()
    return true
  }
  if (t.id === 'birthday-5') {
    const paint = typeset(ctx, data, t, { x: 94, y: 93, width: 672, height: (photo ? 540 : 586) + extra },
      { align: 'left', titleSize: 196, detailSize: 49, bodySize: 46, gap: 42, tracking: 6, labelSize: 35 })
    if (!paint) return false
    paint()
    if (photo) {
      paintPhoto(ctx, photo, { x: 72, y: 695 + extra, width: 188, height: 264 })
      if (data.url) code(ctx, t, data.url, 408, 830 + extra, 212)
    } else if (data.url) {
      paintQr(ctx, data.url, 95, 727 + extra, 245)
      ctx.textAlign = 'left'
      print(ctx, 'Список желаний', 365, 792 + extra, '900 32px Nunito', t.accent)
      print(ctx, 'Наведите камеру', 365, 840 + extra, '600 30px Nunito', t.ink)
      print(ctx, 'на QR-код', 365, 878 + extra, '600 30px Nunito', t.ink)
    }
    mark(ctx, t, 158, 1045 + extra)
    return true
  }
  return false
}

function place(ctx: Context, data: PostcardData, t: Template, box: Box, photo?: HTMLImageElement) {
  const { x, y, width, height } = box
  const side = width > 840
  const havePhotoWithQr = !!photo && !!data.url
  const imageWidth = (data.url || photo) && side ? (havePhotoWithQr ? 288 : photo ? 394 : 334) : 0
  const photoHeight = havePhotoWithQr ? Math.min(height - 382, 338) : height - 60
  if ((data.url || photo) && (!side || (photo && photoHeight < 158))) return false
  const right = x + width - imageWidth / 2
  const gutter = imageWidth ? 36 : 0
  const column = width - imageWidth - gutter
  const content = { x, y, width: column, height: height - 52 }
  const paint = typeset(ctx, data, t, content, {
    titleSize: t.series === 'question' ? 100 : t.type === 'round' ? 98 : 118,
    align: ['birthday-2', 'winter-3', 'custom-3', 'family-1', 'memory-3'].includes(t.id) ? 'left' : 'center',
    bodySize: t.series === 'memory' ? 49 : 45,
    gap: 25,
  })
  if (!paint) return false
  paint()
  mark(ctx, t, t.id === 'custom-4' ? 534 : x + column / 2, y + height - 20)
  if (data.url) {
    // Keep extra clearance beneath the stitched strawberry sprig on the linen print.
    const offset = photo ? photoHeight / 2 + 5 : t.id === 'birth-2' ? 14 : -15
    code(ctx, t, data.url, right, y + height / 2 + offset, photo ? 216 : 345)
  }
  if (photo) paintPhoto(ctx, photo, {
    x: right - imageWidth / 2, y: y + (data.url ? 9 : 0),
    width: imageWidth, height: photoHeight,
  })
  return true
}

// On long letters continue the photographed paper stock with a soft transition.
// The complete artwork remains the full bleed background beneath the lettering.
function letterpress(ctx: Context, img: HTMLImageElement, data: PostcardData, t: Template, height: number, photo?: HTMLImageElement) {
  const top = t.layout !== 'bottom'
  const field = Math.min(height - 148, Math.round(height * 0.73))
  const y = top ? 0 : height - field
  const inkHeight = field * 0.84 - 74
  const gradient = ctx.createLinearGradient(0, y, 0, y + field)
  gradient.addColorStop(0, top ? t.paper : t.paper + '00')
  gradient.addColorStop(top ? 0.84 : 0.16, t.paper)
  gradient.addColorStop(1, top ? t.paper + '00' : t.paper)
  ctx.fillStyle = gradient
  ctx.fillRect(0, y, 1080, field)
  ctx.save()
  ctx.globalAlpha = 0.34
  const patch = t.layout === 'bottom' ? 0.78 : 0.16
  const sourceX = t.layout === 'left' ? 0.28 : 0.48
  ctx.drawImage(img, img.width * sourceX, img.height * patch, img.width * 0.15, img.height * 0.08,
    0, y + (top ? 0 : 0.16 * field), 1080, 0.84 * field)
  ctx.restore()
  const box = { x: 75, y: y + (top ? 58 : field * 0.16 + 8), width: 930, height: inkHeight }
  if (!place(ctx, data, t, box, photo)) throw overflowIssue(ctx, data, t)
}

export async function renderPostcard(data: PostcardData, format: Format = 'chat', thumbnail = false) {
  const t = getTemplate(data.templateId)
  if (data.url && ['family', 'memory', 'welcome', 'question', 'year'].includes(t.series)) {
    throw new Error('Для этой серии нужна открытка без ссылки на желания.')
  }
  if (!data.title.trim()) throw new Error('Добавьте заголовок открытки.')
  const [img, photo] = await Promise.all([
    artwork(t, thumbnail), data.photo ? localImage(data.photo) : undefined, fonts(),
  ])
  const canvas = document.createElement('canvas')
  const [width, pixels] = sizes[format]
  canvas.width = thumbnail ? 288 : width
  canvas.height = Math.round(canvas.width * pixels / width)
  const ctx = canvas.getContext('2d')!
  const scale = canvas.width / 1080
  ctx.scale(scale, scale)
  ctx.imageSmoothingQuality = 'high'
  ctx.textBaseline = 'middle'
  const height = pixels * 1080 / width
  const extra = height - 1350
  paintPaper(ctx, img, t, height)
  if (signature(ctx, data, t, extra, photo)) return canvas
  const box = { x: 75, y: t.layout === 'bottom' ? 728 : 66, width: 930, height: 560 + extra }
  if (t.layout === 'left' || t.id === 'birthday-1' || !place(ctx, data, t, box, photo)) {
    letterpress(ctx, img, data, t, height, photo)
  } else if (t.id === 'year-2' && data.month) {
    // The little calendar is a blank, tilted page within the painted still life.
    ctx.save()
    ctx.translate(383, 836 + extra)
    ctx.rotate(-0.109)
    ctx.textAlign = 'center'
    const birthday = data.month === 13
    print(ctx, birthday ? '1 год' : String(data.month), 0, 0, birthday ? 'bold 87px Georgia, serif' : 'bold 131px Georgia, serif', t.accent)
    ctx.restore()
  }
  return canvas
}

export async function exportPostcard(data: PostcardData, format: Format = 'chat') {
  return png(await renderPostcard(data, format))
}
