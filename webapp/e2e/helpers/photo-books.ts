import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { assertE2eDatabaseConfiguration } from '../env'
import { registerVolumeRegression } from './photo-book-volumes'
type AlbumFixtures = {
  signedInitData: () => string
  solidPng: (r: number, g: number, b: number, width: number, height: number) => Buffer
  uploadAvatar: (page: Page, headers: Record<string, string>, familyId: string) => Promise<string>
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const story = 'Вот это мы сегодня были в лесу'
const feedStory = story + ' 🤣💅🥰🥹🍁'

// The verification server intentionally has no scheduler. Run the same one-shot
// job as the production worker with only the test DB and the E2E storage root.
function drain() {
  const database = process.env.TEST_DATABASE_URL
  if (!database || database !== process.env.DATABASE_URL) {
    throw new Error('Photo books require a dedicated loopback test database')
  }
  assertE2eDatabaseConfiguration(database, database, true)
  const webapp = fileURLToPath(new URL('../../', import.meta.url))
  execFileSync('bun', ['--no-env-file', 'src/cron.ts', 'outbox:drain'], {
    cwd: resolve(webapp, '../backend'), timeout: 90_000, windowsHide: true,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      NODE_ENV: 'test', DATABASE_URL: database, TEST_DATABASE_URL: database, JWT_SECRET: randomUUID(),
      PRIVATE_STORAGE_DRIVER: 'filesystem', PRIVATE_STORAGE_LOCAL_ROOT: resolve(webapp, 'e2e/.artifacts/storage'),
    },
  })
}

async function reopen(page: Page) {
  await page.reload()
  await enterFamily(page)
}

async function enterFamily(page: Page) {
  const nav = page.getByTestId('bottom-navigation')
  const family = page.locator('.family-hub-card')
  await expect(nav.or(family).first()).toBeVisible()
  if (await family.isVisible()) await family.click()
  await expect(nav).toBeVisible()
}

async function hostShell(page: Page, host: 'max' | 'telegram', initData: string) {
  await page.addInitScript(({ host, initData }) => {
    const handlers = new Set<() => void>()
    const BackButton = {
      show() {}, hide() {},
      onClick(handler: () => void) { handlers.add(handler) },
      offClick(handler: () => void) { handlers.delete(handler) },
    }
    Object.assign(window, { __bookBack: () => [...handlers].at(-1)?.() })
    const app = { initData, version: '8.0', platform: 'android', ready() {}, BackButton }
    if (host === 'max') Object.defineProperty(window, 'WebApp', { configurable: true, value: app })
    else Object.defineProperty(window, 'Telegram', { configurable: true, value: { WebApp: app } })
  }, { host, initData })
}

async function hostBack(page: Page, title: string) {
  await page.evaluate(() => (window as unknown as { __bookBack: () => void }).__bookBack())
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, title)).toHaveCount(1)
}

async function seed(page: Page, fixtures: AlbumFixtures, feed: boolean) {
  await page.setViewportSize({ width: 390, height: 844 })
  await hostShell(page, 'max', fixtures.signedInitData())
  const exchange = page.waitForResponse(r => r.url().endsWith('/api/v1/auth/max') && r.request().method() === 'POST')
  await page.goto('/')
  const { accessToken } = await (await exchange).json() as { accessToken: string }
  const headers = { Authorization: `Bearer ${accessToken}` }
  await button(page, 'Продолжить').click()
  const created = page.waitForResponse(r => r.url().endsWith('/api/v1/families') && r.request().method() === 'POST')
  await page.getByRole('button', { name: /Создать свою семью/ }).click()
  const { family: { id } } = await (await created).json() as { family: { id: string } }
  await expect(page.getByTestId('bottom-navigation')).toBeVisible()
  const root = `/api/v1/families/${id}`
  const avatarMediaId = await fixtures.uploadAvatar(page, headers, id)
  const profile = await page.request.put(root + '/child', { headers, data: {
    name: 'Алиса', birthDate: '2024-01-01', sex: 'girl', avatarMediaId,
    avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null,
  } })
  expect(profile.status()).toBe(200)
  const images = [fixtures.solidPng(48, 113, 79, 1200, 900), fixtures.solidPng(148, 88, 52, 900, 1200), fixtures.solidPng(225, 175, 101, 1000, 1000)]
  if (feed) {
    const { children } = await (await page.request.get(root, { headers: { ...headers, 'X-Memoly-Children': '1' } })).json()
    const mediaIds: string[] = []
    for (const data of images) {
      const reserve = await page.request.post(root + '/uploads', { headers, data: {
        purpose: 'memory', kind: 'photo', contentType: 'image/png', byteSize: data.byteLength,
      } })
      expect(reserve.status()).toBe(201)
      const { upload, assetId } = await reserve.json()
      expect((await page.request.put(upload.url, { headers: upload.headers, data })).status()).toBe(200)
      expect((await page.request.post(root + '/uploads/' + upload.uploadId + '/finalize', { headers })).status()).toBe(200)
      mediaIds.push(assetId)
    }
    const memory = await page.request.post(root + '/memories', {
      headers: { ...headers, 'Idempotency-Key': randomUUID(), 'X-Memoly-Children': '1' },
      data: { kind: 'photo', childIds: [children[0].id], mediaIds, body: feedStory, occurredAt: new Date().toISOString() },
    })
    expect(memory.status()).toBe(201)
  }
  drain()
  await reopen(page)
  return images
}

async function build(page: Page, source: 'feed' | 'album') {
  await expect(button(page, 'Изменить выбор фотографий').locator('img')).toHaveCount(3)
  const pending = page.waitForResponse(r => r.url().endsWith('/photo-books') && r.request().method() === 'POST')
  await button(page, 'Собрать книгу').click()
  const response = await pending
  expect(response.status()).toBe(201)
  const book = await response.json()
  expect(book.source.source).toBe(source)
  expect(book.content.theme).toBe('minimal')
  expect(book.job).toMatchObject({ kind: 'preview', state: 'queued', total: 3 })
  await expect(page.getByText('Собираем книгу…')).toBeVisible()
  if (source === 'album') {
    // The preview must finish even after the tab is reloaded.
    await reopen(page)
    await button(page, 'Альбомы').click()
    await page.getByRole('tab', { name: 'Фотокниги' }).click()
    await expect(button(page, book.title)).toHaveCount(1)
    drain()
    await expect(button(page, book.title).locator('img')).toBeVisible({ timeout: 30_000 })
    await button(page, book.title).click()
    await expect(page.locator('.book-spread[data-studio=true]')).toBeVisible()
    await button(page, 'Настройки книги').click()
    await button(page, 'Просмотр').click()
  } else drain()
  await expect(button(page, 'Скачать PDF')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('dialog').getByRole('img')).toBeVisible()
  return book.title as string
}

async function download(page: Page, title: string, file: string, cached = false) {
  const response = page.waitForResponse(r => r.url().endsWith('/jobs') && r.request().method() === 'POST')
  const artifact = page.waitForResponse(r => r.url().includes('/artifacts/') && r.headers()['content-type'] === 'application/pdf')
  const saved = page.waitForEvent('download', { timeout: 60_000 })
  await button(page, 'Скачать PDF').click()
  const job = await (await response).json()
  expect(job).toMatchObject({ kind: 'pdf', state: cached ? 'ready' : 'queued' })
  if (!cached) drain()
  expect((await artifact).headers()['cache-control']).toContain('no-store')
  const pdf = await saved
  expect(pdf.suggestedFilename()).toBe(title.replace(/\.$/, '') + '.pdf')
  expect(await pdf.failure()).toBeNull()
  await pdf.saveAs(file)
  const bytes = readFileSync(file)
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-')
  expect(bytes.subarray(-24).toString()).toContain('%%EOF')
  const raw = bytes.toString('latin1')
  expect(raw.includes('Exif\0\0') || /\/api\/v1\/|\/EmbeddedFiles|\/JavaScript/.test(raw)).toBe(false)
  await expect(button(page, 'Скачать PDF')).toBeEnabled()
  return bytes
}

