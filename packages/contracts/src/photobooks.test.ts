import { expect, test } from 'bun:test'
import { photoBookAuthorSchema, photoBookReaderSchema, createPhotoBookRequestSchema, photoBookSourceSchema, updatePhotoBookRequestSchema } from './index'

const id = 'a4086a9c-9d98-4366-a76d-b36c12383dac'
test('selections use inclusive calendar days and only source-specific filters', () => {
  const feed = { source: 'feed' as const, from: '2026-08-01', to: '2026-12-17', childIds: [id] }
  expect(photoBookSourceSchema.parse(feed)).toEqual({ ...feed, includeUntagged: false })
  for (const extra of [{ from: '2026-12-18' }, { to: '2026-02-29' }, { childIds: [id, id] },
    { albumId: id }, { authorId: id }, { storageKey: 'secret' }]) {
    expect(photoBookSourceSchema.safeParse({ ...feed, ...extra }).success).toBe(false)
  }
  expect(photoBookSourceSchema.parse({ source: 'album', albumId: id })).toMatchObject({ entryIds: [] })
})

test('new books default to minimal for either selection mode and respect an explicit theme', () => {
  for (const choice of [{ mode: 'all' }, { mode: 'explicit', selectedIds: ['a'] }]) {
    const request = { selectionId: id, ...choice }
    expect(createPhotoBookRequestSchema.parse(request)).toMatchObject({
      theme: 'minimal', settings: { text: true, dates: true, age: false, comments: false },
    })
    for (const theme of ['classic', 'minimal'] as const) {
      expect(createPhotoBookRequestSchema.parse({ ...request, theme }).theme).toBe(theme)
    }
  }
})

test('only selection IDs and versioned edits can enter the book', () => {
  const request = { selectionId: id, mode: 'explicit', selectedIds: ['a'] }
  const edits = { photos: [{ id: 'a', caption: 'Сапожок' }], stories: [{ id: 's', photoOrder: ['a'] }] }
  expect(createPhotoBookRequestSchema.parse({ ...request, edits }).edits).toEqual(edits)
  expect(createPhotoBookRequestSchema.safeParse({ ...request, edits: { ...edits, plan: {} } }).success).toBe(false)
  expect(createPhotoBookRequestSchema.safeParse({ ...request, selectedIds: [] }).success).toBe(false)
  for (const extra of [{ selectedIds: ['a', 'a'] }, { excludedIds: [] }, { photoIds: ['extra'] }, { plan: {} }]) {
    expect(createPhotoBookRequestSchema.safeParse({ ...request, ...extra }).success).toBe(false)
  }
  const patch = { expectedRevision: 2, edits: { photos: [{ id: 'a', caption: 'ё'.repeat(8000) }] } }
  expect(updatePhotoBookRequestSchema.safeParse(patch).success).toBe(true)
  for (const bad of [{}, { ...patch, expectedRevision: 0 }, { ...patch, ready: true },
    { ...patch, edits: { photos: [{ id: 'a', crop: { x: .5, y: 0, width: .9, height: 1 } }] } }]) {
    expect(updatePhotoBookRequestSchema.safeParse(bad).success).toBe(false)
  }
})

test('reader edition cannot contain editable content, excluded photos or object keys', () => {
  const reader = { id, title: 'Лес', role: 'reader' as const, editionId: id, pages: [id], pageText: ['В лесу'] }
  for (const extra of [{ content: {} }, { edits: { removedIds: ['p'] } }, { storageKey: 'key' },
    { pageText: [] }, { pageText: ['Лес', 'Лишняя страница'] }, { pageText: [{ text: 'Лес', targetId: 'p' }] }]) {
    expect(photoBookReaderSchema.safeParse({ ...reader, ...extra }).success).toBe(false)
  }
  expect(photoBookReaderSchema.parse(reader)).toEqual(reader)
})

test('author can see revision warnings while its preview is pending', () => {
  const warnings = [{ page: 2, code: 'low_ppi' as const, photoId: 'forest' }]
  expect(photoBookAuthorSchema.parse({
    id, title: 'Лес', role: 'author', revision: 1, source: { source: 'album', albumId: id },
    content: { title: 'Лес', chapters: [] }, plan: null, pages: [], lastPage: 0,
    editions: [], sharedEditionId: null, job: null, warnings,
  }).warnings).toEqual(warnings)
})

test('only an author can receive the computed volume proposal', () => {
  const part = { photoIds: ['p1', 'p2'], chapterIds: ['c'], storyIds: ['s'], pageCount: 3 }
  const author = {
    id, title: 'Лес', role: 'author', revision: 1, source: { source: 'album', albumId: id },
    content: { title: 'Лес', chapters: [] }, plan: null, pages: [], lastPage: 0,
    editions: [], sharedEditionId: null, job: null, volumes: [part],
  }
  expect(photoBookAuthorSchema.parse(author).volumes).toEqual([part])
  expect(photoBookAuthorSchema.safeParse({ ...author, volumes: [{ ...part, photoIds: ['p1', 'p1'] }] }).success).toBe(false)
  expect(updatePhotoBookRequestSchema.safeParse({ expectedRevision: 1, volumes: [part] }).success).toBe(false)
})
