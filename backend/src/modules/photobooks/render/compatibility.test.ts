import { expect, test } from 'bun:test'
import { checkBookFormat } from '../application/revisions'
import { photoBookContentSchema } from '@web-app-demo/contracts'
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib'
import sharp from 'sharp'
import { layoutPhotoBook, renderPhotoBook, renderPhotoBookPage } from './index'

test('stored plans render with their own font set across an upgrade or rollback', async () => {
  const photo = await sharp({ create: { width: 1254, height: 1254, channels: 3, background: '#8a9582' } }).jpeg().toBuffer()
  const read = async () => photo
  const plan = await layoutPhotoBook(photoBookContentSchema.parse({
    title: 'Book', chapters: [{ id: 'one', stories: [{ id: 'walk', photos: [{ id: 'first' }], text: 'Autumn' }] }],
  }), read)
  const legacy = { ...plan, engine: 'memoly-1', fonts: 'dejavu-2_37_3' }
  const current = { ...structuredClone(plan), engine: 'memoly-2', fonts: 'dejavu-2_37_3-noto-emoji-1' }
  const index = current.pages.findIndex(p => p.lines.some(l => l.text === 'Autumn'))
  current.pages[index].lines.find(l => l.text === 'Autumn')!.text += ' 🤣🍁'
  for (const book of [legacy, current]) {
    const jpeg = await renderPhotoBookPage(book, index, read)
    expect((await sharp(jpeg).metadata()).format).toBe('jpeg')
    const pdf = await PDFDocument.load(await renderPhotoBook(book, 'pdf', read))
    const fonts = pdf.getPage(index).node.Resources()!.lookup(PDFName.of('Font'), PDFDict)
    expect(fonts.keys().some(key => key.toString().includes('NotoEmoji'))).toBe(book === current)
    const mixed = { ...book, fonts: book === legacy ? current.fonts : legacy.fonts }
    await expect(renderPhotoBookPage(mixed, index, read)).rejects.toMatchObject({ code: 'unsupported' })
    await expect(renderPhotoBook(mixed, 'pdf', read)).rejects.toMatchObject({ code: 'unsupported' })
  }
})

test('recovery reader retains new book settings but only accepts the earlier write format', () => {
  const changes = {
    settings: { titlePage: true },
    edits: { chapters: [{ id: 'one', photoOrder: ['two', 'one'] }],
      photos: [{ id: 'one', captionStyle: { font: 'serif', size: 20, color: '#663311', position: 'above' } }] },
  }
  const input = { title: 'Book', chapters: [{ id: 'one', stories: [{ id: 'walk', photos: [{ id: 'one' }, { id: 'two' }] }] }] }
  expect(photoBookContentSchema.parse({ ...input, ...changes })).toMatchObject(changes)
  const current = photoBookContentSchema.parse({ ...input, ...changes })
  const old = photoBookContentSchema.parse(input)
  expect(() => checkBookFormat(old)).not.toThrow()
  expect(() => checkBookFormat({ ...current, edits: { ...current.edits, title: 'Family' } }, current)).not.toThrow()
  for (const change of [{ settings: changes.settings }, { edits: { chapters: changes.edits.chapters } },
    { edits: { photos: changes.edits.photos } }, { edits: { stories: [{ id: 'walk', captionStyle: { size: 14 } }] } }]) {
    const next = photoBookContentSchema.parse({ ...input, ...change })
    expect(() => checkBookFormat(next)).toThrow()
    expect(() => checkBookFormat(next, old)).toThrow()
  }
  expect(() => checkBookFormat({ ...current, edits: { photos: [{ id: 'two', captionStyle: current.edits.photos![0].captionStyle }] } }, current)).toThrow()
})