function liveScenarios(fixtures: AlbumFixtures) {
  test('live feed builds a five-month book and downloads the new PDF after editing', async ({ page }, info) => {
    test.setTimeout(180_000)
    await seed(page, fixtures, true)
    await button(page, 'Лента').click()
    await expect(page.getByText(feedStory, { exact: true }).first()).toBeVisible()
    await button(page, 'Меню memoLy').click()
    await page.getByRole('menuitem', { name: 'Создать книгу' }).click()
    await button(page, '5 месяцев').click()
    const title = await build(page, 'feed')
    await expect(page.getByText(/В PDF эмодзи одноцветные/)).toBeVisible()
    await expect(button(page, 'Заменить знак')).toHaveCount(0)
    const image = page.getByRole('dialog').getByRole('img')
    const captions: string[] = []
    for (let i = 0; i < 5; i++) {
      if (i) await button(page, 'Следующая страница').click()
      if (i) await expect(image).toHaveAttribute('alt', new RegExp('^Страница ' + i))
      else await expect(image).toHaveAttribute('alt', title)
      captions.push(await image.getAttribute('alt') ?? '')
    }
    await expect(button(page, 'Следующая страница')).toBeDisabled()
    expect(captions.filter(text => text.includes(feedStory))).toHaveLength(1)
    const original = await download(page, title, info.outputPath('feed.pdf'))
    const second = await download(page, title, info.outputPath('repeat.pdf'), true)
    expect(original.equals(second)).toBe(true)
    await button(page, 'Меню книги').click()
    await button(page, 'Показать семье').click()
    const sharing = page.waitForResponse(r => r.url().endsWith('/sharing') && r.request().method() === 'PUT')
    await button(page, 'Показать семье').click()
    const { sharedEditionId } = await (await sharing).json()
    expect(sharedEditionId).toBeTruthy()
    await button(page, 'Меню книги').click()
    await button(page, 'Подготовить к печати').click()
    await expect(page.getByText(/^Пробный макет/)).toBeVisible()
    await expect(page.getByText(/будет пустая страница для печати/)).toBeVisible()
    const back = page.getByRole('img', { name: 'Задняя обложка' })
    const front = page.getByRole('img', { name: 'Передняя обложка' })
    await expect(back).toBeVisible()
    await expect(front).toBeVisible()
    const first = (await back.boundingBox())!
    const last = (await front.boundingBox())!
    expect((last.x - first.x - first.width) / first.width).toBeCloseTo(8 / 200, 2)
    await button(page, 'Назад').click()
    await button(page, 'Изменить').click()
    await button(page, 'Настройки книги').click()
    await button(page, 'Оформление').click()
    await expect(button(page, 'Минимализм')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Семейная классика')).toHaveAttribute('aria-pressed', 'false')
    await button(page, 'Подписи').click()
    const text = page.getByRole('checkbox', { name: 'Текст', exact: true })
    await button(page, 'Предыдущая страница').click()
    await expect(image).toHaveAttribute('alt', /Вот это мы сегодня были в лесу/)
    for (const checked of [false, true]) {
      const save = page.waitForResponse(r => r.url().includes('/photo-books/') && r.request().method() === 'PATCH')
      await text.setChecked(checked)
      await expect(page.getByRole('checkbox', { name: 'Даты', exact: true })).toBeChecked()
      expect((await save).status()).toBe(200)
      const live = page.locator('.book-draft')
      await expect(live).toBeVisible()
      await expect(live).toContainText('года')
      expect((await live.textContent())?.includes(story)).toBe(checked)
      drain()
      await expect(image).toHaveAttribute('alt', /года/)
      expect((await image.getAttribute('alt'))?.includes(story)).toBe(checked)
    }
    await button(page, 'Фото').click()
    await button(page, 'Фото 1').click()
    const changed = page.waitForResponse(r => r.url().includes('/photo-books/') && r.request().method() === 'PATCH')
    await page.getByRole('textbox', { name: 'Подпись к фото', exact: true }).fill('Лес после дождя')
    const revision = await changed
    expect(revision.status()).toBe(200)
    expect(await revision.json()).toMatchObject({ sharedEditionId, job: { state: 'queued' } })
    await expect(page.locator('.book-draft')).toContainText('Лес после дождя')
    await expect(page.locator('.book-draft img')).toBeVisible()
    drain()
    await expect(image).toHaveAttribute('alt', /Лес после дождя/, { timeout: 30_000 })
    await button(page, 'Назад').click()
    await expect(button(page, 'Скачать PDF')).toBeVisible()
    const updated = await download(page, title, info.outputPath('edited.pdf'))
    expect(updated.equals(original)).toBe(false)
    await button(page, 'Назад').click()
    await expect(page.getByText(feedStory, { exact: true }).first()).toBeVisible()
    await button(page, 'Альбомы').click()
    await page.getByRole('tab', { name: 'Фотокниги' }).click()
    await expect(button(page, title)).toHaveCount(1)
  })

  test('live First Year builds a book from a filled month and downloads the PDF', async ({ page }, info) => {
    test.setTimeout(180_000)
    const images = await seed(page, fixtures, false)
    await button(page, 'Альбомы').click()
    await page.locator('.albums-heading').getByRole('button', { name: 'Создать альбом' }).click()
    await page.getByRole('button', { name: /Первый год/ }).click()
    await page.getByLabel('Название альбома').fill('Первый год Алисы')
    await button(page, 'Создать').click()
    await button(page, 'Нам 1 месяц').click()
    await button(page, 'Добавить фотографии').click()
    await button(page, 'С устройства').click()
    await page.getByLabel('Выбрать фотографии с устройства').setInputFiles(images.map((buffer, i) => ({
      name: `memory-${i}.png`, mimeType: 'image/png', buffer,
    })))
    await button(page, 'Вернуться к месяцу').click({ timeout: 90_000 })
    await expect(page.locator('[data-month-photo]')).toHaveCount(3)
    await button(page, '‹ Назад').click()
    await page.getByLabel('Меню альбома', { exact: true }).click()
    await button(page, 'Создать книгу').click()
    const title = await build(page, 'album')
    expect(title).toBe('Первый год Алисы')
    const pdf = await download(page, title, info.outputPath('first-year.pdf'))
    await hostBack(page, title)

    // As in the MAX family audit, keep the already authenticated test session.
    // The Telegram shell supplies host capabilities only. No provider exchange.
    const context = page.context()
    await page.close()
    for (const host of ['telegram', 'browser'] as const) {
      const surface = await context.newPage()
      await surface.setViewportSize({ width: 390, height: 844 })
      let exchanges = 0
      surface.on('request', request => { if (request.url().endsWith('/api/v1/auth/telegram')) exchanges++ })
      if (host === 'telegram') await hostShell(surface, 'telegram', 'synthetic-host-surface-not-used-for-auth')
      await surface.goto('/')
      await enterFamily(surface)
      await button(surface, 'Альбомы').click()
      await surface.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(surface, title).click()
      await expect(surface.locator('.book-spread[data-studio=true]')).toBeVisible()
      await button(surface, 'Настройки книги').click()
      await button(surface, 'Просмотр').click()
      await expect(button(surface, 'Скачать PDF')).toBeVisible()
      const copy = await download(surface, title, info.outputPath(host + '.pdf'), true)
      expect(copy.equals(pdf)).toBe(true)
      if (host === 'telegram') await hostBack(surface, title)
      else {
        await button(surface, 'Назад').click()
        await expect(button(surface, title)).toHaveCount(1)
      }
      expect(exchanges).toBe(0)
      await surface.close()
    }
  })
}

async function openFeed(page: Page, query = '', books = 0) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/selected-family-app.harness.html?albums=8&feedPhotos&books=' + books + query)
  const welcome = page.getByRole('button', { name: 'Продолжить', exact: true })
  const menu = page.getByRole('button', { name: 'Меню memoLy' })
  await expect(welcome.or(menu).first()).toBeVisible()
  if (await welcome.isVisible()) await welcome.click()
  await expect(menu).toBeVisible()
}

