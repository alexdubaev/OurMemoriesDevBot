import copy from '../../content/ru'
import { familyCalendarDate, isBirthDateOnOrBeforeFamilyToday } from './model'

export function firstYearReminder(birth: string | null, timezone: string, now: Date) {
  if (!birth || !isBirthDateOnOrBeforeFamilyToday(birth, timezone, now)) return null
  const born = new Date(birth)
  const today = Date.parse(familyCalendarDate(timezone, now))
  // Calculate every anniversary from the original day so February never shifts March.
  for (let month = 1; month <= 12; month++) {
    const year = born.getUTCFullYear()
    const target = born.getUTCMonth() + month
    const end = new Date(Date.UTC(year, target + 1, 0)).getUTCDate()
    const date = new Date(Date.UTC(year, target, Math.min(end, born.getUTCDate())))
    const days = (date.getTime() - today) / 86_400_000
    if (days < 0) continue
    if (days > 3) return null
    const when = ['Сегодня', 'Завтра', 'Через два дня', 'Через три дня'][days]!
    const age = month === 1 ? '1 месяц' : month < 5 ? month + ' месяца' : month + ' месяцев'
    const title = month === 12 ? when + ' первый день рождения!' : when + ' малышу ' + (days ? 'исполнится ' : '') + age + '!'
    const label = date.toLocaleDateString('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long' })
    return { month, days, label, title, idea: copy.firstYear[month - 1]! }
  }
  return null
}
