import { unzipSync, strFromU8 } from 'fflate'
import { expect, test } from 'bun:test'
import { photoBookLayout, photoBookContentSchema, photoBookPlanSchema } from '@web-app-demo/contracts'
import { metrics } from './type'
import { inflateSync } from 'node:zlib'
import { face } from './common'
import { PDFDocument, PDFRawStream } from 'pdf-lib'
import sharp from 'sharp'
import { layoutPhotoBook, splitPhotoBook, renderPhotoBook, renderPhotoBookPage } from './index'

const photo = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#8a9582' } }).jpeg().toBuffer()
const fixture = await photo(1254, 1254)
const read = async () => fixture
const forest = photoBookContentSchema.parse({
  title: 'В лесу', theme: 'classic', settings: { age: true },
  chapters: [{ id: 'chapter', stories: [{
    id: 'walk', photos: [{ id: 'first' }, { id: 'second' }, { id: 'third' }],
    date: { precision: 'day', value: '2026-09-15' }, age: '2 года 8 месяцев', text: 'Вот это мы сегодня были в лесу',
  }] }],
})

test('the forest spread, screen and PDF all use the same physical pages', async () => {
  const plan = photoBookPlanSchema.parse(await layoutPhotoBook(forest, read))
  expect(plan.pages.map(p => p.kind)).toEqual(['front', 'title', 'story', 'story', 'back'])
  const [, , left, right] = plan.pages
  expect(left.frames.map(f => f.photoId)).toEqual(['first'])
  expect(right.frames.map(f => f.photoId)).toEqual(['second', 'third'])
  expect(right.frames[0].x + right.frames[0].width).toBeLessThan(right.frames[1].x)
  expect([...left.lines, ...right.lines].map(l => l.text)).toEqual([
    '15 сентября 2026 года · 2 года 8 месяцев', 'Вот это мы сегодня были в лесу',
  ])
  const bytes = await renderPhotoBook(plan, 'pdf', read)
  const pdf = await PDFDocument.load(bytes)
  expect(pdf.getPages().map(p => Math.round(p.getWidth() * 25.4 / 72))).toEqual([200, 200, 200, 200, 200])
  const preview = await sharp(await renderPhotoBookPage(plan, 3, read)).metadata()
  expect(preview).toMatchObject({ format: 'jpeg', width: 1200, height: 1200 })
})

test('panorama uses adjacent source columns at the binding, also with a cropped odd-sized source and print bleed', async () => {
  const original = await photo(3601, 2601)
  const read = async () => original
  for (const side of ['left', 'right'] as const) {
    const content = structuredClone(forest)
    content.edits = { format: 'portrait', photos: [
      { id: 'first', spread: { mode: 'wide', side, count: 3, focus: 1 } },
      { id: 'second', crop: { x: .073, y: .04, width: .87, height: .86 }, caption: 'Берег' },
    ] }
    const plan = photoBookPlanSchema.parse(await layoutPhotoBook(content, read))
    const [left, right] = plan.pages.slice(2, 4)
    const [a, b] = [left.frames[0], right.frames[0]]
    expect([a.photoId, b.photoId]).toEqual(['second', 'second'])
    expect(a.x + a.width).toBeCloseTo(200, 8)
    expect(b.x).toBe(0)
    expect(a.crop.x + a.crop.width).toBeCloseTo(b.crop.x, 10)
    expect(a.crop.y).toBe(b.crop.y)
    expect(a.ppi).toBe(b.ppi)
    expect([left.frames.length, right.frames.length]).toEqual(side === 'left' ? [1, 3] : [3, 1])
    expect(plan.pages.flatMap(p => p.lines).filter(line => line.text === 'Берег')).toHaveLength(1)
    await renderPhotoBookPage(plan, 3, read)
    const zip = unzipSync(await renderPhotoBook(plan, 'print', read))
    const pdf = await PDFDocument.load(zip['interior.pdf'])
    expect(pdf.getPageCount()).toBe(4)
    expect(pdf.getPage(1).getTrimBox().width * 25.4 / 72).toBeCloseTo(200, 5)
    expect(pdf.getPage(2).getBleedBox().height * 25.4 / 72).toBeCloseTo(256, 5)
  }
}, 30000)

