import { expect, test } from 'bun:test'
import type { PhotoBookAuthor } from '@web-app-demo/contracts'
import { selectionDelta, toggleIds } from '../src/features/photo-books/selection'
import { sortRecent } from '../src/features/photo-books/recent'
import { symbolTarget } from '../src/features/photo-books/warnings'

test('refresh excludes new and removed photos while retaining prior choices', () => {
  const known = new Set(['a', 'b', 'c'])
  const delta = selectionDelta(['a', 'b'], ['a', 'c', 'd'], known)
  expect(delta).toEqual({ added: ['c', 'd'], removed: ['b'], exclude: ['d', 'b'] })
  expect([...toggleIds(new Set(['c']), delta.exclude, true)]).toEqual(['c', 'd', 'b'])
  expect(selectionDelta(['a', 'c', 'd'], ['a', 'b', 'c', 'd'], known).exclude).toEqual([])
})

test('opened books come first without changing the order of other books', () => {
  const items = ['a', 'b', 'c', 'd'].map(id => ({ id }))
  expect(sortRecent(items, ['c', 'a', 'missing']).map(item => item.id)).toEqual(['c', 'a', 'b', 'd'])
  expect(items.map(item => item.id)).toEqual(['a', 'b', 'c', 'd'])
  expect(sortRecent(items, []).map(item => item.id)).toEqual(['a', 'b', 'c', 'd'])
})

test('a symbol warning resolves to an editable target on its current page', () => {
  const book = {
    content: { title: 'Книга', edits: {}, chapters: [{ id: 'chapter', stories: [
      { id: 'story', text: 'Прогулка 🦄', photos: [] },
    ] }] },
    plan: { pages: [{ lines: [{ role: 'story', targetId: 'story' }] }] },
  } as unknown as PhotoBookAuthor
  expect(symbolTarget(book, { page: 0, code: 'unsupported', symbol: '🦄' })).toEqual({ type: 'story', id: 'story' })
  expect(symbolTarget(book, { page: 1, code: 'unsupported', symbol: '🦄' })).toBeUndefined()
  expect(symbolTarget(book, { page: 0, code: 'unsupported', symbol: '🌳' })).toBeUndefined()
})
