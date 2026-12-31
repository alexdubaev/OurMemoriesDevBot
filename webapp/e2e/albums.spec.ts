import { createHmac, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { registerPhotoBookScenarios } from './helpers/photo-books'
import { createPrisma } from '../../backend/src/db'
import { allocatePublicationOrdinal, lockPublicationFamily } from '../../backend/src/modules/memories/infrastructure/publication-boundary'

// Chromium falls back to "download" for Cyrillic PDF names in a bare POSIX locale.
if (process.platform === 'linux' && !process.env.LANG && !process.env.LC_ALL) process.env.LANG = 'C.UTF-8'

async function showAlbumStories(page: Page) {
  if (await page.locator('[data-albums-kind="free"][data-albums-route="album"]').count()) {
    await page.getByLabel('Меню альбома', { exact: true }).click()
    await page.getByRole('button', { name: 'Истории и обсуждения', exact: true }).click()
  }
}

test('free albums open a unified collage and add photos directly', async ({ page }, testInfo) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript((data) => { Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1', platform: 'web', ready() {} } }) }, signedInitData())
  const exchange = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.request().method() === 'POST')
  await page.goto('/')
  const { accessToken } = await (await exchange).json() as { accessToken: string }
  const headers = { Authorization: `Bearer ${accessToken}` }
  const completionIds: string[] = []
  let reservations = 0
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() === 'POST' && path.endsWith('/photo-uploads/complete')) completionIds.push((request.postDataJSON() as { batchId: string }).batchId)
    if (request.method() === 'POST' && /\/families\/[^/]+\/uploads$/.test(path)) reservations += 1
  })
  let loseCompletionReply = true
  await page.route('**/photo-uploads/complete', async (route) => {
    if (!loseCompletionReply) return route.continue()
    loseCompletionReply = false
    const stored = await route.fetch()
    expect(stored.status()).toBe(200)
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Synthetic lost completion acknowledgement', requestId: randomUUID() } }) })
  })

  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await page.getByRole('button', { name: /Создать свою семью/ }).click()
  await expect(page.getByTestId('bottom-navigation')).toBeVisible()
  const { ownFamilyId: familyId } = await (await page.request.get('/api/v1/me/families', { headers })).json() as { ownFamilyId: string }
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await page.locator('.albums-heading').getByRole('button', { name: 'Создать альбом', exact: true }).click()
  await page.getByRole('button', { name: /Свободный альбом/ }).click()
  await page.getByLabel('Название альбома').fill('Синтетические крестины')
  await page.getByRole('button', { name: 'Создать', exact: true }).click()
  await page.getByRole('button', { name: '+ Добавить фотографии', exact: true }).click()
  await page.getByRole('button', { name: 'С устройства', exact: true }).click()
  const picker = page.locator('.memoly-add-photo-picker')
  await expect(picker).toBeVisible()
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    const bounds = await picker.boundingBox()
    expect(bounds!.width).toBeGreaterThan(250)
    expect(bounds!.x).toBeGreaterThanOrEqual(16)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width - 15)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.screenshot({ path: testInfo.outputPath(`free-photo-picker-${width}.png`) })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  const files = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `synthetic-${index}.png`, mimeType: 'image/png', buffer: solidPng(index * 18, 90, 140, index % 2 ? 120 : 180, index % 2 ? 180 : 120) }))
  // The upload counter reaches 25 before the first completion response arrives.
  // Observe both replies in order, without filtering away an unexpected status.
  const waitForCompletion = (timeout?: number) => page.waitForResponse(
    (response) => response.url().endsWith('/photo-uploads/complete') && response.request().method() === 'POST',
    { timeout },
  )
  const [lost] = await Promise.all([
    waitForCompletion(120_000),
    page.getByLabel('Выбрать фотографии с устройства').setInputFiles(files(25)),
  ])
  expect(lost.status()).toBe(503)
  await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 25 · добавлено: 25' })).toBeVisible({ timeout: 120_000 })
  const [completion] = await Promise.all([
    waitForCompletion(),
    page.getByRole('button', { name: 'Повторить завершение', exact: true }).click(),
  ])
  expect(completion.status()).toBe(200)
  expect(reservations).toBe(25)
  expect(completionIds).toHaveLength(2)
  expect(completionIds[0]).toBe(completionIds[1])
  await page.getByRole('button', { name: 'Вернуться к альбому', exact: true }).click()
  const gallery = page.getByRole('group', { name: 'Фотографии альбома', exact: true })
  await expect(gallery).toBeVisible()
  await expect(page.locator('.albums-entry-card')).toHaveCount(0)
  const first = page.getByRole('button', { name: 'Открыть фото 1', exact: true })
  const second = page.getByRole('button', { name: 'Открыть фото 2', exact: true })
  await expect(second).toBeVisible()
  const geometry = await gallery.evaluate((node) => {
    const lead = node.querySelector<HTMLElement>('[data-month-cover]')!
    const wall = node.querySelector<HTMLElement>('.month-collage-wall')!
    return { gap: wall.getBoundingClientRect().top - lead.getBoundingClientRect().bottom, radius: getComputedStyle(lead).borderRadius, ratio: lead.clientWidth / lead.clientHeight }
  })
  expect(geometry.gap).toBe(2)
  expect(geometry.radius).toBe('0px')
  expect(geometry.ratio).toBeCloseTo(1.5, 1)
  await second.click()
  await expect(page.locator('[data-mixed-viewer]')).toContainText('2 / 25')
  await page.getByRole('button', { name: 'Закрыть просмотр', exact: true }).click()
  await expect(second).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('free-album-collage.png') })
  // Family writes share an IP-based window across tests. The 25-photo batch can
  // finish before that window resets, leaving too few writes for later scenarios.
  const remaining = Number(completion.headers()['ratelimit-remaining'])
  const resetAt = Number(completion.headers()['ratelimit-reset']) * 1000
  expect(Number.isFinite(remaining)).toBe(true)
  expect(Number.isFinite(resetAt)).toBe(true)
  expect(remaining).toBeGreaterThanOrEqual(0)
  if (resetAt > Date.now()) {
    await new Promise((resolve) => setTimeout(resolve, resetAt - Date.now()))
  }
  // A pre-existing second story also contributes its photos to the same album surface.
  await showAlbumStories(page)
  await page.getByRole('button', { name: 'Добавить историю', exact: true }).click()
  await page.getByLabel('Название (необязательно)').fill('Ранее сохранённая история')
  await page.getByRole('button', { name: 'Загрузить новое', exact: true }).click()
  await page.getByLabel('Выбрать фотографии с устройства').setInputFiles(files(2))
  await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 2 · добавлено: 2' })).toBeVisible()
  await page.getByRole('button', { name: 'Вернуться к альбому', exact: true }).click()
  await expect(first).toBeVisible()
  await expect.poll(async () => {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    return page.getByRole('button', { name: 'Открыть фото 27', exact: true }).isVisible()
  }).toBe(true)
  await page.getByRole('button', { name: 'Открыть фото 24', exact: true }).click()
  const viewer = page.locator('[data-mixed-viewer]')
  await expect(viewer).toContainText('24 / 27')
  for (const index of [25, 26, 27]) {
    await viewer.getByRole('button', { name: 'Далее', exact: true }).click()
    await expect(viewer).toContainText(`${index} / 27`)
  }
  expect(await gallery.locator('[data-month-photo]').count()).toBeLessThanOrEqual(85)
  await page.getByRole('button', { name: 'Закрыть просмотр', exact: true }).click()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.getByRole('button', { name: '+ Добавить фотографии', exact: true }).click()
  await page.getByRole('button', { name: 'С устройства', exact: true }).click()
  await expect(picker).toBeVisible()
  await page.getByLabel('Выбрать фотографии с устройства').setInputFiles(files(2))
  await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 2 · добавлено: 2' })).toBeVisible()
  await page.getByRole('button', { name: 'Вернуться к альбому', exact: true }).click()
  await expect(first).toBeVisible()
  const { items: albums } = await (await page.request.get(`/api/v1/families/${familyId}/albums`, { headers })).json() as { items: { id: string }[] }
  const { items: entries } = await (await page.request.get(`/api/v1/families/${familyId}/albums/${albums[0].id}/entries?view=collection-summary`, { headers })).json() as { items: { sourceCount: number }[] }
  expect(entries).toHaveLength(2)
  expect(entries.reduce((count, entry) => count + entry.sourceCount, 0)).toBe(29)
  expect(completionIds).toHaveLength(4)
  expect(new Set(completionIds).size).toBe(3)
  expect(reservations).toBe(29)
})