test('compacting borrows the next page, then the previous at the end, never from another story', async () => {
  const content = structuredClone(forest)
  const chapter = content.chapters[0]
  chapter.stories[0].photos.push({ id: 'fourth' }, { id: 'fifth' }, { id: 'sixth' })
  chapter.stories.push({ id: 'elsewhere', photos: [{ id: 'other' }] })
  for (const [anchor, side] of [['first', 'right'], ['fourth', 'left']] as const) {
    content.edits = { photos: [{ id: anchor, spread: { mode: 'page', count: 3, focus: 1, side } }] }
    const plan = await layoutPhotoBook(content, read)
    expect(plan.pages.slice(2, -1).map(p => p.frames.map(f => f.photoId))).toEqual([
      ['fourth', 'fifth', 'sixth'], ['first', 'second', 'third'], ['other'],
    ])
  }
  content.edits = { photos: ['first', 'fourth'].map(id => ({
    id, spread: { mode: 'page', count: 3, focus: 1, side: 'right' },
  })) }
  const sameSide = await layoutPhotoBook(content, read)
  expect(sameSide.pages.slice(2, -1).map(p => p.frames.map(f => f.photoId))).toEqual([
    [], ['first', 'second', 'third'], [], ['fourth', 'fifth', 'sixth'], ['other'],
  ])
  chapter.stories[0].photos.splice(3)
  content.edits = { photos: [{ id: 'first', spread: { mode: 'page', count: 3, focus: 0, side: 'left' } }] }
  const plan = await layoutPhotoBook(content, read)
  expect(plan.pages.slice(2, -1).map(p => p.frames.map(f => f.photoId))).toEqual([['first', 'second', 'third'], [], ['other']])
  content.edits.photos![0].spread!.side = 'right'
  const right = await layoutPhotoBook(content, read)
  expect(right.pages.slice(2, -1).map(p => p.frames.map(f => f.photoId))).toEqual([[], ['first', 'second', 'third'], ['other']])
})

test('a long account wraps complete graphemes and reports missing glyphs before export', async () => {
  const content = structuredClone(forest)
  const story = content.chapters[0].stories[0]
  const end = 'ё». Конец'
  const start = '«Е\u0308лки 😊\n\n' + 'я'.repeat(390) + '\n'
  story.text = start + 'Берёза '.repeat(1200).slice(0, 8000 - start.length - end.length) + end
  const plan = await layoutPhotoBook(content, read)
  expect(plan.warnings.filter(w => w.code === 'unsupported')).toEqual([])
  const lines = plan.pages.flatMap(p => p.lines.filter(l => l.role === 'story'))
  expect(lines.length).toBeGreaterThan(50)
  expect(lines.map(l => l.text).join('').replace(/\s/g, '')).toEqual(story.text.normalize().replace(/\s/g, ''))
  for (const l of lines) {
    expect(l.x >= 10 && l.x + l.width <= 190 && l.baseline <= 187).toBe(true)
  }
  story.text = 'Знак 字'
  const bad = await layoutPhotoBook(content, read)
  expect(bad.warnings).toContainEqual({ page: 3, code: 'unsupported', symbol: '字' })
  await expect(renderPhotoBook(bad, 'pdf', read)).rejects.toMatchObject({ code: 'unsupported' })
})

test('saved edits survive a global toggle and chapter text is printed once', async () => {
  const book = structuredClone(forest)
  book.datedTitle = true
  book.title = 'Сентябрь 2026'
  const chapter = book.chapters[0]
  chapter.title = 'Первый месяц · Первый день'
  chapter.caption = 'Рассказ     месяца'
  chapter.quote = 'Мама!'
  const story = chapter.stories[0]
  story.comments = [{ id: 'one', text: 'Как вырос!', author: 'Саша' }, { id: 'two', text: 'Не выбирали' }]
  book.edits = {
    photos: [{ id: 'third', caption: 'Сапожок' }],
    stories: [{ id: 'walk', text: 'Рассказ месяца', commentIds: ['one'] }],
    dedication: 'Тебе', closing: 'До встречи', subtitle: 'Семейная книга',
  }
  book.settings.comments = true
  const getText = async () => (await layoutPhotoBook(book, read)).pages.flatMap(p => p.lines.map(l => l.text)).join('|')
  const original = await getText()
  expect(original).toContain('Сапожок')
  expect(original).toContain('Как вырос!')
  expect(original).not.toContain('Саша')
  expect(original).not.toContain('Не выбирали')
  expect(original.match(/Рассказ/g)).toHaveLength(1)
  expect(original).toContain('Первый месяц · Первый день')
  expect(original).toContain('До встречи')
  book.settings.text = book.settings.dates = false
  const hidden = await getText()
  expect(hidden).not.toMatch(/2026|Первый месяц|Рассказ|Сапожок|Мама|вырос|До встречи/)
  book.edits.chapters = [{ id: chapter.id, title: 'Отредактированная глава' }]
  expect(await getText()).not.toContain('Отредактированная глава')
  book.settings.text = true
  expect(await getText()).toContain('Отредактированная глава')
  book.edits.chapters = []
  expect(hidden).toContain('Тебе')
  expect(hidden).toContain('2 года 8 месяцев')
  book.settings.text = book.settings.dates = true
  expect(await getText()).toBe(original)
})

