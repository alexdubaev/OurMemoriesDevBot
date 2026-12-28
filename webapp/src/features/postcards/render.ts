import '@fontsource/nunito/600.css'
import '@fontsource/nunito/900.css'
import '@fontsource/comfortaa/700.css'

import { caption } from './caption'
import { getTemplate, type PostcardData, type Template } from './catalog'
import { localImage } from './photo'
import { paintQr, png } from './qr'
import { illustrate, drawMargin } from './illustrations'

export const sizes = { chat: [1080, 1350], story: [1080, 1920], a5: [1748, 2480] } as const
export type Format = keyof typeof sizes
type Context = CanvasRenderingContext2D
const faces = {
  round: '700 SIZEpx Comfortaa, sans-serif',
  heavy: '900 SIZEpx Nunito, sans-serif',
  body: '600 SIZEpx Nunito, sans-serif',
  serif: 'bold SIZEpx Georgia, serif',
  italic: 'italic SIZEpx Georgia, serif',
}
let ready: Promise<unknown> | undefined

function fonts() {
  ready ??= Promise.all([faces.round, faces.heavy, faces.body].map((face) =>
    document.fonts.load(face.replace('SIZE', '48'), 'Ёжик memoLy 12')))
  return ready
}

function wrap(ctx: Context, text: string, width: number) {
  if (!text.trim()) return []
  const lines: string[] = []
  for (const paragraph of text.trim().split('\n')) {
    let line = ''
    const words = paragraph.trim().replace(/(^|\s)([аивсуокя]|по|на|из|за|не|мы|вы|со|во|от) +/giu, '$1$2\u00a0').split(/[ \t]+/)
    for (const word of words) {
      const candidate = line ? line + ' ' + word : word
      if (ctx.measureText(candidate).width > width) {
        if (!line || ctx.measureText(word).width > width) return null
        lines.push(line)
        line = word
      } else line = candidate
    }
    lines.push(line)
  }
  return lines
}

function textLayout(ctx: Context, data: PostcardData, t: Template, available: number) {
  const { occasion, details } = caption(data)
  const cleanTitle = data.title.trim()
  if (!cleanTitle) throw new Error('Добавьте заголовок открытки.')
  const base = data.url ? (t.type === 'round' ? 80 : 90) : (t.type === 'heavy' || t.type === 'italic' ? 114 : 98)
  const story = t.id === 'memory-3'
  let issue = 'Сократите текст обращения или выберите вертикальный формат.'
  for (let step = 0; step < 15; step++) {
    const compact = step / 14
    const title = Math.round(base - (base - 48) * compact)
    const body = Math.round((story ? 60 : 46) * (1 - compact) + 35 * compact)
    const block = (text: string, size: number, face: string, color: string, name: string) => {
      const font = face.replace('SIZE', String(size))
      ctx.font = font
      const lines = wrap(ctx, text, 916)
      if (!lines) issue = 'Слишком длинное слово в поле «' + name + '». Добавьте пробел.'
      const leading = Math.ceil(size * (face === faces.body ? 1.26 : 1.17))
      return { font, lines, leading, color, height: lines?.length ? lines.length * leading + 14 : 0 }
    }
    const header = [
      block(occasion, 37, faces.heavy, t.accent, 'Повод'),
      block(cleanTitle, title, faces[t.type], t.ink, 'Заголовок'),
      block(details, Math.round(54 - compact * 14), faces.heavy, t.accent, 'Дата и возраст'),
    ]
    const message = block(data.message ?? '', body, story ? faces.italic : faces.body, t.ink, 'Личные слова')
    const blocks = [...header, message]
    if (blocks.some((b) => !b.lines)) continue
    if (data.url && (header[1].lines?.length ?? 0) > 2 && step < 10) continue
    const art = available - blocks.reduce((sum, b) => sum + b.height, 0)
    if (art < 375 && step < 8) continue
    if (art >= (data.photo ? 255 : 195) || (art > 150 && step === 14 && !data.photo)) {
      return { header, message, art }
    }
  }
  throw new Error(issue)
}

