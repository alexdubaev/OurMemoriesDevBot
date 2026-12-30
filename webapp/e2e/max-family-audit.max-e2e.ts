import { createHmac, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'
import { jpegImage } from './helpers/images'

const maxBotToken = '987654:max-family-audit-synthetic'
type MaxAuditWindow = Window & { __openedLinks: string[]; WebApp: { initData: string } }
type ApiFamily = { family: { id: string } }
type ApiChild = { child: { id: string } }
type ApiMemory = { id: string }
type ApiFamilyMember = { userId: string; version: number; role: 'full' | 'viewer' }

test('MAX-FULL: owner publishes, edits and deletes a photo in the family feed', async ({ browser, page }) => {
  const viewport = { width: 390, height: 844 }
  await page.setViewportSize(viewport)
  const owner = { id: 78_000_000 + Math.floor(Math.random() * 1_000_000), first_name: 'Publication owner' }
  const ownerToken = await signInMax(page, owner)
  const childName = 'Publication child'
  const seedNote = 'A retained note beside the photo'
  const family = await createAuditFamily(page, ownerToken, 'Photo publication family', childName, seedNote)
  await page.reload()
  await selectFamilyFeed(page, childName, seedNote)

  const collectionPath = `/api/v1/families/${family.id}/memories`
  const originalCaption = 'Фото для семейного архива'
  const editedCaption = 'Обновлённая подпись к фото'
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить фото и видео' }).click()
  await page.locator('#photo-composer-files').setInputFiles({ ...jpegImage, name: 'family-photo.jpg' })
  await page.getByRole('textbox', { name: 'Подпись к фотографиям' }).fill(originalCaption)
  const publish = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === collectionPath)
  await page.getByRole('button', { name: 'Опубликовать (1)', exact: true }).click()
  const published = await publish
  expect(published.status()).toBe(201)
  const { id } = await published.json() as ApiMemory
  const memoryPath = `${collectionPath}/${id}`
  const cardSelector = `.memory-card[data-memory-id="${id}"]`
  const actionSelector = `[data-memory-actions-for="${id}"]`
  await page.getByRole('button', { name: 'Смотреть в ленте', exact: true }).click()
  const photo = page.locator(cardSelector)
  await expect(photo.getByText(originalCaption, { exact: true })).toBeVisible()
  await expect.poll(() => photo.getByRole('img', { name: 'Воспоминание' })
    .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)

  await photo.getByRole('button', { name: 'Действия с воспоминанием' }).click()
  await page.locator(actionSelector).getByRole('button', { name: /^Редактировать/ }).click()
  const editor = page.getByRole('textbox', { name: 'Текст заметки' })
  await expect(editor).toHaveValue(originalCaption)
  await editor.fill(editedCaption)
  const edit = page.waitForResponse((response) =>
    response.request().method() === 'PATCH' && new URL(response.url()).pathname === memoryPath)
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  expect((await edit).status()).toBe(200)
  await expect(photo.getByText(editedCaption, { exact: true })).toBeVisible()

  const reopenedContext = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport })
  try {
    const reopened = await reopenedContext.newPage()
    const reopenedToken = await signInMax(reopened, owner)
    const welcome = reopened.getByRole('button', { name: 'Продолжить', exact: true })
    const familyChooser = reopened.getByRole('heading', { name: 'Мои семьи' })
    await expect(welcome.or(familyChooser).first()).toBeVisible()
    if (await welcome.isVisible()) await welcome.click()
    await selectFamilyFeed(reopened, childName, seedNote)
    const storedPhoto = reopened.locator(cardSelector)
    await expect(storedPhoto.getByText(editedCaption, { exact: true })).toBeVisible()
    await expect.poll(() => storedPhoto.getByRole('img', { name: 'Воспоминание' })
      .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)

    await storedPhoto.getByRole('button', { name: 'Действия с воспоминанием' }).click()
    await reopened.locator(actionSelector).getByRole('button', { name: /^Удалить воспоминание/ }).click()
    const deletion = reopened.waitForResponse((response) =>
      response.request().method() === 'DELETE' && new URL(response.url()).pathname === memoryPath)
    await reopened.getByRole('alertdialog', { name: 'Удалить воспоминание?' })
      .getByRole('button', { name: 'Удалить', exact: true }).click()
    expect((await deletion).status()).toBe(204)
    await expect(storedPhoto).toHaveCount(0)
    await expect(reopened.getByText(seedNote, { exact: true })).toBeVisible()
    const stored = await reopened.request.get(memoryPath, { headers: { Authorization: `Bearer ${reopenedToken}` } })
    expect(stored.status()).toBe(404)
  } finally {
    await reopenedContext.close()
  }
})

test('MAX-FULL: a viewer reserves, marks bought and releases a wishlist gift', async ({ page, browser }) => {
  const subject = 79_000_000 + Math.floor(Math.random() * 450_000) * 2
  const ownerToken = await signInMax(page, { id: subject, first_name: 'Wishlist owner' })
  const ownerHeaders = { Authorization: `Bearer ${ownerToken}` }
  const family = await createAuditFamily(page, ownerToken, 'Wishlist family', 'Wishlist child', 'Wishlist family note')
  const giftTitle = 'Набор для рисования'
  const giftPath = `/api/v1/families/${family.id}/gifts`
  const photoMediaId = await uploadPng(page, ownerToken, family.id, 'gift')
  const created = await page.request.post(giftPath, {
    headers: { ...ownerHeaders, 'Idempotency-Key': randomUUID() },
    data: { title: giftTitle, url: 'https://shop.example/drawing', photoMediaId },
  })
  expect(created.status()).toBe(201)
  const invitation = await page.request.post(`/api/v1/families/${family.id}/invites`, {
    headers: { ...ownerHeaders, 'Idempotency-Key': randomUUID() }, data: { role: 'viewer' },
  })
  expect(invitation.status()).toBe(201)
  const { rawToken } = await invitation.json() as { rawToken: string }

  const viewerContext = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    const viewer = await viewerContext.newPage()
    const viewerToken = await signInMax(viewer, { id: subject + 1, first_name: 'Wishlist viewer' })
    const joined = await viewer.request.post('/api/v1/invites/accept', {
      headers: { Authorization: `Bearer ${viewerToken}` }, data: { token: rawToken },
    })
    expect(joined.status()).toBe(200)
    await viewer.reload()
    await selectFamilyFeed(viewer, 'Wishlist child', 'Wishlist family note')
    await viewer.getByRole('button', { name: 'Вишлист', exact: true }).click()
    const gift = viewer.getByRole('article').filter({ hasText: giftTitle })
    await expect(gift.getByText('Свободен', { exact: true })).toBeVisible()
    await expect(gift.getByRole('button', { name: /^(Изменить|Удалить) подарок/ })).toHaveCount(0)
    await gift.getByRole('button', { name: 'Забронирую' }).click()
    await expect(gift.getByText('Вы забронировали', { exact: true })).toBeVisible()
    await gift.getByRole('button', { name: 'Купил(а)', exact: true }).click()
    await viewer.getByRole('button', { name: 'Подарено (1)' }).click()
    await expect(gift.getByRole('button', { name: 'Отменить отметку' })).toBeVisible()
    const gifts = await page.request.get(giftPath, { headers: ownerHeaders })
    expect(gifts.status()).toBe(200)
    expect((await gifts.json()).gifts).toEqual([expect.objectContaining({
      title: giftTitle, reservation: expect.objectContaining({ boughtAt: expect.any(String) }),
    })])
    await gift.getByRole('button', { name: 'Отменить отметку' }).click()
    await gift.getByRole('button', { name: 'Снять бронь' }).click()
    await expect(gift.getByText('Свободен', { exact: true })).toBeVisible()
    const openGifts = await page.request.get(giftPath, { headers: ownerHeaders })
    expect(openGifts.status()).toBe(200)
    expect((await openGifts.json()).gifts).toEqual([expect.objectContaining({ title: giftTitle, reservation: null })])
  } finally {
    await viewerContext.close()
  }
})

test('MAX-FULL: owner connects Telegram from profile and cached Telegram sessions cannot skip the signed link exchange', async ({ page, browser }, testInfo) => {
  const initData = signedMaxInitData({ id: 85_000_000 + Math.floor(Math.random() * 1_000_000), first_name: 'Link owner' }, randomUUID(), '')
  const ownerResponse = await page.request.post('/api/v1/auth/max', { data: { initData } })
  expect(ownerResponse.status()).toBe(200)
  const owner = await ownerResponse.json() as { user: { id: string }; accessToken: string }
  await createAuditFamily(page, owner.accessToken, 'Linked family', 'Link child', 'Our linked family note')
  await page.addInitScript((data) => {
    Object.assign(window, { __openedLinks: [], WebApp: { initData: data, ready() {}, openLink(url: string) {
      (window as unknown as { __openedLinks: string[] }).__openedLinks.push(url)
    } } })
  }, initData)
  await page.goto('/')
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Мои семьи' })).toBeVisible()
  await selectFamilyFeed(page, 'Link child', 'Our linked family note')
  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  await page.locator('.family-member-row').filter({ hasText: 'Link owner' }).click()
  const card = page.getByRole('region', { name: 'Подключение Telegram' })
  const start = card.getByRole('button', { name: 'Привязать Telegram', exact: true })
  await expect(start).toBeEnabled()
  await start.click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { __openedLinks: string[] }).__openedLinks.length)).toBe(1)
  const url = await page.evaluate(() => (window as unknown as { __openedLinks: string[] }).__openedLinks[0]!)
  expect(url).toMatch(/^https:\/\/t.me\/OurMemoriesDevBot\?startapp=link_[A-Za-z0-9_-]{70}$/)
  expect(await card.locator('a,input,textarea').count()).toBe(0)
  const payload = new URL(url).searchParams.get('startapp')!
  const telegramContext = await browser.newContext({ baseURL: page.url().split('/').slice(0, 3).join('/') })
  const occupiedSubject = 89_000_000 + Math.floor(Math.random() * 1_000_000)
  const cached = await telegramContext.request.post('/api/v1/auth/telegram', { data: { initData: signedTelegramLinkData(occupiedSubject) } })
  expect(cached.status()).toBe(200)
  const cachedUser = await cached.json() as { user: { id: string } }
  expect(cachedUser.user.id).not.toBe(owner.user.id)
  const telegram = await telegramContext.newPage()
  await telegram.addInitScript((launch) => {
    Object.defineProperty(window, 'Telegram', { configurable: true, value: { WebApp: {
      initData: launch, version: '8.0', platform: 'ios', ready() {},
    } } })
  }, signedTelegramLinkData(occupiedSubject + 1_000_000, payload))
  const exchanged = telegram.waitForResponse((r) => r.url().endsWith('/api/v1/auth/telegram') && r.request().method() === 'POST')
  await telegram.goto('/')
  const linked = await exchanged
  expect(linked.status()).toBe(200)
  expect((await linked.json() as { user: { id: string } }).user.id).toBe(owner.user.id)
  await expect(telegram.getByRole('heading', { name: 'Мои семьи' })).toBeVisible()
  await selectFamilyFeed(telegram, 'Link child', 'Our linked family note')
  await telegram.getByRole('button', { name: 'Семья', exact: true }).click()
  await telegram.locator('.family-member-row').filter({ hasText: 'Link owner' }).click()
  await expect(telegram.getByText('Владелец семьи', { exact: true }).last()).toBeVisible()
  await expect(telegram.getByRole('region', { name: 'Подключение Telegram' })).toHaveCount(0)
  await page.bringToFront()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(card.getByText('Telegram подключён', { exact: true })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('telegram-connected-profile.png'), fullPage: true })

  // Another signed launch reusing the spent capability must stop before even the cached owner hub.
  const failed = await telegramContext.newPage()
  await failed.addInitScript((launch) => {
    Object.defineProperty(window, 'Telegram', { configurable: true, value: { WebApp: { initData: launch, version: '8.0', ready() {} } } })
  }, signedTelegramLinkData(occupiedSubject + 2_000_000, payload))
  const rejected = failed.waitForResponse((r) => r.url().endsWith('/api/v1/auth/telegram') && r.request().method() === 'POST')
  await failed.goto('/')
  expect((await rejected).status()).toBe(400)
  await expect(failed.getByText('Не удалось подключить Telegram', { exact: true })).toBeVisible()
  await expect(failed.getByRole('heading', { name: 'Мои семьи' })).toHaveCount(0)
  await telegramContext.close()
})

function signedTelegramLinkData(subject: number, startParam?: string) {
  const fields = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), query_id: randomUUID(),
    user: JSON.stringify({ id: subject, first_name: 'Link Telegram fixture' }), ...(startParam ? { start_param: startParam } : {}) })
  const check = [...fields].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => `${key}=${value}`).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update('123456:telegram-link-audit-synthetic').digest()
  fields.set('hash', createHmac('sha256', secret).update(check).digest('hex'))
  return fields.toString()
}