test('both themes paginate series in order and respect explicit breaks and pinned layouts', async () => {
  for (const theme of ['classic', 'minimal'] as const) {
    for (const n of [1, 2, 4, 6, 11]) {
      const book = structuredClone(forest)
      book.theme = theme
      const story = book.chapters[0].stories[0]
      story.photos = Array.from({ length: n }, (_, i) => ({ id: 'p' + i }))
      const plan = await layoutPhotoBook(book, read)
      const pages = plan.pages.slice(2, -1)
      expect(pages.flatMap(p => p.frames.map(f => f.photoId))).toEqual(story.photos.map(p => p.id))
      expect(pages.every(p => p.frames.length <= 4)).toBe(true)
      expect(pages.flatMap(p => p.lines).filter(l => l.role === 'story')).toHaveLength(1)
      expect(pages[0].frames[0].x).toBeGreaterThanOrEqual(theme === 'minimal' ? 22 : 13)
      expect(pages.at(-1)?.lines.at(-1)?.font).toBe(theme === 'minimal' ? 'sans' : 'serif')
    }
  }
  const book = structuredClone(forest)
  book.edits = {
    photos: [{ id: 'first', breakBefore: true }],
    stories: [{ id: 'walk', layout: 'pair', photoOrder: ['third', 'first', 'second'] }],
  }
  const pinned = await layoutPhotoBook(book, read)
  expect(pinned.pages.slice(2, -1).map(p => p.frames.map(f => f.photoId))).toEqual([['third'], ['first', 'second']])
  book.edits.stories![0].layout = 'single'
  expect((await layoutPhotoBook(book, read)).pages.slice(2, -1).map(p => p.frames.length)).toEqual([1, 1, 1])
})

test('removing the first panorama reflows the final opening in every format and in the print plan', async () => {
  const book = structuredClone(forest)
  const photos = Array.from({ length: 20 }, (_, i) => ({ id: 'p' + i }))
  const ids = photos.map(p => p.id)
  book.chapters[0].stories = [{ id: 'walk', photos, date: { precision: 'day', value: '2024-02-16' } }]
  book.edits.photos = [{ id: 'p0', spread: { mode: 'wide', side: 'left', count: 4, focus: 0 } }]
  const before = await layoutPhotoBook(book, read)
  expect(before.pages[2].template).toBe('panorama-left')
  expect(before.pages[3].template).toBe('panorama-right')
  book.edits = { removedIds: ['p0'] }
  for (const format of ['portrait', 'square', 'landscape'] as const) {
    book.edits.format = format
    const plan = await layoutPhotoBook(book, read)
    const pages = plan.pages.slice(2, -1)
    expect(pages.map(p => p.frames.length)).toEqual([4, 4, 4, 4, 1, 2])
    expect(pages.flatMap(p => p.frames.map(f => f.photoId))).toEqual(ids.slice(1))
    expect(pages.at(-1)!.lines.map(l => l.role)).toEqual(['date'])
    expect(plan.pages.at(-1)!.frames).toEqual([])
    if (format === 'portrait') {
      const pdf = await PDFDocument.load(await renderPhotoBook(plan, 'pdf', read))
      expect(pdf.getPageCount()).toBe(plan.pages.length)
      const print = unzipSync(await renderPhotoBook(plan, 'print', read))
      expect((await PDFDocument.load(print['interior.pdf'])).getPageCount()).toBe(8)
    }
    const reordered = [...ids.slice(1)].reverse()
    const changed = await layoutPhotoBook({ ...book, edits: { ...book.edits,
      stories: [{ id: 'walk', photoOrder: reordered }], photos: [{ id: 'p1', scale: .7 }] } }, read)
    expect(changed.pages.slice(2, -1).flatMap(p => p.frames.map(f => f.photoId))).toEqual(reordered)
    expect(changed.pages[7].frames).toHaveLength(2)
  }
  book.edits = {}
  expect((await layoutPhotoBook(book, read)).pages.slice(2, -1).map(p => p.frames.length)).toEqual([4, 4, 4, 4, 2, 2])
})

test('automatic collages fill the last opening without changing crops or a pinned grid', async () => {
  for (const theme of ['minimal', 'classic'] as const) {
    const book = structuredClone(forest)
    book.theme = theme
    const photos = Array.from({ length: 10 }, (_, i) => ({ id: 'p' + i }))
    book.chapters[0].stories = [{ id: 'winter', photos }]
    const plan = await layoutPhotoBook(book, read)
    const pages = plan.pages.filter(page => page.kind === 'story')
    expect(pages.map(page => page.frames.length)).toEqual([3, 4, 1, 2])
    expect(pages.flatMap(page => page.frames.map(f => f.photoId))).toEqual(photos.map(p => p.id))
    expect(pages[2].template).toBe('hero')
    for (const page of pages) {
      if (page.frames.length === 3) {
        const areas = page.frames.map(f => f.width * f.height).sort((a, b) => b - a)
        expect(areas[0]).toBeGreaterThan(areas[1] * 1.45)
      }
      for (const [i, f] of page.frames.entries()) {
        expect(f.crop).toEqual({ x: 0, y: 0, width: 1, height: 1 })
        expect(f.width).toBeCloseTo(f.height)
        expect(f.x >= 10 && f.y >= 10 && f.x + f.width <= 190 && f.y + f.height <= 190).toBe(true)
        for (const g of page.frames.slice(i + 1)) {
          expect(Math.max(g.x - f.x - f.width, f.x - g.x - g.width, g.y - f.y - f.height, f.y - g.y - g.height))
            .toBeGreaterThanOrEqual(4.99)
        }
      }
    }
    expect((await layoutPhotoBook(book, read)).pages).toEqual(plan.pages)
    book.edits = { stories: [{ id: 'winter', layout: 'grid' }] }
    const pinned = (await layoutPhotoBook(book, read)).pages.slice(2, -1)
    expect(pinned.map(p => p.frames.length)).toEqual([4, 4, 2])
    expect(pinned.slice(0, 2).every(p => p.template === 'grid')).toBe(true)
  }
})

