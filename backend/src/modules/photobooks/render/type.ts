import type { PhotoBookPage, PhotoBookTheme, PhotoBookWarning } from '@web-app-demo/contracts'
import { type Line, type Box, styles, lineWidth, face, millimetres } from './common'

type Row = Omit<Line, 'x' | 'baseline'> & { height: number; symbols: string[]; end: boolean }
export type Paragraph = { role: Line['role']; text?: string | null; targetId?: string; size?: number }
const segmenter = new Intl.Segmenter('ru', { granularity: 'grapheme' })
const sizeByRole = {
  title: 26, subtitle: 13, chapter: 17, date: 10, author: 10, story: 12, quote: 12,
  caption: 11, comment: 11, dedication: 13, closing: 12,
}

// Preserve grapheme clusters, including a base with a combining mark. DejaVu Sans
// has a larger repertoire than Serif. A missing character blocks both exports.
function prepare(text: string, preferred: Line['font']) {
  let font = preferred
  const tokens = []
  for (const { segment } of segmenter.segment(text)) {
    const chars = [...segment.replace(/[\ufe0e\ufe0f]/gu, '')]
    const supports = (name: Line['font']) =>
      chars.every(c => face(name).metrics.hasGlyphForCodePoint(c.codePointAt(0)!))
    if (font === 'serif' && !supports(font) && supports('sans')) font = 'sans'
    const supported = chars.length && supports(font) && !segment.includes('\u200d')
    tokens.push({ value: supported ? chars.join('') : '?', symbol: supported ? undefined : segment })
  }
  return { tokens, font }
}

function wrap(paragraph: Paragraph, width: number, theme: PhotoBookTheme): Row[] {
  const { role, targetId, text, size } = paragraph
  if (!text?.trim()) return []
  const style = styles[theme]
  const small = role === 'date' || role === 'author'
  const color = small || role === 'chapter' || role === 'quote' ? style.accent : style.ink
  const sizePt = size ?? sizeByRole[role]
  const height = millimetres(sizePt) * 1.33
  const result: Row[] = []
  const heading = role === 'title' || role === 'subtitle' || role === 'chapter'
  const source = heading ? text.replace(/\s+/gu, ' ').trim() : text
  for (const raw of source.normalize().replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')) {
    const { tokens, font } = prepare(raw, small ? 'sans' : style.font)
    const { metrics } = face(font)
    let start = 0
    do {
      let end = start
      let length = 0
      let space = -1
      while (end < tokens.length) {
        const token = tokens[end]
        const units = [...token.value].reduce((sum, c) => sum + metrics.glyphForCodePoint(c.codePointAt(0)!).advanceWidth, 0)
        length += millimetres(sizePt) * units / metrics.unitsPerEm
        if (length > width && end > start) break
        if (token.value === ' ') space = end
        end++
      }
      if (end < tokens.length && space > start) end = space + 1
      const value = () => tokens.slice(start, end).map(t => t.value).join('')
      while (end > start + 1 && lineWidth(value(), font, sizePt) > width) end--
      const symbols = tokens.slice(start, end).flatMap(t => t.symbol ? [t.symbol] : [])
      const line = value()
      result.push({ text: line, width: lineWidth(line, font, sizePt), role, font, targetId,
        symbols, sizePt, height, color, end: end === tokens.length })
      start = end
    } while (start < tokens.length)
  }
  return result
}

export function typeset(blocks: Paragraph[], width: number, theme: PhotoBookTheme) {
  return blocks.flatMap(block => wrap(block, width, theme))
}

export const textHeight = (rows: Row[]) => rows.reduce((total, row) => total + row.height, 0)

// Prefer a complete paragraph. If it cannot fit, keep at least two lines
// on each side of the page break when the paragraph is long enough.
export function takeRows(rows: Row[], available: number) {
  let n = 0
  let paragraph = 0
  while (n < rows.length && available >= rows[n].height) {
    available -= rows[n].height
    if (rows[n].end) paragraph = n + 1
    n++
  }
  if (n < rows.length && n > paragraph) {
    const last = rows.findIndex((r, i) => i >= n && r.end)
    if (paragraph && last - paragraph < 24) n = paragraph
    else if (last === n && n - paragraph >= 3) n--
    else if (n - paragraph === 1 && paragraph) n--
  }
  return rows.splice(0, n)
}

export function place(rows: Row[], page: PhotoBookPage, box: Box, warnings: PhotoBookWarning[], center = false) {
  let top = box.y
  for (const { symbols, height, end: _end, ...line } of rows) {
    for (const symbol of new Set(symbols)) {
      warnings.push({ page: page.number, code: 'unsupported', symbol })
    }
    const x = box.x + (center ? (box.width - line.width) / 2 : 0)
    if (line.text) page.lines.push({ ...line, x, baseline: top + height * .76 })
    top += height
  }
}