test('real PWA browser-link screen pairs through signed MAX initData and opens the authenticated family hub', async ({ browser, page }, testInfo) => {
  const browserLinkStarts: string[] = []
  const browserLinkRedeems: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/api/v1/auth/browser-link/start')) browserLinkStarts.push(request.url())
    if (/\/api\/v1\/auth\/browser-link\/\d+\/redeem$/.test(request.url())) browserLinkRedeems.push(request.url())
  })

  const startResponsePromise = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/browser-link/start'))
  await page.goto('/')
  await expect(page.getByText('Вход через MAX', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Открыть MAX' })).toBeVisible()
  await expect.poll(() => browserLinkStarts.length).toBe(1)
  const startResponse = await startResponsePromise
  const challenge = await startResponse.json() as { challengeId: string; startParam: string }
  expect(challenge.startParam).toBe(`browser_${challenge.challengeId}`)
  await expect(page.getByRole('link', { name: 'Открыть MAX' })).toHaveAttribute('href', new RegExp(`startapp=${challenge.startParam}`))

  const maxContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const maxPage = await maxContext.newPage()
  await maxContext.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', {
      configurable: true,
      value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} },
    })
  }, signedMaxInitData({ id: 740001, first_name: 'MAX PWA actor' }, randomUUID(), challenge.startParam))

  await maxPage.goto('/')
  await expect(maxPage.getByRole('heading', { name: 'Подтвердить вход' })).toBeVisible()
  await expect(maxPage.getByText(challenge.challengeId.slice(0, 6), { exact: true })).toBeVisible()
  const approvalResponsePromise = maxPage.waitForResponse((response) => response.url().includes(`/api/v1/auth/browser-link/${challenge.challengeId}/approve`))
  await maxPage.getByRole('button', { name: 'Подтвердить вход' }).click()
  const approvalResponse = await approvalResponsePromise
  if (!approvalResponse.ok()) throw new Error(`MAX browser-link approval failed ${approvalResponse.status()}: ${await approvalResponse.text()}`)
  expect(await approvalResponse.json()).toMatchObject({ approved: true })
  await expect(maxPage.getByText('Вход в браузере подтверждён.', { exact: false })).toBeVisible()
  await expect.poll(() => browserLinkRedeems.length).toBe(1)

  await page.getByRole('button', { name: 'Продолжить' }).click()
  await expect(page.getByRole('button', { name: 'Создать свою семью' })).toBeVisible({ timeout: 15_000 })
  await page.screenshot({ path: testInfo.outputPath('max-family-audit-pwa-authenticated-hub.png'), fullPage: true })
  await maxContext.close()
})

test('MAX invited viewer sees existing note, photo album and voice history after join', async ({ browser, page }, testInfo) => {
  const ownerId = 7_400_000 + Math.floor(Math.random() * 100_000)
  let ownerToken = ''
  page.on('response', async (response) => {
    if (response.url().endsWith('/api/v1/auth/max') && response.ok()) ownerToken = (await response.json()).accessToken
  })
  await page.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} } })
  }, signedMaxInitData({ id: ownerId, first_name: 'Feed owner' }, randomUUID(), ''))
  await page.goto('/')
  await page.getByRole('button', { name: 'Продолжить' }).click()
  await expect(page.getByRole('button', { name: 'Создать свою семью' })).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => ownerToken).not.toBe('')

  const familyResponse = await page.request.post('/api/v1/families', {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { name: 'MAX prejoin feed', timezone: 'Europe/Moscow' },
  })
  expect(familyResponse.status()).toBe(201)
  const family = await familyResponse.json() as ApiFamily
  const avatarAsset = await uploadPng(page, ownerToken, family.family.id, 'child_avatar')
  const childResponse = await page.request.put(`/api/v1/families/${family.family.id}/child`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: { name: 'Feed child', birthDate: '2024-01-02', sex: 'girl', avatarMediaId: avatarAsset, avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null },
  })
  expect(childResponse.status()).toBe(200)
  const childId = ((await childResponse.json()) as ApiChild).child.id
  const photoIds = [await uploadPng(page, ownerToken, family.family.id, 'memory'), await uploadPng(page, ownerToken, family.family.id, 'memory')]
  const note = await page.request.post(`/api/v1/families/${family.family.id}/memories`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { kind: 'note', childId, body: 'Prejoin feed note', occurredAt: '2026-01-02T10:00:00.000Z' },
  })
  expect(note.status()).toBe(201)
  const album = await page.request.post(`/api/v1/families/${family.family.id}/memories`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { kind: 'photo', childId, body: 'Prejoin photo album', occurredAt: '2026-01-01T10:00:00.000Z', mediaIds: photoIds },
  })
  expect(album.status()).toBe(201)
  const voiceAsset = await uploadMedia(page, ownerToken, family.family.id, 'voice', 'audio/ogg', createOggVoiceFixture())
  const voice = await page.request.post(`/api/v1/families/${family.family.id}/memories`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { kind: 'voice', childId, body: 'Prejoin voice memo', occurredAt: '2026-01-03T10:00:00.000Z', mediaIds: [voiceAsset] },
  })
  expect(voice.status()).toBe(201)

  const invite = await page.request.post(`/api/v1/families/${family.family.id}/invites`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() }, data: { role: 'viewer' },
  })
  expect(invite.status()).toBe(201)
  const rawInvite = (await invite.json() as { rawToken: string }).rawToken
  const guestContext = await browser.newContext()
  const guestPage = await guestContext.newPage()
  const guestId = ownerId + 1
  await guestContext.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} } })
  }, signedMaxInitData({ id: guestId, first_name: 'Feed viewer' }, randomUUID(), `invite_${rawInvite}`))
  let guideAcceptRequests = 0
  guestPage.on('request', (request) => { if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/accept')) guideAcceptRequests += 1 })
  const guestAuthPromise = guestPage.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.ok())
  await guestPage.goto('/')
  await expectInviteReady(guestPage)
  await expect(guestPage.getByText('Prejoin feed note')).toHaveCount(0)
  const guestAuth = await guestAuthPromise
  const guestToken = ((await guestAuth.json()) as { accessToken: string }).accessToken
  const unpublished = await guestPage.request.get(`/api/v1/families/${family.family.id}/memories`, { headers: { Authorization: `Bearer ${guestToken}` } })
  expect(unpublished.status()).toBe(404)
  expect(guideAcceptRequests).toBe(0)
  await guestPage.getByRole('button', { name: 'Присоединиться' }).click()
  await expect(guestPage.getByText('Prejoin feed note')).toBeVisible({ timeout: 15_000 })
  await expect(guestPage.getByText('Prejoin photo album')).toBeVisible()
  await expect(guestPage.getByText('Prejoin voice memo')).toBeVisible()
  const albumCard = guestPage.locator(`[data-memory-id="${(await album.json() as ApiMemory).id}"]`)
  await expect(albumCard.locator('[data-carousel-position]')).toHaveCount(2)
  await expect(guestPage.locator('[data-slot="voice-player"]')).toBeVisible()
  await guestPage.getByRole('button', { name: 'Семья', exact: true }).click()
  await expect(guestPage.getByRole('button', { name: 'Как пользоваться memoLy', exact: true })).toHaveCount(0)
  await guestPage.getByRole('button', { name: 'Лента', exact: true }).click()
  await expect(guestPage.getByRole('button', { name: 'Воспроизвести голосовое' })).toBeVisible()
  const childAvatar = guestPage.getByRole('region', { name: 'Профиль ребёнка', exact: true }).locator('img[data-slot="child-avatar-image"]')
  await expect(childAvatar).toBeVisible()
  await expect(childAvatar).toHaveAccessibleName('Аватар Feed child')
  await expect.poll(() => childAvatar.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true)
  const feed = await guestPage.request.get(`/api/v1/families/${family.family.id}/memories`, { headers: { Authorization: `Bearer ${guestToken}` } })
  expect(feed.status()).toBe(200)
  expect((await feed.json() as { items: Array<{ id: string }> }).items.map((item) => item.id)).toEqual(expect.arrayContaining([
    (await note.json() as ApiMemory).id, (await album.json() as ApiMemory).id, (await voice.json() as ApiMemory).id,
  ]))
  await guestPage.screenshot({ path: testInfo.outputPath('max-family-audit-invited-feed-media.png'), fullPage: true })
  await guestContext.close()
})

test('MAX-FULL: member avatar directory updates an already-open family and comment view', async ({ browser, page }, testInfo) => {
  test.setTimeout(180_000)
  const ownerId = 7_600_000 + Math.floor(Math.random() * 100_000)
  const ownerToken = await signInMax(page, { id: ownerId, first_name: 'Avatar owner' })
  const familyResponse = await page.request.post('/api/v1/families', {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { name: 'Avatar sync family', timezone: 'Europe/Moscow' },
  })
  expect(familyResponse.status()).toBe(201)
  const family = (await familyResponse.json() as ApiFamily).family
  const childAvatar = await uploadPng(page, ownerToken, family.id, 'child_avatar')
  const childResponse = await page.request.put(`/api/v1/families/${family.id}/child`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: { name: 'Avatar child', birthDate: '2024-01-02', sex: 'girl', avatarMediaId: childAvatar, avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null },
  })
  expect(childResponse.status()).toBe(200)
  const childId = (await childResponse.json() as ApiChild).child.id
  const memoryResponse = await page.request.post(`/api/v1/families/${family.id}/memories`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { kind: 'note', childId, body: 'Avatar sync note', occurredAt: '2026-01-02T10:00:00.000Z' },
  })
  expect(memoryResponse.status()).toBe(201)
  const memoryId = (await memoryResponse.json() as ApiMemory).id
  const commentResponse = await page.request.post(`/api/v1/families/${family.id}/memories/${memoryId}/comments`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { body: 'Avatar sync comment' },
  })
  expect(commentResponse.status()).toBe(201)
  const inviteResponse = await page.request.post(`/api/v1/families/${family.id}/invites`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { role: 'viewer' },
  })
  expect(inviteResponse.status()).toBe(201)
  const invite = (await inviteResponse.json() as { rawToken: string }).rawToken

  const viewerContext = await browser.newContext()
  const viewerPage = await viewerContext.newPage()
  const avatarReads: string[] = []
  const directoryReads: number[] = []
  viewerPage.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (/\/media\/avatars\//.test(path)) avatarReads.push(path)
    if (path === `/api/v1/families/${family.id}/members`) directoryReads.push(Date.now())
  })
  await viewerContext.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} } })
  }, signedMaxInitData({ id: ownerId + 1, first_name: 'Avatar viewer' }, randomUUID(), `invite_${invite}`))
  await viewerPage.goto('/')
  await expectInviteReady(viewerPage)
  await viewerPage.getByRole('button', { name: 'Присоединиться' }).click()
  await expect(viewerPage.getByText('Avatar sync note', { exact: true })).toBeVisible({ timeout: 15_000 })
  await viewerPage.getByRole('button', { name: 'Семья' }).click()
  const ownerRow = viewerPage.locator('.family-member-row').filter({ hasText: 'Avatar owner' })
  await expect(ownerRow).toBeVisible()
  await expect(ownerRow.locator('img')).toHaveCount(0)
  await viewerPage.getByRole('button', { name: 'Лента' }).click()
  const card = viewerPage.locator(`[data-memory-id="${memoryId}"]`)
  const cardAvatar = card.locator('.author-avatar img')
  await expect(cardAvatar).toHaveCount(0)
  await card.locator('.comments-entry').click()
  const comment = viewerPage.locator('.comments-item').filter({ hasText: 'Avatar sync comment' })
  await expect(comment).toBeVisible()
  const commentAvatar = comment.locator('.comments-avatar img')
  await expect(commentAvatar).toHaveCount(0)

  await uploadProfileAvatar(page, ownerToken, { x: 0, y: 0, width: 1, height: 1 })
  await expect(commentAvatar).toBeVisible({ timeout: 45_000 })
  await viewerPage.screenshot({ path: testInfo.outputPath('member-avatar-sync-comments-visible.png'), fullPage: true })
  await expect(cardAvatar).toBeVisible({ timeout: 45_000 })
  await viewerPage.getByRole('button', { name: 'Закрыть комментарии' }).click()
  await viewerPage.getByRole('button', { name: 'Семья' }).click()
  await expect(ownerRow.locator('img')).toBeVisible()
  await viewerPage.screenshot({ path: testInfo.outputPath('member-avatar-sync-family-visible.png'), fullPage: true })
  await ownerRow.click()
  await expect(viewerPage.getByRole('region', { name: 'Профиль владельца' }).locator('.member-profile-avatar img')).toBeVisible()
  await viewerPage.getByRole('button', { name: 'Назад к семье' }).click()

  await viewerPage.getByRole('button', { name: 'Лента' }).click()
  await card.locator('.comments-entry').click()
  await expect(commentAvatar).toBeVisible()
  const firstImageUrl = await commentAvatar.getAttribute('src')
  expect(firstImageUrl).toBeTruthy()
  await uploadProfileAvatar(page, ownerToken, { x: 0, y: 0, width: 1, height: 1 })
  await expect(commentAvatar).toBeVisible({ timeout: 45_000 })
  await expect.poll(() => commentAvatar.getAttribute('src'), { timeout: 45_000 }).not.toBe(firstImageUrl)
  const replacementImageUrl = await commentAvatar.getAttribute('src')
  expect(replacementImageUrl).toBeTruthy()

  const current = await currentProfileAvatar(page, ownerToken)
  if (!current.avatar) throw new Error('Uploaded avatar is missing before crop update')
  const beforeCropStyle = await commentAvatar.getAttribute('style')
  const cropResponse = await page.request.post('/api/uploads/avatar/crop', {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: { avatarId: current.avatar.id, expectedUpdatedAt: current.avatar.updatedAt, avatarCrop: { x: 0.25, y: 0.1, width: 0.5, height: 0.5 } },
  })
  expect(cropResponse.status()).toBe(200)
  await expect.poll(() => commentAvatar.getAttribute('style'), { timeout: 45_000 }).not.toBe(beforeCropStyle)
  expect(await commentAvatar.getAttribute('src')).toBe(replacementImageUrl)

  const removed = await page.request.delete('/api/uploads/avatar', { headers: { Authorization: `Bearer ${ownerToken}` } })
  expect(removed.status()).toBe(200)
  await expect(comment.locator('.comments-avatar img')).toHaveCount(0, { timeout: 45_000 })
  await viewerPage.getByRole('button', { name: 'Закрыть комментарии' }).click()
  await viewerPage.getByRole('button', { name: 'Семья' }).click()
  await expect(ownerRow.locator('img')).toHaveCount(0, { timeout: 45_000 })
  expect(avatarReads.length).toBe(2)
  expect(new Set(avatarReads).size).toBe(avatarReads.length)
  expect(directoryReads.length).toBeLessThanOrEqual(14)
  await viewerContext.close()
})

