import type { PhotoBookPage, PhotoBookTheme } from '@web-app-demo/contracts'
import * as fontkit from '@pdf-lib/fontkit'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

export type ReadPhoto = (photoId: string) => Promise<Uint8Array>
export type Frame = PhotoBookPage['frames'][number]
export type Line = PhotoBookPage['lines'][number]
export type Box = Pick<Frame, 'x' | 'y' | 'width' | 'height'>
export class PhotoBookRenderError extends Error {
  constructor(public readonly code: 'quality' | 'unsupported' | 'too_large' | 'unavailable') {
    super(code)
  }
}
export const engine = 'memoly-1'
export const fontVersion = 'dejavu-2_37_3'
export const point = 25.4 / 72
export const millimetres = (points: number) => points * point
export const points = (mm: number) => mm / point
export const styles = {
  classic: { paper: '#fcf8f0', ink: '#292924', accent: '#845133', font: 'serif', inset: 3, gap: 5 },
  minimal: { paper: '#ffffff', ink: '#25282b', accent: '#396464', font: 'sans', inset: 12, gap: 7 },
} as const

export function safeBox(theme: PhotoBookTheme, number: number): Box {
  const inset = styles[theme].inset
  return { x: (number % 2 ? 15 : 10) + inset, y: 10 + inset, width: 175 - 2 * inset, height: 180 - 2 * inset }
}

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
