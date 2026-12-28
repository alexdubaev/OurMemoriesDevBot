import { familyCalendarDate, isBirthDateOnOrBeforeFamilyToday } from './model'

const photoIdeas = [
  'Снимите крошечную ладошку в своей руке. Через год можно повторить этот кадр и сравнить снимки.',
  'Подберите любимый наряд и светлое место у окна. Сделайте портрет малыша, чтобы запомнить, каким он был в два месяца.',
  'Попросите близкого человека сфотографировать вас с малышом на руках. Пусть в альбоме будет видно, как вы смотрите друг на друга.',
  'Сделайте несколько портретов подряд. На одном снимке может остаться смешная гримаса, на другом — улыбка.',
  'Выберите игрушку, которая сейчас нравится малышу. Сфотографируйте их вместе и подпишите, как её зовут.',
  'Найдите фотографию из первого месяца и повторите её с того же ракурса. Получится пара снимков к полугодию.',
  'Поймайте в кадре одно из любимых занятий малыша. Добавьте пару слов о том, что его так увлекло.',
  'Возьмите на прогулку камеру или телефон. Снимите малыша в месте, куда вы сейчас ходите чаще всего.',
  'Устройте маленькую семейную фотосессию. Поставьте таймер, чтобы в кадр попал и тот, кто обычно фотографирует.',
  'Сфотографируйте малыша за игрой. Оставьте в кадре любимые вещи, по которым потом узнаете это время.',
  'Выберите для портрета что-нибудь из первых вещичек малыша. Подпишите, когда он ещё в них помещался.',
  'Подберите любимый снимок из каждого месяца. В день рождения добавьте общий семейный портрет — получится история первого года.',
]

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
    return { month, days, label, title, idea: photoIdeas[month - 1]! }
  }
  return null
}