test('MAX-FULL: profile avatar uploaded in one family appears in another family and matches fallback styling', async ({ browser, page }, testInfo) => {
  test.setTimeout(180_000)
  const waitForFamilyChooserReady = async (targetPage: import('@playwright/test').Page) => {
    await expect.poll(async () => {
      const heading = await targetPage.getByRole('heading', { name: 'Мои семьи' }).isVisible()
      const switcher = await targetPage.getByRole('button', { name: /^(Мои семьи|Сменить семью)$/ }).isVisible()
      return heading || switcher || await targetPage.getByRole('button', { name: 'Меню memoLy' }).isVisible()
    }, { timeout: 15_000 }).toBe(true)
  }
  const actorId = 7_700_000 + Math.floor(Math.random() * 100_000)
  const observerId = actorId + 1
  const actorToken = await signInMax(page, { id: actorId, first_name: 'Avatar actor' })
  const ownFamilyResponse = await page.request.post('/api/v1/families', {
    headers: { Authorization: `Bearer ${actorToken}`, 'Idempotency-Key': randomUUID() },
    data: { name: 'Avatar actor family', timezone: 'Europe/Moscow' },
  })
  expect(ownFamilyResponse.status()).toBe(201)
  const ownFamily = (await ownFamilyResponse.json() as ApiFamily).family
  const ownChildAvatar = await uploadPng(page, actorToken, ownFamily.id, 'child_avatar')
  const ownChildResponse = await page.request.put(`/api/v1/families/${ownFamily.id}/child`, {
    headers: { Authorization: `Bearer ${actorToken}` },
    data: { name: 'Actor family child', birthDate: '2024-01-02', sex: 'girl', avatarMediaId: ownChildAvatar, avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null },
  })
  expect(ownChildResponse.status()).toBe(200)
  const ownChildId = (await ownChildResponse.json() as ApiChild).child.id
  const ownNoteResponse = await page.request.post(`/api/v1/families/${ownFamily.id}/memories`, {
    headers: { Authorization: `Bearer ${actorToken}`, 'Idempotency-Key': randomUUID() },
    data: { kind: 'note', childId: ownChildId, body: 'Avatar actor own-family note', occurredAt: '2026-01-02T10:00:00.000Z' },
  })
  expect(ownNoteResponse.status()).toBe(201)

  const observerContext = await browser.newContext()
  const observerPage = await observerContext.newPage()
  const observerToken = await signInMax(observerPage, { id: observerId, first_name: 'Avatar observer' })
  const observerFamilyResponse = await observerPage.request.post('/api/v1/families', {
    headers: { Authorization: `Bearer ${observerToken}`, 'Idempotency-Key': randomUUID() },
    data: { name: 'Avatar observer family', timezone: 'Europe/Moscow' },
  })
  expect(observerFamilyResponse.status()).toBe(201)
  const observerFamily = (await observerFamilyResponse.json() as ApiFamily).family
  const observerChildAvatar = await uploadPng(observerPage, observerToken, observerFamily.id, 'child_avatar')
  const observerChildResponse = await observerPage.request.put(`/api/v1/families/${observerFamily.id}/child`, {
    headers: { Authorization: `Bearer ${observerToken}` },
    data: { name: 'Observer family child', birthDate: '2024-01-02', sex: 'boy', avatarMediaId: observerChildAvatar, avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null },
  })
  expect(observerChildResponse.status()).toBe(200)
  const observerChildId = (await observerChildResponse.json() as ApiChild).child.id
  const memoryResponse = await observerPage.request.post(`/api/v1/families/${observerFamily.id}/memories`, {
    headers: { Authorization: `Bearer ${observerToken}`, 'Idempotency-Key': randomUUID() },
    data: { kind: 'note', childId: observerChildId, body: 'Cross-family avatar note', occurredAt: '2026-01-02T10:00:00.000Z' },
  })
  expect(memoryResponse.status()).toBe(201)
  const memoryId = (await memoryResponse.json() as ApiMemory).id
  const inviteResponse = await observerPage.request.post(`/api/v1/families/${observerFamily.id}/invites`, {
    headers: { Authorization: `Bearer ${observerToken}`, 'Idempotency-Key': randomUUID() }, data: { role: 'viewer' },
  })
  expect(inviteResponse.status()).toBe(201)
  const inviteToken = (await inviteResponse.json() as { rawToken: string }).rawToken
  const joined = await page.request.post('/api/v1/invites/accept', {
    headers: { Authorization: `Bearer ${actorToken}` }, data: { token: inviteToken },
  })
  expect(joined.status()).toBe(200)
  const commentResponse = await page.request.post(`/api/v1/families/${observerFamily.id}/memories/${memoryId}/comments`, {
    headers: { Authorization: `Bearer ${actorToken}`, 'Idempotency-Key': randomUUID() }, data: { body: 'Cross-family avatar comment' },
  })
  expect(commentResponse.status()).toBe(201)
  await page.reload()

  const avatarReads: string[] = []
  const directoryReads: string[] = []
  observerPage.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (/\/media\/avatars\//.test(path)) avatarReads.push(path)
    if (path === `/api/v1/families/${observerFamily.id}/members`) directoryReads.push(path)
  })
  await observerPage.reload()
  await expect(observerPage.getByRole('heading', { name: 'Мои семьи' })).toBeVisible({ timeout: 15_000 })
  await selectFamilyFeed(observerPage, 'Observer family child', 'Cross-family avatar note')
  await observerPage.getByRole('button', { name: 'Семья' }).click()
  const actorRow = observerPage.locator('.family-member-row').filter({ hasText: 'Avatar actor' })
  await expect(actorRow).toBeVisible()
  const familyFallback = actorRow.locator('[data-slot="avatar-fallback"]')
  await expect(familyFallback).toBeVisible()
  const familyFallbackColors = await familyFallback.evaluate((element) => {
    const paintedFallback = element.querySelector('[data-slot="avatar-fallback"]') ?? element
    const label = paintedFallback.querySelector('[data-slot="typography"]') ?? paintedFallback
    return { background: getComputedStyle(paintedFallback).backgroundColor, foreground: getComputedStyle(label).color }
  })
  await observerPage.getByRole('button', { name: 'Лента' }).click()
  const observerCard = observerPage.locator(`[data-memory-id="${memoryId}"]`)
  await observerCard.locator('.comments-entry').click()
  const observerComment = observerPage.locator('.comments-item').filter({ hasText: 'Cross-family avatar comment' })
  await expect(observerComment).toBeVisible()
  const commentFallback = observerComment.locator('.comments-avatar-fallback')
  await expect(commentFallback).toBeVisible()
  const commentFallbackColors = await commentFallback.evaluate((element) => {
    const paintedFallback = element.querySelector('[data-slot="avatar-fallback"]') ?? element
    const label = paintedFallback.querySelector('[data-slot="typography"]') ?? paintedFallback
    return { background: getComputedStyle(paintedFallback).backgroundColor, foreground: getComputedStyle(label).color }
  })
  expect(commentFallbackColors).toEqual(familyFallbackColors)
  await observerPage.screenshot({ path: testInfo.outputPath('member-avatar-cross-family-fallbacks.png'), fullPage: true })

  await waitForFamilyChooserReady(page)
  await selectFamilyFeed(page, 'Actor family child', 'Avatar actor own-family note')
  await page.getByRole('button', { name: 'Семья' }).click()
  const ownActorRow = page.locator('.family-member-row').filter({ hasText: 'Avatar actor' })
  await ownActorRow.click()
  await expect(page.getByRole('region', { name: 'Профиль владельца' })).toBeVisible()
  const avatarInput = page.getByTestId('avatar-file-input')
  const profilePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  await avatarInput.setInputFiles({ name: 'synthetic-profile-avatar.png', mimeType: 'image/png', buffer: profilePng })
  await page.getByRole('button', { name: 'Готово' }).click()
  await expect.poll(async () => (await currentProfileAvatar(page, actorToken)).avatar?.id ?? null, { timeout: 45_000 }).not.toBeNull()

  await page.getByRole('button', { name: 'Назад к семье' }).click()
  const observerCommentImage = observerComment.locator('.comments-avatar img')
  await expect(observerCommentImage).toBeVisible({ timeout: 45_000 })
  await observerPage.screenshot({ path: testInfo.outputPath('member-avatar-cross-family-comments-visible.png'), fullPage: true })
  await observerPage.getByRole('button', { name: 'Закрыть комментарии' }).click()
  await observerPage.getByRole('button', { name: 'Семья' }).click()
  await expect(actorRow.locator('img')).toBeVisible({ timeout: 45_000 })
  await observerPage.screenshot({ path: testInfo.outputPath('member-avatar-cross-family-family-visible.png'), fullPage: true })

  await observerPage.reload()
  await waitForFamilyChooserReady(observerPage)
  await selectFamilyFeed(observerPage, 'Observer family child', 'Cross-family avatar note')
  await observerPage.getByRole('button', { name: 'Семья' }).click()
  const reloadedActorRow = observerPage.locator('.family-member-row').filter({ hasText: 'Avatar actor' })
  await expect(reloadedActorRow.locator('img')).toBeVisible({ timeout: 45_000 })
  await expect.poll(() => avatarReads.length).toBeLessThanOrEqual(4)
  expect(directoryReads.length).toBeLessThanOrEqual(20)
  await observerPage.screenshot({ path: testInfo.outputPath('member-avatar-cross-family-after-reload.png'), fullPage: true })
  await observerContext.close()
})

