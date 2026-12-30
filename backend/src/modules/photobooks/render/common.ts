import { photoBookLayout, type PhotoBookPage } from '@web-app-demo/contracts'
import * as fontkit from '@pdf-lib/fontkit'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

export type ReadPhoto = (photoId: string) => Promise<Uint8Array>
export type Frame = PhotoBookPage['frames'][number]
export type Line = PhotoBookPage['lines'][number]
export const { PhotoBookRenderError, engine, fontVersion, styles, millimetres, points } = photoBookLayout

const resolve = createRequire(import.meta.url).resolve
function loadFace(file: string) {
  const bytes = readFileSync(resolve('dejavu-fonts-ttf/ttf/' + file + '.ttf'))
  return { bytes, metrics: fontkit.create(bytes) }
}
// Load only for a book job. The HTTP process can import the module without loading fonts.
const faces: Partial<Record<Line['font'], ReturnType<typeof loadFace>>> = {}
export function face(font: Line['font']) {
  return faces[font] ??= loadFace(font === 'serif' ? 'DejaVuSerif' : 'DejaVuSans')
}

export function lineWidth(text: string, font: Line['font'], sizePt: number) {
  const { metrics } = face(font)
  const width = metrics.layout(text).glyphs.reduce((sum, glyph) => sum + glyph.advanceWidth, 0)
  return width * millimetres(sizePt) / metrics.unitsPerEm
}
