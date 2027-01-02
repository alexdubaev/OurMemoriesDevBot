import { zipSync, strToU8 } from 'fflate'
import type { PhotoBookPlan } from '@web-app-demo/contracts'
import * as fontkit from '@pdf-lib/fontkit'
import { PDFDocument, type PDFFont, rgb } from 'pdf-lib'
import sharp, { type OverlayOptions } from 'sharp'
import { type ReadPhoto, type Line, styles, face, runs, runWidth, millimetres, points, PhotoBookRenderError } from './common'
import { jpeg } from './photos'

// The only SVG data here is trusted bundled glyph geometry. No user text or external
// links enter the SVG parser, and the worker needs no system font installation.
function textLayer({ lines, width, height }: PhotoBookPlan['pages'][number], scale: number, legacy: boolean) {
  const paths: string[] = []
  for (const line of lines) {
    let x = line.x
    for (const run of runs(line.text, line.font, legacy)) {
      const { metrics } = face(run.font)
      const scale = millimetres(line.sizePt) / metrics.unitsPerEm
      for (const glyph of metrics.layout(run.text).glyphs) {
        const path = glyph.path.toSVG()
        if (path) paths.push(`<path fill="${line.color}" transform="translate(${x} ${line.baseline}) scale(${scale} ${-scale})" d="${path}"/>`)
        x += glyph.advanceWidth * scale
      }
    }
  }
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}">${paths.join('')}</svg>`)
}

export async function renderPhotoBookPage(plan: PhotoBookPlan, pageNumber: number, read: ReadPhoto) {
  checkVersion(plan)
  const page = plan.pages[pageNumber]
  if (!page) throw new PhotoBookRenderError('unavailable')
  const scale = 1200 / Math.max(page.width, page.height)
  const px = (value: number) => Math.round(scale * value)
  const layers: OverlayOptions[] = []
  for (const frame of page.frames) {
    const pixels = await jpeg(frame, read, 25.4 * scale)
    const input = await sharp(pixels).resize(Math.max(1, px(frame.width)), Math.max(1, px(frame.height)), { fit: 'fill' }).png().toBuffer()
    layers.push({ input, left: px(frame.x), top: px(frame.y) })
  }
  if (page.lines.length) layers.push({ input: textLayer(page, scale, plan.engine === 'memoly-1') })
  return sharp({ create: { width: px(page.width), height: px(page.height), channels: 3, background: page.background } })
    .composite(layers).jpeg({ quality: 90 }).toBuffer()
}

function colour(hex: string) {
  const channel = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255
  return rgb(channel(1), channel(3), channel(5))
}

function checkVersion(plan: PhotoBookPlan) {
  const legacy = plan.engine === 'memoly-1' && plan.fonts === 'dejavu-2_37_3'
  const current = plan.engine === 'memoly-2' && plan.fonts === 'dejavu-2_37_3-noto-emoji-1'
  if ((!legacy && !current) || plan.profile !== 'DEMO-200') {
    throw new PhotoBookRenderError('unsupported')
  }
}

async function document(plan: PhotoBookPlan, kind: 'pdf' | 'interior' | 'cover', read: ReadPhoto) {
  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.registerFontkit(fontkit)
  const fonts: Partial<Record<Line['font'] | 'emoji', PDFFont>> = {}
  const bleed = kind === 'pdf' ? 0 : plan.print.bleed
  const trim = plan.pages[0]
  const height = trim.height + 2 * bleed
  const width = trim.width + 2 * bleed + (kind === 'cover' ? trim.width + plan.print.spine : 0)
  const interior = plan.pages.slice(1, -1)
  const sheets = kind === 'cover'
    ? [[plan.pages[plan.pages.length - 1], plan.pages[0]]]
    : (kind === 'pdf' ? plan.pages : interior).map(p => [p])
  if (kind === 'interior' && plan.print.blank) sheets.push([])
  for (const sheet of sheets) {
    const page = pdf.addPage([points(width), points(height)])
    if (bleed) {
      page.setBleedBox(0, 0, points(width), points(height))
      page.setTrimBox(points(bleed), points(bleed), points(width - 2 * bleed), points(trim.height))
    }
    const paper = sheet[0]?.background ?? styles[plan.theme].paper
    page.drawRectangle({ width: page.getWidth(), height: page.getHeight(), color: colour(paper) })
    for (const [index, item] of sheet.entries()) {
      const offset = bleed + index * (trim.width + plan.print.spine)
      for (const [i, original] of item.frames.entries()) {
        let frame = original
        // Continue the image beyond the inner trim using the opposite leaf.
        // Extend by whole source pixels so the trim still hits the exact split.
        if (bleed && !i && (item.template === 'panorama-left' || item.template === 'panorama-right')) {
          const left = item.template === 'panorama-left'
          const other = plan.pages[item.number + (left ? 1 : -1)]?.frames[0]
          if (!other || other.photoId !== frame.photoId) throw new PhotoBookRenderError('unavailable')
          const extra = Math.min(other.width, Math.ceil(bleed * frame.ppi / 25.4) * 25.4 / frame.ppi)
          const dx = extra * frame.crop.width / frame.width
          const x = left ? frame.crop.x : Math.max(0, frame.crop.x - dx)
          frame = { ...frame, x: left ? frame.x : -extra, width: frame.width + extra,
            crop: { ...frame.crop, x, width: Math.min(1 - x, frame.crop.width + dx) } }
        }
        const photo = await pdf.embedJpg(await jpeg(frame, read, 300))
        page.drawImage(photo, {
          x: points(offset + frame.x), y: points(bleed + trim.height - frame.y - frame.height),
          width: points(frame.width), height: points(frame.height),
        })
      }
      for (const line of item.lines) {
        let x = offset + line.x
        for (const run of runs(line.text, line.font, plan.engine === 'memoly-1')) {
          // Subsetting this variable font loses outlines in PDF readers.
          // Embed it once per document, only if a line actually uses it.
          const font = fonts[run.font] ??= await pdf.embedFont(face(run.font).bytes, { subset: run.font !== 'emoji' })
          page.drawText(run.text, {
            x: points(x), y: points(bleed + trim.height - line.baseline), font, size: line.sizePt, color: colour(line.color),
          })
          x += runWidth(run.text, run.font, line.sizePt)
        }
      }
    }
  }
  return pdf.save()
}

function preflight(plan: PhotoBookPlan) {
  const { width, height } = plan.pages[0]
  const { bleed, spine } = plan.print
  const count = plan.pages.length - 2 + Number(plan.print.blank)
  const details = plan.warnings.map(w => {
    const page = plan.pages[w.page]
    const label = page.kind === 'front' ? 'Лицевая сторона' : page.kind === 'back' ? 'Задняя сторона' : 'Страница ' + w.page
    const frame = page.frames.find(f => f.photoId === w.photoId)
    return label + (frame ? ' — низкое разрешение, ' + Math.floor(frame.ppi) + ' ppi' : ' — композиция изменена')
  })
  return [
    'Пробный макет · DEMO-200 v1', `После обрезки ${width} × ${height} мм. Вылеты по ${bleed} мм.`,
    'Внутренних страниц ' + count + (plan.print.blank ? ' (последняя пустая).' : '.'),
    `Обложка ${2 * (width + bleed) + spine} × ${height + 2 * bleed} мм. Корешок ${spine} мм. Задняя часть слева, лицевая справа.`,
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
