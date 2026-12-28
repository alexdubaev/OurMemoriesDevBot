import { getTemplate, seriesNames, type PostcardData } from './catalog'
import { groupUrl } from './qr'

function quantity(n: number, one: string, few: string, many: string) {
  const form = new Intl.PluralRules('ru').select(n)
  return n + ' ' + (form === 'one' ? one : form === 'few' ? few : many)
}

export function monthLabel(n: number) {
  return n === 13 ? 'Первый день рождения' : quantity(n, 'месяц', 'месяца', 'месяцев')
}

export function caption(data: PostcardData) {
  const { series } = getTemplate(data.templateId)
  const { date, age, duration, month } = data
  const printedDate = date && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
    ? new Date(date).toLocaleDateString('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).replace(/\s+г\.$/, '')
    : date
  const printedAge = age && /^\d+$/.test(age) ? quantity(+age, 'год', 'года', 'лет') : age
  const occasion = data.occasion ?? (['custom', 'question', 'memory', 'welcome'].includes(series) ? '' : seriesNames[series])
  const details = [printedDate, printedAge, month ? monthLabel(month) : '', duration].filter(Boolean).join(' · ')
  return { occasion, details }
}

export function postcardText(data: PostcardData) {
  const { occasion, details } = caption(data)
  return [occasion, data.title, details, data.message, data.url && groupUrl(data.url)].filter(Boolean).join('\n')
}