test('MAX owner retries a lost invite response with one idempotency key and invited viewer sees pre-join history', async ({ browser, page }, testInfo) => {
  const ownerMaxId = 7_500_000 + Math.floor(Math.random() * 100_000)
  const ownerInitData = signedMaxInitData({ id: ownerMaxId, first_name: 'Audit owner' }, randomUUID(), '')
  let ownerToken = ''
  page.on('response', async (response) => {
    if (response.url().endsWith('/api/v1/auth/max') && response.ok()) ownerToken = (await response.json()).accessToken
  })
  await page.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} } })
  }, ownerInitData)
  await page.goto('/')
  await page.getByRole('button', { name: 'Продолжить' }).click()
  await expect(page.getByRole('button', { name: 'Создать свою семью' })).toBeVisible({ timeout: 15_000 })
  await expect.poll(() => ownerToken).not.toBe('')

  const familyResponse = await page.request.post('/api/v1/families', {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { name: 'MAX audit family', timezone: 'Europe/Moscow' },
  })
  expect(familyResponse.status()).toBe(201)
  const family = await familyResponse.json() as ApiFamily
  const avatarAsset = await uploadPng(page, ownerToken, family.family.id, 'child_avatar')
  const childResponse = await page.request.put(`/api/v1/families/${family.family.id}/child`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: { name: 'Audit child', birthDate: '2024-01-02', sex: 'girl', avatarMediaId: avatarAsset, avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null },
  })
  expect(childResponse.status()).toBe(200)
  const completedFamily = await childResponse.json() as ApiChild
  const childId = completedFamily.child.id as string
  const photoAsset = await uploadPng(page, ownerToken, family.family.id, 'memory')
  const noteResponse = await page.request.post(`/api/v1/families/${family.family.id}/memories`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { kind: 'note', childId, body: 'MAX pre-join note', occurredAt: '2026-01-02T10:00:00.000Z' },
  })
  expect(noteResponse.status()).toBe(201)
  const photoResponse = await page.request.post(`/api/v1/families/${family.family.id}/memories`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { kind: 'photo', childId, body: '', occurredAt: '2026-01-01T10:00:00.000Z', mediaIds: [photoAsset] },
  })
  expect(photoResponse.status()).toBe(201)

  // The existing refresh cookie restores the owner session after reload.
  await page.evaluate((data) => { (window as unknown as MaxAuditWindow).WebApp.initData = data }, signedMaxInitData({ id: ownerMaxId, first_name: 'Audit owner' }, randomUUID(), ''))
  await page.reload()
  await expect(page.getByRole('button', { name: /MAX audit family/ })).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: /MAX audit family/ }).click()
  await page.getByRole('button', { name: 'Семья' }).click()
  await expect(page.getByRole('button', { name: 'Пригласить родственника' })).toBeVisible()
  await page.getByRole('button', { name: 'Пригласить родственника' }).click()

  const keys: string[] = []
  let committedInvite: { rawToken: string } | undefined
  let latestInviteRawToken = ''
  let failFirstResponse = true
  let inviteCommitted!: () => void
  let releaseInvite!: () => void
  const inviteRequestCommitted = new Promise<void>((resolve) => { inviteCommitted = resolve })
  const holdInviteResponse = new Promise<void>((resolve) => { releaseInvite = resolve })
  await page.route(`**/api/v1/families/${family.family.id}/invites`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue()
    keys.push(route.request().headers()['idempotency-key'] ?? '')
    const committed = await route.fetch()
    const payload = await committed.json()
    latestInviteRawToken = payload.rawToken as string
    if (failFirstResponse) {
      failFirstResponse = false
      committedInvite = payload
      inviteCommitted()
      await holdInviteResponse
      await route.abort('connectionreset')
      return
    }
    await route.fulfill({ response: committed, json: payload })
  })
  await page.getByRole('button', { name: 'Создать приглашение' }).click()
  await inviteRequestCommitted
  await expect(page.getByRole('button', { name: 'Назад' })).toBeDisabled()
  releaseInvite()
  await expect(page.getByRole('alert').getByText('Не удалось создать приглашение. Попробуйте ещё раз.')).toBeVisible()
  await page.getByRole('button', { name: 'Создать приглашение' }).click()
  await expect(page.getByRole('heading', { name: 'Ссылка готова' })).toBeVisible()
  expect(keys).toHaveLength(2)
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
  expect(committedInvite?.rawToken).toBeTruthy()
  const committedRawToken = committedInvite?.rawToken
  if (!committedRawToken) throw new Error('Committed invite token is absent after the successful retry')
  const countAfterRetry = await page.request.get(`/api/v1/families/${family.family.id}/invites`, { headers: { Authorization: `Bearer ${ownerToken}` } })
  expect((await countAfterRetry.json() as { items: unknown[] }).items).toHaveLength(1)

  await page.getByRole('button', { name: 'Назад' }).click()
  await page.getByRole('button', { name: 'Создать приглашение' }).click()
  await expect(page.getByRole('heading', { name: 'Ссылка готова' })).toBeVisible()
  expect(keys).toHaveLength(3)
  expect(keys[2]).not.toBe(keys[1])
  const countAfterNewOperation = await page.request.get(`/api/v1/families/${family.family.id}/invites`, { headers: { Authorization: `Bearer ${ownerToken}` } })
  expect((await countAfterNewOperation.json() as { items: unknown[] }).items).toHaveLength(2)

  await page.getByRole('button', { name: 'Назад' }).click()
  let failInviteRefresh = true
  await page.route(`**/api/v1/families/${family.family.id}`, async (route) => {
    if (route.request().method() === 'GET' && failInviteRefresh) {
      failInviteRefresh = false
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'TEMPORARY_FAILURE', message: 'synthetic post-invite read failure' } }) })
      return
    }
    await route.continue()
  })
  await page.getByRole('button', { name: 'Создать приглашение' }).click()
  await expect(page.getByRole('heading', { name: 'Ссылка готова' })).toBeVisible()
  expect(latestInviteRawToken).toBeTruthy()
  await expect(page.getByLabel('Ссылка приглашения MAX', { exact: true })).toHaveValue(`https://max.ru/OurMemoriesMaxBot?start=invite_${latestInviteRawToken}`)
  await expect(page.getByLabel('Ссылка приглашения Telegram', { exact: true })).toHaveValue(`https://t.me/OurMemoriesDevBot?startapp=invite_${latestInviteRawToken}`)
  const postsBeforeReadRetry = keys.length
  await page.getByRole('button', { name: 'Готово' }).click()
  await expect(page.getByText('Изменение сохранено, но данные семьи не удалось обновить. Повторите только обновление данных.')).toBeVisible()
  await page.getByRole('button', { name: 'Обновить данные' }).click()
  await expect(page.getByText('Изменение сохранено, но данные семьи не удалось обновить. Повторите только обновление данных.')).toHaveCount(0)
  expect(keys).toHaveLength(postsBeforeReadRetry)

  await page.getByRole('button', { name: 'Настройки' }).click()
  await page.getByRole('button', { name: /Настройки семьи/ }).click()
  const settingsName = page.getByLabel('Название семьи')
  await settingsName.fill('MAX audit family updated')
  let familyPatches = 0
  let failFamilyRead = true
  await page.route(`**/api/v1/families/${family.family.id}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      familyPatches += 1
      return route.continue()
    }
    if (route.request().method() === 'GET' && failFamilyRead) {
      failFamilyRead = false
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'TEMPORARY_FAILURE', message: 'synthetic post-save read failure' } }) })
      return
    }
    return route.continue()
  })
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByText('Изменение сохранено, но данные семьи не удалось обновить. Повторите только обновление данных.')).toBeVisible()
  await expect(page.getByText('Не удалось сохранить настройки семьи. Обновите данные и попробуйте снова.')).toHaveCount(0)
  expect(familyPatches).toBe(1)
  await page.screenshot({ path: testInfo.outputPath('max-family-audit-saved-refresh-failed.png'), fullPage: true })
  await page.getByRole('button', { name: 'Обновить данные' }).click()
  await expect(page.getByText('Изменение сохранено, но данные семьи не удалось обновить. Повторите только обновление данных.')).toHaveCount(0)
  expect(familyPatches).toBe(1)
  await page.getByRole('button', { name: 'Назад' }).click()
  await expect(page.locator('.family-overview-body .family-error')).toHaveCount(0)

  const guestContext = await browser.newContext()
  const guestPage = await guestContext.newPage()
  await guestContext.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} } })
  }, signedMaxInitData({ id: ownerMaxId + 1, first_name: 'MAX invited viewer' }, randomUUID(), `invite_${committedRawToken}`))
  const guestAuthResponsePromise = guestPage.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.ok())
  await guestPage.goto('/')
  await expectInviteReady(guestPage)
  await expect(guestPage.getByText(/До вступления семейные фотографии/)).toBeVisible()
  const authResponse = await guestAuthResponsePromise
  const guestToken = (await authResponse.json()).accessToken
  const prejoinFeed = await guestPage.request.get(`/api/v1/families/${family.family.id}/memories`, { headers: { Authorization: `Bearer ${guestToken}` } })
  expect(prejoinFeed.status()).toBe(404)
  await guestPage.getByRole('button', { name: 'Присоединиться' }).click()
  await expect(guestPage.getByText('MAX pre-join note')).toBeVisible({ timeout: 15_000 })
  await expect(guestPage.locator('[data-navigation-surface="feed"]')).toBeVisible()
  const guestFeed = await guestPage.request.get(`/api/v1/families/${family.family.id}/memories`, { headers: { Authorization: `Bearer ${guestToken}` } })
  expect(guestFeed.status()).toBe(200)
  expect((await guestFeed.json() as { items: Array<{ id: string }> }).items.map((item) => item.id)).toContain((await noteResponse.json() as ApiMemory).id)
  await expect(guestPage.getByText('MAX pre-join note')).toBeVisible()
  await guestPage.getByRole('button', { name: 'Семья' }).click()
  await expect(guestPage.locator('[data-slot="family-presentation"]')).toBeVisible()
  await expect(guestPage.getByRole('button', { name: 'Пригласить родственника' })).toHaveCount(0)
  const ownerMembers = await page.request.get(`/api/v1/families/${family.family.id}/members`, { headers: { Authorization: `Bearer ${ownerToken}` } })
  const guestMe = await guestPage.request.get('/api/v1/me', { headers: { Authorization: `Bearer ${guestToken}` } })
  const guestUserId = (await guestMe.json() as { user: { id: string } }).user.id
  const guestMember = (await ownerMembers.json() as { items: ApiFamilyMember[] }).items.find((item) => item.userId === guestUserId)
  if (!guestMember) throw new Error('Joined viewer is absent from the owner member list')
  const promote = await page.request.patch(`/api/v1/families/${family.family.id}/members/${guestMember.userId}`, {
    headers: { Authorization: `Bearer ${ownerToken}` }, data: { role: 'full', expectedVersion: guestMember.version },
  })
  expect(promote.status()).toBe(200)
  expect(promote.status()).toBe(200)
  const promotionHome = guestPage.waitForResponse((response) => response.url().endsWith('/api/v1/me/families') && response.ok())
  const promotionMembers = guestPage.waitForResponse((response) => response.url().endsWith(`/api/v1/families/${family.family.id}/members`) && response.ok())
  await guestPage.evaluate(() => window.dispatchEvent(new Event('online')))
  const promotionHomeResponse = await promotionHome
  const promotionHomeSnapshot = (await promotionHomeResponse.json() as { items: Array<{ familyId: string; role: string; membershipEpoch: number }> }).items.find((item) => item.familyId === family.family.id)
  if (!promotionHomeSnapshot) throw new Error('Promoted family is absent from the viewer home list')
  expect(promotionHomeSnapshot.role).toBe('full')
  const startingMembershipEpoch = promotionHomeSnapshot.membershipEpoch
  await promotionMembers
  await expect(guestPage.getByRole('button', { name: 'Добавить', exact: true })).toBeVisible()
  await guestPage.getByRole('button', { name: new RegExp(`Открыть участника: MAX invited viewer`) }).click()
  await guestPage.getByLabel('Имя в семье').fill('Новая версия участника')
  await guestPage.getByRole('button', { name: 'Сохранить изменения' }).click()
  await expect(guestPage.getByText('Новая версия участника')).toBeVisible()
  const currentMembers = await page.request.get(`/api/v1/families/${family.family.id}/members`, { headers: { Authorization: `Bearer ${ownerToken}` } })
  const currentGuestMember = (await currentMembers.json() as { items: ApiFamilyMember[] }).items.find((item) => item.userId === guestMember.userId)
  if (!currentGuestMember) throw new Error('Promoted viewer is absent from the owner member list')
  const demotion = await page.request.patch(`/api/v1/families/${family.family.id}/members/${guestMember.userId}`, {
    headers: { Authorization: `Bearer ${ownerToken}` }, data: { role: 'viewer', expectedVersion: currentGuestMember.version },
  })
  expect(demotion.status()).toBe(200)
  const demotionHome = guestPage.waitForResponse((response) => response.url().endsWith('/api/v1/me/families') && response.ok())
  const demotionMembers = guestPage.waitForResponse((response) => response.url().endsWith(`/api/v1/families/${family.family.id}/members`) && response.ok())
  await guestPage.evaluate(() => window.dispatchEvent(new Event('online')))
  const demotionHomeResponse = await demotionHome
  const demotionHomeSnapshot = (await demotionHomeResponse.json() as { items: Array<{ familyId: string; role: string; membershipEpoch: number }> }).items.find((item) => item.familyId === family.family.id)
  if (!demotionHomeSnapshot) throw new Error('Demoted family is absent from the viewer home list')
  expect(demotionHomeSnapshot.role).toBe('viewer')
  expect(demotionHomeSnapshot.membershipEpoch).toBe(startingMembershipEpoch)
  const demotionMembersResponse = await demotionMembers
  expect((await demotionMembersResponse.json() as { items: ApiFamilyMember[] }).items.find((item) => item.userId === guestMember.userId)?.role).toBe('viewer')
  await expect(guestPage.getByRole('button', { name: 'Добавить', exact: true })).toHaveCount(0)
  await guestPage.screenshot({ path: testInfo.outputPath('max-family-audit-invited-viewer-feed.png'), fullPage: true })
  await guestContext.close()
})

test('MAX voice handoff opens the supported MAX bot through hostBridge', async ({ page }, testInfo) => {
  const maxId = 7_600_000 + Math.floor(Math.random() * 100_000)
  const openedLinks: string[] = []
  const unsupportedRequests: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (/^(?:t\.me|telegram\.me|api\.telegram\.org)$/i.test(url.hostname) || /\/api\/auth(?:\/|$)/.test(url.pathname)) unsupportedRequests.push(request.url())
  })
  const initData = signedMaxInitData({ id: maxId, first_name: 'MAX voice handoff' }, randomUUID(), '')
  await page.addInitScript((data: string) => {
    const testWindow = window as unknown as Window & { __openedLinks: string[] }
    testWindow.__openedLinks = []
    Object.defineProperty(testWindow, 'WebApp', { configurable: true, value: {
      initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {},
      openLink(url: string) { testWindow.__openedLinks.push(url) },
      initDataUnsafe: {},
    } })
  }, initData)
  const authResponsePromise = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max') && response.ok())
  await page.goto('/')
  await page.getByRole('button', { name: 'Продолжить' }).click()
  await expect(page.getByRole('button', { name: 'Создать свою семью' })).toBeVisible({ timeout: 15_000 })
  const authResponse = await authResponsePromise
  const ownerToken = (await authResponse.json() as { accessToken: string }).accessToken
  const familyResponse = await page.request.post('/api/v1/families', {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() },
    data: { name: 'MAX voice handoff family', timezone: 'Europe/Moscow' },
  })
  expect(familyResponse.status()).toBe(201)
  const family = await familyResponse.json() as ApiFamily
  const avatarAsset = await uploadPng(page, ownerToken, family.family.id, 'child_avatar')
  const childResponse = await page.request.put(`/api/v1/families/${family.family.id}/child`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: { name: 'Audit child', birthDate: '2024-01-02', sex: 'girl', avatarMediaId: avatarAsset,
      avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null },
  })
  expect(childResponse.status()).toBe(200)

  await page.evaluate((data) => { (window as unknown as MaxAuditWindow).WebApp.initData = data }, signedMaxInitData({ id: maxId, first_name: 'MAX voice handoff' }, randomUUID(), ''))
  await page.reload()
  // This account already claimed the once-per-account welcome before reload.
  await page.getByRole('button', { name: /MAX voice handoff family/ }).click()
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить голос или видео' }).click()
  await expect(page.getByRole('button', { name: 'Открыть MAX' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Открыть бота' })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('max-family-audit-voice-handoff.png'), fullPage: true })
  await page.getByRole('button', { name: 'Открыть MAX' }).click()
  openedLinks.push(...await page.evaluate(() => (window as unknown as MaxAuditWindow).__openedLinks))
  expect(openedLinks).toEqual(['https://max.ru/OurMemoriesMaxBot'])
  expect(unsupportedRequests).toEqual([])
})

test('MAX user can leave a terminal unavailable invitation and continue to My Families without accepting it', async ({ page }) => {
  const maxId = 7_700_000 + Math.floor(Math.random() * 100_000)
  let acceptRequests = 0
  await page.route('**/api/v1/invites/accept', async (route) => { acceptRequests += 1; await route.continue() })
  await page.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} } })
  }, signedMaxInitData({ id: maxId, first_name: 'MAX terminal invite' }, randomUUID(), `invite_${'x'.repeat(43)}`))
  await page.goto('/')
  await expectInviteUnavailable(page)
  await page.getByRole('button', { name: 'Мои семьи' }).click()
  await expect(page.getByRole('heading', { name: 'Мои семьи' })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Создать свою семью' })).toBeVisible()
  expect(acceptRequests).toBe(0)
})

test('MAX-FULL: documented invite launch retries invite authentication failure and opens the exact family despite its incomplete own family', async ({ browser, page }) => {
  const recipientId = 7_750_000 + Math.floor(Math.random() * 100_000)
  const inviterId = recipientId + 200_000
  const recipientContext = await browser.newContext()
  const recipientPage = await recipientContext.newPage()
  const recipientToken = await signInMax(recipientPage, { id: recipientId, first_name: 'Invite recipient' })
  const ownFamilyResponse = await recipientPage.request.post('/api/v1/families', {
    headers: { Authorization: `Bearer ${recipientToken}`, 'Idempotency-Key': randomUUID() },
    data: { name: 'Recipient incomplete family', timezone: 'Europe/Moscow' },
  })
  expect(ownFamilyResponse.status()).toBe(201)

  const inviterToken = await signInMax(page, { id: inviterId, first_name: 'Invite owner' })
  const invitedFamily = await createAuditFamily(page, inviterToken, 'Exact invited family', 'Invited child', 'Invited family history')
  const inviteResponse = await page.request.post(`/api/v1/families/${invitedFamily.id}/invites`, {
    headers: { Authorization: `Bearer ${inviterToken}`, 'Idempotency-Key': randomUUID() }, data: { role: 'viewer' },
  })
  expect(inviteResponse.status()).toBe(201)
  const rawInvite = (await inviteResponse.json() as { rawToken: string }).rawToken
  const inviterMe = await cookieAuthenticatedMe(page)
  const recipientMe = await recipientPage.request.get(new URL('/api/v1/me', recipientPage.url()).toString(), { headers: { Authorization: `Bearer ${recipientToken}` } })
  const recipientAppUserId = (await recipientMe.json() as { user: { id: string } }).user.id
  const priorIdentityState = await page.context().storageState()
  const launchContext = await browser.newContext({ storageState: priorIdentityState })
  const priorRefresh = await launchContext.request.post(new URL('/api/v1/auth/refresh', page.url()).toString(), {
    headers: { Origin: new URL(page.url()).origin },
  })
  expect(priorRefresh.status()).toBe(200)
  const priorAccessToken = (await priorRefresh.json() as { accessToken: string }).accessToken
  const priorCookieMe = await launchContext.request.get(new URL('/api/v1/me', page.url()).toString(), { headers: { Authorization: `Bearer ${priorAccessToken}` } })
  expect((await priorCookieMe.json() as { user: { id: string } }).user.id).toBe(inviterMe.user.id)
  expect(inviterMe.user.id).not.toBe(recipientAppUserId)

  await launchContext.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', {
      configurable: true,
      value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} },
    })
  }, signedMaxInitData({ id: recipientId, first_name: 'Invite recipient' }, randomUUID(), null))
  const launchPage = await launchContext.newPage()
  const authRequests: string[] = []
  const previewRequests: string[] = []
  let acceptRequests = 0
  let familyCreates = 0
  let failFirstAuth = true
  let failFirstPreview = true
  launchPage.on('request', (request) => {
    if (request.url().endsWith('/api/v1/auth/max')) authRequests.push(request.url())
    if (request.url().endsWith('/api/v1/invites/preview')) previewRequests.push(request.url())
    if (request.url().endsWith('/api/v1/invites/accept')) acceptRequests += 1
    if (request.url().endsWith('/api/v1/families') && request.method() === 'POST') familyCreates += 1
  })
  await launchPage.route('**/api/v1/auth/max', async (route) => {
    if (!failFirstAuth) return route.continue()
    failFirstAuth = false
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({
      error: { code: 'INTERNAL_ERROR', message: 'synthetic auth failure', requestId: randomUUID() },
    }) })
  })
  await launchPage.route('**/api/v1/invites/preview', async (route) => {
    if (!failFirstPreview) return route.continue()
    failFirstPreview = false
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({
      error: { code: 'INTERNAL_ERROR', message: 'synthetic preview failure', requestId: randomUUID() },
    }) })
  })
  await launchPage.goto(`/?WebAppStartParam=invite_${rawInvite}`)

  await expect(launchPage.getByText('Не удалось подтвердить вход через MAX. Повторите попытку.', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(launchPage.getByText('Recipient incomplete family')).toHaveCount(0)
  await expect(launchPage.getByText('Exact invited family')).toHaveCount(0)
  await expect(launchPage.getByRole('heading', { name: 'Мои семьи' })).toHaveCount(0)
  await expect(launchPage.getByRole('button', { name: 'Создать свою семью' })).toHaveCount(0)
  await expect(launchPage.getByRole('heading', { name: 'Вас приглашают в семью' })).toHaveCount(0)
  expect(authRequests).toHaveLength(1)
  expect(previewRequests).toHaveLength(0)
  expect(acceptRequests).toBe(0)
  expect(familyCreates).toBe(0)
  await launchPage.getByRole('button', { name: 'Повторить' }).click()

  await expectInviteUnavailable(launchPage)
  await expect(launchPage.getByText('Recipient incomplete family')).toHaveCount(0)
  await expect(launchPage.getByRole('button', { name: 'Создать свою семью' })).toHaveCount(0)
  expect(previewRequests).toHaveLength(1)
  await launchPage.getByRole('button', { name: 'Повторить' }).click()
  await expectInviteReady(launchPage)
  expect(previewRequests).toHaveLength(2)
  const authenticatedMe = await cookieAuthenticatedMe(launchPage)
  expect(authenticatedMe.user.id).toBe(recipientAppUserId)
  await launchPage.getByRole('button', { name: 'Присоединиться' }).click()
  await expect(launchPage.getByText('Invited family history', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(launchPage.getByText('Recipient incomplete family')).toHaveCount(0)

  await expect.poll(() => persistedSelectedFamilyId(launchPage, recipientAppUserId)).toBe(invitedFamily.id)
  await launchPage.evaluate(() => history.replaceState(history.state, '', '/'))
  await launchPage.reload()
  await expect(launchPage.getByText('Invited family history', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(launchPage.getByText('Recipient incomplete family')).toHaveCount(0)

  await launchPage.goto(`/?WebAppStartParam=invite_${rawInvite}`)
  await expect(launchPage.getByText('Invited family history', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(launchPage.getByText('Recipient incomplete family')).toHaveCount(0)
  expect(acceptRequests).toBe(1)

  await launchContext.close()
  await recipientContext.close()
})

test('MAX-FULL: malformed invite intent stays on the invitation issue flow instead of own-family creation', async ({ page }) => {
  const maxId = 7_760_000 + Math.floor(Math.random() * 100_000)
  let familyCreates = 0
  let invitePreviews = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/v1/invites/preview')) invitePreviews += 1
  })
  await page.route('**/api/v1/families', async (route) => {
    if (route.request().method() === 'POST') familyCreates += 1
    await route.continue()
  })
  await page.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} } })
  }, signedMaxInitData({ id: maxId, first_name: 'MAX malformed invite' }, randomUUID(), null))
  await page.goto('/?WebAppStartParam=invite_short')
  await expectInviteUnavailable(page)
  await expect(page.getByRole('button', { name: 'Создать свою семью' })).toHaveCount(0)
  expect(familyCreates).toBe(0)

  await page.goto(`/?WebAppStartParam=&startapp=invite_${'m'.repeat(43)}`)
  await expectInviteUnavailable(page)
  await expect(page.getByRole('button', { name: 'Создать свою семью' })).toHaveCount(0)
  expect(familyCreates).toBe(0)
  expect(invitePreviews).toBe(0)
})

test('MAX-FULL: owner switches family data while an older feed response is pending', async ({ browser, page }, testInfo) => {
  const actorId = 7_800_000 + Math.floor(Math.random() * 100_000)
  const hostId = actorId + 200_000
  const actorToken = await signInMax(page, { id: actorId, first_name: 'MAX family owner' })
  const familyA = await createAuditFamily(page, actorToken, 'Same name family', 'Family A child', 'A-only history')

  const hostContext = await browser.newContext()
  const hostPage = await hostContext.newPage()
  const hostToken = await signInMax(hostPage, { id: hostId, first_name: 'MAX B owner' })
  const familyB = await createAuditFamily(hostPage, hostToken, 'Same name family', 'Family B child', 'B-only history')
  const inviteResponse = await hostPage.request.post(`/api/v1/families/${familyB.id}/invites`, {
    headers: { Authorization: `Bearer ${hostToken}`, 'Idempotency-Key': randomUUID() }, data: { role: 'viewer' },
  })
  expect(inviteResponse.status()).toBe(201)
  const rawInvite = (await inviteResponse.json() as { rawToken: string }).rawToken

  const inviteContext = await browser.newContext({ hasTouch: true })
  const invitePage = await inviteContext.newPage()
  await signInMax(invitePage, { id: actorId, first_name: 'MAX family owner' }, `invite_${rawInvite}`)
  await expectInviteReady(invitePage)
  await invitePage.getByRole('button', { name: 'Присоединиться' }).click()
  await selectFamilyFeed(invitePage, 'Family B child', 'B-only history')
  await expect(invitePage.getByText('A-only history')).toHaveCount(0)
  await invitePage.screenshot({ path: testInfo.outputPath('max-family-audit-same-name-family-b.png'), fullPage: true })
  await expect(invitePage.locator('[data-navigation-surface="feed"]')).toBeVisible()
  const viewerIdentity = invitePage.locator('[data-child-header-mode="feed"] .ui-v2-child-identity')
  await expect(viewerIdentity).toContainText('Family B child')
  await expect(viewerIdentity).toBeInViewport({ ratio: 1 })
  await expect(invitePage.getByRole('button', { name: /Редактировать профиль ребёнка/ })).toHaveCount(0)
  // The viewer's read-only identity lets touches pass through to the feed underneath.
  const bounds = await viewerIdentity.boundingBox()
  if (!bounds) throw new Error('Viewer child identity has no visible bounds')
  await invitePage.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await expect(invitePage.locator('[data-slot="child-profile-editor"]')).toHaveCount(0)
  await expect(invitePage.locator('[data-navigation-surface="feed"]')).toBeVisible()
  await expect(invitePage.getByText('B-only history', { exact: true })).toBeVisible()
  await invitePage.getByRole('button', { name: 'Меню memoLy' }).click()
  await expect(invitePage.getByRole('menuitem', { name: 'Мои семьи' })).toBeVisible()
  await invitePage.getByRole('menuitem', { name: 'Мои семьи' }).click()
  await expect(invitePage.getByRole('heading', { name: 'Мои семьи' })).toBeVisible({ timeout: 15_000 })
  await expect(invitePage.getByText('Цифра рядом — новые воспоминания для вас')).toHaveCount(0)
  await expect(invitePage.getByText('Близкие рядом, даже на расстоянии')).toHaveCount(0)

  await openFamilyChooser(invitePage)
  const familyACard = invitePage.getByRole('button', { name: /Family A child.*Владелец/ })
  const familyBCard = invitePage.getByRole('button', { name: /Family B child.*Просмотр/ })
  await expect(familyACard).toBeVisible()
  await expect(familyBCard).toBeVisible()
  await selectFamilyFeed(invitePage, 'Family A child', 'A-only history')
  await expect(invitePage.getByText('B-only history')).toHaveCount(0)

  let holdNextFamilyBFeed = true
  let responseHeld!: () => void
  let releaseResponse!: () => void
  const held = new Promise<void>((resolve) => { responseHeld = resolve })
  const release = new Promise<void>((resolve) => { releaseResponse = resolve })
  await invitePage.route(`**/api/v1/families/${familyB.id}/memories*`, async (route) => {
    if (holdNextFamilyBFeed && route.request().method() === 'GET') {
      holdNextFamilyBFeed = false
      const response = await route.fetch()
      responseHeld()
      await release
      await route.fulfill({ response })
      return
    }
    await route.continue()
  })
  const deliveredFamilyBFeed = invitePage.waitForResponse((response) => response.url().includes(`/api/v1/families/${familyB.id}/memories`) && response.request().method() === 'GET' && response.ok())
  try {
    await openFamilyChooser(invitePage)
    await familyBCard.click()
    await held
    await selectFamilyFeed(invitePage, 'Family A child', 'A-only history')
  } finally {
    releaseResponse()
  }
  await deliveredFamilyBFeed
  await expect(invitePage.getByText('A-only history')).toBeVisible()
  await expect(invitePage.getByText('B-only history')).toHaveCount(0)
  await invitePage.screenshot({ path: testInfo.outputPath('max-family-audit-family-a-after-pending-b-feed.png'), fullPage: true })

  await invitePage.getByRole('button', { name: 'Семья' }).click()
  await invitePage.getByRole('button', { name: 'Настройки' }).click()
  await invitePage.getByRole('button', { name: /Настройки семьи/ }).click()
  await invitePage.getByLabel('Название семьи').fill('Same name family updated')
  let patchCommitted!: () => void
  let releasePatch!: () => void
  let patchResponseSent!: () => void
  const committed = new Promise<void>((resolve) => { patchCommitted = resolve })
  const holdPatch = new Promise<void>((resolve) => { releasePatch = resolve })
  const patchSettled = new Promise<void>((resolve) => { patchResponseSent = resolve })
  let familyAReads = 0
  await invitePage.route(`**/api/v1/families/${familyA.id}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      const response = await route.fetch()
      patchCommitted()
      await holdPatch
      await route.fulfill({ response })
      patchResponseSent()
      return
    }
    if (route.request().method() === 'GET') familyAReads += 1
    await route.continue()
  })
  try {
    await invitePage.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await committed
    await invitePage.getByRole('button', { name: 'Назад' }).click()
    await invitePage.keyboard.press('Escape')
    await selectFamilyFeed(invitePage, 'Family B child', 'B-only history')
    releasePatch()
    await patchSettled
    await expect(invitePage.getByText('B-only history')).toBeVisible()
    await expect(invitePage.getByText('A-only history')).toHaveCount(0)
    expect(familyAReads).toBe(0)
    await invitePage.screenshot({ path: testInfo.outputPath('max-family-audit-family-b-after-stale-family-save.png'), fullPage: true })
  } finally {
    releasePatch()
  }
  await inviteContext.close()
  await hostContext.close()
})

