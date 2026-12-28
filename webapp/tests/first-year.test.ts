import { expect, test } from 'bun:test'
import { firstYearReminder } from '../src/features/family/first-year'

test('first year reminder uses the family date from three days ahead through the day itself', () => {
  const utc = (day: string) => firstYearReminder('2026-10-31', 'UTC', new Date(day))
  expect(utc('2026-12-27')).toBeNull()
  expect(utc('2026-12-28')).toMatchObject({ month: 2, days: 3, label: '31 декабря', title: 'Через три дня малышу исполнится 2 месяца!' })
  expect(utc('2026-12-31')?.title).toBe('Сегодня малышу 2 месяца!')
  expect(utc('2027-01-01')).toBeNull()
  const t = new Date('2026-12-27T21:15:00Z')
  expect(firstYearReminder('2026-10-31', 'Europe/Moscow', t)?.days).toBe(3)
  expect(firstYearReminder('2026-10-31', 'America/New_York', t)).toBeNull()
})

test('short months and leap birthdays do not move later anniversaries', () => {
  const day = (birth: string, now: string) => firstYearReminder(birth, 'UTC', new Date(now))
  expect(day('2025-01-31', '2025-02-27')?.title).toBe('Завтра малышу исполнится 1 месяц!')
  expect(day('2025-01-31', '2025-03-28')?.days).toBe(3)
  expect(day('2024-01-31', '2024-02-29')?.days).toBe(0)
  expect(day('2024-02-29', '2025-02-28')?.title).toBe('Сегодня первый день рождения!')
  expect(day('2024-02-29', '2025-03-29')).toBeNull()
  expect(day('2025-02-29', '2025-03-28')).toBeNull()
  expect(day('2025-06-30', '2025-06-28')).toBeNull()
  expect(firstYearReminder(null, 'UTC', new Date())).toBeNull()
})

test('each of the twelve monthly dates has its own photo idea', () => {
  const ideas = new Set<string>()
  for (let month = 1; month <= 12; month++) {
    const item = firstYearReminder('2025-01-14', 'UTC', new Date(Date.UTC(2025, month, 14)))
    expect(item?.month).toBe(month)
    expect(item?.idea).toBeTruthy()
    ideas.add(item!.idea)
  }
  expect(ideas.size).toBe(12)
})
