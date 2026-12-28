import { afterEach, expect, setSystemTime, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MaxCapture } from '../src/features/family/MaxCapture'

afterEach(() => setSystemTime())

function greeting(birth: string | null, now: string, timezone = 'UTC') {
  setSystemTime(new Date(now))
  const unexpected = () => { throw new Error('Unexpected interaction') }
  return renderToStaticMarkup(<MaxCapture send={unexpected} lock={unexpected} transport={{ raw: unexpected, request: unexpected }}
    state={{ phase: 'memory', turn: 'turn', familyId: 'family', childId: 'child', first: true,
      reminders: false, reminderDue: false, remindersAvailable: false,
      families: [{ id: 'family', name: 'Семья', timezone, owner: true, full: true,
        children: [{ id: 'child', name: 'Миша', birth }] }] }} />)
}

test('MAX greeting uses the family calendar day and omits the age for a skipped date', () => {
  const midnight = '2026-12-27T21:00:00Z'
  expect(greeting('2023-01-18', midnight, 'Europe/Moscow')).toContain('Миша · 3 года, 11 месяцев и 10 дней</h1>')
  expect(greeting('2023-01-18', midnight, 'America/New_York')).toContain('Миша · 3 года, 11 месяцев и 9 дней</h1>')
  expect(greeting(null, midnight)).toContain('Миша</h1>')
})

test('MAX counts short-month anniversaries without shifting later months', () => {
  expect(greeting('2025-01-31', '2025-02-28')).toContain('Миша · 1 месяц</h1>')
  expect(greeting('2025-01-31', '2025-03-01')).toContain('Миша · 1 месяц и 1 день</h1>')
  expect(greeting('2025-01-31', '2025-03-30')).toContain('Миша · 1 месяц и 30 дней</h1>')
  expect(greeting('2025-01-31', '2025-03-31')).toContain('Миша · 2 месяца</h1>')
  expect(greeting('2024-02-29', '2025-02-28')).toContain('Миша · 1 год</h1>')
  expect(greeting('2024-02-29', '2025-03-02')).toContain('Миша · 1 год и 2 дня</h1>')
  expect(greeting('2024-02-29', '2024-02-29')).toContain('Миша · 0 дней</h1>')
  expect(greeting('2024-02-29', '2024-02-28')).toContain('Миша</h1>')
})
