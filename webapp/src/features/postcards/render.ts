import '@fontsource/nunito/600.css'
import '@fontsource/nunito/900.css'
import '@fontsource/comfortaa/700.css'

import { artwork, paintPaper, paintPhoto, type Box } from './artwork'
import { getTemplate, type PostcardData, type Template } from './catalog'
import { localImage } from './photo'
import { paintQr, png } from './qr'
import { fonts, overflowIssue, print, typeset } from './typeset'

export const sizes = { chat: [1080, 1350], story: [1080, 1920], a5: [1748, 2480] } as const
export type Format = keyof typeof sizes
type Context = CanvasRenderingContext2D

function mark(ctx: Context, t: Template, x: number, y: number) {
  ctx.textAlign = 'center'
  print(ctx, 'memoLy', x, y, '700 27px Comfortaa', t.accent)
}

function inlineQr(ctx: Context, t: Template, url: string, cx: number, bottom: number, size: number) {
  const x = Math.round(cx - (size + 276) / 2)
  const cy = bottom - size / 2
  paintQr(ctx, url, x, bottom - size, size)
  ctx.textAlign = 'left'
  print(ctx, 'Список желаний', x + size + 22, cy - 40, '900 30px Nunito', t.accent)
  print(ctx, 'Наведите камеру', x + size + 22, cy, '600 28px Nunito', t.ink)
  print(ctx, 'на QR-код', x + size + 22, cy + 36, '600 28px Nunito', t.ink)
}

// The illustrated top of the invitation is fixed across all three formats.
// Share the paper between the name and a full portrait. For longer names move
// the QR below the photograph to give the type the height of the whole column.
function invitation(ctx: Context, data: PostcardData, t: Template, height: number, photo?: HTMLImageElement) {
  const extra = height - 1350
  const top = 812
  const bottom = height - 84
  const room = bottom - top
  const stamp = height - 43
  const url = data.url
  // A story has enough height for a full-width inscription and a second row.
  // Keep the entire portrait or landscape, including the user's chosen crop.
  if (height === sizes.story[1] && (photo || url)) {
    const paint = typeset(ctx, data, t, { x: 65, y: top, width: 950, height: 490 }, {
      titleSize: 152, detailSize: 51, bodySize: 47, gap: 24,
    })
    if (paint) {
      paint()
      if (photo) paintPhoto(ctx, photo, { x: 90, y: 1334, width: url ? 492 : 900, height: 460 })
      if (url) {
        const center = photo ? 806 : 540
        paintQr(ctx, url, center - 177, 1335, 354)
        ctx.textAlign = 'center'
        print(ctx, 'Список желаний', center, 1737, '900 38px Nunito', t.accent)
        print(ctx, 'Наведите камеру на QR-код', center, 1786, '600 30px Nunito', t.ink)
      }
      mark(ctx, t, 540, stamp)
      return
    }
  }
  if (photo) {
    // At 248px even the longest supported link gets five pixels per module
    // including the quiet zone. This survives resampling for mobile sharing.
    const qr = Math.min(290, Math.round(248 + extra / 4))
    const text = { x: 451, y: url ? top - 10 : top, width: 574, height: url ? room + 42 - qr : room }
    const paint = typeset(ctx, data, t, text, { titleSize: 110, labelSize: 30, detailSize: 42, gap: 16 })
    if (paint) {
      paintPhoto(ctx, photo, { x: 54, y: top - 8, width: 348, height: room + 16 })
      paint()
      if (url) inlineQr(ctx, t, url, 738, height - 40, qr)
      mark(ctx, t, url ? 228 : 540, stamp)
      return
    }
    if (url) {
      const column = typeset(ctx, data, t, { ...text, height: room }, { titleSize: 105, detailSize: 41, gap: 14 })
      if (column) {
        const mediaBottom = bottom - qr
        paintPhoto(ctx, photo, { x: 54, y: 706, width: 348, height: mediaBottom - 734 })
        paintQr(ctx, url, 228 - qr / 2, mediaBottom, qr)
        ctx.textAlign = 'center'
        print(ctx, 'Список желаний', 228, stamp, '900 29px Nunito', t.accent)
        column()
        mark(ctx, t, 738, stamp)
        return
      }
    }
  } else {
    const width = url ? 614 : 956
    const paint = typeset(ctx, data, t, { x: 62, y: top, width, height: room }, {
      titleSize: url ? 133 : 154, detailSize: 48, bodySize: 44, gap: 24,
    })
    if (paint) {
      paint()
      if (url) {
        const size = 298
        const y = Math.round(top + (room - size - 118) / 2)
        paintQr(ctx, url, 720, y, size)
        ctx.textAlign = 'center'
        print(ctx, 'Список желаний', 869, y + size + 36, '900 32px Nunito', t.accent)
        print(ctx, 'Наведите камеру', 869, y + size + 79, '600 29px Nunito', t.ink)
        print(ctx, 'на QR-код', 869, y + size + 115, '600 29px Nunito', t.ink)
      }
      mark(ctx, t, 540, stamp)
      return
    }
  }

  // A surname without a legal break may need the full page width. On these
  // cards keep the photo and code together on one line above the inscription.
  const media = photo || url ? 245 : 0
  const y = media ? 729 + media + 18 : top
  const full = typeset(ctx, data, t, { x: 50, y, width: 980, height: bottom - y }, { gap: 14 })
  if (!full) throw overflowIssue(ctx, data, t)
  if (photo) paintPhoto(ctx, photo, { x: url ? 52 : 100, y: 729, width: url ? 380 : 880, height: media })
  if (url) inlineQr(ctx, t, url, photo ? 737 : 540, 729 + media, media)
  full()
  mark(ctx, t, 540, stamp)
}

function place(ctx: Context, data: PostcardData, t: Template, box: Box, photo?: HTMLImageElement) {
  const { x, y, width, height } = box
  const column = width - (photo ? 430 : 0)
  const paint = typeset(ctx, data, t, { x, y, width: column, height: height - 52 }, {
    titleSize: t.series === 'question' ? 100 : t.type === 'round' ? 98 : 118,
    align: ['family-1', 'memory-3'].includes(t.id) ? 'left' : 'center',
    bodySize: t.series === 'memory' ? 49 : 45,
    gap: 25,
  })
  if (!paint) return false
  paint()
  mark(ctx, t, x + column / 2, y + height - 20)
  if (photo) paintPhoto(ctx, photo, { x: x + width - 394, y, width: 394, height: height - 60 })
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
  ctx.drawImage(img, img.width * 0.48, img.height * patch, img.width * 0.15, img.height * 0.08,
    0, y + (top ? 0 : 0.16 * field), 1080, 0.84 * field)
  ctx.restore()
  const box = { x: 75, y: y + (top ? 58 : field * 0.16 + 8), width: 930, height: inkHeight }
  if (!place(ctx, data, t, box, photo)) throw overflowIssue(ctx, data, t)
}

export async function renderPostcard(data: PostcardData, format: Format = 'chat', thumbnail = false) {
  const t = getTemplate(data.templateId)
  if (data.url && t.layout !== 'invitation') {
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
  if (t.layout === 'invitation') {
    invitation(ctx, data, t, height, photo)
    return canvas
  }
  const box = { x: 75, y: t.layout === 'bottom' ? 728 : 66, width: 930, height: 560 + extra }
  if (!place(ctx, data, t, box, photo)) {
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
