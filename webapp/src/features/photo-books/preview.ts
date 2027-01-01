import { photoBookLayout, type PhotoBookContent, type PhotoBookPage, type PhotoBookPlan } from '@web-app-demo/contracts'

const { millimetres, full, pixels, planPages, stories } = photoBookLayout
type Font = 'sans' | 'serif'
export const bookFonts = { serif: '"DejaVu Serif", Georgia, serif', sans: '"DejaVu Sans", Arial, sans-serif' }
export type Size = { width: number; height: number }

// Only used while editing. The worker's embedded font metrics and JPEGs are authoritative.
function browserMetrics(): photoBookLayout.TextMetrics {
  const context = document.createElement('canvas').getContext('2d')
  const segmenter = new Intl.Segmenter('ru', { granularity: 'grapheme' })
  const widths = new Map<string, number>()
  function measure(text: string, font: Font, size: number) {
    if (!context) return millimetres(size) * Array.from(text).length * .6
    context.font = '100px ' + bookFonts[font]
    return context.measureText(text).width * millimetres(size) / 100
  }
  return {
    prepare: (text, font) => ({ font, tokens: Array.from(segmenter.segment(text), item => ({ value: item.segment })) }),
    advance(text, font, size) {
      const key = font + size + ':' + text
      const value = widths.get(key) ?? measure(text, font, size)
      widths.set(key, value)
      return value
    },
    lineWidth: measure,
  }
}

export function previewPlan(content: PhotoBookContent, previous: PhotoBookPlan | null, restored: Map<string, Size>) {
  const dimensions = new Map(restored)
  for (const page of previous?.pages ?? []) {
    for (const frame of page.frames) {
      dimensions.set(frame.photoId, {
        width: Math.max(1, Math.round(frame.width * frame.ppi / 25.4 / frame.crop.width)),
        height: Math.max(1, Math.round(frame.height * frame.ppi / 25.4 / frame.crop.height)),
      })
    }
  }
  const groups = stories(content)
  const photos = groups.flatMap(group => group.photos.map(({ id, crop = full, scale = 1 }) => {
    const source = dimensions.get(id) ?? { width: 720, height: 720 }
    const { width, height } = pixels(crop, source.width, source.height)
    return { id, width, height, crop, scale, source }
  }))
  if (!photos.length) return null
  return planPages(content, groups, photos, Infinity, browserMetrics())
}

export type Format = keyof typeof photoBookLayout.formats
export const formatNames = { square: 'Квадратная', portrait: 'Вертикальная', landscape: 'Горизонтальная' }

export function formatLabel(format: Format = 'square') {
  const { width, height } = photoBookLayout.formats[format]
  return `${formatNames[format]}, ${width / 10} × ${height / 10} см`
}

export function coordinates(page: PhotoBookPage) {
  return {
    horizontal: (mm: number) => mm * 100 / page.width + '%',
    vertical: (mm: number) => mm * 100 / page.height + '%',
  }
}
