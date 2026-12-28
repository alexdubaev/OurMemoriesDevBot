import { expect, test } from 'bun:test'
import { legacyIds, prompts, type Season } from './question-catalog'
import { eligible, pickPrompt, questionContext } from './question-picker'

test('calendar uses local date, including month ends and a leap birthday', () => {
  const december = new Date('2026-12-28T10:00:00Z')
  expect(questionContext(december, 'Australia/Sydney', null).season).toBe('summer')
  expect(questionContext(december, 'America/Sao_Paulo', null).season).toBe('summer')
  expect(questionContext(december, 'Pacific/Kiritimati', null).season).toBe('winter')
  expect(questionContext(december, 'UTC', null).season).toBe('winter')
  const birth = new Date('2024-02-29')
  const instant = new Date('2025-02-28T22:30:00Z')
  expect(questionContext(instant, 'Europe/Moscow', birth)).toEqual({ months: 12, season: 'spring' })
  expect(questionContext(instant, 'America/Los_Angeles', birth)).toEqual({ months: 12, season: 'winter' })
  expect(questionContext(new Date('2025-02-27'), 'UTC', birth).months).toBe(11)
  expect(questionContext(new Date('2025-05-31T23:59:59Z'), 'Asia/Tokyo', null)).toEqual({ months: null, season: 'summer' })
  expect(questionContext(new Date('2023-10-01'), 'UTC', birth)).toEqual({ months: null, season: 'autumn' })
})

test('the catalog is unique and covers every month through age seventeen', () => {
  expect(prompts.slice(0, 12).map(p => p.id)).toEqual(legacyIds)
  expect(new Set(prompts.map(p => p.id)).size).toBe(30)
  expect(new Set(prompts.map(p => p.text.toLowerCase().replace(/[^а-яё]/g, ''))).size).toBe(prompts.length)
  expect(new Set(prompts.map(p => p.hint)).size).toBe(30)
  expect(prompts.every(p => p.hint.length >= 40 && p.hint.length <= 180)).toBe(true)
  expect(prompts.every(p => p.text.endsWith('?') && p.text.length <= 120)).toBe(true)
  for (let months = 0; months < 216; months++) {
    const first = pickPrompt([], { months, season: 'winter' })!
    expect(first.until).not.toBeNull()
    expect(first.min <= months && first.until! > months).toBe(true)
  }
})

test('skip, season changes and growing up never recycle a delivered id', () => {
  const seasons: Season[] = ['winter', 'spring', 'summer', 'autumn']
  const history: string[] = []
  for (const months of [null, 0, 5, 15, 26, 42, 63, 90, 130, 170]) {
    for (const season of seasons) {
      const context = { months, season }
      let next
      while ((next = pickPrompt(history, context))) {
        expect(eligible(next, context)).toBe(true)
        if (months === null) expect(next.until).toBeNull()
        if (next.season) expect(next.season).toBe(season)
        expect(history.includes(next.id)).toBe(false)
        history.push(next.id)
      }
      expect(pickPrompt(history, context)).toBeUndefined()
    }
  }
  expect(history).toHaveLength(prompts.length)
})

test('first turns mix age, everyday life and season', () => {
  for (const months of [0, 8, 24, 36, 80, 120, 171]) {
    const context = { months, season: 'summer' as const }
    const a = pickPrompt([], context)!
    const b = pickPrompt([a.id], context)!
    const c = pickPrompt([a.id, b.id], context)!
    expect(b.until).toBeNull()
    expect(b.season).toBeNull()
    expect(c.season).toBe('summer')
    expect(a.topic).not.toBe(b.topic)
    expect(b.topic).not.toBe(c.topic)
  }
})
