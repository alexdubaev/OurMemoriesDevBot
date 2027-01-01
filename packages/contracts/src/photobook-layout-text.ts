import type { PhotoBookPage, PhotoBookTheme, PhotoBookWarning } from './photobooks'
import { type Line, type Box, styles, millimetres } from './photobook-layout-geometry'

type Row = Omit<Line, 'x' | 'baseline'> & { height: number; symbols: string[]; end: boolean }
export type Paragraph = { role: Line['role']; text?: string | null; targetId?: string; size?: number }
const sizeByRole = {
  title: 26, subtitle: 13, chapter: 17, date: 14, author: 10, story: 12, quote: 12,
  caption: 11, comment: 11, dedication: 13, closing: 12,
}

export type TextMetrics = {
  prepare: (text: string, preferred: Line['font']) => {
    font: Line['font']; tokens: { value: string; symbol?: string }[]
  }
  advance: (text: string, font: Line['font'], sizePt: number) => number
  lineWidth: (text: string, font: Line['font'], sizePt: number) => number
}

function wrap(paragraph: Paragraph, width: number, theme: PhotoBookTheme, { prepare, advance, lineWidth }: TextMetrics): Row[] {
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
    let start = 0
    do {
      let end = start
      let length = 0
      let space = -1
      while (end < tokens.length) {
        const token = tokens[end]
        length += advance(token.value, font, sizePt)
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

export function typeset(blocks: Paragraph[], width: number, theme: PhotoBookTheme, metrics: TextMetrics) {
  return blocks.flatMap(block => wrap(block, width, theme, metrics))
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
