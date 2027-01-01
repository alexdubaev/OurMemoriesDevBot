import { photoBookLayout } from '@web-app-demo/contracts'
import { type Line, lineWidth, face, millimetres, segmenter, isEmoji, runWidth } from './common'

// Preserve grapheme clusters, including a base with a combining mark. DejaVu Sans
// has a larger repertoire than Serif. A missing character blocks both exports.
function prepare(text: string, preferred: Line['font']) {
  let font = preferred
  const tokens = []
  for (const { segment } of segmenter.segment(text)) {
    if (isEmoji(segment)) {
      const glyphs = face('emoji').metrics.layout(segment).glyphs
      if (glyphs.length === 1 && glyphs[0].id && glyphs[0].advanceWidth) {
        tokens.push({ value: segment })
        continue
      }
      tokens.push({ value: '?', symbol: segment })
      continue
    }
    const chars = [...segment.replace(/[\ufe0e\ufe0f]/gu, '')]
    const supports = (name: Line['font']) =>
      chars.every(c => face(name).metrics.hasGlyphForCodePoint(c.codePointAt(0)!))
    if (font === 'serif' && !supports(font) && supports('sans')) font = 'sans'
    const supported = chars.length && supports(font) && !segment.includes('\u200d')
    tokens.push({ value: supported ? chars.join('') : '?', symbol: supported ? undefined : segment })
  }
  return { tokens, font }
}

export const metrics: photoBookLayout.TextMetrics = {
  prepare, lineWidth,
  advance(text, font, sizePt) {
    if (isEmoji(text)) return runWidth(text, 'emoji', sizePt)
    const { metrics } = face(font)
    const units = [...text].reduce((sum, c) => sum + metrics.glyphForCodePoint(c.codePointAt(0)!).advanceWidth, 0)
    return millimetres(sizePt) * units / metrics.unitsPerEm
  },
}