function scene(ctx: Context, top: number, height: number, t: Template, data: PostcardData, photo?: HTMLImageElement) {
  const centered = ['birthday-1', 'memory-1', 'custom-1', 'birthday-6', 'winter-1', 'year-3'].includes(t.id)
  const left = t.layout === 'spread' || t.layout === 'page'
  const split = photo && !centered
  const wide = ['birthday-4', 'birthday-7', 'birthday-8', 'birth-3', 'winter-2', 'question-2'].includes(t.id)
  const area = split ? 426 : wide ? 995 : 940
  const cx = split ? (left ? 770 : 310) : 540
  ctx.save()
  ctx.translate(cx, top + height / 2)
  const scale = Math.min(area / 840, height / 420)
  ctx.scale(scale, scale)
  ctx.translate(-420, -210)
  illustrate(ctx, t, data)
  ctx.restore()
  if (!photo) return
  const { naturalWidth: w, naturalHeight: h } = photo
  const theatre = t.id === 'birthday-1' || t.id === 'winter-1'
  const slot = t.id === 'year-3' ? { x: 188, width: 310, height: 242 }
    : t.id === 'birthday-6' ? { x: 0, width: 226, height: 263 }
      : t.id === 'custom-1' ? { x: 0, width: 214, height: 262 } : undefined
  const maxWidth = slot ? slot.width * scale : theatre ? 460 * scale : centered ? 835 : 424
  const maxHeight = slot ? slot.height * scale : theatre ? 301 * scale : height - 38
  const ratio = Math.min(maxWidth / w, maxHeight / h)
  const px = centered ? 540 + (slot?.x ?? 0) * scale : left ? 312 : 768
  const py = top + height / 2 + (theatre ? 36 * scale : 0)
  const pw = w * ratio
  const ph = h * ratio
  ctx.fillStyle = '#fffaf1'
  ctx.fillRect(px - pw / 2 - 12, py - ph / 2 - 12, pw + 24, ph + 24)
  ctx.drawImage(photo, px - pw / 2, py - ph / 2, pw, ph)
}

function imprint(ctx: Context, height: number, t: Template, url?: string) {
  ctx.textAlign = url ? 'left' : 'center'
  ctx.fillStyle = t.ink
  ctx.font = '700 33px Comfortaa'
  ctx.fillText('memoLy', url ? 82 : 540, height - 83)
  if (!url) return
  ctx.font = '900 45px Nunito'
  ctx.fillText('Список желаний', 82, height - 265)
  ctx.font = '600 37px Nunito'
  ctx.fillText('Наведите камеру на QR-код', 82, height - 197)
  ctx.fillText('или откройте ссылку в чате', 82, height - 151)
  paintQr(ctx, url, 696, height - 372, 312)
}

export async function renderPostcard(data: PostcardData, format: Format = 'chat', thumbnail = false) {
  if (data.url && ['family', 'memory', 'welcome', 'question', 'year'].includes(getTemplate(data.templateId).series)) {
    throw new Error('Для этой серии нужна открытка без ссылки на желания.')
  }
  const [photo] = await Promise.all([data.photo ? localImage(data.photo) : undefined, fonts()])
  const t = getTemplate(data.templateId)
  const canvas = document.createElement('canvas')
  const [width, pixels] = sizes[format]
  canvas.width = thumbnail ? 288 : width
  canvas.height = Math.round(canvas.width * pixels / width)
  const ctx = canvas.getContext('2d')!
  const scale = canvas.width / 1080
  ctx.scale(scale, scale)
  const height = pixels * 1080 / width
  ctx.fillStyle = t.paper
  ctx.fillRect(0, 0, 1080, height)
  const { header, message, art } = textLayout(ctx, data, t, height - 68 - (data.url ? 398 : 132))
  const left = ['spread', 'ticket', 'cutout'].includes(t.layout)
  ctx.textBaseline = 'middle'
  let y = 68
  const paintBlock = (block: typeof message) => {
    ctx.fillStyle = block.color
    ctx.font = block.font
    const start = left || (block === message && (block.lines?.length ?? 0) > 3)
    ctx.textAlign = start ? 'left' : 'center'
    block.lines?.forEach((line, i) => ctx.fillText(line, start ? 82 : 540, y + block.leading * (i + 0.5)))
    y += block.height
  }
  const paintScene = () => {
    scene(ctx, y, art, t, data, photo)
    y += art
  }
  if (t.layout === 'ticket') {
    ctx.strokeStyle = t.accent
    ctx.lineWidth = 3
    ctx.setLineDash([12, 12])
    ctx.strokeRect(36, 36, 1008, height - 72)
    ctx.setLineDash([])
  }
  if (t.layout === 'page') {
    ctx.strokeStyle = t.accent
    ctx.lineWidth = 3
    ctx.strokeRect(34, 34, 1012, height - 68)
  }
  drawMargin(ctx, t, height)
  if (t.layout === 'portrait' || t.layout === 'ticket') paintScene()
  header.forEach(paintBlock)
  if (t.layout === 'spread' || t.layout === 'page') paintScene()
  paintBlock(message)
  if (t.layout === 'banner' || t.layout === 'cutout') paintScene()
  imprint(ctx, height, t, data.url)
  return canvas
}

export async function exportPostcard(data: PostcardData, format: Format = 'chat') {
  return png(await renderPostcard(data, format))
}
