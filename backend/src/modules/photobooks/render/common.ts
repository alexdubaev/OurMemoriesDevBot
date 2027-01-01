import { photoBookLayout, type PhotoBookPage } from '@web-app-demo/contracts'
import * as fontkit from '@pdf-lib/fontkit'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

export type ReadPhoto = (photoId: string) => Promise<Uint8Array>
export type Frame = PhotoBookPage['frames'][number]
export type Line = PhotoBookPage['lines'][number]
export const { PhotoBookRenderError, engine, fontVersion, styles, millimetres, points } = photoBookLayout

const resolve = createRequire(import.meta.url).resolve
type Font = Line['font'] | 'emoji'
function loadFace(file: Font) {
  // Google Fonts ofl/notoemoji/NotoEmoji[wght].ttf (SIL OFL, see adjacent license).
  const bytes = file === 'emoji' ? readFileSync(new URL('./NotoEmoji.ttf', import.meta.url))
    : readFileSync(resolve('dejavu-fonts-ttf/ttf/DejaVu' + (file === 'serif' ? 'Serif' : 'Sans') + '.ttf'))
  return { bytes, metrics: fontkit.create(bytes) }
}
// Load only for a book job. The HTTP process can import the module without loading fonts.
const faces: Partial<Record<Font, ReturnType<typeof loadFace>>> = {}
export function face(font: Font) {
  return faces[font] ??= loadFace(font)
}

export const segmenter = new Intl.Segmenter('ru', { granularity: 'grapheme' })
export const isEmoji = (text: string) => /[\p{Emoji_Presentation}\u20e3\ufe0f]/u.test(text) ||
  (/\p{Extended_Pictographic}/u.test(text) && !face('sans').metrics.hasGlyphForCodePoint(text.codePointAt(0)!))

// Keep flags, modifiers and joined families together. Shape adjacent text
// normally; the same runs are measured, previewed and embedded in the PDF.
export function runs(text: string, font: Line['font'], legacy = false) {
  if (legacy || !/[\p{Extended_Pictographic}\p{Emoji_Presentation}\u20e3\ufe0f]/u.test(text)) return [{ text, font }]
  const result: { text: string; font: Font }[] = []
  let start = 0
  for (const { index, segment } of segmenter.segment(text)) {
    if (!isEmoji(segment)) continue
    if (index > start) result.push({ text: text.slice(start, index), font })
    result.push({ text: segment, font: 'emoji' })
    start = index + segment.length
  }
  if (start < text.length) result.push({ text: text.slice(start), font })
  return result
}

export function lineWidth(text: string, font: Line['font'], sizePt: number) {
  return runs(text, font).reduce((sum, run) => sum + runWidth(run.text, run.font, sizePt), 0)
}
export function runWidth(text: string, font: Font, sizePt: number) {
  const { metrics } = face(font)
  const width = metrics.layout(text).glyphs.reduce((sum, glyph) => sum + glyph.advanceWidth, 0)
  return width * millimetres(sizePt) / metrics.unitsPerEm
}
