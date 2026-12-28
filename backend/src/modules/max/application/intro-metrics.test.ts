import { expect, test } from 'bun:test'
import { summarizeIntroduction } from './intro-metrics'

test('activation excludes demos, counts distinct parents and measures first display rather than retries', () => {
  const events = [
    ['a', 'start', 0], ['a', 'dialogue', 1], ['a', 'first', 58], ['a', 'card', 60], ['a', 'card', 85],
    ['b', 'start', 0], ['b', 'dialogue', 2], ['b', 'first', 86], ['b', 'card', 90],
    ['c', 'start', 0], ['c', 'skip', 12], ['d', 'demo', 1], ['d', 'accepted', 2],
  ] as const
  const report = summarizeIntroduction(events.map(([actor, event, seconds]) => ({
    actor, event, source: event === 'demo' ? 'demo' : event === 'accepted' ? 'invite' : 'ordinary',
    at: new Date(seconds * 1000),
  })))
  expect(report).toMatchObject({ parents: 3, conversion: 2 / 3, medianSeconds: 75, p90Seconds: 90 })
})