test('automatic trios follow orientation and keep a manual page break and scale', async () => {
  const book = structuredClone(forest)
  book.chapters[0].stories[0].text = null
  book.chapters[0].stories.push({ id: 'next', photos: [{ id: 'other' }] })
  for (const [width, height, direction] of [[1200, 1800, 'left'], [1800, 1200, 'top']] as const) {
    const bytes = await photo(width, height)
    const plan = await layoutPhotoBook(book, async () => bytes)
    const page = plan.pages[2]
    expect(page.template).toBe('focus-' + direction)
    expect(page.frames).toHaveLength(3)
    for (const f of page.frames) expect(f.width / f.height).toBeCloseTo(width / height)
    expect(page.lines.every(line => line.baseline > Math.max(...page.frames.map(f => f.y + f.height)))).toBe(true)
  }
  book.chapters[0].stories.pop()
  book.edits = { photos: [{ id: 'second', breakBefore: true, scale: .65 }] }
  const pages = (await layoutPhotoBook(book, read)).pages.slice(2, -1)
  expect(pages.map(page => page.frames.map(f => f.photoId))).toEqual([['first'], ['second', 'third']])
  book.edits.photos![0].scale = 1
  const original = (await layoutPhotoBook(book, read)).pages[3]
  expect(pages[1].frames[0].width).toBeCloseTo(original.frames[0].width * .65)
  expect(pages[1].frames[1]).toEqual(original.frames[1])
})

test('automatic 1+3 fits three portrait or landscape details on a shared edge', async () => {
  for (const horizontal of [false, true]) {
    const book = structuredClone(forest)
    book.settings.age = book.settings.dates = false
    book.chapters[0].stories = [{ id: 'walk', photos: ['a', 'b', 'c', 'd'].map(id => ({ id })) }]
    book.chapters[0].stories.push({ id: 'next', photos: [{ id: 'other' }] })
    const image = horizontal ? await photo(1800, 1200) : await photo(1200, 1800)
    const page = (await layoutPhotoBook(book, async () => image)).pages[2]
    expect(page.template).toBe(horizontal ? 'focus-top' : 'focus-left')
    const [main, first, , last] = page.frames
    const axis = horizontal ? 'x' : 'y'
    const span = horizontal ? 'width' : 'height'
    expect(main[axis]).toBeCloseTo(first[axis], 7)
    expect(main[axis] + main[span]).toBeCloseTo(last[axis] + last[span], 7)
  }
})

test('a featured photo spans two or three neighbors including all gutters on every side', async () => {
  for (const count of [3, 4]) {
    for (const horizontal of [false, true]) {
      const portrait = (w: number, h: number) => horizontal ? photo(h, w) : photo(w, h)
      const main = await portrait(1200, 1800)
      const detail = await portrait(900, 1200)
      for (const last of [false, true]) {
        const book = structuredClone(forest)
        book.theme = 'minimal'
        const story = book.chapters[0].stories[0]
        story.text = null
        if (count === 4) story.photos.push({ id: 'fourth' })
        const id = story.photos[last ? count - 1 : 0].id
        book.edits = { photos: [{ id, featured: true, scale: 1 }] }
        const plan = await layoutPhotoBook(book, async key => key === id ? main : detail)
        const page = plan.pages[2]
        expect(page.template).toBe('focus-' + (horizontal ? last ? 'bottom' : 'top' : last ? 'right' : 'left'))
        const hero = page.frames.find(f => f.photoId === id)!
        const small = page.frames.filter(f => f !== hero)
        const axis = horizontal ? 'x' : 'y'
        const span = horizontal ? 'width' : 'height'
        const depth = horizontal ? 'height' : 'width'
        expect(small).toHaveLength(count - 1)
        expect(hero[axis]).toBeCloseTo(small[0][axis], 7)
        expect(hero[axis] + hero[span]).toBeCloseTo(small.at(-1)![axis] + small.at(-1)![span], 7)
        expect(hero[span] / hero[depth]).toBeCloseTo(1.5)
        for (const [i, frame] of small.entries()) {
          expect(frame[depth]).toBeCloseTo(small[0][depth], 7)
          if (i) expect(frame[axis] - small[i - 1][axis] - small[i - 1][span]).toBeCloseTo(7, 7)
        }
      }
    }
  }
})

