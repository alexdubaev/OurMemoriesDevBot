import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { postcardArtworkUrl } from '../src/features/postcards/artwork'
import { templates } from '../src/features/postcards/catalog'
import { postcardText } from '../src/features/postcards/caption'
import { groupUrl } from '../src/features/postcards/qr'

test('36 selectable designs have persistent IDs across the ten families', () => {
  const counts = { birthday: 8, winter: 4, birth: 4, christening: 2, custom: 4, family: 3, memory: 3, year: 4, welcome: 2, question: 2 }
  expect(templates.map(({ id }) => id)).toEqual(Object.entries(counts).flatMap(([series, count]) =>
    Array.from({ length: count }, (_, n) => series + '-' + (n + 1))))
  expect(new Set(templates.map(({ name }) => name)).size).toBe(36)
})

test('the 22 event artworks and their covers load the same edition, other series keep their URLs', () => {
  const invitations = templates.filter(t => t.layout === 'invitation')
  expect(invitations).toHaveLength(22)
  for (const { id, series } of templates) {
    const version = ['birthday', 'winter', 'birth', 'christening', 'custom'].includes(series) ? '?art=clouds1' : ''
    expect(postcardArtworkUrl(id)).toBe('/assets/postcards/' + id + '.webp' + version)
    expect(postcardArtworkUrl(id, true)).toBe('/assets/postcards/' + id + '-small.webp' + version)
  }
})

test('only an HTTPS event capability can leave the editor as a QR or message link', () => {
  const base = 'https://test.memoly.ru/api/v1/auth/preview?wishlist'
  const fragment = '#event=' + 'a'.repeat(43)
  const prod = 'https://app.memoly.ru/wishlist'
  expect(groupUrl(base + fragment)).toBe(base + fragment)
  expect(groupUrl(prod + fragment)).toBe(prod + fragment)
  for (const candidate of [
    'http://app.memoly.ru/wishlist' + fragment, 'https://app.memoly.ru/api/v1/auth/preview?wishlist' + fragment,
    prod + '?owner=1' + fragment, prod + '#family=' + 'a'.repeat(43), prod + fragment + '&name=Лёша',
    'http://test.memoly.ru/' + fragment, 'https://example.org/' + fragment, base + '#owner=123',
    base + '#event=', base + fragment + '&name=Лёша', base + '&phone=123' + fragment,
    base + '#invite=' + 'a'.repeat(43), base + '#event=123',
  ]) expect(() => groupUrl(candidate)).toThrow('групповая ссылка')
})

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

test('print masters and lazy thumbnails are distinct local WebP files bound to the asset manifest', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../assets/manifest.json', import.meta.url), 'utf8')) as {
    items: { path: string, width: number, height: number, bytes: number, sha256: string }[]
  }
  const seen = new Set<string>()
  for (const { id } of templates) {
    for (const [suffix, width, maxKiB] of [['', 1100, 240], ['-small', 304, 28]] as const) {
      const path = 'assets/postcards/' + id + suffix + '.webp'
      const matches = manifest.items.filter((item) => item.path === path)
      expect(matches).toHaveLength(1)
      const bytes = readFileSync(new URL('../public/' + path, import.meta.url))
      expect(bytes.toString('ascii', 8, 12)).toBe('WEBP')
      expect(bytes.byteLength).toBeLessThanOrEqual(maxKiB * 1024)
      expect(matches[0].width).toBe(width)
      expect(Math.abs(matches[0].height - width * 1.25)).toBeLessThanOrEqual(2)
      expect(matches[0].bytes).toBe(bytes.byteLength)
      const digest = createHash('sha256').update(bytes).digest('hex')
      expect(matches[0].sha256).toBe(digest)
      seen.add(digest)
    }
  }
  expect(seen.size).toBe(72)
})
