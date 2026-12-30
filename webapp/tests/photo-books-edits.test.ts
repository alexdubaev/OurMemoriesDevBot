import { expect, test } from 'bun:test'
import { photoBookSelectionSchema } from '@web-app-demo/contracts'
import { affectedPages, retainedEdits } from '../src/features/photo-books/selection'

const selection = photoBookSelectionSchema.parse({
  selectionId: '606492a3-2978-429e-8ee2-c04983cbcae9', timezone: 'UTC', expiresAt: '2027-01-01T00:00:00Z',
  source: { source: 'feed', from: '2026-09-01', to: '2026-09-30' }, title: 'Осень', coverId: 'a',
  photoCount: 3, storyCount: 2, nextCursor: null,
  chapters: [{ id: 'one', stories: [
    { id: 'forest', photos: [{ id: 'a' }, { id: 'b' }] }, { id: 'walk', photos: [{ id: 'c' }] },
  ] }],
})

test('a volume keeps its own edits and explicitly reselected photos become visible', () => {
  const edits = {
    title: 'Наша осень', removedIds: ['b'], coverId: 'c',
    chapters: [{ id: 'one', storyOrder: ['walk', 'forest'] }],
    stories: [{ id: 'forest', text: 'В лесу', photoOrder: ['b', 'a'] }, { id: 'walk', hidden: true }],
    photos: [{ id: 'a', caption: 'С мамой' }, { id: 'c', scale: .7 }],
  }
  const kept = retainedEdits(edits, selection, ['a', 'b'])
  expect(kept).toMatchObject({
    title: 'Наша осень', removedIds: [], coverId: null,
    chapters: [{ id: 'one', storyOrder: ['forest'] }],
    stories: [{ id: 'forest', text: 'В лесу', photoOrder: ['b', 'a'] }],
    photos: [{ id: 'a', caption: 'С мамой' }],
  })
  expect(retainedEdits(edits, selection, ['c']).photos).toEqual([{ id: 'c', scale: .7 }])
})

test('review identifies the cover and changed manual composition but not unrelated pages', () => {
  const edits = { coverId: 'b', photos: [{ id: 'b', caption: 'С мамой' }], stories: [{ id: 'forest', layout: 'pair' as const }] }
  const pages = ['b', 'a', 'b', 'c'].map((photoId, number) => ({
    number, storyId: number === 3 ? 'walk' : number ? 'forest' : undefined,
    frames: [{ photoId }], lines: [],
  }))
  expect(affectedPages(edits, selection, ['a', 'b', 'c'], pages)).toEqual([])
  expect(affectedPages(edits, selection, ['a', 'c'], pages)).toEqual([0, 1, 2])
  expect(affectedPages({}, selection, ['c'], pages)).toEqual([])
  expect(affectedPages({ photos: edits.photos }, selection, ['a', 'c'], pages)).toEqual([2])
})