test('manual photo placement survives the print plan for portrait, square and landscape books', async () => {
  const sources = await Promise.all([photo(900, 1200), photo(1600, 900), photo(1200, 1800), photo(1200, 1600)])
  for (const count of [3, 4]) {
    const book = structuredClone(forest)
    const story = book.chapters[0].stories[0]
    story.text = null
    if (count === 4) story.photos.push({ id: 'fourth' })
    const ids = story.photos.map(p => p.id)
    const hero = ids[1]
    for (const format of ['portrait', 'square', 'landscape'] as const) {
      for (const placement of ['left', 'right', 'top', 'bottom', { single: 'left', index: 1 }, { single: 'right', index: 0 }] as const) {
        book.edits = { format, photos: [{ id: hero, featured: true, placement }] }
        const plan = await layoutPhotoBook(photoBookContentSchema.parse(book), async id => sources[ids.indexOf(id)])
        const sheet = photoBookPlanSchema.parse(plan).pages[2]
        const main = sheet.frames[1]
        expect(sheet.frames.map(f => f.photoId)).toEqual(ids)
        const strip = sheet.frames.filter(f => f.photoId !== hero)
        for (const [i, f] of strip.entries()) {
          const side = typeof placement === 'string' ? placement :
            count === 4 ? (placement.single === 'left' ? 'right' : 'left') :
            (i === placement.index) === (placement.single === 'left') ? 'right' : 'left'
          if (side === 'left') expect(main.x + main.width).toBeLessThan(f.x)
          if (side === 'right') expect(f.x + f.width).toBeLessThan(main.x)
          if (side === 'top') expect(main.y + main.height).toBeLessThan(f.y)
          if (side === 'bottom') expect(f.y + f.height).toBeLessThan(main.y)
          expect(f.x).toBeGreaterThan(0)
          expect(f.y).toBeGreaterThan(0)
          expect(f.x + f.width).toBeLessThan(sheet.width)
          expect(f.y + f.height).toBeLessThan(sheet.height)
        }
      }
    }
  }
})

test('effective ppi uses cropped pixels and the actual frame, with inclusive thresholds', async () => {
  const book = structuredClone(forest)
  book.edits = { photos: [{ id: 'first', scale: 25.4 / 169, crop: { x: .5, y: 0, width: .5, height: 1 } }] }
  for (const ppi of [149, 150, 199, 200, 300]) {
    const input = await photo(2 * ppi, ppi)
    const source = async (id: string) => id === 'first' ? input : fixture
    const plan = await layoutPhotoBook(book, source)
    const frame = plan.pages[2].frames[0]
    expect(frame.width).toBeCloseTo(25.4, 6)
    expect(frame.ppi).toBeCloseTo(ppi, 6)
    expect(plan.warnings.filter(w => w.page === 2).map(w => w.code))
      .toEqual(ppi < 150 ? ['blocked_ppi'] : ppi < 200 ? ['low_ppi'] : [])
    if (ppi === 149) {
      await expect(renderPhotoBook(plan, 'print', source)).rejects.toMatchObject({ code: 'quality' })
      expect((await renderPhotoBook(plan, 'pdf', source)).length).toBeGreaterThan(1000)
    }
  }
})

test('closing lines are centred on the paper without copying the final photograph', async () => {
  const book = structuredClone(forest)
  const back = async () => (await layoutPhotoBook(book, read)).pages.at(-1)!
  expect(await back()).toMatchObject({ kind: 'back', frames: [], lines: [{ text: 'В лесу' }] })
  book.edits.closing = ''
  expect((await back()).lines).toEqual([])
  book.edits.closing = 'До следующей зимы'
  const end = await back()
  expect(end.frames).toEqual([])
  expect(end.lines[0].baseline).toBeCloseTo(100, -1)
  expect(end.lines[0].x + end.lines[0].width / 2).toBeCloseTo(100)
  book.edits.closing = 'Вспоминаем эту поездку. '.repeat(130)
  const plan = await layoutPhotoBook(book, read)
  expect(plan.pages.at(-1)!.frames).toEqual([])
  expect(plan.pages.flatMap(p => p.lines.filter(l => l.role === 'closing')).map(l => l.text).join('')).toBe(book.edits.closing)
})

