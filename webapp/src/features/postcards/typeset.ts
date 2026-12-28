import type { Box } from './artwork'
import type { PostcardData, Template } from './catalog'
import { caption } from './caption'

type Context = CanvasRenderingContext2D
const faces = {
  round: '700 SIZEpx Comfortaa, sans-serif',
  heavy: '900 SIZEpx Nunito, sans-serif',
  body: '600 SIZEpx Nunito, sans-serif',
  serif: 'bold SIZEpx Georgia, serif',
  italic: 'italic SIZEpx Georgia, serif',
}
let ready: Promise<unknown> | undefined
const minTitleSize = 48

export function fonts() {
  ready ??= Promise.all([faces.round, faces.heavy, faces.body].map((face) =>
    document.fonts.load(face.replace('SIZE', '48'), 'Ёжик memoLy 12')))
  return ready
}

function wrap(ctx: Context, text: string, width: number, breakNames = false) {
  if (!text.trim()) return []
  const lines: string[] = []
  for (const paragraph of text.trim().split('\n')) {
    let line = ''
    const start = lines.length
    const words = paragraph.trim().replace(/(^|\s)([аивсуокя]|по|на|из|за|не|со|во|от) +/giu, '$1$2\u00a0').split(/[ \t]+/)
    for (const word of words) {
      const candidate = line ? line + ' ' + word : word
      if (ctx.measureText(candidate).width > width) {
        if (line) lines.push(line)
        if (ctx.measureText(word).width <= width) {
          line = word
          continue
        }
        // Keep the printed hyphen on the first line of a double name.
        // Never invent a break inside a name or at a non-breaking hyphen.
        if (!breakNames) return null
        line = ''
        for (const part of word.split(/(?<=\p{L}[-‐])(?=\p{L})/u)) {
          if (ctx.measureText(part).width > width) return null
          if (line && ctx.measureText(line + part).width > width) {
            lines.push(line)
            line = ''
          }
          line += part
        }
      } else line = candidate
    }
    lines.push(line)
    // Keep an explicit line break. Within one paragraph, rescue an orphaned last
    // word when moving the preceding phrase makes both lines more even.
    const last = lines.length - 1
    if (last > start && !line.includes(' ') && !/[-‐]$/u.test(lines[last - 1])) {
      const previous = lines[last - 1]
      const space = previous.lastIndexOf(' ')
      if (space > 0) {
        const shorter = previous.slice(0, space)
        const longer = previous.slice(space + 1) + ' ' + line
        if (ctx.measureText(longer).width <= width &&
            Math.abs(ctx.measureText(shorter).width - ctx.measureText(longer).width) <
            ctx.measureText(previous).width - ctx.measureText(line).width) {
          lines[last - 1] = shorter
          lines[last] = longer
        }
      }
    }
  }
  return lines
}

export function titleLines(ctx: Context, title: string, t: Template, width: number) {
  ctx.font = faces[t.type].replace('SIZE', String(minTitleSize))
  return wrap(ctx, title, width)
}

interface TypeSpec {
  titleSize?: number
  titleColor?: string
  detailColor?: string
  bodySize?: number
  detailSize?: number
  labelSize?: number
  tracking?: number
  align?: 'left' | 'center'
  gap?: number
}

export function print(ctx: Context, text: string, x: number, y: number, font: string, color: string, tracking = 0) {
  ctx.fillStyle = color
  ctx.font = font
  ctx.letterSpacing = tracking + 'px'
  ctx.fillText(text, x, y)
  ctx.letterSpacing = '0px'
}

// Measure the entire paragraph stack before painting a single glyph. Return null if
// a more generous text area is required. There is deliberately no fillText maxWidth.
export function typeset(ctx: Context, data: PostcardData, t: Template, area: Box, spec: TypeSpec = {}) {
  const { occasion, details } = caption(data)
  const title = data.title.trim()
  const lead = spec.titleSize ?? (t.series === 'question' ? 100 : 112)
  const body = spec.bodySize ?? (t.id === 'memory-3' ? 54 : 44)
  const detail = spec.detailSize ?? 46
  const label = spec.labelSize ?? 31
  const left = spec.align === 'left'
  // Only allow breaking compound names if even the smallest readable type
  // cannot fit the unbroken name into the column alongside the QR.
  const breakNames = /[-‐]/u.test(title) && !titleLines(ctx, title, t, area.width)
  for (let step = 0; step <= 12; step++) {
    const fit = (max: number, min: number) => Math.round(max - (max - min) * step / 12)
    const gap = fit(spec.gap ?? 21, 8)
    const block = (text: string, size: number, face: string, color: string, tracking = 0, split = false) => {
      const font = face.replace('SIZE', String(size))
      ctx.font = font
      ctx.letterSpacing = tracking + 'px'
      const lines = wrap(ctx, text, area.width, split)
      ctx.letterSpacing = '0px'
      const leading = Math.ceil(size * (face === faces.body ? 1.22 : 1.12))
      return { font, lines, leading, color, tracking }
    }
    const blocks = [
      block(occasion.toLocaleUpperCase('ru'), fit(label, 27), faces.heavy, t.accent, fit(spec.tracking ?? 4, 1)),
      block(title, fit(lead, minTitleSize), faces[t.type], spec.titleColor ?? t.ink, 0, breakNames),
      block(details, fit(detail, 35), t.type === 'italic' ? faces.serif : t.type === 'serif' ? faces.italic : faces.round, spec.detailColor ?? t.accent),
      block(data.message ?? '', fit(body, 35), t.id === 'memory-3' ? faces.italic : faces.body, t.ink),
    ].filter((b) => b.lines?.length !== 0)
    if (blocks.some((b) => !b.lines)) continue
    const total = blocks.reduce((sum, b) => sum + b.lines!.length * b.leading + gap, -gap)
    if (total > area.height) continue
    return () => {
      let y = area.y + (area.height - total) / 2
      ctx.textAlign = left ? 'left' : 'center'
      for (const b of blocks) {
        for (const line of b.lines!) {
          print(ctx, line, left ? area.x : area.x + area.width / 2, y + b.leading / 2, b.font, b.color, b.tracking)
          y += b.leading
        }
        y += gap
      }
    }
  }
  return null
}

export function overflowIssue(ctx: Context, data: PostcardData, t: Template) {
  if (!titleLines(ctx, data.title, t, 940)) return new Error('Слишком длинное слово в поле «Заголовок». Добавьте пробел.')
  if (!data.message?.trim()) return new Error('Заголовок не помещается. Сократите его или добавьте пробел.')
  return new Error('Сократите текст обращения или выберите вертикальный формат.')
}