test('MAX-FULL: role changes refresh the open feed and dismiss a stale editor', async ({ browser, page }) => {
  const id = 85_000_000 + Math.floor(Math.random() * 1_000_000)
  const ownerToken = await signInMax(page, { id, first_name: 'MAX role owner' })
  const family = await createAuditFamily(page, ownerToken, 'Семья Лены', 'Лена', 'Первая прогулка')
  const root = `/api/v1/families/${family.id}`
  const headers = { Authorization: `Bearer ${ownerToken}` }
  const invite = await page.request.post(root + '/invites', {
    headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { role: 'full' },
  })
  expect(invite.status()).toBe(201)
  const user = { id: id + 1, first_name: 'MAX role guest' }
  const setup = await browser.newContext()
  const guest = await setup.newPage()
  const token = await signInMax(guest, user)
  const joined = await guest.request.post('/api/v1/invites/accept', {
    headers: { Authorization: `Bearer ${token}` }, data: { token: (await invite.json()).rawToken },
  })
  expect(joined.status()).toBe(200)
  const me = await guest.request.get('/api/v1/me', { headers: { Authorization: `Bearer ${token}` } })
  expect(me.status()).toBe(200)
  const userId = (await me.json()).user.id
  await setup.close()
  const context = await browser.newContext()
  const member = await context.newPage()
  await signInMax(member, user)
  await selectFamilyFeed(member, 'Лена', 'Первая прогулка')
  const card = member.locator(`[data-memory-id="${family.noteId}"]`)
  const actions = card.getByRole('button', { name: 'Действия с воспоминанием' })
  const menu = member.locator(`[data-memory-actions-for="${family.noteId}"]`)
  const edit = menu.getByRole('button', { name: /^Редактировать/ })
  const changeRole = async (role: 'viewer' | 'full') => {
    const list = await page.request.get(root + '/members', { headers })
    const current = (await list.json() as { items: ApiFamilyMember[] }).items.find((item) => item.userId === userId)
    if (!current) throw new Error('Missing family member')
    const result = await page.request.patch(root + '/members/' + userId, {
      headers, data: { role, expectedVersion: current.version },
    })
    expect(result.status()).toBe(200)
    const refreshed = member.waitForResponse((response) => response.url().endsWith(root + '/members') && response.ok())
    await member.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await refreshed
  }
  await actions.click()
  await edit.click()
  const editor = member.getByRole('textbox', { name: 'Текст заметки' })
  await expect(editor).toHaveValue('Первая прогулка')
  await changeRole('viewer')
  await expect(editor).toHaveCount(0)
  await expect(card).toBeVisible()
  await actions.click()
  await expect(menu.getByRole('button', { name: /^Подробнее/ })).toBeVisible()
  await expect(menu.getByRole('button', { name: /^(Редактировать|Удалить воспоминание|Отметить детей)/ })).toHaveCount(0)
  await member.keyboard.press('Escape')
  await changeRole('full')
  await expect(editor).toHaveCount(0)
  await actions.click()
  await expect(edit).toBeVisible()
  await context.close()
})