test('portrait and landscape recompose the same photographs for screen, PDF and print', async () => {
  const book = structuredClone(forest)
  book.settings.text = book.settings.dates = book.settings.age = false
  book.chapters[0].stories.push({ id: 'next', photos: [{ id: 'other' }] })
  const mm = (value: number) => Math.round(value * 25.4 / 72)
  for (const [format, width, height, focus] of [['portrait', 200, 250, 'focus-top'], ['landscape', 250, 200, 'focus-left']] as const) {
    book.edits.format = format
    const plan = photoBookPlanSchema.parse(await layoutPhotoBook(book, read))
    expect(plan.pages[2].template).toBe(focus)
    for (const page of plan.pages) {
      expect([page.width, page.height]).toEqual([width, height])
      for (const f of page.frames) {
        expect(f.x >= 10 && f.y >= 10 && f.x + f.width <= width - 10 && f.y + f.height <= height - 10).toBe(true)
      }
    }
    const preview = await sharp(await renderPhotoBookPage(plan, 0, read)).metadata()
    expect([preview.width, preview.height]).toEqual([width * 4.8, height * 4.8])
    const pdf = await PDFDocument.load(await renderPhotoBook(plan, 'pdf', read))
    for (const p of pdf.getPages()) expect([mm(p.getWidth()), mm(p.getHeight())]).toEqual([width, height])
    const archive = unzipSync(await renderPhotoBook(plan, 'print', read))
    const cover = (await PDFDocument.load(archive['cover.pdf'])).getPage(0)
    const inside = (await PDFDocument.load(archive['interior.pdf'])).getPage(0)
    expect([mm(cover.getWidth()), mm(cover.getHeight())]).toEqual([2 * width + 14, height + 6])
    expect([mm(inside.getTrimBox().width), mm(inside.getTrimBox().height)]).toEqual([width, height])
    expect(strFromU8(archive['preflight.txt'])).toContain(`${width} × ${height} мм`)
    plan.pages[0].width = plan.pages[0].height = 200
    expect(photoBookPlanSchema.safeParse(plan).success).toBe(false)
  }
})

test('manual focal point follows the chosen slot while a size change leaves the other frames in place', async () => {
  const book = structuredClone(forest)
  const crop = { x: .1, y: 0, width: .8, height: 1 }
  book.edits = { stories: [{ id: 'walk', text: '', photoOrder: ['second', 'third', 'first'] }],
    photos: [{ id: 'third', featured: true, caption: 'С мамой', crop }] }
  for (const format of ['square', 'portrait', 'landscape'] as const) {
    book.edits.format = format
    const frames = async () => (await layoutPhotoBook(book, read)).pages[2]
    book.edits.photos![0].scale = 1
    const page = await frames()
    expect(page.frames.map(f => f.photoId)).toEqual(['second', 'third', 'first'])
    expect(page.lines.some(l => l.text === 'С мамой' && l.targetId === 'third')).toBe(true)
    const [a, main, b] = page.frames
    expect(main.crop).toEqual(crop)
    expect(main.width * main.height).toBeGreaterThan(1.5 * Math.max(a.width * a.height, b.width * b.height))
    book.edits.photos![0].scale = .75
    const [left, reduced, right] = (await frames()).frames
    expect([left, right]).toEqual([a, b])
    expect(reduced.width).toBeCloseTo(main.width * .75)
    expect(reduced.ppi).toBeCloseTo(main.ppi / .75)
  }
})

test('DEMO-200 keeps trim and bleed, adds the indicated blank and wraps the external cover', async () => {
  const plan = await layoutPhotoBook(forest, read)
  expect(plan.print.blank).toBe(true)
  expect(plan.pages[2].frames[0].x + plan.pages[2].frames[0].width).toBeLessThanOrEqual(185)
  expect(plan.pages[3].frames[0].x).toBeGreaterThanOrEqual(15)
  const archive = unzipSync(await renderPhotoBook(plan, 'print', read))
  expect(Object.keys(archive).sort()).toEqual(['cover.pdf', 'interior.pdf', 'preflight.txt'])
  const interior = await PDFDocument.load(archive['interior.pdf'])
  const cover = await PDFDocument.load(archive['cover.pdf'])
  expect(interior.getPageCount()).toBe(4)
  expect(cover.getPageCount()).toBe(1)
  const mm = (num: number) => Math.round(num * 25.4 / 72 * 100) / 100
  for (const p of [...interior.getPages(), ...cover.getPages()]) {
    const width = p === cover.getPage(0) ? 414 : 206
    expect([mm(p.getWidth()), mm(p.getHeight())]).toEqual([width, 206])
    expect(p.getBleedBox()).toEqual(p.getMediaBox())
    const trim = p.getTrimBox()
    expect([trim.x, trim.y, trim.width, trim.height].map(mm)).toEqual([3, 3, width - 6, 200])
  }
  expect(strFromU8(archive['preflight.txt'])).toContain('Пробный макет')
})

test('orientation precedes the requested crop, and a changed original cannot stretch into a saved frame', async () => {
  const red = { create: { width: 400, height: 100, channels: 3 as const, background: '#ff0000' } }
  const blue = { create: { width: 400, height: 100, channels: 3 as const, background: '#0000ff' } }
  const rotated = await sharp({ create: { ...red.create, height: 200 } })
    .composite([{ input: blue, left: 0, top: 100 }]).withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const source = async (id: string) => id === 'third' ? photo(1800, 300) : rotated
  const book = structuredClone(forest)
  book.edits = { photos: [{ id: 'first', crop: { x: .5, y: 0, width: .5, height: 1 } }] }
  const plan = await layoutPhotoBook(book, source)
  const [cropped, portrait, panorama] = plan.pages.slice(2, 4).flatMap(p => p.frames)
  expect(cropped.height / cropped.width).toBeCloseTo(4)
  expect(portrait.height / portrait.width).toBeCloseTo(2)
  expect(panorama.width / panorama.height).toBeCloseTo(6)
  const preview = await renderPhotoBookPage(plan, 2, source)
  const center = await sharp(preview).extract({ left: 600, top: 600, width: 1, height: 1 }).raw().toBuffer()
  expect(center[0]).toBeGreaterThan(240)
  expect(center[2]).toBeLessThan(12)
  expect((await sharp(preview).metadata()).exif).toBeUndefined()
  await expect(renderPhotoBookPage(plan, 2, read)).rejects.toMatchObject({ code: 'unavailable' })
})

