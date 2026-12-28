import { expect, test } from 'bun:test'

import { templates } from '../src/features/postcards/catalog'

test('36 selectable designs have persistent IDs across the ten families', () => {
  const counts = { birthday: 8, winter: 4, birth: 4, christening: 2, custom: 4, family: 3, memory: 3, year: 4, welcome: 2, question: 2 }
  expect(templates.map(({ id }) => id)).toEqual(Object.entries(counts).flatMap(([series, count]) =>
    Array.from({ length: count }, (_, n) => series + '-' + (n + 1))))
  expect(new Set(templates.map(({ name }) => name)).size).toBe(36)
})

import { groupUrl } from '../src/features/postcards/qr'

test('only an HTTPS event capability can leave the editor as a QR or message link', () => {
  const base = 'https://test.memoly.ru/api/v1/auth/preview?wishlist'
  const fragment = '#event=' + 'a'.repeat(43)
  expect(groupUrl(base + fragment)).toBe(base + fragment)
  for (const candidate of [
    'http://test.memoly.ru/' + fragment, 'https://example.org/' + fragment, base + '#owner=123',
    base + '#event=', base + fragment + '&name=Лёша', base + '&phone=123' + fragment,
    base + '#invite=' + 'a'.repeat(43), base + '#event=123',
  ]) expect(() => groupUrl(candidate)).toThrow('групповая ссылка')
})

import { postcardText } from '../src/features/postcards/caption'

test('plain text repeats important details with Russian dates and age forms, never the source photo', () => {
  const url = 'https://test.memoly.ru/api/v1/auth/preview?wishlist#event=' + 'x'.repeat(43)
  const data = { templateId: 'birthday-1', title: 'Пётр-Илья', date: '2028-01-18', message: 'Ждём вас!', photo: 'blob:local', url }
  for (const age of ['1 год', '2 года', '5 лет', '11 лет', '21 год', '24 года']) {
    expect(postcardText({ ...data, age: age.split(' ')[0] })).toBe(
      ['День рождения', data.title, '18 января 2028 · ' + age, data.message, url].join('\n'))
  }
  for (const [month, label] of [[1, '1 месяц'], [2, '2 месяца'], [12, '12 месяцев'], [13, 'Первый день рождения']] as const) {
    expect(postcardText({ templateId: 'year-2', title: 'Наш малыш', month })).toContain(label)
  }
})