test('MAX-FULL: revoked viewer loses family access and rejoins with retained history', async ({ browser, page }, testInfo) => {
  const viewerId = 7_900_000 + Math.floor(Math.random() * 80_000)
  const ownerId = viewerId + 100_000
  const ownerToken = await signInMax(page, { id: ownerId, first_name: 'MAX revocation owner' })
  const familyB = await createAuditFamily(page, ownerToken, 'Revoked B family', 'B child', 'B retained history', true)
  await page.evaluate((data) => { (window as unknown as MaxAuditWindow).WebApp.initData = data }, signedMaxInitData({ id: ownerId, first_name: 'MAX revocation owner' }, randomUUID(), ''))
  const retainedHomeResponse = page.waitForResponse((response) => response.url().endsWith('/api/v1/me/families') && response.ok())
  await page.reload()
  const retainedHome = await retainedHomeResponse
  const retainedHomeSnapshot = await retainedHome.json() as { items: Array<{ familyId: string }> }
  expect(retainedHomeSnapshot.items.some((item) => item.familyId === familyB.id)).toBe(true)
  await expect(page.getByRole('button', { name: /Revoked B family/ })).toBeVisible()
  await selectFamilyFeed(page, 'B child', 'B retained history')
  await page.getByRole('button', { name: 'Семья' }).click()
  await page.getByRole('button', { name: 'Редактировать профиль ребёнка: B child' }).click()
  await expect(page.locator('[data-slot="child-profile-editor"]')).toBeVisible()
  await expect(page.getByLabel('Имя ребёнка')).toHaveValue('B child')
  await page.getByLabel('Имя ребёнка').fill('B child updated')
  await page.getByLabel('Дата рождения').fill('2022-07-06')
  await page.getByRole('radio', { name: /Мальчик/ }).check()
  const childSave = page.waitForResponse((response) => response.url().endsWith(`/api/v1/families/${familyB.id}/child`) && response.request().method() === 'PUT')
  await page.getByRole('button', { name: 'Сохранить профиль' }).click()
  const childSaveResponse = await childSave
  expect(childSaveResponse.status()).toBe(200)
  expect(await childSaveResponse.json()).toMatchObject({ child: { name: 'B child updated', birthDate: '2022-07-06', sex: 'boy' } })
  await expect(page.getByRole('button', { name: 'Редактировать профиль ребёнка: B child updated' })).toBeVisible()
  const initialInviteResponse = await page.request.post(`/api/v1/families/${familyB.id}/invites`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() }, data: { role: 'viewer' },
  })
  expect(initialInviteResponse.status()).toBe(201)
  const initialInvite = (await initialInviteResponse.json() as { rawToken: string }).rawToken

  const viewerSetupContext = await browser.newContext()
  const viewerSetupPage = await viewerSetupContext.newPage()
  const viewerSetupToken = await signInMax(viewerSetupPage, { id: viewerId, first_name: 'MAX revocation viewer' })
  const familyA = await createAuditFamily(viewerSetupPage, viewerSetupToken, 'Unaffected A family', 'A child', 'A remains available')
  await viewerSetupContext.close()
  const viewerContext = await browser.newContext()
  const viewerPage = await viewerContext.newPage()
  const viewerToken = await signInMax(viewerPage, { id: viewerId, first_name: 'MAX revocation viewer' }, `invite_${initialInvite}`)
  await expectInviteReady(viewerPage)
  await viewerPage.getByRole('button', { name: 'Присоединиться' }).click()
  await selectFamilyFeed(viewerPage, 'B child updated', 'B retained history')
  await viewerPage.getByRole('button', { name: 'Семья' }).click()
  await expect(viewerPage.getByRole('button', { name: /Редактировать профиль ребёнка/ })).toHaveCount(0)
  const childProfile = viewerPage.getByRole('region', { name: 'Профиль ребёнка' })
  await expect(childProfile).toBeVisible()
  await expect(childProfile.getByText('B child updated')).toBeVisible()
  await viewerPage.getByRole('button', { name: 'Лента' }).click()
  await expect(viewerPage.getByText('Synthetic retained photo')).toBeVisible()
  await expect(viewerPage.locator('[data-slot="voice-player"]')).toBeVisible()
  const bNote = viewerPage.locator(`[data-memory-id="${familyB.noteId}"]`)
  await expect(bNote).toBeVisible()
  const reactionResponse = viewerPage.waitForResponse((response) => response.url().endsWith(`/api/v1/families/${familyB.id}/memories/${familyB.noteId}/reaction`) && response.request().method() === 'PUT')
  await bNote.focus()
  await bNote.press('Shift+F10')
  const heartChoice = viewerPage.getByRole('button', { name: 'Сердце' })
  await expect(heartChoice).toBeVisible()
  await heartChoice.press('Enter')
  const reaction = await reactionResponse
  expect(reaction.status()).toBe(200)
  expect(await reaction.json()).toMatchObject({ currentUserReaction: 'heart', reactionCounts: { heart: 1 } })
  const myReaction = bNote.getByRole('button', { name: 'Изменить или убрать реакцию', exact: true })
  await expect(myReaction).toBeVisible()
  await expect(myReaction).toHaveAccessibleDescription('Сердце, 1, ваша реакция')
  const heartCount = myReaction.locator('[data-reaction-result][data-reaction="heart"]')
  await expect(heartCount).toBeVisible()
  await expect(heartCount).toHaveText('1')
  await expect(bNote).toBeVisible()
  const activeHomeResponse = await viewerPage.request.get('/api/v1/me/families', { headers: { Authorization: `Bearer ${viewerToken}` } })
  expect(activeHomeResponse.status()).toBe(200)
  const activeHome = await activeHomeResponse.json() as { items: Array<{ familyId: string; membershipEpoch: number }> }
  const previousBMembership = activeHome.items.find((item) => item.familyId === familyB.id)
  expect(previousBMembership).toBeTruthy()
  await viewerContext.setOffline(true)

  const membersResponse = await page.request.get(`/api/v1/families/${familyB.id}/members`, { headers: { Authorization: `Bearer ${ownerToken}` } })
  expect(membersResponse.status()).toBe(200)
  const viewerMember = (await membersResponse.json() as { items: ApiFamilyMember[] }).items.find((member) => member.role === 'viewer')
  if (!viewerMember) throw new Error('Joined viewer is absent from the owner member list')
  const remove = await page.request.delete(`/api/v1/families/${familyB.id}/members/${viewerMember.userId}`, {
    headers: { Authorization: `Bearer ${ownerToken}` }, data: { expectedVersion: viewerMember.version },
  })
  expect(remove.status()).toBe(204)
  const revokedRead = await viewerPage.request.get(`/api/v1/families/${familyB.id}/memories`, { headers: { Authorization: `Bearer ${viewerToken}` } })
  expect(revokedRead.status()).toBe(404)

  await expect(viewerPage.getByText('B retained history')).toBeVisible()
  const resumeHome = viewerPage.waitForResponse((response) => response.url().endsWith('/api/v1/me/families') && response.ok())
  await viewerContext.setOffline(false)
  const homeResponse = await resumeHome
  const homeSnapshot = await homeResponse.json() as { items: Array<{ familyId: string; membershipEpoch: number }> }
  const retainedA = homeSnapshot.items.find((item) => item.familyId === familyA.id)
  expect(retainedA).toBeTruthy()
  expect(homeSnapshot.items.some((item) => item.familyId === familyB.id)).toBe(false)
  await expect(viewerPage.getByRole('heading', { name: 'Мои семьи' })).toBeVisible({ timeout: 15_000 })
  await expect(viewerPage.getByRole('button', { name: /Revoked B family/ })).toHaveCount(0)

  const usedInviteContext = await browser.newContext()
  const usedInvitePage = await usedInviteContext.newPage()
  await signInMax(usedInvitePage, { id: viewerId, first_name: 'MAX revocation viewer' }, `invite_${initialInvite}`)
  await expectInviteUnavailable(usedInvitePage)

  const nextInviteResponse = await page.request.post(`/api/v1/families/${familyB.id}/invites`, {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Idempotency-Key': randomUUID() }, data: { role: 'viewer' },
  })
  expect(nextInviteResponse.status()).toBe(201)
  const nextInvite = (await nextInviteResponse.json() as { rawToken: string }).rawToken
  const rejoinContext = await browser.newContext()
  const rejoinPage = await rejoinContext.newPage()
  const rejoinToken = await signInMax(rejoinPage, { id: viewerId, first_name: 'MAX revocation viewer' }, `invite_${nextInvite}`)
  await expectInviteReady(rejoinPage)
  await rejoinPage.getByRole('button', { name: 'Присоединиться' }).click()
  await selectFamilyFeed(rejoinPage, 'B child updated', 'B retained history')
  const rejoinedHome = await rejoinPage.request.get('/api/v1/me/families', { headers: { Authorization: `Bearer ${rejoinToken}` } })
  expect(rejoinedHome.status()).toBe(200)
  const rejoined = (await rejoinedHome.json() as { items: Array<{ familyId: string; membershipEpoch: number }> }).items.find((item) => item.familyId === familyB.id)
  expect(rejoined).toBeTruthy()
  expect(rejoined!.membershipEpoch).toBe(previousBMembership!.membershipEpoch + 1)
  const unaffectedARead = await rejoinPage.request.get(`/api/v1/families/${familyA.id}/memories`, { headers: { Authorization: `Bearer ${rejoinToken}` } })
  expect(unaffectedARead.status()).toBe(200)
  await rejoinPage.screenshot({ path: testInfo.outputPath('max-family-audit-rejoined-history.png'), fullPage: true })
  await rejoinContext.close()
  await viewerContext.close()
  await usedInviteContext.close()
})