test('oversized books stop before losing frames, and long cover text cannot invert the photo', async () => {
  const huge = structuredClone(forest)
  huge.chapters[0].stories[0].photos = Array.from({ length: 301 }, (_, i) => ({ id: 'p' + i }))
  let reads = 0
  await expect(layoutPhotoBook(huge, async () => {
    reads++
    return fixture
  })).rejects.toMatchObject({ code: 'too_large' })
  expect(reads).toBe(0)
  await expect(layoutPhotoBook(forest, read, { maxPages: 2 })).rejects.toMatchObject({ code: 'too_large' })
  const book = structuredClone(forest)
  book.theme = 'minimal'
  book.edits = { title: 'Щ\n'.repeat(120), subtitle: 'W'.repeat(240) }
  book.chapters[0].title = 'А\n'.repeat(120)
  const plan = photoBookPlanSchema.parse(await layoutPhotoBook(book, read))
  for (const page of plan.pages) {
    for (const frame of page.frames) {
      expect(frame.y >= 10 && frame.y + frame.height <= 190).toBe(true)
    }
    for (const line of page.lines) expect(line.baseline).toBeLessThanOrEqual(190)
  }
})

test('splitting uses the final pagination, preferring intact chapters and never dropping a story', async () => {
  const book = structuredClone(forest)
  const chapter = book.chapters[0]
  book.chapters = ['a', 'b', 'c'].map(id => ({
    ...chapter, id,
    stories: [1, 2].map(n => ({ id: id + n, photos: [{ id: 'p' + id + n }] })),
  }))
  const reads: string[] = []
  const parts = await splitPhotoBook(book, async id => { reads.push(id); return fixture }, { maxPhotos: 5, maxPages: 4 })
  expect(parts.map(v => v.chapterIds)).toEqual([['a'], ['b'], ['c']])
  expect(parts.map(v => v.pageCount)).toEqual([3, 3, 3])
  expect(parts.flatMap(v => v.photoIds)).toEqual(['pa1', 'pa2', 'pb1', 'pb2', 'pc1', 'pc2'])
  expect(reads.length).toBe(6)
  book.chapters = [book.chapters[0]]
  expect((await splitPhotoBook(book, read, { maxPhotos: 1 })).map(v => v.storyIds)).toEqual([['a1'], ['a2']])
  await expect(splitPhotoBook(forest, read, { maxPhotos: 2 })).rejects.toMatchObject({ code: 'too_large' })
})

test('every automatic opening, including those before panoramas, follows the same rules at any length', () => {
  const { stories, planPages, full } = photoBookLayout
  for (const format of ['portrait', 'landscape', 'square'] as const) {
    for (const theme of ['minimal', 'classic'] as const) {
      for (const count of [1, 2, 3, 4, 5, 6, 9, 10, 11, 19, 20, 33, 99, 100, 199, 300]) {
        const book = structuredClone(forest)
        book.theme = theme
        const photos = Array.from({ length: count }, (_, i) => ({ id: 'p' + i }))
        book.chapters[0].stories = [{ id: 'trip', photos }]
        book.edits = { format, photos: [] }
        for (let i = 3; i + 4 <= count; i += 7) {
          book.edits.photos!.push({ id: photos[i - 1].id, featured: true },
            { id: photos[i].id, spread: { mode: 'wide', side: i % 2 ? 'right' : 'left', count: 4, focus: 1 } })
        }
        const originals = photos.map(({ id }, i) => ({ id, width: [2400, 3600, 3000][i % 3], height: 3200, crop: full, scale: 1 }))
        const plan = planPages(book, stories(book), originals, 200, metrics)
        const seen: string[] = []
        for (const page of plan.pages.slice(2, -1)) {
          expect(page.template).not.toBe('spacer')
          expect(page.frames.length).toBeGreaterThan(0)
          const right = page.template === 'panorama-right'
          if (right) {
            const left = plan.pages[page.number - 1]
            expect(left.template).toBe('panorama-left')
            expect(left.frames[0].photoId).toBe(page.frames[0].photoId)
            expect(page.number % 2).toBe(1)
          }
          if (page.template.startsWith('panorama-') && page.frames.length > 2) {
            const strip = page.frames.slice(1)
            for (const frame of strip) expect(frame.width).toBeCloseTo(strip[0].width, 5)
          }
          for (const [i, frame] of page.frames.entries()) {
            if (!i && right) continue
            seen.push(frame.photoId)
            expect(frame.x >= -.001 && frame.y >= 0 && frame.x + frame.width <= page.width + .001 &&
              frame.y + frame.height <= page.height + .001).toBe(true)
          }
        }
        expect(seen.sort()).toEqual(photos.map(p => p.id).sort())
        expect(plan.pages.at(-1)!.frames).toHaveLength(0)
      }
    }
  }
})

