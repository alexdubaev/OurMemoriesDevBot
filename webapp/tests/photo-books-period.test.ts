import { expect, test } from 'bun:test'
import { fiveMonths } from '../src/features/photo-books/scope'

test('five months uses the family calendar across New Year and a DST transition', () => {
  // Both instants fall just after midnight in Berlin, but on the previous UTC day.
  expect(fiveMonths('Europe/Berlin', new Date('2026-12-16T23:15:00Z')))
    .toEqual({ from: '2026-08-01', to: '2026-12-17' })
  expect(fiveMonths('Europe/Berlin', new Date('2027-01-01T23:15:00Z')))
    .toEqual({ from: '2026-09-01', to: '2027-01-02' })
  expect(fiveMonths('America/New_York', new Date('2027-01-01T23:15:00Z')))
    .toEqual({ from: '2026-09-01', to: '2027-01-01' })
})