export function registerPhotoBookScenarios(fixtures: AlbumFixtures) {
  test.describe('Photo books', () => {
    liveScenarios(fixtures)
    registerVolumeRegression()
    test('B15 refreshes a conflicting selection without adding new or removed photos', async ({ page }) => {
      await openFeed(page, '&sourceConflict')
      await button(page, 'Меню memoLy').click()
      await page.getByRole('menuitem', { name: 'Создать книгу' }).click()
      await button(page, 'Изменить выбор фотографий').click()
      await button(page, 'Фото 2').click()
      await button(page, 'Готово').click()
      await button(page, 'Собрать книгу').click()
      await expect(page.getByText('Отбор обновлён. Новых фото — 1, вне отбора — 1')).toBeVisible()
      const posts = () => page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string; path: string; body?: { excludedIds?: string[] } }[]
      }).__bookEvents.filter(e => e.method === 'POST' && e.path.endsWith('/photo-books')).map(e => e.body))
      expect(await posts()).toHaveLength(1)
      await button(page, 'Изменить выбор фотографий').click()
      await expect(button(page, 'Фото 1')).toHaveAttribute('aria-pressed', 'false')
      await expect(button(page, 'Фото 2')).toHaveAttribute('aria-pressed', 'true')
      await expect(button(page, 'Фото 3')).toHaveAttribute('aria-pressed', 'false')
      await button(page, 'Готово').click()
      await button(page, 'Собрать книгу').click()
      await expect(button(page, 'Скачать PDF')).toBeVisible()
      expect((await posts())[1]?.excludedIds).toEqual(expect.arrayContaining(['forest-2', 'forest-4']))
    })
    test('B14 changing the period or choosing another album selects the requested photos', async ({ page }) => {
      await openFeed(page)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Создать книгу').click()
      await button(page, 'Из ленты').click()
      await expect(button(page, 'Изменить выбор фотографий').locator('img')).toHaveCount(3)
      await button(page, 'Изменить выбор фотографий').click()
      await button(page, 'Фото 2').click()
      await button(page, 'Готово').click()
      await page.getByLabel('Начало периода').fill('2026-09-16')
      await expect(page.getByText('Отбор обновлён. Новых фото — 0, вне отбора — 2')).toBeVisible()
      await expect(button(page, 'Изменить выбор фотографий').locator('img')).toHaveCount(1)
      await page.getByLabel('Начало периода').fill('2026-09-15')
      await expect(page.getByText('Отбор обновлён. Новых фото — 2, вне отбора — 0')).toBeVisible()
      await expect(button(page, 'Изменить выбор фотографий').locator('img')).toHaveCount(2)
      await button(page, 'Изменить выбор фотографий').click()
      for (const [name, selected] of [['Фото 1', 'true'], ['Фото 2', 'false'], ['Фото 3', 'true']])
        await expect(button(page, name!)).toHaveAttribute('aria-pressed', selected!)
      await button(page, 'Готово').click()
      await button(page, 'Назад').click()
      await button(page, 'Из альбома').click()
      await button(page, 'Первый год Алисы').click()
      await expect(button(page, 'Изменить выбор фотографий').locator('img')).toHaveCount(3)
      await button(page, 'Назад').click()
      await button(page, 'Из альбома').click()
      await button(page, 'Первые открытия').click()
      await expect(button(page, 'Изменить выбор фотографий').locator('img')).toHaveCount(2)
    })
    test('B27 shows the specific unsupported symbol and opens its text before export', async ({ page }) => {
      await openFeed(page, '&symbol', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.getByText(/Не удаётся напечатать «字»/)).toBeVisible()
      await expect(button(page, 'Заменить знак')).toHaveCount(1)
      await expect(page.getByText(/Всего замечаний к тексту — 12/)).toBeVisible()
      await button(page, 'Заменить знак').click()
      await expect(page.getByRole('textbox', { name: 'Рассказ' })).toHaveValue(/字/)
      await expect(page.getByRole('dialog')).not.toContainText('Скачать PDF')
      expect(await page.evaluate(() => (window as unknown as {
        __bookEvents: { path: string }[]
      }).__bookEvents.filter(e => e.path.endsWith('/jobs')).length)).toBe(0)
    })
    test('recently opened books stay first after closing and remounting the reader and shelf', async ({ page }) => {
      await openFeed(page, '&distinct', 2)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Книга 2').click()
      await expect(button(page, 'PDF для печати')).toBeVisible()
      await button(page, 'Назад').click()
      await page.getByRole('tab', { name: 'Альбомы' }).click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await expect(page.locator('.book-cover')).toHaveCount(2)
      expect(await page.locator('.book-cover').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label'))))
        .toEqual(['Книга 2', 'Книга 1'])
      await button(page, 'Книга 1').click()
      await button(page, 'Назад').click()
      await expect(page.locator('.book-cover')).toHaveCount(2)
      expect(await page.locator('.book-cover').evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label'))))
        .toEqual(['Книга 1', 'Книга 2'])
    })
    test('the cover menu confirms removal of only the selected book and lets the author cancel', async ({ page }) => {
      await openFeed(page, '&distinct', 2)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      const menu = button(page, 'Меню книги «Книга 2»')
      const remove = page.getByRole('menuitem', { name: 'Удалить книгу' })
      await expect(menu).toHaveCSS('width', '44px')
      await expect(menu).toHaveCSS('height', '44px')
      await menu.click()
      await remove.click()
      await expect(page.getByRole('heading', { name: 'Удалить книгу «Книга 2»?' })).toBeVisible()
      await button(page, 'Отмена').click()
      await expect(page.locator('.book-cover')).toHaveCount(2)
      await menu.click()
      await remove.click()
      await button(page, 'Удалить книгу').click()
      await expect(button(page, 'Книга 1')).toBeVisible()
      await expect(button(page, 'Книга 2')).toHaveCount(0)
    })
    test('a shared page exposes printed text and releases its Blob when showing is revoked', async ({ page }) => {
      await openFeed(page, '&viewer', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await expect(button(page, 'Осенняя прогулка')).toBeVisible()
      await expect(page.getByRole('button', { name: /^Меню книги/ })).toHaveCount(0)
      await button(page, 'Осенняя прогулка').click()
      for (let i = 0; i < 3; i++) await button(page, 'Следующая страница').click()
      const image = page.getByRole('dialog').getByRole('img', { name: new RegExp(story) })
      await expect(image).toBeVisible()
      const url = await image.getAttribute('src')
      expect(url).toMatch(/^blob:/)
      await page.evaluate(() => {
        (window as unknown as { __revokeBook: () => void }).__revokeBook()
        window.dispatchEvent(new Event('focus'))
      })
      await expect(page.getByText(/Книга или некоторые фото больше недоступны/)).toBeVisible()
      await expect(page.getByRole('dialog').locator('img')).toHaveCount(0)
      await expect(page.getByRole('dialog')).not.toContainText(story)
      await expect.poll(() => page.evaluate(value => (window as unknown as {
        __selectedFamilyIsBlobLive: (value: string) => boolean
      }).__selectedFamilyIsBlobLive(value), url!)).toBe(false)
      await button(page, 'Назад').click()
      await expect(button(page, 'Осенняя прогулка')).toHaveCount(0)
    })

    test('a saved feed draft reflows every opening around a panorama and shows one back cover', async ({ page }) => {
      await openFeed(page, '&studio&beforePanorama', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      const current = page.locator('.book-spread .book-page')
      const next = button(page, 'Следующая страница')
      await expect(current.first()).toHaveAttribute('data-sheet', '4')
      await expect(current.first().locator('[data-photo]')).toHaveCount(2)
      await expect(current.last().locator('[data-photo]')).toHaveCount(1)
      await expect(button(page, 'Заменить знак')).toHaveCount(0)
      await next.click()
      await expect(current.locator('[data-wide]')).toHaveCount(2)
      await expect(page.getByText(/сгиб не проходил по лицам/)).toBeVisible()
      await next.click()
      await expect(current.last()).toContainText('Вместе 🤣💅🥰🥹🍁')
      await next.click()
      await expect(current).toHaveCount(1)
      await expect(current).toContainText('Осенняя прогулка')
      await expect(next).toBeDisabled()
      await button(page, 'PDF для печати').click()
      await expect(button(page, 'Скачать PDF')).toBeVisible()
    })

    test('titleless singles skip the print endpaper in both directions', async ({ page }) => {
      await openFeed(page, '&studio&noTitle', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      const current = page.locator('.book-spread .book-page')
      await expect(current.locator('[data-photo]')).toHaveCount(2)
      await button(page, 'Предыдущая страница').click()
      await expect(current).toHaveAttribute('data-sheet', '0')
      await button(page, 'Следующая страница').click()
      await expect(current.first()).toHaveAttribute('data-sheet', '2')
      await button(page, 'Следующая страница').click()
      await expect(current.locator('[data-wide]')).toHaveCount(2)
      await button(page, 'PDF для печати').click()
      await expect(page.getByText(/Для печати оставлена пустая страница 1/)).toBeVisible()
    })

    test('a family copy uses the current layout and still waits for confirmation', async ({ page }) => {
      await openFeed(page, '&studio&beforePanorama', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await button(page, 'Настройки книги').click()
      await button(page, 'Меню книги').click()
      await button(page, 'Показать семье').click()
      await expect(page.getByText(/Семья увидит эту копию/)).toBeVisible()
      const events = await page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string; path: string; body?: { edits?: unknown } }[]
      }).__bookEvents)
      expect(events.filter(event => event.method === 'PATCH' && event.body?.edits)).toHaveLength(1)
      expect(events.some(event => event.method === 'PUT' || event.path.endsWith('/editions'))).toBe(false)
      await button(page, 'Отмена').click()
      await expect(page.locator('.book-spread[data-studio=true]')).toBeVisible()
    })

    test('a saved one-sided book opens balanced before any edits and prints the new spread', async ({ page }) => {
      await openFeed(page, '&studio&legacyBook&plainBack', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      const frames = (n: number) => page.locator(`.book-page[data-sheet="${n}"] [data-photo]`)
      const saves = () => page.evaluate(() => (window as Window & typeof globalThis & {
        __bookEvents: { method: string; body?: { edits?: unknown } }[]
      }).__bookEvents.filter(event => event.method === 'PATCH' && event.body?.edits).length)
      await expect(frames(6)).toHaveCount(1)
      await expect(frames(7)).toHaveCount(2)
      await expect(page.locator('.book-turn')).toContainText('6 — 7 / 7')
      await button(page, 'Следующая страница').click()
      const back = page.locator('.book-page[data-sheet="8"]')
      await expect(back).toContainText('До новых встреч')
      await expect(page.locator('.book-spread[data-single] .book-page')).toHaveCount(1)
      await expect(page.locator('.book-endpaper')).toHaveCount(0)
      await expect.poll(() => back.evaluate(node => getComputedStyle(node, '::after').content)).toBe('none')
      await expect(back.locator('[data-print], img')).toHaveCount(0)
      await button(page, 'Предыдущая страница').click()
      await expect(frames(7)).toHaveCount(2)
      await button(page, 'Назад').click()
      await expect(button(page, 'Осенняя прогулка')).toBeVisible()
      expect(await saves()).toBe(0)
      await button(page, 'Осенняя прогулка').click()
      await expect(frames(7)).toHaveCount(2)
      await button(page, 'PDF для печати').click()
      await expect(button(page, 'Скачать PDF')).toBeVisible()
      expect(await saves()).toBe(1)
      await button(page, 'Назад').click()
      await expect(frames(7)).toHaveCount(2)
      await button(page, 'PDF для печати').click()
      await expect(button(page, 'Скачать PDF')).toBeVisible()
      expect(await saves()).toBe(1)
    })

    test('a saved one-sided book with a failed print prepares the new layout from the reader', async ({ page }) => {
      await openFeed(page, '&studio&legacyBook&failedPrint', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('.book-page[data-sheet="6"] [data-print]')).toHaveCount(1)
      await button(page, 'Меню книги').click()
      await button(page, 'Подготовить к печати').click()
      await expect(button(page, 'Скачать комплект')).toBeVisible()
      const actions = await page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string; path: string; body?: { edits?: unknown } }[]
      }).__bookEvents.filter(e => (e.method === 'PATCH' && e.body?.edits) || e.path.endsWith('/jobs')).map(e => e.method))
      expect(actions).toEqual(['PATCH'])
    })

    test('a portrait book opens prepared and turns from the title through page two without resizing or new reads', async ({ page }) => {
      await openFeed(page, '&turnSheets&shortBook&transientPhoto', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.getByText(/Открываем книгу ·/)).toBeVisible()
      const spread = page.locator('.book-spread[data-studio=true]')
      await expect(spread).toBeVisible()
      await expect(spread.locator('[data-sheet]')).toHaveCount(9)
      await expect(spread.locator('.book-image[aria-busy=true]')).toHaveCount(0)
      const reads = () => page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string; path: string; simultaneous: number }[]
      }).__bookEvents.filter(event => event.method === 'photo'))
      const original = await reads()
      expect(original.filter(e => e.path.includes('/walk-2-2?'))).toHaveLength(2)
      expect(Math.max(...original.map(e => e.simultaneous))).toBeLessThanOrEqual(3)
      const current = spread.locator('.book-page').first()
      const turn = async (target: number, forward: boolean) => {
        await button(page, forward ? 'Следующая страница' : 'Предыдущая страница').click()
        await expect(current).toHaveAttribute('data-sheet', String(target))
        await expect(spread.locator('.book-curl')).toHaveCount(0)
      }
      for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport)
        await expect(current).toHaveAttribute('data-sheet', '2')
        const box = (await spread.boundingBox())!
        for (const n of [1, 0, 1, 2, 4, 6, 8, 6, 4, 2]) {
          await turn(n, n > Number(await current.getAttribute('data-sheet')))
          const currentBox = (await spread.boundingBox())!
          for (const key of ['x', 'y', 'width', 'height'] as const) {
            expect(Math.abs(currentBox[key] - box[key])).toBeLessThan(.1)
          }
        }
      }
      expect(await reads()).toEqual(original)
    })

    test('editor turns keep complete sheets through slow loading and immediate backtracking', async ({ page }) => {
      await openFeed(page, '&turnSheets', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      const next = button(page, 'Следующая страница')
      const back = button(page, 'Предыдущая страница')
      await expect(page.locator('.book-spread[data-studio=true][data-pair=true]')).toBeVisible()
      const first = page.locator('[data-frame="walk-0-1"] img')
      await expect(first).toBeVisible()
      const url = await first.getAttribute('src')
      const waiting = page.locator('[data-sheet="4"][hidden]')
      await expect(waiting.locator('img')).toHaveCount(1)
      // Reverse a settling corner into a cold spread. The older animation
      // must not finish later and overwrite the pending request.
      const box = (await page.locator('.book-spread').boundingBox())!
      await page.mouse.move(box.x + 12, box.y + box.height - 12)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * .68, box.y + box.height * .45, { steps: 4 })
      await expect(page.locator('.book-curl')).toBeVisible()
      await page.mouse.up()
      await next.evaluate(node => (node as HTMLButtonElement).click())
      await expect(page.locator('.book-curl')).toHaveCount(0)
      await expect(page.locator('.book-turn [aria-busy=true]')).toBeVisible()
      await expect(first).toBeVisible()
      await expect(page.locator('.book-page .book-image[aria-busy=true]')).toHaveCount(0)
      await back.click()
      await page.evaluate(() => window.dispatchEvent(new Event('release-photos')))
      await expect(waiting.locator('img')).toHaveCount(2)
      await expect(first).toBeVisible()
      for (let i = 2; i <= 4; i += 2) {
        await next.click()
        await expect(page.locator(`[data-frame="walk-${i}-1"] img`)).toBeVisible()
        await expect(page.locator('.book-frame img')).toHaveCount(4)
      }
      for (let i = 2; i >= 0; i -= 2) {
        await back.click()
        expect(await page.locator('.book-page').first().getAttribute('data-sheet')).toBe(String(i + 2))
        expect(await page.locator('.book-frame img').evaluateAll(nodes => nodes.filter(node =>
          (node as HTMLImageElement).complete && (node as HTMLImageElement).naturalWidth).length)).toBe(4)
      }
      expect(await first.getAttribute('src')).toBe(url)
      expect(await page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string; path: string }[]
      }).__bookEvents.filter(event => event.method === 'photo' && event.path.includes('/walk-0-1?')).length)).toBe(1)
      expect(await page.locator('[data-sheet]').count()).toBeLessThanOrEqual(8)
      const urls = await page.locator('[data-sheet] img').evaluateAll(nodes => nodes.map(n => (n as HTMLImageElement).src))
      await button(page, 'Назад').click()
      await expect(button(page, 'Осенняя прогулка')).toBeVisible()
      await expect.poll(() => page.evaluate(values => values.some((window as unknown as {
        __selectedFamilyIsBlobLive: (value: string) => boolean
      }).__selectedFamilyIsBlobLive), urls)).toBe(false)
    })

    test('a cold corner keeps the spread and animates exactly once after the last photo arrives', async ({ page }) => {
      await openFeed(page, '&turnSheets', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      const spread = page.locator('.book-spread[data-studio=true]')
      await expect(spread.locator('[data-sheet="4"] img')).toHaveCount(1)
      await expect(spread.locator('.book-page img')).toHaveCount(4)
      const turns = await spread.evaluateHandle(root => {
        const layers: HTMLCanvasElement[] = []
        const observer = new MutationObserver(records => {
          for (const record of records) for (const node of record.addedNodes) {
            if (node instanceof HTMLCanvasElement && node.classList.contains('book-curl')) layers.push(node)
          }
        })
        observer.observe(root, { childList: true })
        return { layers, observer }
      })
      const box = (await spread.boundingBox())!
      await page.mouse.move(box.x + box.width - 10, box.y + box.height - 8)
      await page.mouse.down()
      await page.mouse.move(box.x + 17, box.y + box.height - 20, { steps: 6 })
      await expect(spread.locator('.book-curl')).toHaveCount(0)
      await page.mouse.up()
      await expect(page.locator('.book-turn [aria-busy=true]')).toBeVisible()
      await button(page, 'Следующая страница').click()
      await button(page, 'Следующая страница').click()
      await expect(spread.locator('.book-page').first()).toHaveAttribute('data-sheet', '2')
      expect(await turns.evaluate(({ layers }) => layers.length)).toBe(0)
      await page.evaluate(() => window.dispatchEvent(new Event('release-photos')))
      await expect(spread.locator('.book-page').first()).toHaveAttribute('data-sheet', '4')
      await expect(spread.locator('.book-curl')).toHaveCount(0)
      expect(await turns.evaluate(({ layers, observer }) => {
        observer.disconnect()
        return layers.map(layer => layer.width * layer.height)
      })).toEqual([0])
      await button(page, 'Предыдущая страница').click()
      await expect(spread.locator('.book-page').first()).toHaveAttribute('data-sheet', '2')
    })

    test('the corner follows the pointer, springs back and releases its canvas on fast reversals', async ({ page }) => {
      await openFeed(page, '&turnSheets', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      const spread = page.locator('.book-spread[data-studio=true]')
      await expect(spread.locator('[data-sheet="4"] img')).toHaveCount(1)
      await page.evaluate(() => window.dispatchEvent(new Event('release-photos')))
      await expect(spread.locator('[data-sheet="4"] img')).toHaveCount(2)
      const box = (await spread.boundingBox())!
      const tip = box.x + box.width - 12
      const bottom = box.y + box.height - 12
      await page.mouse.move(tip, bottom)
      await page.mouse.down()
      await page.mouse.move(tip - 24, bottom - 21, { steps: 4 })
      const canvas = spread.locator('.book-curl')
      await expect(canvas).toBeVisible()
      const prior = await canvas.elementHandle()
      const sample = () => canvas.evaluate(c => (c as HTMLCanvasElement).toDataURL().slice(-8000))
      const bent = await sample()
      await page.mouse.move(tip - 40, bottom - 31)
      expect(await sample()).not.toBe(bent)
      await page.mouse.up()
      await expect(canvas).toHaveCount(0)
      expect(await prior!.evaluate(c => (c as HTMLCanvasElement).width)).toBe(0)
      await expect(spread.locator('.book-page').first()).toHaveAttribute('data-sheet', '2')
      await page.mouse.move(tip, bottom)
      await page.mouse.down()
      const handoff = await spread.evaluateHandle(root => {
        const pages: string[] = []
        const observer = new MutationObserver(records => {
          for (const record of records) for (const node of record.removedNodes) {
            if (node instanceof HTMLCanvasElement && node.classList.contains('book-curl')) {
              pages.push(root.querySelector<HTMLElement>('.book-page')!.dataset.sheet!)
            }
          }
        })
        observer.observe(root, { childList: true })
        return { pages, observer }
      })
      const leftPage = () => canvas.evaluate(node => {
        const c = node as HTMLCanvasElement
        const pixels = c.getContext('2d')!.getImageData(c.width * .05, c.height * .1, c.width * .4, c.height * .8).data
        return [0, 1, 2].map(n => Math.round(pixels.reduce((sum, value, i) =>
          sum + (i % 4 === n ? value : 0), 0) * 4 / pixels.length))
      })
      const old = await leftPage()
      const edge = Math.ceil(box.y + box.height)
      await page.mouse.move(box.x + 3, edge, { steps: 6 })
      const almost = await leftPage()
      await page.mouse.move(box.x - 3, edge)
      const flat = await leftPage()
      expect(flat).not.toEqual(old)
      expect(flat.every((channel, i) => Math.abs(channel - almost[i]!) < 4)).toBe(true)
      await page.mouse.up()
      await expect(spread.locator('.book-page').first()).toHaveAttribute('data-sheet', '4')
      expect(await handoff.evaluate(({ pages, observer }) => {
        observer.disconnect()
        return pages
      })).toEqual(['4'])
      await page.mouse.move(box.x + 12, bottom)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * .7, bottom - 78, { steps: 6 })
      await page.mouse.up()
      await expect(spread.locator('.book-page').first()).toHaveAttribute('data-sheet', '2')
      for (let i = 0; i < 3; i++) {
        await button(page, 'Следующая страница').click()
        await button(page, 'Предыдущая страница').click()
      }
      await expect(canvas).toHaveCount(0)
      await expect(spread.locator('.book-page').first()).toHaveAttribute('data-sheet', '2')
    })

    test('a folded panorama stays complete while both revisions of the new frames are delayed', async ({ page }) => {
      await openFeed(page, '&studio&holdFold', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('.book-page [data-print] img')).toHaveCount(3)
      await page.locator('[data-photo="forest-1"]').first().click()
      await button(page, 'На разворот').click()
      const proof = page.locator('.book-fold-proof canvas')
      await expect(proof).toHaveCount(2)
      await expect.poll(() => page.evaluate(() => (window as Window & { heldRevision?: number }).heldRevision)).toBe(2)
      await expect(proof).toHaveCount(2)
      await page.evaluate(() => window.dispatchEvent(new Event('release-photos')))
      await expect(page.locator('.book-page [data-print] img:visible')).toHaveCount(4)
      await expect(proof).toHaveCount(0)
      await button(page, 'PDF для печати').click()
      await expect(button(page, 'Скачать PDF')).toBeVisible()
    })

    test('a large photo fits the smaller destination before release', async ({ page }) => {
      await openFeed(page, '&fourFrames', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('.book-spread[data-studio=true]')).toBeVisible()
      const large = button(page, 'Изменить фото 4')
      const small = button(page, 'Изменить фото 2')
      const start = (await large.boundingBox())!
      const end = (await small.boundingBox())!
      expect(start.width * start.height).toBeGreaterThan(end.width * end.height * 2)
      await page.mouse.move(start.x + start.width * .35, start.y + start.height * .6)
      await page.mouse.down()
      await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 })
      await expect(small).toHaveAttribute('data-drop', '')
      const lifted = page.locator('[data-lift=drag]')
      await expect.poll(async () => {
        const rect = (await lifted.boundingBox())!
        return rect.x > end.x && rect.y > end.y && rect.x + rect.width < end.x + end.width &&
          rect.y + rect.height < end.y + end.height
      }).toBe(true)
      await page.mouse.up()
      await expect(small).toHaveAttribute('data-photo', 'forest-4')
      await expect(large).toHaveAttribute('data-photo', 'forest-2')
    })

    test('a repeated frame is repaired and a swap keeps each distinct picture painted exactly once', async ({ page }) => {
      await openFeed(page, '&fourFrames&duplicateFrame', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('.book-spread[data-studio=true]')).toBeVisible()
      const sheet = page.locator('.book-draft')
      const painted = () => sheet.locator('img:visible').evaluateAll(nodes => nodes.map(node =>
        [node.closest<HTMLElement>('[data-frame]')!.dataset.frame, (node as HTMLImageElement).naturalWidth]))
      const pictures = [['forest-1', 111], ['forest-2', 240], ['forest-3', 291], ['forest-4', 672]]
      await expect.poll(painted).toEqual(pictures)
      const first = button(page, 'Изменить фото 1')
      const last = button(page, 'Изменить фото 4')
      await sheet.evaluate(root => {
        const observer = new MutationObserver(records => {
          if (records.some(r => r.removedNodes.length)) root.setAttribute('data-detached', '')
        })
        observer.observe(root, { childList: true })
      })
      await last.dragTo(first)
      await expect(first).toHaveAttribute('data-photo', 'forest-4')
      await expect(last).toHaveAttribute('data-photo', 'forest-1')
      await expect.poll(painted).toEqual(pictures)
      await expect.poll(() => page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string; body: { edits?: { stories?: { photoOrder: string[] }[] } } }[]
      }).__bookEvents.find(e => e.method === 'PATCH' && e.body.edits)?.body.edits?.stories?.[0]?.photoOrder))
        .toEqual(['forest-4', 'forest-2', 'forest-3', 'forest-1'])
      await expect.poll(painted).toEqual(pictures)
      await button(page, 'Отменить правку').click()
      await expect(first).toHaveAttribute('data-photo', 'forest-1')
      await expect.poll(painted).toEqual(pictures)
      await expect(sheet).not.toHaveAttribute('data-detached', '')
    })

    test('four photos keep the details together at every edge through preview, save and undo', async ({ page }) => {
      await openFeed(page, '&fourFrames', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('.book-spread[data-studio=true]')).toBeVisible()
      const paper = (await page.locator('.book-page').boundingBox())!
      const edge = async (n: number, x: number, y = .5) => {
        const box = (await button(page, 'Изменить фото ' + n).boundingBox())!
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        await page.mouse.move(paper.x + paper.width * x, paper.y + paper.height * y, { steps: 6 })
      }
      const sides = () => page.locator('[data-frame]').evaluateAll(nodes => {
        const [a, b, c, main] = nodes.map(n => n.getBoundingClientRect())
        return [a!, b!, c!].map(f => f.bottom < main!.top ? 'top' : f.top > main!.bottom ? 'bottom' :
          f.right < main!.left ? 'left' : f.left > main!.right ? 'right' : 'overlap')
      })
      const column = ['left', 'left', 'left']
      await edge(4, .94)
      await expect.poll(sides).toEqual(column)
      await expect(button(page, 'Отменить правку')).toHaveCount(0)
      await page.mouse.up()
      await expect(button(page, 'Отменить правку')).toBeVisible()
      await edge(2, .94)
      await expect.poll(sides).toEqual(['right', 'right', 'right'])
      await page.mouse.up()
      await expect.poll(() => page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string; body: { edits?: { photos?: { placement?: unknown }[] } } }[]
      }).__bookEvents.filter(e => e.method === 'PATCH').at(-1)?.body.edits?.photos?.[0]?.placement))
        .toEqual('left')
      await button(page, 'Отменить правку').click()
      await expect.poll(sides).toEqual(column)
      for (const [x, y, side] of [[.5, .05, 'top'], [.5, .95, 'bottom'], [.06, .5, 'left']] as const) {
        await edge(2, x, y)
        await expect.poll(sides).toEqual([side, side, side])
        await page.mouse.up()
        await expect.poll(sides).toEqual([side, side, side])
      }
    })

    test('holding at the fold creates one panorama, collapsing it saves one copy and opens print', async ({ page }) => {
      await openFeed(page, '&studio', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('.book-spread[data-studio=true]')).toBeVisible()
      const spread = page.locator('.book-spread')
      const photo = page.locator('[data-photo="forest-1"]').first()
      const start = (await photo.boundingBox())!
      const box = (await spread.boundingBox())!
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 })
      await expect(spread).toHaveAttribute('data-fold', 'wide')
      await expect(spread.locator('.book-fold-proof canvas')).toHaveCount(2)
      await page.mouse.up()
      await expect(page.locator('[data-wide]')).toHaveCount(2)
      await expect(page.locator('[data-frame="forest-1"] img:visible')).toHaveCount(2)
      await expect(page.locator('[data-frame="forest-2"]')).toHaveCount(1)
      await expect(page.locator('[data-frame="forest-3"]')).toHaveCount(1)
      await button(page, 'Назад').click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('[data-wide]')).toHaveCount(2)
      const viewport = page.viewportSize()!
      await page.setViewportSize({ width: 844, height: 390 })
      await expect.poll(async () => (await spread.boundingBox())!.height).toBeGreaterThan(350)
      await expect(page.locator('.book-film, .book-trim')).toHaveCount(0)
      await photo.click()
      const paper = (await spread.boundingBox())!
      for (const name of ['На левую', 'На правую', 'PDF для печати', 'Формат и страницы']) {
        const tool = (await button(page, name).boundingBox())!
        expect(tool.x >= paper.x + paper.width || tool.x + tool.width <= paper.x).toBe(true)
      }
      await page.setViewportSize(viewport)
      await expect.poll(async () => (await spread.boundingBox())!.width).toBeGreaterThan(viewport.width * .9)
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
      const hero = (await photo.boundingBox())!
      const fingers = (span: number) => [-1, 1].map((sign, i) => ({
        x: hero.x + hero.width / 2 + sign * span, y: hero.y + hero.height / 2, id: i + 1,
      }))
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(32) })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(16) })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(page.locator('[data-wide]')).toHaveCount(0)
      await expect(page.locator('.book-page')).toHaveCount(1)
      await expect(page.locator('[data-frame]')).toHaveCount(3)
      await button(page, 'Отменить правку').click()
      await expect(page.locator('[data-wide]')).toHaveCount(2)
      await button(page, 'Повторить правку').click()
      await expect(page.locator('[data-frame]')).toHaveCount(3)
      await button(page, 'PDF для печати').click()
      await expect(button(page, 'Скачать комплект')).toBeVisible()
    })

    test('a second swap never blanks displayed photos while the next revision loads', async ({ page }) => {
      await openFeed(page, '&holdPhotos', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('.book-spread[data-studio=true]')).toBeVisible()
      const first = page.locator('[data-sheet="3"] [data-photo]').first()
      const second = page.locator('[data-sheet="3"] [data-photo]').last()
      const visible = page.locator('[data-sheet="3"] .book-frame img:visible')
      const sources = () => visible.evaluateAll(nodes => nodes.map(node => (node as HTMLImageElement).src).sort())
      await expect(visible).toHaveCount(2)
      const original = await sources()
      const swap = async () => {
        const next = await second.getAttribute('data-photo')
        await first.dragTo(second)
        await expect(first).toHaveAttribute('data-photo', next!)
      }
      await swap()
      await expect(page.locator('.book-frame .book-image + .book-image[aria-busy=true]')).toHaveCount(3)
      await swap()
      await expect.poll(() => page.evaluate(() => (window as Window & { heldRevision?: number }).heldRevision)).toBe(3)
      expect(await sources()).toEqual(original)
      await page.evaluate(() => window.dispatchEvent(new Event('release-photos')))
      await expect(page.locator('.book-frame .book-image')).toHaveCount(3)
      await expect(visible).toHaveCount(2)
      expect(await sources()).not.toEqual(original)
    })

    test('touch separates hold, swap and pinch without transferring the chosen scale', async ({ page }) => {
      await openFeed(page, '&fourFrames', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('.book-spread[data-studio=true]')).toBeVisible()
      const a = button(page, 'Изменить фото 1')
      const b = button(page, 'Изменить фото 2')
      const center = async (target: typeof a) => {
        const rect = (await target.boundingBox())!
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, id: 1 }
      }
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: { x: number; y: number; id: number }[]) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
      const first = await a.getAttribute('data-photo')
      const second = await b.getAttribute('data-photo')
      const full = (await a.boundingBox())!.width
      const ratio = async (target: typeof a) => (await target.boundingBox())!.width / full
      const pinch = async (target: typeof a, from: number, to: number) => {
        const { x, y } = await center(target)
        const pair = (r: number) => [{ x: x - r, y, id: 1 }, { x: x + r, y, id: 2 }]
        await touch('touchStart', ...pair(from))
        await touch('touchMove', ...pair(to))
        await expect(page.locator('[data-lift=pinch]')).toHaveAttribute('data-frame', (await target.getAttribute('data-photo'))!)
        await touch('touchEnd')
        await expect(target).toHaveAttribute('aria-pressed', 'true')
      }
      await touch('touchStart', await center(a))
      await touch('touchMove', await center(b))
      await touch('touchEnd')
      await expect(a).toHaveAttribute('data-photo', first!)
      await pinch(a, 12, 24)
      await expect(button(page, 'Отменить правку')).toHaveCount(0)
      await pinch(a, 12, 36)
      await expect.poll(() => ratio(a)).toBeGreaterThan(1.1)
      await expect(a).toHaveAttribute('data-photo', first!)
      await button(page, 'Отменить правку').click()
      await expect.poll(() => ratio(a)).toBeCloseTo(1, 1)
      await pinch(a, 16, 8)
      await expect.poll(() => ratio(a)).toBeCloseTo(.5, 1)
      await pinch(a, 8, 12)
      await expect.poll(() => ratio(a)).toBeCloseTo(.75, 1)
      await touch('touchStart', await center(a))
      await expect(page.locator('[data-lift=press]')).toHaveCount(1)
      await touch('touchMove', await center(b))
      await expect(b).toHaveAttribute('data-drop', '')
      await touch('touchEnd')
      await expect(b).toHaveAttribute('data-photo', first!)
      await expect(a).toHaveAttribute('data-photo', second!)
      await expect(b).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => ratio(b)).toBeCloseTo(.75, 1)
      await pinch(a, 16, 8)
      await expect(b).toHaveAttribute('aria-pressed', 'false')
      await expect.poll(() => ratio(b)).toBeCloseTo(.75, 1)
      await expect.poll(() => ratio(a)).toBeCloseTo(.5, 1)
    })

    test('touch edits survive slow revision changes and Back saves the latest gesture', async ({ page }) => {
      await openFeed(page, '&slowRevision', 1)
      await button(page, 'Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button(page, 'Осенняя прогулка').click()
      await expect(page.locator('.book-frame .book-image[aria-busy=true]')).toHaveCount(3)
      const photo = page.locator('[data-sheet="3"] [data-photo]').first()
      const second = page.locator('[data-sheet="3"] [data-photo]').last()
      await expect(page.locator('.book-draft > span').first()).toHaveCSS('user-select', 'none')
      expect(await photo.evaluate(node => node.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true,
      })))).toBe(false)
      const center = async (target: typeof photo) => {
        const box = (await target.boundingBox())!
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }
      }
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...touchPoints: { x: number; y: number; id: number }[]) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
      const initial = await photo.getAttribute('data-photo')
      const other = await second.getAttribute('data-photo')
      const drag = async (end: 'touchCancel' | 'touchEnd') => {
        await touch('touchStart', await center(photo))
        await expect(page.locator('[data-lift=press]')).toHaveCount(1)
        await touch('touchMove', await center(second))
        await expect(page.locator('[data-lift=drag]')).toHaveCount(1)
        await touch(end)
      }
      await drag('touchCancel')
      await expect(button(page, 'Отменить правку')).toHaveCount(0)
      await drag('touchEnd')
      await expect(photo).toHaveAttribute('data-photo', other!)
      await expect(second).toHaveAttribute('data-photo', initial!)
      await expect(page.locator('.book-options')).toHaveCount(0)
      await button(page, 'Отменить правку').click()
      await expect(photo).toHaveAttribute('data-photo', initial!)
      await button(page, 'Повторить правку').click()
      await expect(photo).toHaveAttribute('data-photo', other!)
      const saves = () => page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string; body: { edits?: object } }[]
      }).__bookEvents.filter(event => event.method === 'PATCH' && event.body.edits).length)
      await expect.poll(saves, { intervals: [40] }).toBe(1)
      const pinch = async (from: number, to: number) => {
        const { x, y } = await center(photo)
        const pair = (r: number) => [{ x: x - r, y, id: 1 }, { x: x + r, y, id: 2 }]
        await touch('touchStart', ...pair(from))
        await touch('touchMove', ...pair(to))
        await touch('touchEnd')
      }
      const width = async () => (await photo.boundingBox())!.width
      const full = await width()
      await pinch(30, 15)
      await expect.poll(async () => await width() / full).toBeCloseTo(.5, 1)
      await page.evaluate(() => (window as unknown as { __albumsTriggerBack: () => void }).__albumsTriggerBack())
      await expect(button(page, 'Осенняя прогулка')).toBeVisible()
      expect(await saves()).toBe(2)
      await button(page, 'Осенняя прогулка').click()
      await expect(photo).toHaveAttribute('data-photo', other!)
      await photo.click()
      await expect(page.locator('.book-options, .book-modes')).toHaveCount(0)
      await button(page, 'Настройки книги').click()
      await photo.click()
      await expect(page.getByLabel('Подпись к фото', { exact: true })).toHaveCSS('user-select', 'text')
      const slider = page.getByRole('slider', { name: 'Размер фото', exact: true })
      await expect(slider).toHaveValue('50')
      await pinch(12, 24)
      await expect(slider).toHaveValue('100')
      await expect.poll(saves).toBe(3)
      await button(page, 'Отменить все правки').click()
      await button(page, 'Продолжить правки').click()
      await expect(slider).toHaveValue('100')
      await button(page, 'Отменить все правки').click()
      await button(page, 'Отменить все правки').click()
      await button(page, 'Осенняя прогулка').click()
      await button(page, 'Настройки книги').click()
      await photo.click()
      await expect(slider).toHaveValue('50')
      await button(page, 'Просмотр').click()
      await expect(button(page, 'Скачать PDF')).toBeVisible()
    })

    test('format, swap, emphasis and scale reflow the current sheet before saving', async ({ page }) => {
      await openFeed(page, '&editTargets')
      await button(page, 'Меню memoLy').click()
      await page.getByRole('menuitem', { name: 'Создать книгу' }).click()
      await button(page, 'Вертикальная, 20 × 25 см').click()
      await button(page, 'Собрать книгу').click()
      await button(page, 'Следующая страница').click()
      await button(page, 'Следующая страница').click()
      await button(page, 'Следующая страница').click()
      await button(page, 'Изменить').click()
      const ratio = async () => {
        // Compare trim before the perspective projection of the desk.
        return page.locator('.book-page').last().evaluate(node => {
          const style = getComputedStyle(node)
          return parseFloat(style.width) / parseFloat(style.height)
        })
      }
      await expect.poll(ratio).toBeCloseTo(.8, 2)
      await button(page, 'Настройки книги').click()
      await button(page, 'Оформление').click()
      await button(page, 'Горизонтальная, 25 × 20 см').click()
      await expect.poll(ratio).toBeCloseTo(1.25, 2)
      const first = button(page, 'Изменить фото 1')
      const second = button(page, 'Изменить фото 2')
      await second.click()
      await button(page, 'Сделать главным').click()
      const area = async (target: typeof first) => {
        const box = (await target.boundingBox())!
        return box.width * box.height
      }
      await expect.poll(async () => await area(second) / await area(first)).toBeGreaterThan(1.5)
      await button(page, 'Поменять местами').click()
      await first.click()
      await expect(first).toHaveAttribute('aria-pressed', 'true')
      const slider = page.getByRole('slider', { name: 'Размер фото', exact: true })
      const before = await area(first)
      await slider.press('Home')
      await expect.poll(async () => await area(first) / before).toBeCloseTo(.01, 2)
      await button(page, 'Отменить правку').click()
      await expect(slider).toHaveValue('100')
      await expect.poll(() => page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string; body: unknown }[]
      }).__bookEvents.filter(e => e.method === 'PATCH').at(-1)?.body)).toMatchObject({
        edits: { format: 'landscape', stories: [{ id: 'walk', photoOrder: ['forest-1', 'forest-3', 'forest-2'] }] },
      })
    })

    test('tap targets, pending autosave and loss review keep the edited page visible', async ({ page }) => {
      await openFeed(page, '&editTargets')
      await button(page, 'Меню memoLy').click()
      await page.getByRole('menuitem', { name: 'Создать книгу' }).click()
      const proof = button(page, 'Выбрать фото')
      await expect(proof).toHaveCSS('background-color', 'rgb(255, 255, 255)')
      await expect(proof.getByText('Осенняя прогулка')).toHaveCSS('font-family', /sans-serif/)
      await button(page, 'Собрать книгу').click()
      await button(page, 'Изменить').click()
      await button(page, 'Следующая страница').click()
      await button(page, 'Следующая страница').click()
      await button(page, 'Настройки книги').click()
      await button(page, 'Изменить главу · Первый месяц').click()
      await expect(page.getByLabel('Название главы')).toHaveValue('Первый месяц')
      await button(page, 'Изменить фото 1').click()
      await expect(page.getByLabel('Подпись к фото', { exact: true })).toHaveValue('В шапочке')
      await button(page, 'Изменить подпись к фото · В шапочке').click()
      await page.getByLabel('Подпись к фото', { exact: true }).fill('С мамой')
      await expect(page.locator('.book-draft')).toContainText('С мамой')
      await expect.poll(() => page.evaluate(() => (window as unknown as {
        __bookEvents: { method: string }[]
      }).__bookEvents.some(e => e.method === 'PATCH'))).toBe(true)
      await expect(page.locator('.book-draft')).toContainText('С мамой')
      await button(page, 'Все фото').click()
      await button(page, 'Обновить состав').click()
      await button(page, 'Выбрать фото').click()
      await button(page, 'Фото 1').click()
      await button(page, 'Готово').click()
      await button(page, 'Обновить состав').click()
      await expect(page.getByText('Страница 3')).toBeVisible()
      await expect(page.locator('.book-review')).toContainText('С мамой')
      await button(page, 'Изменить выбор').click()
      await expect(button(page, 'Фото 1')).toHaveAttribute('aria-pressed', 'false')
    })

    test('switching families and going back revokes the first book cover', async ({ page }) => {
      await openFeed(page)
      await button(page, 'Меню memoLy').click()
      await page.getByRole('menuitem', { name: 'Создать книгу' }).click()
      await button(page, 'Собрать книгу').click()
      const cover = page.getByRole('dialog').getByRole('img')
      await expect(cover).toBeVisible()
      const original = await cover.getAttribute('src')
      expect(original).toMatch(/^blob:/)
      await button(page, 'Назад').click()
      await button(page, 'Меню memoLy').click()
      await page.getByRole('menuitem', { name: 'Мои семьи' }).click()
      await page.getByRole('button', { name: /Семья Миши, Миша/ }).click()
      await expect(button(page, 'Меню memoLy')).toBeVisible()
      await page.evaluate(() => (window as unknown as { __albumsTriggerBack: () => void }).__albumsTriggerBack())
      await expect(page.getByRole('dialog', { name: 'Фотокнига' })).toHaveCount(0)
      await expect(page.getByText('Осенняя прогулка')).toHaveCount(0)
      expect(await page.evaluate(url => (window as unknown as {
        __selectedFamilyIsBlobLive: (value: string) => boolean
      }).__selectedFamilyIsBlobLive(url), original!)).toBe(false)
    })

    test('Cinema keeps five navigation actions, album filters and a single book creation path', async ({ page }) => {
      await openFeed(page)
      const nav = page.getByTestId('bottom-navigation')
      await nav.getByRole('button', { name: 'Альбомы' }).click()
      await expect(nav.getByRole('button')).toHaveCount(5)
      await expect(page.getByRole('button', { name: 'По шаблону' })).toBeVisible()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      const create = page.getByRole('button', { name: 'Создать книгу' })
      await expect(create).toHaveCount(1)
      await create.click()
      const dialog = page.getByRole('dialog', { name: 'Фотокнига' })
      await expect(dialog.getByRole('button', { name: 'Из альбома' })).toBeVisible()
      await dialog.getByRole('button', { name: 'Из ленты' }).click()
      await dialog.getByRole('button', { name: '5 месяцев' }).click()
      await dialog.getByRole('button', { name: 'Собрать книгу' }).click()
      await expect(dialog.getByRole('button', { name: 'Скачать PDF' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(button(page, 'Осенняя прогулка')).toHaveCount(1)
    })
    test('A disconnected editor retains undo, redo, captions and the independent date switch', async ({ page }) => {
      await openFeed(page, '&failSave')
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('Меню memoLy').click()
      await page.getByRole('menuitem', { name: 'Создать книгу' }).click()
      await button('Собрать книгу').click()
      await button('Изменить').click()
      await button('Настройки книги').click()
      await expect(button('Подписи')).toBeVisible()
      await button('Подписи').click()
      const dates = page.getByRole('checkbox', { name: 'Даты', exact: true })
      const text = page.getByRole('checkbox', { name: 'Текст', exact: true })
      await text.uncheck()
      await expect(dates).toBeChecked()
      await expect(page.getByText('Не удалось сохранить')).toBeVisible()
      await button('Повторить').click()
      await expect(page.getByText('Не удалось сохранить')).toHaveCount(0)
      await button('Отменить правку').click()
      await expect(text).toBeChecked()
      await button('Повторить правку').click()
      await expect(text).not.toBeChecked()
      await text.check()
      await dates.uncheck()
      await button('Фото').click()
      await button('Фото 1').click()
      await page.getByRole('textbox', { name: 'Подпись к фото', exact: true }).fill('Вот и осень')
      await button('Ниже').click()
      await button('Назад').click()
      await expect(button('Скачать PDF')).toBeVisible()
      await button('Изменить').click()
      await button('Настройки книги').click()
      await button('Фото').click()
      await button('Фото 2').click()
      await expect(page.getByRole('textbox', { name: 'Подпись к фото', exact: true })).toHaveValue('Вот и осень')
    })
    test('Conflicting copies show both titles before the local override can be applied', async ({ page }) => {
      await openFeed(page, '&conflict')
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('Меню memoLy').click()
      await page.getByRole('menuitem', { name: 'Создать книгу' }).click()
      await button('Собрать книгу').click()
      await button('Изменить').click()
      await button('Настройки книги').click()
      await button('Оформление').click()
      await page.getByLabel('Название книги').fill('Лес с папой')
      await expect(page.getByText('Книгу изменили на другом устройстве')).toBeVisible()
      await button('Сравнить').click()
      await expect(page.getByText('Прогулка с бабушкой')).toBeVisible()
      await expect(page.getByText('Лес с папой')).toBeVisible()
      await button('Применить мои правки').click()
      await button('Назад').click()
      await expect(button('Скачать PDF')).toBeVisible()
    })
    test('Reader controls keep modal focus and the author explicitly shares, hides and cancels deletion', async ({ page }) => {
      await openFeed(page)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('Меню memoLy').click()
      await page.getByRole('menuitem', { name: 'Создать книгу' }).click()
      await button('Собрать книгу').click()
      await expect(button('Назад')).toBeFocused()
      await button('Скрыть управление').click()
      await expect(button('Скачать PDF')).toHaveCount(0)
      await button('Показать управление').click()
      const file = page.waitForEvent('download')
      await button('Скачать PDF').click()
      expect((await file).suggestedFilename()).toBe('Осенняя прогулка.pdf')
      await button('Меню книги').click()
      await button('Показать семье').click()
      await expect(page.getByRole('heading', { name: /Семья Алисы/ })).toBeVisible()
      await expect(page.getByRole('dialog').locator('img')).toHaveCount(1)
      await button('Показать семье').click()
      await button('Меню книги').click()
      await button('Скрыть от семьи').click()
      await button('Скрыть от семьи').click()
      await button('Меню книги').click()
      await expect(button('Показать семье')).toBeVisible()
      await button('Удалить книгу').click()
      await button('Отмена').click()
      await expect(button('Скачать PDF')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    })
    test('The page limit uses server-proposed volumes with a deliberate review before creating them', async ({ page }) => {
      await openFeed(page, '&volumes')
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('Альбомы').click()
      await page.getByRole('tab', { name: 'Фотокниги' }).click()
      await button('Осенняя прогулка').click()
      await button('Проверить книгу').click()
      await expect(button('Разделить на две')).toBeVisible()
      await button('Разделить на две').click()
      await expect(page.getByText('Том 1 · 2 фото')).toBeVisible()
      await expect(page.getByText('Том 2 · 1 фото')).toBeVisible()
      const snapshots = () => page.evaluate(() => (window as typeof window & {
        __bookEvents: Array<{ body?: { mode?: string; selectedIds?: string[] } }>
      }).__bookEvents.filter(event => event.body?.mode === 'explicit').map(event => event.body?.selectedIds))
      expect(await snapshots()).toEqual([])
      await button('Собрать книги').click()
      await button('PDF для печати').click()
      await expect(button('Скачать PDF')).toBeVisible()
      expect(await snapshots()).toEqual([['forest-1', 'forest-2'], ['forest-3']])
      const edits = await page.evaluate(() => (window as unknown as {
        __bookEvents: Array<{ body?: { mode?: string; edits?: unknown } }>
      }).__bookEvents.filter(event => event.body?.mode === 'explicit').map(event => event.body?.edits))
      expect(edits).toMatchObject([
        { title: 'Вместе', coverId: null, photos: [{ id: 'forest-1', caption: 'Прогулка' }] },
        { title: 'Вместе', coverId: 'forest-3', photos: [{ id: 'forest-3', scale: .65 }] },
      ])
    })
  })
}