test('the same collage and panorama balance at every offset through 100 pages', () => {
  const { stories, planPages, full } = photoBookLayout
  const book = structuredClone(forest)
  book.settings.title = false
  book.edits = { format: 'portrait', photos: [
    { id: 'hero', featured: true },
    { id: 'wide', spread: { mode: 'wide', count: 1, focus: 0, side: 'left' } },
  ] }
  for (let count = 1; count <= 100; count++) {
    const prefix = Array.from({ length: count }, (_, n) => ({ id: 'story-' + n, photos: [{ id: 'photo-' + n }] }))
    book.chapters[0].stories = prefix
    const layout = () => {
      const groups = stories(book)
      const originals = groups.flatMap(s => s.photos.map(({ id }) => ({
        id, width: 2400, height: 3200, crop: full, scale: 1,
      })))
      return planPages(book, groups, originals, 200, metrics)
    }
    const short = layout()
    expect(short.pages.slice(1, -1).map(p => p.frames[0].photoId)).toEqual(prefix.map(p => p.photos[0].id))
    book.chapters[0].stories = [...prefix, { id: 'event', photos: ['a', 'b', 'hero', 'wide'].map(id => ({ id })) }]
    const pages = layout().pages.slice(1, -1)
    expect(pages.every(page => page.frames.length > 0)).toBe(true)
    expect(pages.slice(-2).map(p => p.template)).toEqual(['panorama-left', 'panorama-right'])
    expect(pages.slice(count, -2).flatMap(p => p.frames.map(f => f.photoId))).toEqual(['a', 'b', 'hero'])
    expect(pages.slice(0, count)).toEqual(short.pages.slice(1, -1))
  }
})

test('a titleless book keeps independent singles together before the first manual panorama', () => {
  const { stories, planPages, full } = photoBookLayout
  const book = structuredClone(forest)
  book.settings.title = false
  book.edits = { photos: [{ id: 'wide', spread: { mode: 'wide', count: 1, focus: 0, side: 'left' } }] }
  for (const n of [2, 4, 20, 100]) {
    const ids = [...Array.from({ length: n }, (_, i) => 'p' + i), 'wide']
    book.chapters[0].stories = ids.map(id => ({ id, photos: [{ id }] }))
    const originals = ids.map(id => ({ id, width: 2400, height: 3200, crop: full, scale: 1 }))
    const plan = planPages(book, stories(book), originals, n + 3, metrics)
    expect(plan.pages.filter(p => p.template === 'spacer').map(p => p.number)).toEqual([1])
    expect(plan.pages.slice(2, -2).map(p => p.frames[0].photoId)).toEqual(ids)
    expect(plan.pages.at(-3)!.template).toBe('panorama-left')
  }
})

test('saved editions retain their original rendering contract and unknown versions still fail', async () => {
  const plan = await layoutPhotoBook(forest, read)
  const legacy = { ...plan, engine: 'memoly-1', fonts: 'dejavu-2_37_3' }
  const bytes = await renderPhotoBook(legacy, 'pdf', read)
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(legacy.pages.length)
  await expect(renderPhotoBook({ ...legacy, fonts: 'other' }, 'pdf', read)).rejects.toMatchObject({ code: 'unsupported' })
})

test('feed emoji survive wrapping, page preview, PDF and print without changing the source', async () => {
  const book = structuredClone(forest)
  const story = book.chapters[0].stories[0]
  const text = 'Прогулка 🤣💅🥰🥹🍁 🦄 ❤️ 👨‍👩‍👧‍👦 👍🏽 🇷🇺'
  story.text = text
  const plan = await layoutPhotoBook(book, read)
  expect(plan.warnings.filter(w => w.code === 'unsupported')).toEqual([])
  const page = plan.pages.find(p => p.lines.some(l => l.role === 'story'))!
  expect(page.lines.filter(l => l.role === 'story').map(l => l.text).join('')).toBe(text)
  expect(story.text).toBe(text)
  await renderPhotoBookPage(plan, page.number, read)
  const pdf = await PDFDocument.load(await renderPhotoBook(plan, 'pdf', read))
  expect(pdf.getPageCount()).toBe(plan.pages.length)
  const print = await PDFDocument.load(unzipSync(await renderPhotoBook(plan, 'print', read))['interior.pdf'])
  // A subset can be searchable yet completely invisible in a PDF viewer.
  for (const document of [pdf, print]) {
    const streams = document.context.enumerateIndirectObjects().map(([, object]) => object)
    expect(streams.some(object => object instanceof PDFRawStream && object.contents.length > 500_000 &&
      object.dict.toString().includes('/FlateDecode') && inflateSync(object.contents).equals(face('emoji').bytes))).toBe(true)
  }
}, 20000)