for (const hostSurface of ['MAX', 'Telegram', 'PWA'] as const) {
test(`MAX-FULL: ${hostSurface} surface creates one invite and can independently copy or share both provider links`, async ({ page: initialPage, browser }, testInfo) => {
  let page = initialPage
  await page.setViewportSize({ width: 390, height: 844 })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const ownerMaxId = 7_300_000 + Math.floor(Math.random() * 100_000)
  const ownerToken = await signInMax(page, { id: ownerMaxId, first_name: 'Invite links owner' })
  const suffix = randomUUID()
  const childName = `Invite child ${suffix.slice(0, 8)}`
  const noteBody = `Invite journey ${suffix}`
  const family = await createAuditFamily(page, ownerToken, `Invite links ${suffix}`, childName, noteBody)

  let surfaceContext: Awaited<ReturnType<typeof browser.newContext>> | null = null
  let telegramAuthRequests = 0
  if (hostSurface === 'MAX') {
    await page.evaluate((data) => { (window as unknown as MaxAuditWindow).WebApp.initData = data }, signedMaxInitData({ id: ownerMaxId, first_name: 'Invite links owner' }, randomUUID(), ''))
    await page.reload()
  } else {
    const appUrl = new URL('/', page.url()).toString()
    surfaceContext = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 390, height: 844 } })
    await surfaceContext.grantPermissions(['clipboard-read', 'clipboard-write'])
    if (hostSurface === 'Telegram') {
      await surfaceContext.addInitScript(() => {
        Object.defineProperty(window, 'Telegram', { configurable: true, value: { WebApp: { initData: 'synthetic-host-surface-not-used-for-auth', version: '6.0', platform: 'ios', ready() {} } } })
      })
    }
    page = await surfaceContext.newPage()
    if (hostSurface === 'Telegram') page.on('request', (request) => { if (request.url().endsWith('/api/v1/auth/telegram')) telegramAuthRequests += 1 })
    await page.goto(appUrl)
  }
  await expect(page.getByRole('heading', { name: 'Мои семьи' })).toBeVisible({ timeout: 15_000 })
  await selectFamilyFeed(page, childName, noteBody)
  await page.getByRole('button', { name: 'Семья' }).click()
  await page.getByRole('button', { name: 'Пригласить родственника' }).click()

  let createRequests = 0
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(`/api/v1/families/${family.id}/invites`)) createRequests += 1
  })
  const createResponsePromise = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith(`/api/v1/families/${family.id}/invites`))
  await page.getByRole('button', { name: 'Создать приглашение' }).click()
  const createResponse = await createResponsePromise
  expect(createResponse.status()).toBe(201)
  const rawToken = (await createResponse.json() as { rawToken: string }).rawToken
  expect(/^[A-Za-z0-9_-]{32,57}$/.test(rawToken)).toBe(true)
  await expect(page.getByRole('heading', { name: 'Ссылка готова' })).toBeVisible()

  const maxRegion = page.getByRole('region', { name: 'Пригласить через MAX' })
  const telegramRegion = page.getByRole('region', { name: 'Пригласить через Telegram' })
  const maxField = maxRegion.getByRole('textbox', { name: 'Ссылка приглашения MAX' })
  const telegramField = telegramRegion.getByRole('textbox', { name: 'Ссылка приглашения Telegram' })
  const expectedMaxUrl = `https://max.ru/OurMemoriesMaxBot?start=invite_${rawToken}`
  const expectedTelegramUrl = `https://t.me/OurMemoriesDevBot?startapp=invite_${rawToken}`
  expect(await maxField.inputValue() === expectedMaxUrl).toBe(true)
  expect(await telegramField.inputValue() === expectedTelegramUrl).toBe(true)
  expect(await maxField.isEditable()).toBe(false)
  expect(await telegramField.isEditable()).toBe(false)
  if (hostSurface === 'MAX') await page.screenshot({ path: testInfo.outputPath('cross-provider-invite-ready.png'), fullPage: true, animations: 'disabled' })

  await page.evaluate(() => {
    const target = window as typeof window & { __inviteWrites?: string[]; __inviteShareUrls?: string[] }
    target.__inviteWrites = []
    target.__inviteShareUrls = []
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (url: string) => { target.__inviteWrites?.push(url) } } })
  })
  await maxRegion.getByRole('button', { name: 'Скопировать' }).click()
  await expect(maxRegion.getByRole('status').getByText('Ссылка MAX скопирована')).toBeVisible()
  await telegramRegion.getByRole('button', { name: 'Скопировать' }).click()
  await expect(telegramRegion.getByRole('status').getByText('Ссылка Telegram скопирована')).toBeVisible()
  const copiedLinks = await page.evaluate(() => (window as typeof window & { __inviteWrites?: string[] }).__inviteWrites ?? [])
  expect(copiedLinks.length === 2 && copiedLinks[0] === expectedMaxUrl && copiedLinks[1] === expectedTelegramUrl).toBe(true)

  await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }))
  await maxRegion.getByRole('button', { name: 'Поделиться ссылкой MAX' }).click()
  await expect(maxRegion.getByRole('status').getByText('Меню отправки недоступно. Ссылка MAX скопирована')).toBeVisible()

  await page.evaluate(() => {
    const target = window as typeof window & { __inviteShareUrls?: string[] }
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ url }: { url: string }) => { target.__inviteShareUrls?.push(url); throw new Error('Share unavailable') } })
  })
  await telegramRegion.getByRole('button', { name: 'Поделиться ссылкой Telegram' }).click()
  await expect(telegramRegion.getByRole('status').getByText('Меню отправки недоступно. Ссылка Telegram скопирована')).toBeVisible()
  const afterShareFallback = await page.evaluate(() => ({ writes: (window as typeof window & { __inviteWrites?: string[] }).__inviteWrites ?? [], shares: (window as typeof window & { __inviteShareUrls?: string[] }).__inviteShareUrls ?? [] }))
  expect(afterShareFallback.writes.length === 4 && afterShareFallback.writes[2] === expectedMaxUrl && afterShareFallback.writes[3] === expectedTelegramUrl && afterShareFallback.shares.length === 1 && afterShareFallback.shares[0] === expectedTelegramUrl).toBe(true)

  await page.evaluate(() => {
    const target = window as typeof window & { __inviteShareUrls?: string[] }
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ url }: { url: string }) => { target.__inviteShareUrls?.push(url); throw new DOMException('', 'AbortError') } })
  })
  await maxRegion.getByRole('button', { name: 'Поделиться ссылкой MAX' }).click()
  await expect(maxRegion.getByRole('status').getByText('Отправка отменена')).toBeVisible()
  const afterCancellation = await page.evaluate(() => ({ writes: (window as typeof window & { __inviteWrites?: string[] }).__inviteWrites ?? [], shares: (window as typeof window & { __inviteShareUrls?: string[] }).__inviteShareUrls ?? [] }))
  expect(afterCancellation.writes.length === 4 && afterCancellation.shares.length === 2 && afterCancellation.shares[1] === expectedMaxUrl).toBe(true)

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('Clipboard unavailable') } } })
  })
  await telegramRegion.getByRole('button', { name: 'Поделиться ссылкой Telegram' }).click()
  await expect(telegramRegion.getByRole('alert').getByText('Не удалось отправить или скопировать ссылку Telegram. Выделите её в поле выше.')).toBeVisible()
  await telegramField.focus()
  const selectedLink = await telegramField.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0))
  expect(selectedLink === expectedTelegramUrl).toBe(true)

  expect(createRequests).toBe(1)
  if (hostSurface === 'Telegram') expect(telegramAuthRequests).toBe(0)
  const inviteList = await initialPage.request.get(`/api/v1/families/${family.id}/invites`, { headers: { Authorization: `Bearer ${ownerToken}` } })
  expect(inviteList.status()).toBe(200)
  expect((await inviteList.json() as { items: unknown[] }).items).toHaveLength(1)
  await surfaceContext?.close()
})
}

test('MAX-FULL: sharing the bot from Family opens a public bot link without a family invite', async ({ page }) => {
  const ownerMaxId = 26_000_000 + Math.floor(Math.random() * 1_000_000)
  const owner = { id: ownerMaxId, first_name: 'Bot share owner' }
  const ownerToken = await signInMax(page, owner)
  const suffix = randomUUID()
  const childName = 'Bot share child ' + suffix.slice(0, 8)
  const noteBody = 'Bot share family note ' + suffix
  const family = await createAuditFamily(page, ownerToken, 'Bot share family ' + suffix, childName, noteBody)

  await page.evaluate((data) => { (window as unknown as MaxAuditWindow).WebApp.initData = data }, signedMaxInitData(owner, randomUUID(), ''))
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Мои семьи' })).toBeVisible({ timeout: 15_000 })
  await selectFamilyFeed(page, childName, noteBody)
  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Пригласить родственника', exact: true }).locator('+ button')).toContainText('Поделиться ботом')

  let inviteCreations = 0
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/v1\/families\/[^/]+\/invites$/.test(new URL(request.url()).pathname)) inviteCreations += 1
  })
  await page.evaluate(() => {
    const sharedUrls: string[] = []
    Object.assign(window, { __botSharedUrls: sharedUrls })
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async ({ url }: { url: string }) => { sharedUrls.push(url) },
    })
  })
  await page.getByRole('button', { name: /Поделиться ботом/ }).click()
  await expect(page.getByText('Ссылка на бота отправлена', { exact: true })).toBeVisible()
  const sharedUrls = await page.evaluate(() => (window as typeof window & { __botSharedUrls: string[] }).__botSharedUrls)
  expect(sharedUrls).toEqual(['https://max.ru/OurMemoriesMaxBot'])

  const inviteList = await page.request.get('/api/v1/families/' + family.id + '/invites', { headers: { Authorization: 'Bearer ' + ownerToken } })
  expect(inviteList.status()).toBe(200)
  expect((await inviteList.json() as { items: unknown[] }).items).toHaveLength(0)
  expect(inviteCreations).toBe(0)
})

