import { zipSync, strToU8 } from 'fflate'
import type { PhotoBookPlan } from '@web-app-demo/contracts'
import * as fontkit from '@pdf-lib/fontkit'
import { PDFDocument, type PDFFont, rgb } from 'pdf-lib'
import sharp, { type OverlayOptions } from 'sharp'
import { type ReadPhoto, type Line, engine, fontVersion, styles, face, millimetres, points, PhotoBookRenderError } from './common'
import { jpeg } from './photos'

// The only SVG data here is trusted DejaVu glyph geometry. No user text or external
// links enter the SVG parser, and the worker needs no system font installation.
function textLayer(lines: Line[], size: number) {
  const paths: string[] = []
  for (const line of lines) {
    const { metrics } = face(line.font)
    const scale = millimetres(line.sizePt) / metrics.unitsPerEm
    let x = line.x
    for (const glyph of metrics.layout(line.text).glyphs) {
      const path = glyph.path.toSVG()
      if (path) paths.push(`<path fill="${line.color}" transform="translate(${x} ${line.baseline}) scale(${scale} ${-scale})" d="${path}"/>`)
      x += glyph.advanceWidth * scale
    }
  }
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 200 200">${paths.join('')}</svg>`)
}

export async function renderPhotoBookPage(plan: PhotoBookPlan, pageNumber: number, read: ReadPhoto) {
  checkVersion(plan)
  const page = plan.pages[pageNumber]
  if (!page) throw new PhotoBookRenderError('unavailable')
  const size = 1200
  const px = (value: number) => Math.round(size * value / page.width)
  const layers: OverlayOptions[] = []
  for (const frame of page.frames) {
    const pixels = await jpeg(frame, read, 25.4 * size / page.width)
    const input = await sharp(pixels).resize(Math.max(1, px(frame.width)), Math.max(1, px(frame.height)), { fit: 'fill' }).png().toBuffer()
    layers.push({ input, left: px(frame.x), top: px(frame.y) })
  }
  if (page.lines.length) layers.push({ input: textLayer(page.lines, size) })
  return sharp({ create: { width: size, height: size, channels: 3, background: page.background } })
    .composite(layers).jpeg({ quality: 90 }).toBuffer()
}

function colour(hex: string) {
  const channel = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255
  return rgb(channel(1), channel(3), channel(5))
}

function checkVersion(plan: PhotoBookPlan) {
  if (plan.engine !== engine || plan.fonts !== fontVersion || plan.profile !== 'DEMO-200') {
    throw new PhotoBookRenderError('unsupported')
  }
}

async function document(plan: PhotoBookPlan, kind: 'pdf' | 'interior' | 'cover', read: ReadPhoto) {
  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.registerFontkit(fontkit)
  const fonts: Partial<Record<Line['font'], PDFFont>> = {}
  const bleed = kind === 'pdf' ? 0 : plan.print.bleed
  const side = 200 + 2 * bleed
  const width = kind === 'cover' ? side + 200 + plan.print.spine : side
  const interior = plan.pages.slice(1, -1)
  const sheets = kind === 'cover'
    ? [[plan.pages[plan.pages.length - 1], plan.pages[0]]]
    : (kind === 'pdf' ? plan.pages : interior).map(p => [p])
  if (kind === 'interior' && plan.print.blank) sheets.push([])
  for (const sheet of sheets) {
    const page = pdf.addPage([points(width), points(side)])
    if (bleed) {
      page.setBleedBox(0, 0, points(width), points(side))
      page.setTrimBox(points(bleed), points(bleed), points(width - 2 * bleed), points(200))
    }
    const paper = sheet[0]?.background ?? styles[plan.theme].paper
    page.drawRectangle({ width: page.getWidth(), height: page.getHeight(), color: colour(paper) })
    for (const [index, item] of sheet.entries()) {
      const offset = bleed + index * (200 + plan.print.spine)
      for (const frame of item.frames) {
        const photo = await pdf.embedJpg(await jpeg(frame, read, 300))
        page.drawImage(photo, {
          x: points(offset + frame.x), y: points(bleed + 200 - frame.y - frame.height),
          width: points(frame.width), height: points(frame.height),
        })
      }
      for (const line of item.lines) {
        const font = fonts[line.font] ??= await pdf.embedFont(face(line.font).bytes, { subset: true })
        page.drawText(line.text, {
          x: points(offset + line.x), y: points(bleed + 200 - line.baseline), font, size: line.sizePt, color: colour(line.color),
        })
      }
    }
  }
  return pdf.save()
}

function preflight(plan: PhotoBookPlan) {
  const count = plan.pages.length - 2 + Number(plan.print.blank)
  const details = plan.warnings.map(w => {
    const page = plan.pages[w.page]
    const label = page.kind === 'front' ? 'Лицевая сторона' : page.kind === 'back' ? 'Задняя сторона' : 'Страница ' + w.page
    const frame = page.frames.find(f => f.photoId === w.photoId)
    return label + (frame ? ' — низкое разрешение, ' + Math.floor(frame.ppi) + ' ppi' : ' — композиция изменена')
  })
  return [
    'Пробный макет · DEMO-200 v1', 'После обрезки 200 × 200 мм. Вылеты по 3 мм.',
    'Внутренних страниц ' + count + (plan.print.blank ? ' (последняя пустая).' : '.'),
    'Обложка 414 × 206 мм. Корешок 8 мм. Задняя часть слева, лицевая справа.',
    'sRGB. Цель 300 ppi. Ниже 200 ppi возможна потеря резкости.',
    ...details, details.length ? 'Проверка пройдена с предупреждениями.' : 'Проверка пройдена.',
    'Для печати требуется согласовать макет с типографией.',
  ].join('\n')
}

export async function renderPhotoBook(plan: PhotoBookPlan, kind: 'pdf' | 'print', read: ReadPhoto) {
  checkVersion(plan)
  if (plan.warnings.some(w => w.code === 'unsupported')) throw new PhotoBookRenderError('unsupported')
  if (kind === 'pdf') return document(plan, kind, read)
  if (plan.pages.some(p => p.frames.some(f => f.ppi < 150))) throw new PhotoBookRenderError('quality')
  return zipSync({
    'interior.pdf': await document(plan, 'interior', read),
    'cover.pdf': await document(plan, 'cover', read),
    'preflight.txt': strToU8(preflight(plan)),
  }, { level: 0, mtime: new Date(2000, 0, 1) })
}