test('large existing stories page their sources and retain the unseen tail after editing', async ({ page }) => {
  const databaseUrl = process.env.TEST_DATABASE_URL
  if (!databaseUrl || process.env.DATABASE_URL !== databaseUrl || new URL(databaseUrl).hostname !== '127.0.0.1' || !new URL(databaseUrl).pathname.endsWith('_test')) throw new Error('Explicit isolated loopback test database required')
  const db = createPrisma(databaseUrl)
  let familyId = ''
  let userId = ''
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.addInitScript((data) => { Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1', platform: 'web', ready() {} } }) }, signedInitData())
    const exchange = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.request().method() === 'POST')
    await page.goto('/')
    const { accessToken } = await (await exchange).json() as { accessToken: string }
    const headers = { Authorization: `Bearer ${accessToken}` }
    await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
    await page.getByRole('button', { name: /Создать свою семью/ }).click()
    await expect(page.getByTestId('bottom-navigation')).toBeVisible()
    const home = await (await page.request.get('/api/v1/me/families', { headers })).json() as { ownFamilyId: string }
    familyId = home.ownFamilyId
    userId = (await db.family.findUniqueOrThrow({ where: { id: familyId } })).ownerUserId
    const created = await page.request.post(`/api/v1/families/${familyId}/albums`, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { kind: 'free', title: 'Страховочная большая подборка', childId: null } })
    expect(created.status()).toBe(201)
    const { album } = await created.json() as { album: { id: string } }
    const child = await db.child.create({ data: { familyId, displayName: 'Synthetic recovery child' } })
    const entry = await db.albumEntry.create({ data: { familyId, albumId: album.id, kind: 'work', title: 'Большая коллекция для восстановления', orderKey: 1, nextPhotoPosition: 2000 } })
    const ids = Array.from({ length: 2000 }, () => randomUUID())
    await db.$transaction(async (tx) => {
      const { trackingActivated } = await lockPublicationFamily(tx, familyId)
      for (const [index, id] of ids.entries()) {
        const firstPublishedOrdinal = await allocatePublicationOrdinal(tx, familyId, trackingActivated)
        await tx.memory.create({ data: { id, familyId, childId: child.id, authorId: userId, kind: 'note', body: `Synthetic recovery note ${index}`, occurredAt: new Date('2026-01-10T12:00:00Z'), firstPublishedAt: new Date(), firstPublishedOrdinal } })
      }
    }, { timeout: 60_000 })
    await db.albumEntrySource.createMany({ data: ids.map((id, position) => ({ familyId, albumId: album.id, entryId: entry.id, memoryId: id, sourceKind: 'memory', sourceId: id, kind: 'note', position })) })
    await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
    await page.getByRole('button', { name: /Страховочная большая подборка/ }).click()
    await showAlbumStories(page)
  await page.getByRole('button', { name: /Большая коллекция для восстановления/ }).click()
    const rows = page.locator('.albums-detail-sources article')
    await expect(rows).toHaveCount(24)
    await expect(rows.first()).toContainText('Synthetic recovery note 0')
    await expect(page.getByRole('button', { name: 'Изменить', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Следующие материалы', exact: true }).click()
    await expect(rows).toHaveCount(24)
    await expect(rows.first()).toContainText('Synthetic recovery note 24')
    await page.getByRole('button', { name: 'Предыдущие материалы', exact: true }).click()
    await expect(rows.first()).toContainText('Synthetic recovery note 0')
    await page.getByRole('button', { name: 'Изменить', exact: true }).click()
    await page.getByLabel('История').fill('Подпись большой истории')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
    expect(await db.albumEntrySource.count({ where: { entryId: entry.id } })).toBe(2000)
  } finally {
    if (familyId) await db.family.deleteMany({ where: { id: familyId } })
    if (userId) await db.user.deleteMany({ where: { id: userId } })
    await db.$disconnect()
  }
})

test('album deletion confirmations work without native dialogs', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const initData = signedInitData()
  await page.addInitScript((data) => {
    Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1', platform: 'android', ready() {} } })
  }, initData)
  const exchange = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.request().method() === 'POST')
  await page.goto('/')
  const auth = await (await exchange).json() as { accessToken: string }
  const headers = { Authorization: `Bearer ${auth.accessToken}` }
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await page.getByRole('button', { name: /Создать свою семью/ }).click()
  await expect(page.getByRole('heading', { name: 'Расскажите о ребёнке' })).toBeVisible()
  const home = await page.request.get('/api/v1/me/families', { headers })
  expect(home.status()).toBe(200)
  const familyId = ((await home.json()) as { ownFamilyId: string }).ownFamilyId
  expect(familyId).toBeTruthy()
  await page.evaluate(() => { window.confirm = () => false })
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await page.locator('.albums-heading').getByRole('button', { name: 'Создать альбом', exact: true }).click()
  await page.getByRole('button', { name: /Свободный альбом/ }).click()
  await page.getByLabel('Название альбома').fill('Архив путешествия')
  await page.getByRole('button', { name: 'Создать', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Архив путешествия', exact: true })).toBeVisible()

  const photoBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  for (const names of [['first-a.png', 'first-b.png'], ['second.png']]) {
    await showAlbumStories(page)
  await page.getByRole('button', { name: 'Добавить историю', exact: true }).click()
    await page.getByRole('button', { name: 'Загрузить новое', exact: true }).click()
    await page.getByLabel('Выбрать фотографии с устройства').setInputFiles(names.map((name) => ({ name, mimeType: 'image/png', buffer: photoBytes })))
    await expect(page.getByRole('status').filter({ hasText: `Выбрано: ${names.length} · добавлено: ${names.length}` })).toBeVisible()
    await page.getByRole('button', { name: 'Вернуться к альбому', exact: true }).click()
    await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  }
  const catalog = await (await page.request.get(`/api/v1/families/${familyId}/albums`, { headers })).json() as { items: { id: string; version: number }[] }
  const album = catalog.items[0]
  const entriesPath = `/api/v1/families/${familyId}/albums/${album.id}/entries`
  const attached = await (await page.request.get(entriesPath, { headers })).json() as { items: { id: string; sources: { sourceId: string }[] }[] }
  expect(attached.items).toHaveLength(2)
  const [first, second] = attached.items
  expect(first.sources).toHaveLength(2)
  const detachedMediaId = first.sources[0].sourceId
  const retainedMediaId = first.sources[1].sourceId
  const secondMediaId = second.sources[0].sourceId

  await showAlbumStories(page)
  await page.getByRole('button', { name: 'Открыть историю', exact: true }).first().click()
  await page.getByRole('button', { name: 'Изменить', exact: true }).click()
  await page.getByRole('button', { name: 'Убрать материал 1', exact: true }).click()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  const afterUnlink = await (await page.request.get(`${entriesPath}/${first.id}`, { headers })).json() as { entry: { sources: { sourceId: string }[] } }
  expect(afterUnlink.entry.sources.map((source) => source.sourceId)).toEqual([retainedMediaId])
  const detachedOriginal = await page.request.get(`/api/v1/families/${familyId}/media/${detachedMediaId}/content?variant=original`, { headers: { ...headers, 'X-Private-Media-Purpose': 'image' } })
  expect(detachedOriginal.status()).toBe(200)
  expect(await detachedOriginal.body()).toEqual(photoBytes)
  await showAlbumStories(page)
  await page.getByRole('button', { name: 'Открыть историю', exact: true }).first().click()
  await page.getByRole('button', { name: 'Убрать из альбома', exact: true }).click()
  const confirmation = page.getByRole('alertdialog')
  await expect(confirmation).toBeVisible()
  await expect(confirmation).toContainText('Оригиналы сохранятся')
  await confirmation.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(confirmation).toHaveCount(0)
  await page.getByRole('button', { name: 'Убрать из альбома', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: /Убрать историю/ }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await expect.poll(async () => ((await (await page.request.get(entriesPath, { headers })).json()) as { items: unknown[] }).items.length).toBe(1)

  const privateHeaders = { ...headers, 'X-Private-Media-Purpose': 'image' }
  for (const mediaId of [retainedMediaId, secondMediaId]) {
    const original = await page.request.get(`/api/v1/families/${familyId}/media/${mediaId}/content?variant=original`, { headers: privateHeaders })
    expect(original.status()).toBe(200)
    expect(await original.body()).toEqual(photoBytes)
  }

  await page.getByLabel('Меню альбома', { exact: true }).click()
  await page.getByRole('button', { name: 'Настройки альбома', exact: true }).click()
  await page.getByRole('button', { name: 'Удалить альбом', exact: true }).click()
  const albumConfirmation = page.getByRole('alertdialog')
  await expect(albumConfirmation).toContainText('Исходные материалы сохранятся')
  await albumConfirmation.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Удалить альбом', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Удалить альбом', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Удалить альбом', exact: true }).click()
  await expect(page.locator('[data-albums-route="catalog"]')).toBeVisible()
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/families/${familyId}/albums`, { headers })).json()) as { items: unknown[] }).items.length).toBe(0)
  await page.reload()
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await expect(page.getByText('Архив путешествия', { exact: true })).toHaveCount(0)
  const retained = await page.request.get(`/api/v1/families/${familyId}/media/${secondMediaId}/content?variant=original`, { headers: privateHeaders })
  expect(retained.status()).toBe(200)
  expect(await retained.body()).toEqual(photoBytes)
})

test('MAX authenticated album cover choices save and complete the picker', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const initData = signedInitData()
  await page.addInitScript((data) => { Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1', platform: 'ios', ready() {} } }) }, initData)
  const exchange = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.request().method() === 'POST')
  await page.goto('/')
  const auth = await (await exchange).json() as { accessToken: string }
  const headers = { Authorization: `Bearer ${auth.accessToken}` }
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  let familyId = ''
  await page.route('**/api/v1/families', async (route) => {
    if (route.request().method() !== 'POST' || familyId) return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(201)
    familyId = ((await response.json()) as { family: { id: string } }).family.id
    await route.fulfill({ response })
  })
  await page.getByRole('button', { name: /Создать свою семью/ }).click()
  await expect.poll(() => familyId).not.toBe('')
  page.on('console', (message) => {
    const text = message.text()
    let pathname: string
    try { pathname = new URL(message.location().url).pathname } catch { pathname = '' }
    const expectedControlProbe = pathname === '/api/v1/control/me' &&
      text === 'Failed to load resource: the server responded with a status of 403 (Forbidden)'
    if (message.type() === 'error' && !text.includes('status of 503 (Service Unavailable)') && !expectedControlProbe) {
      consoleErrors.push(text)
    }
  })
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await page.locator('.albums-heading').getByRole('button', { name: 'Создать альбом', exact: true }).click()
  await page.getByRole('button', { name: /Свободный альбом/ }).click()
  await page.getByLabel('Название альбома').fill('Обложка для проверки')
  await page.getByRole('button', { name: 'Создать', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Обложка для проверки', exact: true })).toBeVisible()

  const photos = [
    { name: 'cover-first-red.png', bytes: solidPng(240, 24, 24) },
    { name: 'cover-second-blue.png', bytes: solidPng(24, 48, 240) },
  ]
  for (const photo of photos) {
    await showAlbumStories(page)
  await page.getByRole('button', { name: 'Добавить историю', exact: true }).click()
    await page.getByRole('button', { name: 'Загрузить новое', exact: true }).click()
    await page.getByLabel('Выбрать фотографии с устройства').setInputFiles({ name: photo.name, mimeType: 'image/png', buffer: photo.bytes })
    await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 1 · добавлено: 1' })).toBeVisible()
    await page.getByRole('button', { name: 'Вернуться к альбому', exact: true }).click()
    await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  }

  const catalogPath = `/api/v1/families/${familyId}/albums`
  const initialCatalogResponse = await page.request.get(catalogPath, { headers })
  expect(initialCatalogResponse.status()).toBe(200)
  const initialCatalog = (await initialCatalogResponse.json()) as { items: { id: string; title: string; version: number; cover: { id: string } | null }[] }
  const album = initialCatalog.items.find((item) => item.title === 'Обложка для проверки')!
  const entriesResponse = await page.request.get(`/api/v1/families/${familyId}/albums/${album.id}/entries`, { headers })
  expect(entriesResponse.status()).toBe(200)
  const entries = (await entriesResponse.json()) as { items: { sources: { id: string; sourceId: string; available: boolean; kind: string }[] }[] }
  const sourceIds = entries.items.flatMap((entry) => entry.sources).filter((source) => source.available && source.kind === 'photo').map((source) => source.id)
  expect(sourceIds).toHaveLength(2)
  expect(sourceIds[0]).not.toBe(sourceIds[1])

  const capture = async (name: string) => {
    const directory = process.env.MEMOLY_ALBUM_COVER_EVIDENCE_DIR
    if (directory) await page.screenshot({ fullPage: false, path: `${directory}/${name}.png` })
  }
  await page.getByLabel('Меню альбома', { exact: true }).click()
  await page.getByRole('button', { name: 'Настройки альбома', exact: true }).click()
  await page.getByRole('button', { name: 'Выбрать обложку', exact: true }).click()
  await expect(page.locator('[data-albums-route="cover"]')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Выбрать этот кадр обложкой', exact: true })).toHaveCount(1)
  await page.getByRole('button', { name: 'Ещё кадры', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Выбрать этот кадр обложкой', exact: true })).toHaveCount(1)
  await capture('picker-before-selection')
  let failNextCoverPatch = true
  await page.route(`**/api/v1/families/${familyId}/albums/${album.id}`, async (route) => {
    if (!failNextCoverPatch || route.request().method() !== 'PATCH') return route.continue()
    failNextCoverPatch = false
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Synthetic temporary failure', requestId: randomUUID() } }) })
  })
  const failedResponsePromise = page.waitForResponse((response) => response.url().endsWith(`/api/v1/families/${familyId}/albums/${album.id}`) && response.request().method() === 'PATCH')
  await page.getByRole('button', { name: 'Выбрать этот кадр обложкой', exact: true }).click()
  const failedResponse = await failedResponsePromise
  const routeAfterFailedPatch = await page.locator('[data-albums-route]').getAttribute('data-albums-route')
  await expect(page.getByRole('alert')).toContainText('Не удалось загрузить альбомы.')
  await expect(page.locator('[data-albums-route="cover"]')).toBeVisible()
  await capture('picker-after-failed-patch')
  const manualResponsePromise = page.waitForResponse((response) => response.url().endsWith(`/api/v1/families/${familyId}/albums/${album.id}`) && response.request().method() === 'PATCH')
  await page.getByRole('button', { name: 'Выбрать этот кадр обложкой', exact: true }).click()
  const manualResponse = await manualResponsePromise
  const manualPayload = await manualResponse.json() as { album?: { id: string; version: number; cover: { id: string } | null } }
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  const routeAfterManual = await page.locator('[data-albums-route]').getAttribute('data-albums-route')
  await capture('picker-after-manual-selection')
  const manualCatalogResponse = await page.request.get(catalogPath, { headers })
  const manualCatalog = (await manualCatalogResponse.json()) as { items: { id: string; version: number; cover: { id: string } | null }[] }
  const persistedManualCoverId = manualCatalog.items.find((item) => item.id === album.id)?.cover?.id ?? null
  await page.reload()
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  let catalogCard = page.locator('.albums-card').filter({ hasText: 'Обложка для проверки' })
  await expect(catalogCard).toBeVisible()
  const manualCardPixel = await readImagePixel(catalogCard.locator('.albums-cover img'))
  expectDominantColor(manualCardPixel, 'blue')
  await capture('catalog-after-manual-reload')
  await catalogCard.click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await page.getByLabel('Меню альбома', { exact: true }).click()
  await page.getByRole('button', { name: 'Настройки альбома', exact: true }).click()
  await page.getByRole('button', { name: 'Выбрать обложку', exact: true }).click()
  const autoResponsePromise = page.waitForResponse((response) => response.url().endsWith(`/api/v1/families/${familyId}/albums/${album.id}`) && response.request().method() === 'PATCH')
  await page.getByRole('button', { name: 'Автоматическая обложка', exact: true }).click()
  const autoResponse = await autoResponsePromise
  const autoPayload = await autoResponse.json() as { album?: { id: string; version: number; cover: { id: string } | null } }
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  const routeAfterAutomatic = await page.locator('[data-albums-route]').getAttribute('data-albums-route')
  await capture('picker-after-automatic-selection')
  const autoCatalogResponse = await page.request.get(catalogPath, { headers })
  const autoCatalog = (await autoCatalogResponse.json()) as { items: { id: string; version: number; cover: { id: string } | null }[] }
  const persistedAutomaticCoverId = autoCatalog.items.find((item) => item.id === album.id)?.cover?.id ?? null
  const automaticFallbackSourceId = sourceIds[0]
  await page.reload()
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  catalogCard = page.locator('.albums-card').filter({ hasText: 'Обложка для проверки' })
  await expect(catalogCard).toBeVisible()
  const automaticCardPixel = await readImagePixel(catalogCard.locator('.albums-cover img'))
  expectDominantColor(automaticCardPixel, 'red')
  await capture('catalog-after-reload')

  console.log('ALBUM_COVER_EVIDENCE ' + JSON.stringify({
    failed: { status: failedResponse.status(), routeAfterResponse: routeAfterFailedPatch },
    manual: { status: manualResponse.status(), payloadCoverId: manualPayload.album?.cover?.id ?? null, persistedCoverId: persistedManualCoverId, selectedSourceId: sourceIds[1], routeAfterChoice: routeAfterManual, catalogPixelAfterReload: manualCardPixel },
    automatic: { status: autoResponse.status(), payloadCoverId: autoPayload.album?.cover?.id ?? null, persistedCoverId: persistedAutomaticCoverId, fallbackSourceId: automaticFallbackSourceId, routeAfterChoice: routeAfterAutomatic, catalogPixelAfterReload: automaticCardPixel },
    consoleErrors,
    pageErrors,
  }))
  expect(failedResponse.status()).toBe(503)
  expect(routeAfterFailedPatch).toBe('cover')
  expect(manualResponse.status()).toBe(200)
  expect(manualPayload.album?.cover?.id).toBe(sourceIds[1])
  expect(persistedManualCoverId).toBe(sourceIds[1])
  expect(autoResponse.status()).toBe(200)
  expect(autoPayload.album?.cover?.id).toBe(automaticFallbackSourceId)
  expect(persistedAutomaticCoverId).toBe(automaticFallbackSourceId)
  await expect(catalogCard.locator('.albums-cover img')).toBeVisible()
  expect(routeAfterManual).toBe('album')
  expect(routeAfterAutomatic).toBe('album')
  expect(consoleErrors).toEqual([])
  expect(pageErrors).toEqual([])
})

test('MAX authenticated albums persist year chapters and a text event through real API and navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const initData = signedInitData()
  await page.addInitScript((data) => { Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1', platform: 'android', ready() {} } }) }, initData)
  const exchange = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.request().method() === 'POST')
  await page.goto('/')
  const auth = await (await exchange).json() as { accessToken: string }
  const headers = { Authorization: `Bearer ${auth.accessToken}` }
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  let familyId = ''
  await page.route('**/api/v1/families', async (route) => {
    if (route.request().method() !== 'POST' || familyId) return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(201)
    familyId = ((await response.json()) as { family: { id: string } }).family.id
    await route.fulfill({ response })
  })
  await page.getByRole('button', { name: /Создать свою семью/ }).click()
  await expect.poll(() => familyId).not.toBe('')
  await expect(page.getByTestId('bottom-navigation')).toBeVisible()
  // A family album is available before the child profile is completed.
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  const createAlbum = page.locator('.albums-heading').getByRole('button', { name: 'Создать альбом', exact: true })
  await expect(createAlbum).toBeVisible()
  await createAlbum.click()
  await page.getByRole('button', { name: /Свободный альбом/ }).click()
  await page.getByLabel('Название альбома').fill('Семейная поездка')
  await page.getByRole('button', { name: 'Создать', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Семейная поездка', exact: true })).toBeVisible()
  const freePage = await page.request.get(`/api/v1/families/${familyId}/albums`, { headers })
  const freeAlbums = ((await freePage.json()) as { items: { id: string }[] }).items
  expect(freeAlbums).toHaveLength(1)
  const freeAlbumId = freeAlbums[0].id

  const publishedBeforeUpload = await page.request.get(`/api/v1/families/${familyId}/memories?limit=20`, { headers })
  expect(publishedBeforeUpload.status()).toBe(200)
  const publishedBeforeCount = ((await publishedBeforeUpload.json()) as { items: unknown[] }).items.length
  let memoryPosts = 0
  let uploadReservations = 0
  const albumAttachRequests: Array<{ key: string | undefined; body: unknown }> = []
  const memoryReads: string[] = []
  let loseFirstAttachResponse = true
  page.on('request', (request) => { if (request.method() === 'POST' && /\/api\/v1\/families\/[^/]+\/memories$/.test(new URL(request.url()).pathname)) memoryPosts += 1 })
  page.on('request', (request) => { if (request.method() === 'POST' && /\/api\/v1\/families\/[^/]+\/uploads$/.test(new URL(request.url()).pathname)) uploadReservations += 1 })
  page.on('request', (request) => { const url = new URL(request.url()); if (request.method() === 'GET' && /\/api\/v1\/families\/[^/]+\/memories(?:\/|$)/.test(url.pathname)) memoryReads.push(url.pathname) })
  await page.route('**/api/v1/families/*/albums/*/entries', async (route) => {
    const request = route.request()
    if (request.method() !== 'POST') return route.continue()
    albumAttachRequests.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() })
    if (loseFirstAttachResponse) {
      loseFirstAttachResponse = false
      const committed = await route.fetch()
      expect(committed.status()).toBe(201)
      await route.abort('failed')
      return
    }
    await route.continue()
  })
  await showAlbumStories(page)
  await page.getByRole('button', { name: 'Добавить историю', exact: true }).click()
  await page.getByRole('button', { name: 'Загрузить новое', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Добавить фотографии' })).toBeVisible()
  await expect(page.locator('.memoly-add-page .memoly-add-caption')).toHaveCount(0)
  await expect(page.locator('.memoly-add-page .memoly-add-date')).toHaveCount(0)
  const photoBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  await page.getByLabel('Выбрать фотографии с устройства').setInputFiles({ name: 'album-photo.png', mimeType: 'image/png', buffer: photoBytes })
  await expect(page.getByRole('button', { name: 'Повторить неуспешные', exact: true })).toBeVisible()
  expect(uploadReservations).toBe(1)
  expect(albumAttachRequests).toHaveLength(1)
  await page.getByRole('button', { name: 'Повторить неуспешные', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 1 · добавлено: 1' })).toBeVisible()
  await page.getByRole('button', { name: 'Вернуться к альбому', exact: true }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  expect(memoryPosts).toBe(0)
  expect(uploadReservations).toBe(1)
  expect(albumAttachRequests).toHaveLength(2)
  expect(albumAttachRequests[0]?.key).toBe(albumAttachRequests[1]?.key)
  expect(albumAttachRequests[0]?.body).toEqual(albumAttachRequests[1]?.body)
  const publishedAfterUpload = await page.request.get(`/api/v1/families/${familyId}/memories?limit=20`, { headers })
  expect(((await publishedAfterUpload.json()) as { items: unknown[] }).items).toHaveLength(publishedBeforeCount)
  await page.reload()
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await page.getByRole('button', { name: /Семейная поездка/ }).click()
  const attachedAlbum = await page.request.get(`/api/v1/families/${familyId}/albums/${freeAlbumId}/entries`, { headers })
  expect(attachedAlbum.status()).toBe(200)
  const attachedEntry = ((await attachedAlbum.json()) as { items: { sources: { memoryId: string | null; sourceKind: string; sourceId: string; kind: string; attachment: { id: string; source: string } | null }[] }[] }).items[0]
  expect(attachedEntry.sources).toHaveLength(1)
  expect(attachedEntry.sources[0]).toEqual(expect.objectContaining({ memoryId: null, sourceKind: 'private_storage', sourceId: expect.any(String), kind: 'photo', available: true, attachment: expect.objectContaining({ id: expect.any(String), source: 'private_storage' }) }))
  await showAlbumStories(page)
  await page.getByRole('button', { name: 'Открыть историю', exact: true }).click()
  await expect(page.locator('.albums-entry-detail')).toBeVisible()
  if (process.env.MEMOLY_ALBUM_UPLOAD_SCREENSHOT) await page.screenshot({ fullPage: false, path: process.env.MEMOLY_ALBUM_UPLOAD_SCREENSHOT })
  const readsBeforeViewer = memoryReads.length
  await page.getByRole('button', { name: 'Открыть фото 1', exact: true }).click()
  await expect(page.locator('[data-mixed-viewer]')).toBeVisible()
  await expect(page.getByText('Фото в альбоме', { exact: true })).toBeVisible()
  await expect(page.getByText('Без даты', { exact: true })).toBeVisible()
  await expect.poll(() => page.locator('[data-mixed-viewer] img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  expect(memoryReads.slice(readsBeforeViewer)).toEqual([])
  const openMaterial = page.getByRole('button', { name: 'Открыть фото 1', exact: true })
  await page.getByRole('button', { name: 'Закрыть просмотр', exact: true }).click()
  await expect(page.locator('[data-mixed-viewer]')).toHaveCount(0)
  await expect(openMaterial).toBeFocused()
  await openMaterial.click()
  await expect(page.locator('[data-mixed-viewer]')).toBeVisible()
  await page.goBack()
  await expect(page.locator('[data-mixed-viewer]')).toHaveCount(0)
  await openMaterial.click()
  await expect(page.locator('[data-mixed-viewer]')).toBeVisible()
  expect(memoryReads.slice(readsBeforeViewer)).toEqual([])
  expect(memoryPosts).toBe(0)

  const avatar = await uploadAvatar(page, headers, familyId)
  const childResponse = await page.request.put(`/api/v1/families/${familyId}/child`, { headers, data: { name: 'Альбомная Алиса', birthDate: '2024-01-02', sex: 'girl', avatarMediaId: avatar, avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null } })
  expect(childResponse.status()).toBe(200)
  await page.reload()
  // The confirmed family remains selected across reload; continue in that
  // persisted scope after completing the child profile through the real API.
  await expect(page.getByTestId('bottom-navigation')).toBeVisible()
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await page.locator('.albums-heading').getByRole('button', { name: 'Создать альбом', exact: true }).click()
  await page.getByRole('button', { name: /Первый год/ }).click()
  await page.getByRole('button', { name: 'Создать', exact: true }).click()
  await expect(page.locator('.albums-timeline .albums-entry-card')).toHaveCount(12)
  await expect(page.getByRole('button', { name: 'Нам 1 месяц', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Нам 2 месяца', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Все 12 месяцев', exact: true }).click()
  await expect(page.locator('.albums-month-overview .albums-entry-card')).toHaveCount(12)
  await page.getByRole('button', { name: 'Нам 7 месяцев', exact: true }).click()
  await page.getByLabel('Меню месяца', { exact: true }).click()
  await page.getByRole('button', { name: 'Редактировать историю', exact: true }).click()
  await page.getByLabel('История').fill('Синтетическая история седьмого месяца')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByText('Синтетическая история седьмого месяца')).toBeVisible()
  await page.getByRole('button', { name: '‹ Назад', exact: true }).click()
  await page.getByRole('button', { name: '‹ Альбом', exact: true }).click()
  await page.getByRole('button', { name: '‹ Альбомы', exact: true }).click()
  await page.locator('.albums-heading').getByRole('button', { name: 'Создать альбом', exact: true }).click()
  await page.getByRole('button', { name: /Первые открытия/ }).click()
  await page.getByRole('button', { name: 'Создать', exact: true }).click()
  await page.getByRole('button', { name: '+ Первая улыбка', exact: true }).click()
  await page.getByLabel('История').fill('Текстовое событие без фотографии')
  await page.getByLabel('Когда это было').selectOption('month')
  await page.getByLabel('Месяц и год').fill('2024-03')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByText('Текстовое событие без фотографии')).toBeVisible()
  await expect(page.getByText('Март 2024', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await expect(page.getByText('Текстовое событие без фотографии')).toBeVisible()
  const catalog = await (await page.request.get(`/api/v1/families/${familyId}/albums`, { headers })).json()
  const year = catalog.items.find((album: { kind: string }) => album.kind === 'year')
  const chapters = await (await page.request.get(`/api/v1/families/${familyId}/albums/${year.id}/entries`, { headers })).json()
  expect(chapters.items).toHaveLength(12)
  expect(chapters.items.find((entry: { monthNumber: number }) => entry.monthNumber === 7).caption).toBe('Синтетическая история седьмого месяца')
  const events = catalog.items.find((album: { kind: string }) => album.kind === 'events')
  const stories = await (await page.request.get(`/api/v1/families/${familyId}/albums/${events.id}/entries`, { headers })).json()
  expect(stories.items[0].date).toEqual({ precision: 'month', value: '2024-03' })
  expect(stories.items[0].sources).toEqual([])
})

test('MAX first-year mobile baseline: two-child catalog, empty and filled months, edit, viewer, and clear', async ({ page }) => {
  const queueRetryAllowance = 60_000
  test.setTimeout(120_000 + queueRetryAllowance)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const initData = signedInitData()
  await page.addInitScript((data) => { Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1', platform: 'android', ready() {} } }) }, initData)
  const exchange = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.request().method() === 'POST')
  await page.goto('/')
  const auth = await (await exchange).json() as { accessToken: string }
  const headers = { Authorization: `Bearer ${auth.accessToken}` }
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  let familyId = ''
  await page.route('**/api/v1/families', async (route) => {
    if (route.request().method() !== 'POST' || familyId) return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(201)
    familyId = ((await response.json()) as { family: { id: string } }).family.id
    await route.fulfill({ response })
  })
  await page.getByRole('button', { name: /Создать свою семью/ }).click()
  await expect.poll(() => familyId).not.toBe('')

  const firstAvatar = await uploadAvatar(page, headers, familyId)
  const firstProfile = await page.request.put(`/api/v1/families/${familyId}/child`, { headers, data: { name: 'Лиля', birthDate: '2024-01-02', sex: 'girl', avatarMediaId: firstAvatar, avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null } })
  expect(firstProfile.status()).toBe(200)
  const secondAvatar = await uploadAvatar(page, headers, familyId)
  const secondProfile = await page.request.post(`/api/v1/families/${familyId}/children`, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { name: 'Миша', birthDate: '2025-03-04', sex: 'boy', avatarMediaId: secondAvatar, avatarCrop: { x: 0, y: 0, width: 1, height: 1 } } })
  expect(secondProfile.status()).toBe(201)
  const family = await (await page.request.get(`/api/v1/families/${familyId}`, { headers: { ...headers, 'X-Memoly-Children': '1' } })).json() as { children: Array<{ id: string; name: string }> }
  expect(family.children.map((child) => child.name)).toEqual(['Лиля', 'Миша'])
  const lilyaId = family.children[0]!.id
  const mishaId = family.children[1]!.id

  await page.reload()
  await expect.poll(async () => (await page.getByTestId('bottom-navigation').count()) > 0 || (await page.locator('.family-hub-card').count()) > 0).toBe(true)
  const familyHubCards = page.locator('.family-hub-card')
  if (await familyHubCards.count()) await familyHubCards.first().click()
  await expect(page.getByTestId('bottom-navigation')).toBeVisible()
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await page.locator('.albums-heading').getByRole('button', { name: 'Создать альбом', exact: true }).click()
  await page.getByRole('button', { name: /Первый год/ }).click()
  await page.getByLabel('Для кого этот альбом').selectOption(mishaId)
  await page.getByLabel('Название альбома').fill('Первый год Миши')
  await page.getByRole('button', { name: 'Создать', exact: true }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await expect(page.locator('.albums-timeline .albums-entry-card')).toHaveCount(12)
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  let monthUploadActive = false
  let monthPhotoPath = ''
  let monthBatchPath = ''
  const uploadPath = `/api/v1/families/${familyId}/uploads`
  const uploadFinalizePath = new RegExp(`^${uploadPath}/[0-9a-f-]{36}/finalize$`, 'i')
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    if (monthUploadActive && text === 'Failed to load resource: the server responded with a status of 429 (Too Many Requests)') {
      let pathname: string
      try { pathname = new URL(message.location().url).pathname } catch { pathname = '' }
      if (pathname && (pathname === monthPhotoPath || pathname === monthBatchPath || pathname === uploadPath || uploadFinalizePath.test(pathname))) return
    }
    consoleErrors.push(text)
  })
  page.on('pageerror', (error) => pageErrors.push(error.message))
  const yearAlbum = ((await (await page.request.get(`/api/v1/families/${familyId}/albums`, { headers })).json()) as { items: Array<{ id: string; childId: string | null; kind: string }> }).items.find((album) => album.kind === 'year')!
  expect(yearAlbum.childId).toBe(mishaId)
  const entriesPath = `/api/v1/families/${familyId}/albums/${yearAlbum.id}/entries`
  const months = await page.request.get(`${entriesPath}?view=month-summary`, { headers })
  expect(months.ok()).toBe(true)
  const firstMonth = ((await months.json()) as { items: Array<{ id: string; monthNumber: number }> }).items.find((month) => month.monthNumber === 1)!
  monthPhotoPath = `${entriesPath}/${firstMonth.id}/photos`
  monthBatchPath = `${entriesPath}/${firstMonth.id}/photo-batches`
  for (const album of [
    { kind: 'workshop', title: 'Мастерская Лили', childId: lilyaId },
    { kind: 'events', title: 'Первые открытия Лили', childId: lilyaId },
    { kind: 'free', title: 'Семейная поездка', childId: null },
  ]) {
    const created = await page.request.post(`/api/v1/families/${familyId}/albums`, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { ...album, description: null } })
    expect(created.status()).toBe(201)
  }

  const capture = async (name: string) => {
    const dir = process.env.MEMOLY_FIRST_YEAR_EVIDENCE_DIR
    if (!dir) return
    mkdirSync(dir, { recursive: true })
    if (name.startsWith('catalog-')) {
      for (const group of await page.locator('[data-albums-group]').all()) {
        await group.scrollIntoViewIfNeeded()
        await expect.poll(() => group.locator('img').evaluateAll((images) => images.every((element) => { const image = element as HTMLImageElement; return image.complete && image.naturalWidth > 0 }))).toBe(true)
      }
    }
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await page.evaluate(() => window.scrollTo(0, 0))
    await expect.poll(() => page.locator('.albums-surface img').evaluateAll((images) => images.every((element) => { const image = element as HTMLImageElement; return image.complete && image.naturalWidth > 0 }))).toBe(true)
    const geometry = await page.evaluate(() => {
      const rect = (selector: string) => {
        const element = document.querySelector(selector)
        if (!element) return null
        const box = element.getBoundingClientRect()
        return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }
      }
      const computed = (selector: string, property: 'fontSize' | 'flexBasis') => {
        const element = document.querySelector(selector)
        return element ? getComputedStyle(element)[property] : null
      }
      return { width: innerWidth, height: innerHeight, scrollY, documentWidth: document.documentElement.scrollWidth, horizontalOverflow: document.documentElement.scrollWidth > innerWidth, fontsStatus: document.fonts.status, rootFontSize: getComputedStyle(document.documentElement).fontSize, yearTitleFontSize: computed('.albums-year-copy h1', 'fontSize'), yearModesFontSize: computed('.albums-year-modes button', 'fontSize'), yearCopyFlexBasis: computed('.albums-year-copy', 'flexBasis'), intro: rect('.albums-year-intro, .albums-intro'), cover: rect('.albums-year-cover'), yearCopy: rect('.albums-year-copy'), yearTitle: rect('.albums-year-copy h1'), progress: rect('.albums-year-progress progress'), modes: rect('.albums-year-modes'), catalog: rect('.albums-catalog'), card: rect('.albums-card'), chips: rect('.albums-chips'), yearAddBadge: rect('.albums-year-add'), firstRow: rect('.albums-entry-card') }
    })
    await page.screenshot({ path: join(dir, `${name}.png`), fullPage: name.startsWith('catalog-'), animations: 'disabled' })
    appendFileSync(join(dir, 'geometry.jsonl'), `${JSON.stringify({ name, ...geometry })}\n`)
  }

  await page.getByRole('button', { name: '‹ Альбомы', exact: true }).click()
  await expect(page.locator('[data-albums-route="catalog"]')).toBeVisible()
  await expect(page.locator('[data-albums-group]')).toHaveCount(3)
  await capture('catalog-empty-cover-390')
  for (const width of [320, 430]) {
    await page.setViewportSize({ width, height: 844 })
    await capture(`catalog-empty-cover-${width}`)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  for (const album of [
    { kind: 'workshop', title: 'Мастерская Лили' },
    { kind: 'events', title: 'Первые открытия Лили' },
    { kind: 'free', title: 'Семейная поездка' },
  ]) {
    await page.locator('.albums-card').filter({ hasText: album.title }).click()
    await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
    await expect(page.getByRole('heading', { name: album.title, exact: true })).toBeVisible()
    await capture(`inner-${album.kind}-390`)
    await page.getByRole('button', { name: '‹ Альбомы', exact: true }).click()
    await expect(page.locator('[data-albums-route="catalog"]')).toBeVisible()
  }
  const initialYearCard = page.locator('.albums-card').filter({ hasText: 'Первый год Миши' })
  await page.setViewportSize({ width: 390, height: 400 })
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  const catalogMetrics = await page.evaluate(() => ({ viewportHeight: innerHeight, documentHeight: document.documentElement.scrollHeight, maxScrollY: Math.max(0, document.documentElement.scrollHeight - innerHeight) }))
  const targetCatalogScroll = Math.min(240, catalogMetrics.maxScrollY)
  expect(targetCatalogScroll).toBeGreaterThan(0)
  await page.evaluate((scrollY) => window.scrollTo(0, scrollY), targetCatalogScroll)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(targetCatalogScroll)
  await initialYearCard.scrollIntoViewIfNeeded()
  const catalogScrollBeforeYear = await page.evaluate(() => window.scrollY)
  expect(catalogScrollBeforeYear).toBeGreaterThan(0)
  await initialYearCard.click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await page.getByRole('button', { name: '‹ Альбомы', exact: true }).click()
  await expect(page.locator('[data-albums-route="catalog"]')).toBeVisible()
  await expect(page.locator('.albums-card')).toHaveCount(4)
  const catalogScrollAfterReturn = await page.evaluate(() => window.scrollY)
  const catalogScrollDelta = Math.abs(catalogScrollAfterReturn - catalogScrollBeforeYear)
  const returnedCatalogMetrics = await page.evaluate(() => ({ documentHeight: document.documentElement.scrollHeight, maxScrollY: Math.max(0, document.documentElement.scrollHeight - innerHeight), groupCount: document.querySelectorAll('.albums-group').length }))
  const scrollEvidence = { name: 'catalog-scroll-return-390', ...catalogMetrics, requestedScrollY: targetCatalogScroll, scrollBeforeYear: catalogScrollBeforeYear, scrollAfterReturn: catalogScrollAfterReturn, restorationDelta: catalogScrollDelta, ...returnedCatalogMetrics }
  console.log('FIRST_YEAR_CATALOG_RETURN', JSON.stringify(scrollEvidence))
  expect(returnedCatalogMetrics.groupCount).toBe(3)
  expect(catalogScrollAfterReturn).toBeGreaterThan(0)
  expect(catalogScrollAfterReturn).toBeLessThanOrEqual(returnedCatalogMetrics.maxScrollY)
  const evidenceDir = process.env.MEMOLY_FIRST_YEAR_EVIDENCE_DIR
  if (evidenceDir) appendFileSync(join(evidenceDir, 'geometry.jsonl'), `${JSON.stringify(scrollEvidence)}\n`)
  await initialYearCard.scrollIntoViewIfNeeded()
  await expect(initialYearCard).toBeInViewport()
  await initialYearCard.click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.albums-timeline .albums-entry-card')).toHaveCount(12)
  const yearIntro = page.locator('.albums-year-intro')
  await expect(yearIntro).toContainText('Миша')
  await expect(page.getByRole('heading', { name: 'Первый год Миши', exact: true })).toBeVisible()
  await expect(yearIntro).toContainText('0 из 12 месяцев заполнено')
  await expect(yearIntro.locator('progress')).toHaveJSProperty('value', 0)
  await capture('year-empty-390')
  for (const width of [320, 430]) {
    await page.setViewportSize({ width, height: 844 })
    await capture(`year-empty-${width}`)
  }
  await page.setViewportSize({ width: 390, height: 844 })

  await page.getByRole('button', { name: 'Нам 1 месяц', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Нам 1 месяц', exact: true })).toBeVisible()
  await expect(page.getByText('Фотографий пока нет', { exact: true })).toBeVisible()
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    await capture(`month-empty-${width}`)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByLabel('Меню месяца', { exact: true }).click()
  await page.getByRole('button', { name: 'Редактировать историю', exact: true }).click()
  await page.getByLabel('История').fill('Первый синтетический момент')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить фотографии', exact: true }).click()
  await page.getByRole('button', { name: 'С устройства', exact: true }).click()
  const photos = [
    [24, 48, 240, 640, 420], [65, 110, 90, 480, 640], [185, 113, 120, 540, 540],
    [188, 133, 43, 640, 480], [99, 59, 119, 480, 640], [44, 137, 145, 640, 450], [154, 110, 86, 540, 540],
  ]
  const upload = page.getByLabel('Выбрать фотографии с устройства')
  async function uploadMonthPhotos(files: Parameters<typeof upload.setInputFiles>[0], expectedStatus: string) {
    monthUploadActive = true
    try {
      await upload.setInputFiles(files)
      await expect(page.getByRole('status').filter({ hasText: expectedStatus })).toBeVisible({ timeout: 35_000 + queueRetryAllowance })
    } finally {
      monthUploadActive = false
    }
  }
  const attachRoute = `**${monthPhotoPath}`
  let rateLimitedAttach: { key: string; body: string | null; sentAt: number } | undefined
  let retriedAttach = false
  await page.route(attachRoute, async (route) => {
    const request = route.request()
    if (request.method() !== 'POST') return route.continue()
    const key = request.headers()['idempotency-key']!
    if (!rateLimitedAttach) {
      expect(key).toBeTruthy()
      rateLimitedAttach = { key, body: request.postData(), sentAt: performance.now() }
      await route.fulfill({
        status: 429, headers: { 'Retry-After': '1' },
        json: { error: { code: 'RATE_LIMITED', message: 'Retry after one second', requestId: randomUUID() } },
      })
      return
    }
    if (!retriedAttach) {
      expect(key).toBe(rateLimitedAttach.key)
      expect(request.postData()).toBe(rateLimitedAttach.body)
      expect(performance.now() - rateLimitedAttach.sentAt).toBeGreaterThanOrEqual(950)
      retriedAttach = true
    }
    await route.continue()
  })
  try {
    await uploadMonthPhotos(photos.map(([r, g, b, width, height], index) => ({
      name: `month-synthetic-${index}.png`, mimeType: 'image/png', buffer: solidPng(r, g, b, width, height),
    })), 'Выбрано: 7 · добавлено: 7')
    expect(retriedAttach).toBe(true)
  } finally {
    await page.unroute(attachRoute)
  }
  await page.getByRole('button', { name: 'Вернуться к месяцу', exact: true }).click()
  await expect(page.locator('[data-month-photo]')).toHaveCount(7)
  const lead = page.locator('.month-collage-cover')
  const initialCover = await lead.getAttribute('data-month-cover')
  expect(initialCover).toBeTruthy()
  const initialLead = (await lead.boundingBox())!
  const firstLower = (await page.getByRole('button', { name: 'Открыть фото 2', exact: true }).boundingBox())!
  expect(initialLead.width / initialLead.height).toBeCloseTo(1.5, 2)
  expect(firstLower.y - initialLead.y - initialLead.height).toBeCloseTo(2, 0)
  await expect(page.getByRole('button', { name: 'Открыть фото 2', exact: true })).toHaveCSS('border-radius', '0px')
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    await capture(`month-filled-${width}`)
  }
  await page.setViewportSize({ width: 320, height: 844 })
  await page.evaluate(() => document.documentElement.style.setProperty('font-size', '32px', 'important'))
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await capture('month-filled-320-text-200')
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
  await page.setViewportSize({ width: 390, height: 844 })
  const coverIcon = lead.getByRole('img', { name: 'Обложка месяца', exact: true })
  await expect(coverIcon).toBeVisible()
  await expect(lead.getByRole('button')).toHaveCount(1)
  const coverIconBox = (await coverIcon.boundingBox())!
  expect(coverIconBox.width).toBeLessThanOrEqual(24)
  expect(coverIconBox.height).toBeLessThanOrEqual(24)
  await page.getByLabel('Меню месяца', { exact: true }).click()
  await page.getByRole('button', { name: 'Обложка месяца', exact: true }).click()
  await expect(page.locator('[data-mixed-viewer]')).toHaveCount(0)
  const candidate = page.getByRole('button', { name: 'Фото 4', exact: true })
  const chosenCover = await candidate.getAttribute('data-month-choice')
  await candidate.click()
  await expect(page.getByLabel('Предпросмотр выбранной фотографии')).toBeVisible()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(lead).toHaveAttribute('data-month-cover', chosenCover!)
  await expect(page.locator(`[data-month-photo="${chosenCover}"]`)).toHaveCount(1)
  await page.getByLabel('Меню месяца', { exact: true }).click()
  await page.getByRole('button', { name: 'Обложка месяца', exact: true }).click()
  await page.getByRole('button', { name: 'Выбирать автоматически', exact: true }).click()
  await page.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(lead).toHaveAttribute('data-month-cover', chosenCover!)
  await page.getByRole('button', { name: 'Добавить фотографии', exact: true }).click()
  await page.getByRole('button', { name: 'С устройства', exact: true }).click()
  await uploadMonthPhotos([
    { name: 'not-a-photo.mov', mimeType: 'video/quicktime', buffer: Buffer.alloc(64) },
    ...Array.from({ length: 11 }, (_, index) => ({ name: `extra-${index}.png`, mimeType: 'image/png', buffer: solidPng(100, 140, index, 32, 48) })),
  ], 'Выбрано: 12 · добавлено: 11 · с ошибкой: 1')
  await expect(page.getByText(/Здесь можно добавлять только фотографии\./)).toBeVisible()
  await page.getByRole('button', { name: 'Вернуться к месяцу', exact: true }).click()
  await expect(lead).toHaveAttribute('data-month-cover', chosenCover!)
  await expect(page.getByText('18 фотографий', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '‹ Назад', exact: true }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await expect(page.locator('.albums-timeline .albums-entry-row.is-filled')).toHaveCount(1)
  await expect(page.locator('.albums-timeline [data-entry-cover]')).toHaveAttribute('data-entry-cover', chosenCover!)

  await page.getByLabel('Меню альбома', { exact: true }).click()
  await page.getByRole('button', { name: 'Настройки альбома' }).click()
  await page.getByRole('button', { name: 'Выбрать обложку', exact: true }).click()
  await expect(page.locator('[data-albums-route="cover"]')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Выбрать этот кадр обложкой' }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Выбрать этот кадр обложкой' }).first().click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await expect(yearIntro).toContainText('1 из 12 месяцев заполнено')
  await expect(yearIntro.locator('progress')).toHaveJSProperty('value', 1)
  await expect(yearIntro.locator('.albums-year-cover img')).toBeVisible()
  await expect.poll(() => yearIntro.locator('.albums-year-cover img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await capture('year-filled-390')
  await page.getByRole('button', { name: 'Все 12 месяцев', exact: true }).click()
  await expect(page.locator('.albums-month-overview .albums-entry-card')).toHaveCount(12)
  await expect(page.locator('.albums-month-overview [data-entry-cover]')).toHaveAttribute('data-entry-cover', chosenCover!)
  await capture('year-overview-390')
  await page.getByRole('button', { name: 'Линия времени', exact: true }).click()
  for (const width of [320, 430]) {
    await page.setViewportSize({ width, height: 844 })
    await capture(`year-filled-${width}`)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '‹ Альбомы', exact: true }).click()
  await expect(page.locator('[data-albums-group]')).toHaveCount(3)
  await expect(page.locator(`[data-albums-group="${lilyaId}"]`)).toContainText('Мастерская Лили')
  await expect(page.locator(`[data-albums-group="${lilyaId}"]`)).toContainText('Первые открытия Лили')
  await expect(page.locator(`[data-albums-group="${mishaId}"]`)).toContainText('Первый год Миши')
  await expect(page.locator('[data-albums-group="family"]')).toContainText('Семейная поездка')
  await expect(page.locator('.albums-card')).toHaveCount(4)
  await capture('catalog-filled-cover-390')
  for (const width of [320, 430]) {
    await page.setViewportSize({ width, height: 844 })
    await capture(`catalog-filled-cover-${width}`)
  }
  await page.setViewportSize({ width: 390, height: 844 })
  const albumCard = page.locator('.albums-card').filter({ hasText: 'Первый год Миши' })
  await albumCard.click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await page.getByLabel('Меню альбома', { exact: true }).click()
  await page.getByRole('button', { name: 'Настройки альбома' }).click()
  await page.getByLabel('Название альбома').fill('Первый год Миши: первые двенадцать месяцев нашей семейной истории')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Первый год Миши: первые двенадцать месяцев нашей семейной истории', exact: true })).toBeVisible()
  await page.setViewportSize({ width: 320, height: 844 })
  await page.evaluate(() => document.documentElement.style.setProperty('font-size', '32px', 'important'))
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await capture('year-long-title-320-text-200')
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Нам 1 месяц', exact: true }).click()
  await expect(page.locator('[data-albums-route="entry"]')).toBeVisible()
  await expect(page.locator('.albums-entry-detail')).toContainText('Первый синтетический момент')
  await page.getByRole('button', { name: '‹ Назад', exact: true }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await page.getByRole('button', { name: 'Нам 1 месяц', exact: true }).click()
  await page.getByLabel('Меню месяца', { exact: true }).click()
  await page.getByRole('button', { name: 'Редактировать историю', exact: true }).click()
  await page.getByLabel('История').fill('Отредактированный синтетический момент')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByText('Отредактированный синтетический момент', { exact: true })).toBeVisible()
  await expect(lead).toHaveAttribute('data-month-cover', chosenCover!)
  const openMaterial = page.getByRole('button', { name: 'Открыть фото 1', exact: true })
  await coverIcon.scrollIntoViewIfNeeded()
  const iconPosition = (await coverIcon.boundingBox())!
  await page.mouse.click(iconPosition.x + iconPosition.width / 2, iconPosition.y + iconPosition.height / 2)
  await expect(page.locator('[data-mixed-viewer]')).toBeVisible()
  await expect.poll(() => page.locator('[data-mixed-viewer] [data-carousel-active=true] img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await expect(page.locator('[data-mixed-viewer]')).toContainText('1 / 18')
  await page.getByRole('button', { name: 'Закрыть просмотр', exact: true }).click()
  await expect(page.locator('[data-mixed-viewer]')).toHaveCount(0)
  await expect(openMaterial).toBeFocused()
  await page.getByLabel('Меню месяца', { exact: true }).click()
  await page.getByRole('button', { name: 'Убрать фотографию', exact: true }).click()
  await page.locator(`[data-month-choice="${chosenCover}"]`).click()
  await page.getByRole('button', { name: 'Убрать из месяца', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Убрать фотографию', exact: true }).click()
  await expect(lead).toHaveAttribute('data-month-cover', initialCover!)
  await expect(page.getByText('17 фотографий', { exact: true })).toBeVisible()
  await page.getByLabel('Меню месяца', { exact: true }).click()
  await page.getByRole('button', { name: 'Очистить главу', exact: true }).click()
  const clearConfirmation = page.getByRole('alertdialog')
  await expect(clearConfirmation).toContainText('Номер месяца и оригиналы сохранятся')
  await clearConfirmation.getByRole('button', { name: 'Очистить главу', exact: true }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await expect(page.locator('.albums-timeline .albums-entry-row.is-filled')).toHaveCount(0)
  expect(consoleErrors).toEqual([])
  expect(pageErrors).toEqual([])
})

test('all album kinds accept an eleven-photo device selection and preserve it after editing', async ({ page }, testInfo) => {
  test.setTimeout(300_000)
  await page.setViewportSize({ width: 390, height: 844 })
  const initData = signedInitData()
  await page.addInitScript((data) => { Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1', platform: 'android', ready() {} } }) }, initData)
  const exchange = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.request().method() === 'POST')
  await page.goto('/')
  const auth = await (await exchange).json() as { accessToken: string }
  const headers = { Authorization: `Bearer ${auth.accessToken}` }
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await page.getByRole('button', { name: /Создать свою семью/ }).click()
  await expect(page.getByRole('heading', { name: 'Расскажите о ребёнке' })).toBeVisible()
  const home = await (await page.request.get('/api/v1/me/families', { headers })).json() as { ownFamilyId: string }
  const familyId = home.ownFamilyId
  const avatar = await uploadAvatar(page, headers, familyId)
  const profile = await page.request.put(`/api/v1/families/${familyId}/child`, { headers, data: { name: 'Синтетический ребёнок', birthDate: '2025-01-02', sex: 'girl', avatarMediaId: avatar, avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null } })
  expect(profile.status()).toBe(200)
  const family = await (await page.request.get(`/api/v1/families/${familyId}`, { headers: { ...headers, 'X-Memoly-Children': '1' } })).json() as { children: Array<{ id: string }> }
  const cases = [
    { kind: 'free', title: 'Большая семейная подборка', childId: null },
    { kind: 'events', title: 'Большое открытие', childId: family.children[0].id },
    { kind: 'workshop', title: 'Большая мастерская', childId: family.children[0].id },
  ]
  let pickerSources: unknown[] = []
  let workshopAlbumId = ''
  for (const input of cases) {
    const response = await page.request.post(`/api/v1/families/${familyId}/albums`, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: input })
    expect(response.status()).toBe(201)
    const { album } = await response.json() as { album: { id: string } }
    if (input.kind === 'workshop') workshopAlbumId = album.id
    let rejectedSource = false
    let changes = 0
    const sourceRoute = `**/api/v1/families/${familyId}/albums/${album.id}/entries/*/sources`
    if (input.kind === 'free') await page.route(sourceRoute, async (route) => {
      if (route.request().method() === 'PATCH' && ++changes === 1) {
        rejectedSource = true
        return route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Synthetic rejected attachment', requestId: randomUUID() } }) })
      }
      return route.continue()
    })
    await page.reload()
    const hub = page.getByRole('button', { name: /Владелец/ })
    if (await hub.count()) await hub.first().click()
    await expect(page.getByTestId('bottom-navigation')).toBeVisible()
    await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
    await page.getByRole('button', { name: new RegExp(input.title) }).click()
    if (input.kind === 'free') await showAlbumStories(page)
    await page.getByRole('button', { name: input.kind === 'workshop' ? 'Добавить работу' : 'Добавить историю', exact: true }).click()
    await page.getByLabel(input.kind === 'events' ? 'Название события' : 'Название (необязательно)').fill('Одна большая история')
    await page.getByRole('button', { name: 'Загрузить новое', exact: true }).click()
    await page.getByLabel('Выбрать фотографии с устройства').setInputFiles(Array.from({ length: 11 }, (_, index) => ({ name: `photo-${index}.png`, mimeType: 'image/png', buffer: solidPng(index * 20, 90, 100, 100, 120) })))
    if (input.kind === 'free') {
      await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 11 · добавлено: 10 · с ошибкой: 1' })).toBeVisible({ timeout: 140_000 })
      expect(rejectedSource).toBe(true)
      await page.getByRole('button', { name: 'Повторить неуспешные', exact: true }).click()
    }
    await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 11 · добавлено: 11' })).toBeVisible({ timeout: 140_000 })
    await page.getByRole('button', { name: 'Вернуться к альбому', exact: true }).click()
    await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
    const path = `/api/v1/families/${familyId}/albums/${album.id}/entries?view=collection-summary`
    const stored = await (await page.request.get(path, { headers })).json() as { items: Array<{ id: string; sourceCount: number }> }
    expect(stored.items.reduce((total, entry) => total + entry.sourceCount, 0)).toBe(11)
    expect(stored.items.length).toBe(input.kind === 'workshop' ? 11 : 1)
    if (input.kind === 'free') {
      await page.unroute(sourceRoute)
      const photos = await (await page.request.get(`/api/v1/families/${familyId}/albums/${album.id}/entries/${stored.items[0].id}/sources?kind=photo&limit=3`, { headers })).json() as { items: unknown[] }
      pickerSources = photos.items
    }
    const opener = input.kind === 'workshop' ? page.locator('[data-album-tile]').first() : page.getByRole('button', { name: /Одна большая история/ }).first()
    if (input.kind === 'free') await showAlbumStories(page)
    await opener.click()
    await page.getByRole('button', { name: 'Изменить', exact: true }).click()
    await page.getByLabel('История').fill('Подпись после большой загрузки')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
    const after = await (await page.request.get(path, { headers })).json() as { items: Array<{ sourceCount: number }> }
    expect(after.items.reduce((total, entry) => total + entry.sourceCount, 0)).toBe(11)
    await page.screenshot({ path: testInfo.outputPath(`album-${input.kind}-eleven-photos.png`) })
  }
  // A rejected later create must not recreate earlier confirmed workshop works.
  await page.route(`**/api/v1/families/${familyId}/media-picker?*`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [{ memoryId: randomUUID(), kind: 'photo', occurredAt: new Date().toISOString(), sources: pickerSources }], nextCursor: null }) }))
  let creates = 0
  await page.route(`**/api/v1/families/${familyId}/albums/${workshopAlbumId}/entries`, async (route) => {
    if (route.request().method() === 'POST' && ++creates === 3) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'VERSION_CONFLICT', message: 'Synthetic concurrent edit', requestId: randomUUID() } }) })
    return route.continue()
  })
  await page.getByRole('button', { name: 'Добавить работу', exact: true }).click()
  await page.getByRole('button', { name: 'Выбрать из воспоминаний', exact: true }).click()
  for (let photo = 1; photo <= 3; photo += 1) await page.getByRole('button', { name: `Фото ${photo}`, exact: true }).click()
  await page.getByRole('button', { name: 'Готово · 3', exact: true }).click()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Альбом уже изменили')
  await page.getByRole('button', { name: 'Обновить данные', exact: true }).click()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  const afterConflict = await (await page.request.get(`/api/v1/families/${familyId}/albums/${workshopAlbumId}/entries?view=collection-summary`, { headers })).json() as { items: unknown[] }
  expect(afterConflict.items).toHaveLength(14)
  expect(creates).toBe(4)
})

test('album upload reconciles a lost metadata reply and preserves a different concurrent edit', async ({ page }) => {
  await page.addInitScript((data) => { Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1', platform: 'web', ready() {} } }) }, signedInitData())
  const exchange = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.request().method() === 'POST')
  await page.goto('/')
  const { accessToken } = await (await exchange).json() as { accessToken: string }
  const headers = { Authorization: `Bearer ${accessToken}` }
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await page.getByRole('button', { name: /Создать свою семью/ }).click()
  await expect(page.getByRole('heading', { name: 'Расскажите о ребёнке' })).toBeVisible()
  const { ownFamilyId: familyId } = await (await page.request.get('/api/v1/me/families', { headers })).json() as { ownFamilyId: string }
  const created = await page.request.post(`/api/v1/families/${familyId}/albums`, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { kind: 'free', title: 'Ответ об истории', childId: null } })
  expect(created.status()).toBe(201)
  const { album } = await created.json() as { album: { id: string; version: number } }
  const root = `/api/v1/families/${familyId}/albums/${album.id}`
  const createdStory = await page.request.post(`${root}/entries`, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { expectedVersion: album.version, kind: 'work', title: 'История в очереди', caption: 'До обновления', sources: [] } })
  expect(createdStory.status()).toBe(201)
  const { entry } = await createdStory.json() as { entry: { id: string } }
  const path = `${root}/entries/${entry.id}?view=collection-summary`
  let mode: 'matching' | 'different' | null = 'matching'
  let failAcknowledgementRead = false
  let reconciliations = 0
  let uploads = 0
  page.on('request', (request) => { if (request.method() === 'POST' && new URL(request.url()).pathname === `/api/v1/families/${familyId}/uploads`) uploads += 1 })
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() === 'GET' && mode === null) {
      reconciliations += 1
      if (failAcknowledgementRead) {
        failAcknowledgementRead = false
        return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Synthetic acknowledgement read failure', requestId: randomUUID() } }) })
      }
    }
    if (route.request().method() !== 'PATCH' || !mode) return route.continue()
    const activeMode = mode
    const saved = await route.fetch()
    expect(saved.status()).toBe(200)
    if (activeMode === 'different') {
      const savedEntry = (await saved.json()).entry as { aggregateVersion: number }
      const concurrent = await page.request.patch(path, { headers, data: { expectedVersion: savedEntry.aggregateVersion, caption: 'Другая правка' } })
      expect(concurrent.status()).toBe(200)
    } else failAcknowledgementRead = true
    mode = null
    await route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Synthetic lost metadata response', requestId: randomUUID() } }) })
  })
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await page.getByRole('button', { name: /Ответ об истории/ }).click()
  await showAlbumStories(page)
  await page.getByRole('button', { name: /История в очереди/ }).click()
  await page.getByRole('button', { name: 'Изменить', exact: true }).click()
  await page.getByLabel('История').fill('Сохранено перед фотографиями')
  await page.getByRole('button', { name: 'Загрузить новое', exact: true }).click()
  await page.getByLabel('Выбрать фотографии с устройства').setInputFiles(['one', 'two'].map((name) => ({ name: `${name}.png`, mimeType: 'image/png', buffer: solidPng(40, 120, 80) })))
  await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 2 · добавлено: 1 · с ошибкой: 1' })).toBeVisible()
  await page.getByRole('button', { name: 'Повторить неуспешные', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 2 · добавлено: 2' })).toBeVisible({ timeout: 20_000 })
  expect(reconciliations).toBeGreaterThan(0)
  expect(uploads).toBe(2)
  await page.getByRole('button', { name: 'Вернуться к альбому', exact: true }).click()
  await showAlbumStories(page)
  await page.getByRole('button', { name: /История в очереди/ }).click()
  await page.getByRole('button', { name: 'Изменить', exact: true }).click()
  await page.getByLabel('История').fill('Новая правка очереди')
  mode = 'different'
  await page.getByRole('button', { name: 'Загрузить новое', exact: true }).click()
  await page.getByLabel('Выбрать фотографии с устройства').setInputFiles({ name: 'three.png', mimeType: 'image/png', buffer: solidPng(80, 120, 40) })
  await expect(page.getByRole('status').filter({ hasText: 'Выбрано: 1 · добавлено: 0 · с ошибкой: 1' })).toBeVisible()
  await page.getByRole('button', { name: 'Повторить неуспешные', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Альбом или доступ изменился' })).toBeVisible()
  const final = (await (await page.request.get(path, { headers })).json()).entry as { caption: string; sourceCount: number }
  expect(final.caption).toBe('Другая правка')
  expect(final.sourceCount).toBe(2)
  expect(uploads).toBe(3)
})

test('changing only child tags guards the draft until the selection is restored', async ({ page }) => {
  await page.goto('/e2e/selected-family-app.harness.html?albums=8&feedPhotos&giftSiblings')
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить фото и видео', exact: true }).click()
  const tag = page.locator('[data-slot="child-tag-picker"]').getByRole('button', { name: 'Миша' })
  const back = page.getByRole('button', { name: 'Назад', exact: true })
  const unloadBlocked = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  await tag.click()
  await expect.poll(unloadBlocked).toBe(true)
  const messages: string[] = []
  page.on('dialog', async dialog => { messages.push(dialog.message()); await dialog.dismiss() })
  await back.click()
  await expect(tag).toHaveAttribute('aria-pressed', 'true')
  await tag.click()
  await expect.poll(unloadBlocked).toBe(false)
  await back.click()
  await expect(tag).toHaveCount(0)
  expect(messages).toEqual(['Удалить несохранённые изменения?'])
})

test('an interrupted draft warns once in the same scope, never while its tab is live', async ({ context, page }) => {
  const url = '/e2e/selected-family-app.harness.html?channelMemory&giftSiblings'
  const warning = /Черновик не сохранился/
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить фото и видео', exact: true }).click()
  await page.getByRole('textbox', { name: 'Подпись к фотографиям' }).fill('Синтетический черновик')
  const markers = () => page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('memoly:unsaved:')))
  await expect.poll(markers).toHaveLength(1)
  const other = await context.newPage()
  await other.goto(url, { waitUntil: 'domcontentloaded' })
  await expect(other.locator('.memory-card').first()).toBeVisible()
  await expect(other.getByText(warning)).toHaveCount(0)
  await expect.poll(markers).toHaveLength(1)
  // Returning to a live editor the next day must renew its warning window.
  const nextDay = new Date(Date.now() + 25 * 60 * 60 * 1000)
  await page.clock.setFixedTime(nextDay)
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  expect(await page.evaluate(key => Number(localStorage.getItem(key)), (await markers())[0]!)).toBeGreaterThan(nextDay.getTime())
  // A frozen tab may be killed without ever running its timer or waking again.
  await page.close()
  await other.clock.setFixedTime(new Date(nextDay.getTime() + 25 * 60 * 60 * 1000))
  await other.reload({ waitUntil: 'domcontentloaded' })
  await expect(other.getByText(warning)).toBeVisible()
  expect(await other.evaluate(() => Object.keys(localStorage).some(key => key.startsWith('memoly:unsaved:')))).toBe(false)
  await expect(other.getByText('Синтетический черновик')).toHaveCount(0)
  await other.getByRole('button', { name: 'Понятно', exact: true }).click()
  await other.reload({ waitUntil: 'domcontentloaded' })
  await expect(other.locator('.memory-card').first()).toBeVisible()
  await expect(other.getByText(warning)).toHaveCount(0)
})

test('album new upload opens photos directly and central Add keeps its chooser', async ({ page }) => {
  await openSynthetic(page, 'albums=24&delayedPublish')
  await page.getByRole('button', { name: /У бабушки/ }).click()
  await showAlbumStories(page)
  await page.getByRole('button', { name: 'Добавить историю', exact: true }).click()
  await page.getByRole('button', { name: 'Загрузить новое', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Добавить фотографии', exact: true })).toBeVisible()
  await expect(page.getByText('Выберите материал для альбома.')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Добавить фото', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '‹ Назад', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Загрузить новое', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Загрузить новое', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Добавить фотографии', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '‹ Назад', exact: true }).click()
  await page.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(page.locator('[data-albums-route="album"]')).toBeVisible()
  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Добавить воспоминание', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Добавить фото и видео', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Добавить голос или видео', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Добавить заметку', exact: true }).click()
  await page.getByLabel('Текст заметки').fill('Черновик с подтверждением отмены')
  let confirmation = ''
  page.once('dialog', async (dialog) => { confirmation = dialog.message(); await dialog.dismiss() })
  await page.evaluate(() => (window as unknown as { __albumsTriggerBack: () => void }).__albumsTriggerBack())
  await expect(page.getByLabel('Текст заметки')).toHaveValue('Черновик с подтверждением отмены')
  expect(confirmation).toContain('Отменить изменения?')
  page.once('dialog', async (dialog) => { await dialog.accept() })
  await page.evaluate(() => (window as unknown as { __albumsTriggerBack: () => void }).__albumsTriggerBack())
  await expect(page.getByLabel('Текст заметки')).toHaveCount(0)
  await expect(page.locator('[data-navigation-surface="family"]')).toBeVisible()
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить заметку', exact: true }).click()
  await page.getByLabel('Текст заметки').fill('Проверка закрытия чека Back-кнопкой')
  await page.getByRole('button', { name: 'Опубликовать', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Сохранено в семейную ленту' })).toBeVisible()
  await page.evaluate(() => (window as unknown as { __albumsTriggerBack: () => void }).__albumsTriggerBack())
  await expect(page.getByRole('heading', { name: 'Сохранено в семейную ленту' })).toHaveCount(0)
  await expect(page.locator('[data-navigation-surface="family"]')).toBeVisible()
})

test('recent album pages remain visible while their refresh is pending after a pause', async ({ page }) => {
  await openSynthetic(page, 'albums=6&monthPhotos=8')
  const firstYear = page.getByRole('button', { name: 'Первый год Алисы' })
  const month = page.getByRole('button', { name: 'Нам 1 месяц', exact: true })
  const monthPhoto = page.getByRole('button', { name: 'Открыть фото 2', exact: true })
  await firstYear.click()
  await month.click()
  await expect(monthPhoto).toBeVisible()
  await page.getByRole('button', { name: '‹ Назад', exact: true }).click()
  await page.getByRole('button', { name: '‹ Альбомы', exact: true }).click()
  await expect(firstYear).toBeVisible()

  await page.clock.setFixedTime(new Date(Date.now() + 45_000))
  await page.evaluate(() => (window as unknown as { __albumsHoldPageReads: () => void }).__albumsHoldPageReads())
  try {
    await firstYear.click()
    await expect(month).toBeVisible({ timeout: 2000 })
    await month.click()
    await expect(monthPhoto).toBeVisible({ timeout: 2000 })
    await expect(page.getByText('Загружаем фотографии…', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '‹ Назад', exact: true }).click()
    await expect(month).toBeVisible({ timeout: 2000 })
    await month.click()
    await expect(monthPhoto).toBeVisible({ timeout: 2000 })
  } finally {
    await page.evaluate(() => (window as unknown as { __albumsReleasePageReads: () => void }).__albumsReleasePageReads())
  }
  await expect(page.getByText('Загружаем фотографии…', { exact: true })).toBeHidden()
  await expect(monthPhoto).toBeVisible()
})

test('a large month keeps bounded tiles and navigates the photo window past a page boundary', async ({ page }) => {
  await openSynthetic(page, 'albums=24&monthPhotos=2000')
  await page.getByRole('button', { name: 'Первый год Алисы' }).click()
  await page.getByRole('button', { name: 'Нам 1 месяц', exact: true }).click()
  await expect(page.getByText('2000 фотографий', { exact: true })).toBeVisible()
  const gallery = page.locator('.month-collage')
  const tile = (index: number) => page.getByRole('button', { name: `Открыть фото ${index}`, exact: true })
  await expect(tile(2)).toBeVisible()
  const initial = await tile(2).evaluate((node) => {
    const box = node.getBoundingClientRect()
    return { top: box.top + window.scrollY, width: box.width, height: box.height }
  })
  await gallery.evaluate((node) => window.scrollTo(0, node.getBoundingClientRect().bottom + window.scrollY - window.innerHeight * 0.65))
  await expect(tile(24)).toBeVisible()
  await tile(24).click()
  const viewer = page.locator('[data-mixed-viewer]')
  await expect(viewer).toContainText('24 / 2000')
  await viewer.getByRole('button', { name: 'Далее', exact: true }).click()
  await expect(viewer).toContainText('25 / 2000')
  await expect.poll(async () => (await viewer.locator('[data-carousel-position]').count())).toBeLessThanOrEqual(17)
  await viewer.getByRole('button', { name: 'Далее', exact: true }).click()
  await expect(viewer).toContainText('26 / 2000')
  for (let index = 27; index <= 34; index += 1) {
    await viewer.getByRole('button', { name: 'Далее', exact: true }).click()
    await expect(viewer).toContainText(`${index} / 2000`)
  }
  const beforeClose = await page.evaluate(() => window.scrollY)
  await viewer.getByRole('button', { name: 'Закрыть просмотр', exact: true }).click()
  await expect(viewer).toHaveCount(0)
  await expect(tile(24)).toBeFocused()
  expect(Math.abs(await page.evaluate(() => window.scrollY) - beforeClose)).toBeLessThan(2)
  expect(await gallery.locator('[data-month-photo]').count()).toBeLessThanOrEqual(85)
  await page.evaluate(() => window.scrollTo(0, 0))
  await expect(tile(2)).toBeVisible()
  expect(await tile(2).evaluate((node) => {
    const box = node.getBoundingClientRect()
    return { top: box.top + window.scrollY, width: box.width, height: box.height }
  })).toEqual(initial)
  await page.getByLabel('Меню месяца', { exact: true }).click()
  await page.getByRole('button', { name: 'Обложка месяца', exact: true }).click()
  await page.getByRole('button', { name: 'Следующие фото', exact: true }).click()
  const candidate = page.getByRole('button', { name: 'Фото 26', exact: true })
  const associationId = await candidate.getAttribute('data-month-choice')
  await candidate.click()
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.locator('[data-month-cover]')).toHaveAttribute('data-month-cover', associationId!)
  await expect(page.locator(`[data-month-photo="${associationId}"]`)).toHaveCount(1)
  const requests = await page.evaluate(() => (window as unknown as { __albumsEvidence: { log: Array<{ path: string }> } }).__albumsEvidence.log.map(({ path }) => path))
  expect(requests.some((path) => path.includes('/sources?') && path.includes('cursor='))).toBe(true)
  expect(requests.filter((path) => path.includes('/memories/'))).toEqual([])
})

test('2000 works page progressively with bounded DOM, stable zoom anchor and source viewer return', async ({ page }, testInfo) => {
  test.setTimeout(120_000)
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message))
  await openSynthetic(page, 'albums=2000')
  await page.getByRole('button', { name: /Мастерская/ }).click()
  await expect(page.locator('.albums-workshop-wall')).toHaveAttribute('data-columns', '5')
  const workshopTileStyle = await page.locator('.albums-workshop-tile').first().evaluate((element) => {
    const style = getComputedStyle(element)
    return { borderWidth: style.borderWidth, borderRadius: style.borderRadius, boxShadow: style.boxShadow }
  })
  expect(workshopTileStyle).toEqual({ borderWidth: '0px', borderRadius: '0px', boxShadow: 'none' })
  const workshopGap = await page.locator('.albums-workshop-wall').evaluate((wall) => {
    const tiles = [...wall.querySelectorAll<HTMLElement>('.albums-workshop-tile')]
    const boxes = tiles.map((tile) => tile.getBoundingClientRect())
    return boxes.flatMap((box, index) => boxes.slice(index + 1).flatMap((other) => {
      const horizontalGap = Math.abs(Math.max(box.left, other.left) - Math.min(box.right, other.right))
      const verticalOverlap = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top)
      if (verticalOverlap > 1 && horizontalGap < 5) return [horizontalGap]
      const verticalGap = Math.abs(Math.max(box.top, other.top) - Math.min(box.bottom, other.bottom))
      const horizontalOverlap = Math.min(box.right, other.right) - Math.max(box.left, other.left)
      return horizontalOverlap > 1 && verticalGap < 5 ? [verticalGap] : []
    })).sort((a, b) => a - b)[0] ?? null
  })
  expect(workshopGap).toBeCloseTo(2, 0)
  await page.screenshot({ path: testInfo.outputPath('workshop-collage.png') })
  expect(await page.evaluate(() => (window as unknown as { __albumsEvidence: { entries: Map<string, unknown[]>; albums: { kind: string; id: string }[] } }).__albumsEvidence.entries.get((window as unknown as { __albumsEvidence: { albums: { kind: string; id: string }[] } }).__albumsEvidence.albums.find((album) => album.kind === 'workshop')!.id)!.length)).toBe(2000)
  for (let index = 0; index < 2; index += 1) {
    const more = page.getByRole('button', { name: 'Ещё истории', exact: true })
    await expect.poll(() => page.locator('[data-album-tile]').count()).toBeGreaterThan(0)
    expect(await page.locator('[data-album-tile]').count()).toBeLessThanOrEqual(320)
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await more.click().catch(() => undefined)
    await expect.poll(() => page.evaluate(() => (window as unknown as { __albumsEvidence: { log: { path: string }[] } }).__albumsEvidence.log.filter((entry) => /\/entries\?/.test(entry.path)).length)).toBeGreaterThan(index + 1)
  }
  const requests = await page.evaluate(() => (window as unknown as { __albumsEvidence: { log: { path: string }[]; rawPaths: string[] } }).__albumsEvidence)
  expect(requests.log.filter((entry) => /\/entries\?/.test(entry.path)).length).toBeGreaterThanOrEqual(3)
  expect(requests.rawPaths.every((path) => path.includes('variant=preview'))).toBe(true)
  expect(requests.log.filter((entry) => /\/(discussion|comments|reaction)(?:\?|$)/.test(entry.path))).toEqual([])
  await page.evaluate(() => { const wall = document.querySelector('.albums-workshop-wall')!; window.scrollTo(0, wall.getBoundingClientRect().top + window.scrollY + (wall as HTMLElement).offsetHeight * .4) })
  await page.waitForTimeout(80)
  const anchor = await page.evaluate(() => {
    const target = Array.from(document.querySelectorAll<HTMLElement>('[data-album-tile]')).sort((a, b) => Math.abs(a.getBoundingClientRect().top + a.clientHeight / 2 - innerHeight / 2) - Math.abs(b.getBoundingClientRect().top + b.clientHeight / 2 - innerHeight / 2))[0]
    return { id: target.dataset.albumTile!, top: target.getBoundingClientRect().top }
  })
  await page.getByRole('button', { name: 'Уменьшить работы', exact: true }).click()
  await expect(page.locator('.albums-workshop-wall')).toHaveAttribute('data-columns', '8')
  await page.getByRole('button', { name: 'Увеличить работы', exact: true }).click()
  await expect(page.locator('.albums-workshop-wall')).toHaveAttribute('data-columns', '5')
  await page.getByRole('button', { name: 'Увеличить работы', exact: true }).click()
  await expect(page.locator('.albums-workshop-wall')).toHaveAttribute('data-columns', '3')
  await expect(page.locator(`[data-album-tile="${anchor.id}"]`)).toBeAttached()
  expect(await page.locator('[data-album-tile]').count()).toBeLessThanOrEqual(320)
  const target = page.locator(`[data-album-tile="${anchor.id}"]`)
  const targetId = anchor.id
  const targetTop = await target.evaluate((element) => element.getBoundingClientRect().top)
  await target.click()
  await expect(page.locator('[data-albums-route="entry"]')).toBeVisible()
  await page.getByRole('button', { name: 'Открыть материал 1', exact: true }).click()
  await expect(page.locator('[data-mixed-viewer]')).toBeVisible()
  await page.evaluate(() => (window as unknown as { __selectedFamilyUpdateAvatar: (mediaId: string, crop: null) => void }).__selectedFamilyUpdateAvatar('aaa00000-0000-4000-8000-000000000012', null))
  await page.evaluate(() => (window as unknown as { __albumsTriggerBack: () => void }).__albumsTriggerBack())
  await expect(page.locator('[data-mixed-viewer]')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label'))).toBe('Открыть материал 1')
  await page.getByRole('button', { name: '‹ Назад', exact: true }).click()
  await expect(page.locator(`[data-album-tile="${targetId}"]`)).toBeAttached()
  await expect(page.locator('.albums-workshop-wall')).toHaveAttribute('data-columns', '3')
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.albumTile)).toBe(targetId)
  const restoredTop = await page.locator(`[data-album-tile="${targetId}"]`).evaluate((element) => element.getBoundingClientRect().top)
  expect(Math.abs(restoredTop - targetTop)).toBeLessThan(4)
  expect(errors).toEqual([])
})

test('stale album detail and old account responses cannot replace the current route or scope', async ({ page }) => {
  await openSynthetic(page, 'albums=24&delayedAlbum')
  await page.getByRole('button', { name: /Первый год Алисы/ }).click()
  await page.getByRole('button', { name: '‹ Альбомы', exact: true }).click()
  await page.getByRole('button', { name: /Мастерская/ }).click()
  await page.waitForTimeout(1100)
  await expect(page.getByRole('heading', { name: 'Мастерская', exact: true })).toBeVisible()
  await page.evaluate(() => (window as unknown as { __selectedFamilyChangeAccount: () => void }).__selectedFamilyChangeAccount())
  await expect(page.locator('[data-navigation-surface="feed"]')).toBeVisible()
  await expect(page.locator('[data-navigation-surface="albums"]')).toHaveCount(0)
})

test('album scope 404 revokes and clears private detail before a late read can settle', async ({ page }) => {
  await openSynthetic(page, 'albums=24')
  await page.getByRole('button', { name: /У бабушки/ }).click()
  await expect(page.getByRole('heading', { name: 'У бабушки', exact: true })).toBeVisible()
  await showAlbumStories(page)
  await page.getByRole('button', { name: 'В саду', exact: true }).click()
  await expect(page.locator('.albums-entry-detail')).toContainText('Тёплый день у бабушки')
  await page.getByRole('button', { name: 'Открыть материал 1', exact: true }).click()
  await expect(page.locator('[data-mixed-viewer]')).toBeVisible()
  await page.evaluate(() => (window as unknown as { __albumsTriggerBack: () => void }).__albumsTriggerBack())
  await expect(page.locator('[data-mixed-viewer]')).toHaveCount(0)
  await page.getByRole('button', { name: '‹ Назад', exact: true }).click()

  await page.evaluate(() => (window as unknown as { __albumsRevokeOnNextRead: () => void }).__albumsRevokeOnNextRead())
  await page.getByRole('button', { name: 'Переместить историю 2 вверх', exact: true }).click()
  await expect(page.locator('[data-slot="family-hub"]')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Мои семьи', exact: true })).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Доступ к этой семье закрыт.')
  await expect(page.locator('[data-navigation-surface="albums"]')).toHaveCount(0)
  await expect(page.getByText('У бабушки', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Тёплый день у бабушки', { exact: true })).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __albumsEvidence: { lateReadStarted: boolean } }).__albumsEvidence.lateReadStarted)).toBe(true)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __albumsEvidence: { lateReadCompleted: boolean } }).__albumsEvidence.lateReadCompleted), { timeout: 3000 }).toBe(true)
  await expect(page.locator('[data-navigation-surface="albums"]')).toHaveCount(0)
  await expect(page.getByText('Тёплый день у бабушки', { exact: true })).toHaveCount(0)
})

test('saved entry refresh scope loss returns home, while an ordinary source 404 stays recoverable', async ({ page }) => {
  await openSynthetic(page, 'albums=24')
  await page.getByRole('button', { name: /У бабушки/ }).click()
  await showAlbumStories(page)
  await page.getByRole('button', { name: 'В саду', exact: true }).click()
  await page.getByRole('button', { name: 'Изменить', exact: true }).click()
  await page.getByLabel('История').fill('Обновлённая запись перед потерей семейного доступа')
  await page.evaluate(() => (window as unknown as { __albumsRevokeOnNextRead: () => void }).__albumsRevokeOnNextRead())
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.locator('[data-slot="family-hub"]')).toBeVisible()
  await expect(page.getByRole('status')).toContainText('Доступ к этой семье закрыт.')
  await expect(page.getByText('Обновлённая запись перед потерей семейного доступа', { exact: true })).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window as unknown as { __albumsEvidence: { lateReadCompleted: boolean } }).__albumsEvidence.lateReadCompleted), { timeout: 3000 }).toBe(true)

  await openSynthetic(page, 'albums=24')
  await page.getByRole('button', { name: /У бабушки/ }).click()
  await showAlbumStories(page)
  await page.getByRole('button', { name: 'В саду', exact: true }).click()
  await page.getByRole('button', { name: 'Изменить', exact: true }).click()
  await page.getByLabel('История').fill('Черновик должен сохраниться после ошибки каталога')
  await page.evaluate(() => (window as unknown as { __albumsFailNextPickerRead: () => void }).__albumsFailNextPickerRead())
  await page.getByRole('button', { name: 'Выбрать из воспоминаний', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Не удалось загрузить материалы. Выбор сохранён.')
  await expect(page.locator('.albums-picker')).toBeVisible()
  await expect(page.locator('[data-slot="family-hub"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Повторить загрузку', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Фото 1', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '‹ Назад', exact: true }).click()
  await expect(page.locator('.albums-editor')).toBeVisible()
  await expect(page.getByLabel('История')).toHaveValue('Черновик должен сохраниться после ошибки каталога')
  await expect(page.getByRole('button', { name: 'Сохранить', exact: true })).toBeEnabled()
})

test('bottom navigation grows and wraps labels at 200% text without reducing touch targets', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?albums=24')
  await page.getByRole('button', { name: 'Меню memoLy' }).click()
  await page.getByRole('menuitem', { name: 'Настройки', exact: true }).click()
  await page.getByRole('group', { name: 'Нижнее меню' }).getByRole('button', { name: 'Классическое' }).click()
  await page.keyboard.press('Escape')
  const nav = page.getByRole('navigation', { name: 'Основная навигация', exact: true })
  await expect(nav).toBeVisible()
  await expect(nav).toHaveAttribute('data-nav-style', 'classic')
  const baseHeight = await nav.evaluate((element) => element.getBoundingClientRect().height)
  await page.locator('html').evaluate((element) => element.style.setProperty('font-size', '200%', 'important'))
  await expect.poll(() => nav.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(baseHeight)
  const labels = await nav.evaluate((element) => {
    const buttons = [...element.querySelectorAll<HTMLElement>('[data-nav-position]')]
    return buttons.map((button) => {
      const label = button.querySelector<HTMLElement>("[data-variant='memoryNav']")!
      const rect = label.getBoundingClientRect()
      return { text: label.textContent?.trim(), left: rect.left, right: rect.right, width: rect.width, scrollWidth: label.scrollWidth, buttonHeight: button.getBoundingClientRect().height }
    })
  })
  expect(labels.map((label) => label.text)).toEqual(['Лента', 'Альбомы', 'Добавить', 'Вишлист', 'Семья'])
  expect(labels.every((label) => label.scrollWidth <= label.width + 1 && label.buttonHeight >= 44)).toBe(true)
  for (let index = 1; index < labels.length; index += 1) expect(labels[index - 1].right).toBeLessThanOrEqual(labels[index].left + 1)
})

async function openSynthetic(page: Page, query: string) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`/e2e/selected-family-app.harness.html?${query}`)
  await page.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Альбомы', exact: true })).toBeVisible()
}

async function readImagePixel(image: Locator) {
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((element) => {
    const imageElement = element as HTMLImageElement
    return imageElement.complete && imageElement.naturalWidth > 0
  })).toBe(true)
  return image.evaluate((element) => {
    const imageElement = element as HTMLImageElement
    const canvas = document.createElement('canvas')
    canvas.width = imageElement.naturalWidth
    canvas.height = imageElement.naturalHeight
    const context = canvas.getContext('2d')!
    context.drawImage(imageElement, 0, 0)
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
  })
}

function expectDominantColor(pixel: number[], color: 'red' | 'blue') {
  const dominantChannel = color === 'red' ? 0 : 2
  expect(pixel[dominantChannel]).toBeGreaterThan(200)
  pixel.forEach((channel, index) => { if (index !== dominantChannel) expect(channel).toBeLessThan(80) })
}

function solidPng(red: number, green: number, blue: number, width = 1, height = 1) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.alloc(1 + width * 3)
  for (let x = 1; x < row.length; x += 3) row.set([red, green, blue], x)
  const imageData = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(imageData)), pngChunk('IEND', Buffer.alloc(0))])
}

function pngChunk(type: string, data: Buffer) {
  const name = Buffer.from(type, 'ascii')
  const checksumInput = Buffer.concat([name, data])
  let checksum = 0xffffffff
  for (const byte of checksumInput) {
    checksum ^= byte
    for (let bit = 0; bit < 8; bit += 1) checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0)
  }
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length, 0)
  name.copy(chunk, 4)
  data.copy(chunk, 8)
  chunk.writeUInt32BE((checksum ^ 0xffffffff) >>> 0, 8 + data.length)
  return chunk
}

function signedInitData() {
  const fields = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), query_id: randomUUID(), user: JSON.stringify({ id: 8_000_000 + Math.floor(Math.random() * 1_000_000), first_name: 'Albums synthetic owner' }) })
  const check = [...fields].sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value}`).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update('987654:max-e2e-synthetic-token').digest()
  fields.set('hash', createHmac('sha256', secret).update(check).digest('hex'))
  return fields.toString()
}

async function uploadAvatar(page: Page, headers: Record<string, string>, familyId: string) {
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const reserve = await page.request.post(`/api/v1/families/${familyId}/uploads`, { headers, data: { purpose: 'child_avatar', kind: 'photo', contentType: 'image/png', byteSize: bytes.byteLength } })
  expect(reserve.status()).toBe(201)
  const ticket = await reserve.json()
  const upload = await page.request.put(ticket.upload.url, { headers: ticket.upload.headers, data: bytes }); expect(upload.status()).toBe(200)
  const finalized = await page.request.post(`/api/v1/families/${familyId}/uploads/${ticket.upload.uploadId}/finalize`, { headers }); expect(finalized.status()).toBe(200)
  return ticket.assetId as string
}

registerPhotoBookScenarios({ signedInitData, solidPng, uploadAvatar })