async function expectInviteReady(page: Page) {
  await expect(page.getByRole('heading', { name: 'Вас приглашают в семью', exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Присоединиться', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Пример семейного альбома' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Посмотреть пример и инструкцию' })).toHaveCount(0)
}

async function expectInviteUnavailable(page: Page) {
  await expect(page.getByRole('heading', { name: 'Приглашение недоступно', exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toHaveCount(0)
}

async function signInMax(page: import('@playwright/test').Page, user: { id: number; first_name: string }, startParam = '') {
  await page.addInitScript((data: string) => {
    Object.defineProperty(window, 'WebApp', { configurable: true, value: { initData: data, version: '1.0', platform: 'android', colorScheme: 'light', ready() {}, initDataUnsafe: {} } })
  }, signedMaxInitData(user, randomUUID(), startParam))
  const authResponse = page.waitForResponse((response) => response.url().endsWith('/api/v1/auth/max'))
  await page.goto('/')
  const continueButton = page.getByRole('button', { name: 'Продолжить' })
  const ready = startParam.startsWith('invite_') ? { response: await authResponse } : await Promise.race([
    authResponse.then((response) => ({ response })),
    continueButton.waitFor({ state: 'visible' }).then(() => ({ continue: true as const })),
  ])
  const response = 'response' in ready ? ready.response : await (async () => {
    await continueButton.click()
    return authResponse
  })()
  expect(response.ok(), `MAX auth failed with HTTP ${response.status()}`).toBe(true)
  const token = (await response.json() as { accessToken: string }).accessToken
  return token
}

async function cookieAuthenticatedMe(page: import('@playwright/test').Page) {
  const refresh = await page.request.post(new URL('/api/v1/auth/refresh', page.url()).toString(), {
    headers: { Origin: new URL(page.url()).origin },
  })
  expect(refresh.status(), 'refresh cookie must resolve an access token').toBe(200)
  const { accessToken } = await refresh.json() as { accessToken: string }
  const response = await page.request.get(new URL('/api/v1/me', page.url()).toString(), { headers: { Authorization: `Bearer ${accessToken}` } })
  expect(response.status()).toBe(200)
  return await response.json() as { user: { id: string } }
}

async function persistedSelectedFamilyId(page: import('@playwright/test').Page, userId: string) {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('memoly-private-cache')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise<string | null>((resolve, reject) => {
        const transaction = db.transaction('entries', 'readonly')
        const request = transaction.objectStore('entries').get(`memoLy:2:${id}:queries:state`)
        request.onsuccess = () => {
          const queries = request.result?.data?.queries as Array<{ queryKey?: unknown[]; data?: { selectedFamilyId?: string | null } }> | undefined
          resolve(queries?.find((query) => query.queryKey?.[1] === 'persistent-ui')?.data?.selectedFamilyId ?? null)
        }
        request.onerror = () => reject(request.error)
      })
    } finally { db.close() }
  }, userId)
}

async function openFamilyChooser(page: import('@playwright/test').Page) {
  const heading = page.getByRole('heading', { name: 'Мои семьи' })
  const switchFamily = page.getByRole('button', { name: /^(Мои семьи|Сменить семью)$/ })
  const menu = page.getByRole('button', { name: 'Меню memoLy' })
  await expect(heading.or(switchFamily).or(menu).first()).toBeVisible()
  if (await heading.isVisible()) return
  if (await menu.isVisible()) {
    await menu.click()
    await page.getByRole('menuitem', { name: 'Мои семьи' }).click()
  } else {
    await switchFamily.click()
  }
  await expect(heading).toBeVisible()
}

async function selectFamilyFeed(page: import('@playwright/test').Page, childName: string, memoryBody: string) {
  await openFamilyChooser(page)
  const family = page.getByRole('button', { name: new RegExp(childName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) })
  await expect(family).toBeVisible()
  await family.click()
  await expect(page.getByText(memoryBody, { exact: true })).toBeVisible({ timeout: 15_000 })
}

async function createAuditFamily(page: import('@playwright/test').Page, token: string, name: string, childName: string, noteBody: string, withMedia = false) {
  const familyResponse = await page.request.post('/api/v1/families', {
    headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': randomUUID() }, data: { name, timezone: 'Europe/Moscow' },
  })
  expect(familyResponse.status()).toBe(201)
  const family = (await familyResponse.json() as ApiFamily).family
  const avatarMediaId = await uploadPng(page, token, family.id, 'child_avatar')
  const childResponse = await page.request.put(`/api/v1/families/${family.id}/child`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: childName, birthDate: '2024-01-02', sex: 'girl', avatarMediaId, avatarCrop: { x: 0, y: 0, width: 1, height: 1 }, expectedVersion: null },
  })
  expect(childResponse.status()).toBe(200)
  const childId = (await childResponse.json() as ApiChild).child.id
  const noteResponse = await page.request.post(`/api/v1/families/${family.id}/memories`, {
    headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': randomUUID() },
    data: { kind: 'note', childId, body: noteBody, occurredAt: '2026-01-02T10:00:00.000Z' },
  })
  expect(noteResponse.status()).toBe(201)
  let photoId: string | null = null
  if (withMedia) {
    const photoAsset = await uploadPng(page, token, family.id, 'memory')
    const photoResponse = await page.request.post(`/api/v1/families/${family.id}/memories`, {
      headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': randomUUID() },
      data: { kind: 'photo', childId, body: 'Synthetic retained photo', occurredAt: '2026-01-02T11:00:00.000Z', mediaIds: [photoAsset] },
    })
    expect(photoResponse.status()).toBe(201)
    photoId = (await photoResponse.json() as ApiMemory).id
    const voiceAsset = await uploadMedia(page, token, family.id, 'voice', 'audio/ogg', createOggVoiceFixture())
    const voiceResponse = await page.request.post(`/api/v1/families/${family.id}/memories`, {
      headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': randomUUID() },
      data: { kind: 'voice', childId, body: 'Synthetic retained voice memo', occurredAt: '2026-01-03T10:00:00.000Z', mediaIds: [voiceAsset] },
    })
    expect(voiceResponse.status()).toBe(201)
  }
  return { id: family.id, noteId: (await noteResponse.json() as ApiMemory).id, photoId }
}

function signedMaxInitData(user: { id: number; first_name: string }, queryId: string, startParam: string | null) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: queryId,
    user: JSON.stringify(user),
  })
  if (startParam !== null) params.set('start_param', startParam)
  const dataCheck = [...params.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`).join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(maxBotToken).digest()
  params.set('hash', createHmac('sha256', secret).update(dataCheck).digest('hex'))
  return params.toString()
}

async function uploadPng(page: import('@playwright/test').Page, token: string, familyId: string, purpose: 'child_avatar' | 'gift' | 'memory') {
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const reserve = await page.request.post(`/api/v1/families/${familyId}/uploads`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { purpose, kind: 'photo', contentType: 'image/png', byteSize: bytes.byteLength },
  })
  expect(reserve.status()).toBe(201)
  const ticket = await reserve.json()
  const signed = new URL(ticket.upload.url)
  const upload = await page.request.put(`${signed.origin}${signed.pathname}${signed.search}`, { headers: ticket.upload.headers, data: bytes })
  expect(upload.status()).toBe(200)
  const finalize = await page.request.post(`/api/v1/families/${familyId}/uploads/${ticket.upload.uploadId}/finalize`, { headers: { Authorization: `Bearer ${token}` } })
  expect(finalize.status()).toBe(200)
  return ticket.assetId as string
}

async function uploadProfileAvatar(page: import('@playwright/test').Page, token: string, avatarCrop: { x: number; y: number; width: number; height: number }) {
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const reserve = await page.request.post('/api/uploads/avatar', {
    headers: { Authorization: `Bearer ${token}` },
    data: { contentType: 'image/png', byteSize: bytes.byteLength },
  })
  expect(reserve.status()).toBe(201)
  const ticket = (await reserve.json() as { upload: { uploadId: string; url: string; headers: Record<string, string> } }).upload
  const transfer = await page.request.put(ticket.url, { headers: ticket.headers, data: bytes })
  expect(transfer.status()).toBe(200)
  const finalized = await page.request.post(`/api/uploads/avatar/${ticket.uploadId}/finalize`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { avatarCrop },
  })
  expect(finalized.status()).toBe(200)
  return await finalized.json() as { avatar: { id: string; updatedAt: string } }
}

async function currentProfileAvatar(page: import('@playwright/test').Page, token: string) {
  const response = await page.request.get('/api/uploads/avatar', { headers: { Authorization: `Bearer ${token}` } })
  expect(response.status()).toBe(200)
  return await response.json() as { avatar: { id: string; updatedAt: string } | null }
}

async function uploadMedia(page: import('@playwright/test').Page, token: string, familyId: string, kind: 'voice', contentType: 'audio/ogg', bytes: Buffer) {
  const reserve = await page.request.post(`/api/v1/families/${familyId}/uploads`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { purpose: 'memory', kind, contentType, byteSize: bytes.byteLength },
  })
  expect(reserve.status()).toBe(201)
  const ticket = await reserve.json() as { assetId: string; upload: { uploadId: string; url: string; headers: Record<string, string> } }
  const signed = new URL(ticket.upload.url)
  const upload = await page.request.put(`${signed.origin}${signed.pathname}${signed.search}`, { headers: ticket.upload.headers, data: bytes })
  expect(upload.status()).toBe(200)
  const finalize = await page.request.post(`/api/v1/families/${familyId}/uploads/${ticket.upload.uploadId}/finalize`, { headers: { Authorization: `Bearer ${token}` } })
  if (finalize.status() !== 200) throw new Error(`voice media finalize failed ${finalize.status()}: ${await finalize.text()}`)
  return ticket.assetId
}

function createOggVoiceFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'max-family-audit-voice-'))
  const output = join(directory, 'voice.ogg')
  try {
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', [
      '-nostdin', '-v', 'error', '-threads', '1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-c:a', 'libopus', '-y', output,
    ])
    return readFileSync(output)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('MAX full invitee can explicitly retry joining after failure', async ({ browser, page }) => {
  const ownerId = 970000000 + Math.floor(Math.random() * 10000000)
  const token = await signInMax(page, { id: ownerId, first_name: 'Demo owner' })
  const family = await createAuditFamily(page, token, 'Demo full family', 'Demo child', 'Real family history after consent')
  const invite = await page.request.post(`/api/v1/families/${family.id}/invites`, {
    headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': randomUUID() }, data: { role: 'full' },
  })
  expect(invite.status()).toBe(201)
  const rawToken = (await invite.json() as { rawToken: string }).rawToken
  const context = await browser.newContext({ viewport: { width: 360, height: 800 } })
  const guest = await context.newPage()
  let attempts = 0
  await guest.route('**/api/v1/invites/accept', async (route) => {
    attempts += 1
    if (attempts === 1) await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'Synthetic retry' } }) })
    else await route.continue()
  })
  await signInMax(guest, { id: ownerId + 1, first_name: 'Demo full relative' }, `invite_${rawToken}`)
  await expectInviteReady(guest)
  await expect(guest.getByText('Ваш аккаунт memoLy — Demo full relative', { exact: true })).toBeVisible()
  expect(attempts).toBe(0)
  expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await guest.getByRole('button', { name: 'Присоединиться', exact: true }).click()
  await expect(guest.getByRole('heading', { name: 'Приглашение недоступно' })).toBeVisible()
  await guest.getByRole('button', { name: 'Повторить', exact: true }).click()
  await expect(guest.getByRole('heading', { name: 'Вас приглашают в семью' })).toBeVisible()
  await guest.getByRole('button', { name: 'Присоединиться', exact: true }).click()
  await expect(guest.getByText('Real family history after consent', { exact: true })).toBeVisible({ timeout: 15_000 })
  expect(attempts).toBe(2)
  await expect(guest.getByText('Первый раз на море. Собрали ракушки и долго смотрели на волны.', { exact: true })).toHaveCount(0)
  await context.close()
})
