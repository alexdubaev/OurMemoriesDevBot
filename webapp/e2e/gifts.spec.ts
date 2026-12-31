import { expect, test, type Page } from '@playwright/test'

const appOrigin = 'https://app.memoly.ru'
const testOrigin = 'https://test.memoly.ru'

// FULL runs the authenticated transport on a separate local API port. The public
// wishlist must always use the page origin, even in this configuration.
const authenticatedApi = (path: string) => (url: URL) =>
  (url.origin === appOrigin || url.hostname === '127.0.0.1') && url.pathname === '/api/v1/' + path

// Put the real app entry on its deployment origin but only fetch GET assets from local Vite.
// Endpoint fixtures registered after this one take precedence. No real account or host is used.
async function localOrigin(page: Page, baseURL: string, origin: string) {
  const local = new URL(baseURL)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(local.hostname)) throw new Error('Expected local Vite')
  const unexpected: string[] = []
  await page.routeWebSocket('**/*', socket => socket.close())
  // Navigation after the first page can be handled by the app's service worker.
  // Route its requests to the same local build, keeping the page-specific API fixtures.
  await page.context().route('**/*', async route => {
    const url = new URL(route.request().url())
    // WebKit also intercepts local object URLs, which must be resolved by the browser.
    if (url.protocol === 'blob:' && url.origin === origin) return route.continue()
    if (url.origin !== origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/storage/') || route.request().method() !== 'GET') {
      unexpected.push(url.origin + url.pathname)
      return route.abort()
    }
    const asset = new URL(local)
    asset.pathname = url.pathname
    asset.search = url.search
    const response = await route.fetch({ url: asset.href, maxRedirects: 0, maxRetries: 1 })
    return route.fulfill({ response })
  })
  await page.route(origin + '/api/v1/free-wishlist/metrics', route => route.fulfill({ status: 204 }))
  return unexpected
}

type GiftEvidence = {
  shareBodies: Array<{ childId: string; group: boolean }>
  metadataRequests: Array<{ familyId: string; url: string }>
  uploadReservations: Array<{ purpose: string; contentType: string; byteSize: number }>
  uploadBytes: Array<{ size: number; type: string; name: string }>
  finalizedUploads: string[]
  createBodies: Array<{ title: string; price?: string; photoMediaId: string }>
  updateBodies: Array<{ url?: string; photoMediaId?: string }>
}

test('switches between siblings without mixing their gifts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/selected-family-app.harness.html?giftSiblings')
  await startProductionFeed(page)
  await page.getByRole('button', { name: 'Вишлист', exact: true }).click()
  const choices = page.getByRole('group', { name: 'Чей вишлист' })
  await expect(page.locator('.gift-card')).toHaveCount(1)
  await expect(page.locator('.gift-card')).toContainText('Конструктор')
  await choices.getByRole('button', { name: 'Миша' }).click()
  await expect(page.locator('.gift-card')).toHaveCount(1)
  await expect(page.locator('.gift-card')).toContainText('Паровоз')
  await choices.getByRole('button', { name: 'Алиса' }).click()
  await expect(page.locator('.gift-card')).toContainText('Конструктор')
})

test('gift editor stays open through dismissal attempts while save is pending', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?giftSaveDelay=1100')
  await startProductionFeed(page)

  await page.getByRole('button', { name: 'Вишлист', exact: true }).click()
  const gift = page.locator('.gift-card').filter({ hasText: 'Конструктор' })
  await expect(gift).toBeVisible()
  await gift.getByRole('button', { name: 'Изменить подарок «Конструктор»' }).click()
  const form = page.locator('[data-slot="gift-form"]')
  await expect(form).toBeVisible()
  await form.getByLabel('Название').fill('Новый конструктор')
  await form.getByRole('button', { name: 'Сохранить' }).click()
  await page.waitForFunction(() => Boolean((window as typeof window & { __selectedFamilyGiftSaveStarted?: boolean }).__selectedFamilyGiftSaveStarted))

  await expect(form.getByRole('button', { name: 'Отмена' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(form).toBeVisible()
  const overlay = page.locator('[data-slot="drawer-overlay"]')
  await overlay.click({ position: { x: 12, y: 12 } })
  await expect(form).toBeVisible()

  const bounds = await form.boundingBox()
  if (!bounds) throw new Error('Gift form is not laid out')
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 18)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 170, { steps: 5 })
  await page.mouse.up()
  await expect(form).toBeVisible()

  await expect(page.getByRole('status').filter({ hasText: 'Изменения сохранены.' })).toBeVisible()
  await expect(form).toHaveCount(0)
  await expect(page.locator('.gift-card')).toContainText('Новый конструктор')
  const navigation = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(navigation.locator('button')).toHaveText(['Лента', 'Альбомы', 'Добавить', 'Вишлист', 'Семья'])
  await page.screenshot({ path: testInfo.outputPath('gifts-five-slot-nav-after-save.png'), fullPage: true })
})

test('opening gifts after family access is removed clears the stale private list and returns to the hub', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/selected-family-app.harness.html?giftAccessDenied')
  await startProductionFeed(page)

  await page.getByRole('button', { name: 'Вишлист', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Мои семьи' })).toBeVisible()
  await expect(page.locator('[data-navigation-surface="gifts"]')).toHaveCount(0)
  await expect(page.getByText('Конструктор', { exact: true })).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => (window as typeof window & { __selectedFamilyGiftCached?: () => unknown }).__selectedFamilyGiftCached?.())).toBeUndefined()
})

test('creating from a valid URL fills available metadata and uploads the private photo on save', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?giftMetadata=ready&giftMetadataDelay=500')
  await startProductionFeed(page)
  await page.getByRole('button', { name: 'Вишлист', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить подарок', exact: true }).click()

  const form = page.locator('[data-slot="gift-form"]')
  await form.getByLabel('Ссылка на товар').fill('https://www.wildberries.ru/catalog/123/detail.aspx')
  await expect(form.getByLabel('Название')).toHaveValue('Игрушка из магазина')
  await expect(form.getByLabel('Цена, по желанию')).toHaveValue('3490 ₽')
  await expect(form.locator('.gift-photo-preview img')).toBeVisible()
  await expect(form.getByText('Название и фото добавлены. Их можно изменить.')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('gift-create-autofill.png'), fullPage: true })

  await form.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Подарок добавлен.' })).toBeVisible()
  await expect(page.locator('.gift-card').filter({ hasText: 'Игрушка из магазина' })).toBeVisible()
  const evidence = await page.evaluate(() => (window as typeof window & { __selectedFamilyGiftEvidence: GiftEvidence }).__selectedFamilyGiftEvidence)
  expect(evidence.metadataRequests.map(({ url }) => url)).toEqual(['https://www.wildberries.ru/catalog/123/detail.aspx'])
  expect(evidence.uploadReservations).toEqual([expect.objectContaining({ purpose: 'gift', contentType: 'image/webp' })])
  expect(evidence.uploadBytes[0]).toEqual(expect.objectContaining({ type: 'image/webp', name: 'gift-product.webp' }))
  expect(evidence.finalizedUploads).toHaveLength(1)
  expect(evidence.createBodies[0]).toEqual(expect.objectContaining({ title: 'Игрушка из магазина', price: '3490 ₽', photoMediaId: evidence.finalizedUploads[0] }))

  await page.getByRole('button', { name: 'Добавить подарок', exact: true }).click()
  const quickSaveForm = page.locator('[data-slot="gift-form"]')
  await quickSaveForm.getByLabel('Ссылка на товар').fill('https://www.wildberries.ru/catalog/456/detail.aspx')
  await quickSaveForm.getByRole('button', { name: 'Сохранить' }).click()
  await expect(quickSaveForm.getByRole('button', { name: 'Ищем данные товара…' })).toBeVisible()
  await expect(quickSaveForm).toHaveCount(0)
  await expect(page.getByRole('status').filter({ hasText: 'Подарок добавлен.' })).toBeVisible()
  const quickSaveEvidence = await page.evaluate(() => (window as typeof window & { __selectedFamilyGiftEvidence: GiftEvidence }).__selectedFamilyGiftEvidence)
  expect(quickSaveEvidence.createBodies[1]).toEqual(expect.objectContaining({ title: 'Игрушка из магазина', price: '3490 ₽', photoMediaId: quickSaveEvidence.finalizedUploads[1] }))
})

test('a valid URL saves with the store name and gift icon when metadata is unavailable', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?giftMetadata=unavailable')
  await startProductionFeed(page)
  await page.getByRole('button', { name: 'Вишлист', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить подарок', exact: true }).click()

  const form = page.locator('[data-slot="gift-form"]')
  await form.getByLabel('Ссылка на товар').fill('https://market.yandex.ru/cc/BNpQaH')
  await expect(form.getByText('Не удалось получить данные магазина. Можно сохранить ссылку со значком подарка и изменить название позже.')).toBeVisible()
  await expect(form.getByLabel('Название')).toHaveValue('')
  await expect(form.getByRole('button', { name: 'Сохранить' })).toBeEnabled()
  await page.setViewportSize({ width: 390, height: 1100 })
  await page.screenshot({ path: testInfo.outputPath('gift-create-fallback.png'), fullPage: true })

  await form.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Подарок добавлен.' })).toBeVisible()
  await expect(page.locator('.gift-card').filter({ hasText: 'Яндекс Маркет' })).toBeVisible()
  const evidence = await page.evaluate(() => (window as typeof window & { __selectedFamilyGiftEvidence: GiftEvidence }).__selectedFamilyGiftEvidence)
  expect(evidence.uploadReservations).toEqual([expect.objectContaining({ purpose: 'gift', contentType: 'image/webp' })])
  expect(evidence.uploadBytes[0]).toEqual(expect.objectContaining({ type: 'image/webp', name: 'gift-default.webp' }))
  expect(evidence.finalizedUploads).toHaveLength(1)
  expect(evidence.createBodies[0]).toEqual(expect.objectContaining({ title: 'Яндекс Маркет', photoMediaId: evidence.finalizedUploads[0] }))
  expect(evidence.createBodies[0].price).toBeUndefined()
})

test('manual values beat delayed metadata, stale lookups are ignored, and editing keeps its private photo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/selected-family-app.harness.html?giftMetadata=ready&giftMetadataDelay=650')
  await startProductionFeed(page)
  await page.getByRole('button', { name: 'Вишлист', exact: true }).click()
  await page.getByRole('button', { name: 'Добавить подарок', exact: true }).click()

  const createForm = page.locator('[data-slot="gift-form"]')
  await createForm.getByLabel('Ссылка на товар').fill('https://www.wildberries.ru/stale/item')
  await expect(createForm.getByText('Ищем название и фото по ссылке…')).toBeVisible()
  await createForm.getByLabel('Ссылка на товар').fill('https://www.ozon.ru/current/item')
  await createForm.getByLabel('Название').fill('Мой выбор')
  await createForm.getByLabel('Цена, по желанию').fill('5290 ₽')
  await createForm.getByLabel('Цена, по желанию').fill('')
  await createForm.locator('input[type="file"]').setInputFiles('public/assets/astryx/gift-cover-v1.webp')
  await expect(createForm.locator('.gift-photo-preview img')).toBeVisible()
  await expect(createForm.getByText('Название и фото добавлены. Их можно изменить.')).toBeVisible()
  await expect(createForm.getByLabel('Название')).toHaveValue('Мой выбор')
  await expect(createForm.getByLabel('Цена, по желанию')).toHaveValue('')
  await createForm.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Подарок добавлен.' })).toBeVisible()
  const created = await page.evaluate(() => (window as typeof window & { __selectedFamilyGiftEvidence: GiftEvidence }).__selectedFamilyGiftEvidence.createBodies[0])
  expect(created).toEqual(expect.objectContaining({ title: 'Мой выбор' }))
  expect(created.price).toBeUndefined()
  const evidence = await page.evaluate(() => (window as typeof window & { __selectedFamilyGiftEvidence: GiftEvidence }).__selectedFamilyGiftEvidence)
  expect(evidence.metadataRequests.map(({ url }) => url)).toEqual(['https://www.wildberries.ru/stale/item', 'https://www.ozon.ru/current/item'])
  expect(evidence.uploadBytes[0]?.name).toBe('gift-cover-v1.webp')

  await page.locator('.gift-card').filter({ hasText: 'Конструктор' }).getByRole('button', { name: 'Изменить подарок «Конструктор»' }).click()
  const editForm = page.locator('[data-slot="gift-form"]')
  await editForm.getByLabel('Ссылка на товар').fill('https://www.ozon.ru/product/changed-url/')
  await expect(editForm.getByLabel('Название')).toHaveValue('Конструктор')
  await expect(editForm.locator('.gift-photo-preview img')).toBeVisible()
  await editForm.getByRole('button', { name: 'Сохранить' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Изменения сохранены.' })).toBeVisible()
  const finalEvidence = await page.evaluate(() => (window as typeof window & { __selectedFamilyGiftEvidence: GiftEvidence }).__selectedFamilyGiftEvidence)
  expect(finalEvidence.metadataRequests).toHaveLength(2)
  expect(finalEvidence.uploadReservations).toHaveLength(1)
  expect(finalEvidence.updateBodies.at(-1)).toEqual(expect.objectContaining({ url: 'https://www.ozon.ru/product/changed-url/' }))
  expect(finalEvidence.updateBodies.at(-1)?.photoMediaId).toBeUndefined()
})

async function startProductionFeed(page: import('@playwright/test').Page) {
  const welcome = page.getByRole('button', { name: 'Продолжить' })
  const feed = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')
  await expect(welcome.or(feed).first()).toBeVisible()
  if (await welcome.isVisible()) await welcome.click()
  await expect(feed).toBeVisible()
}

test('event guests keep their input on a competing pledge and lose access on revocation', async ({ page }, info) => {
  const token = 'A'.repeat(43)
  const id = '99999999-9999-4999-8999-999999999999'
  let stage = 0
  const requests: string[] = []
  await page.route('**/free-wishlist/invitation', async route => {
    const body = route.request().postDataJSON()
    expect(body.token).toBe(token)
    if (stage === 4) return route.fulfill({ status: 404 })
    if (body.action === 'pledge') {
      requests.push(body.requestId)
      expect(body.amount).toBe(stage === 0 ? 400000 : 300000)
      if (stage === 0) { stage = 1; return route.fulfill({ status: 409 }) }
      if (stage === 1) { stage = 2; return route.abort() }
      stage = 3
    }
    const pledged = stage === 3 ? 1200000 : stage ? 900000 : 800000
    return route.fulfill({ json: {
      card: { title: 'Праздник', templateId: 'birthday-1', occasion: 'birthday', photo: null, age: null, message: '', date: '2027-01-19' },
      gifts: [{ id, title: 'Велосипед', url: 'https://shop.example/gift', price: null, priority: 'high',
        status: stage === 3 ? 'taken' : 'sharing', version: stage ? 2 : 1,
        mine: stage === 3 ? { id, name: 'Юля', amount: 300000 } : null,
        plan: { target: 1200000, remaining: 1200000 - pledged, pledged, participants: stage === 3 ? 4 : 2, organizer: 'Анна', contact: null } }],
      nextCursor: null,
    } })
  })
  await page.goto('/e2e/gift-free.harness.html#event=' + token)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await expect(page.locator('.memoly-app-root')).toBeVisible()
  await expect(button('Участвовать')).toHaveCSS('background-color', 'rgb(255, 153, 92)')
  await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/QR-код/)
  await page.screenshot({ path: info.outputPath('guest-open.png'), fullPage: true })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/QR-код/)
  await expect(button('Участвовать')).toHaveCSS('background-color', 'rgb(255, 153, 92)')
  await page.screenshot({ path: info.outputPath('guest-dark.png'), fullPage: true })
  await page.emulateMedia({ colorScheme: 'light' })
  await button('Участвовать').click({ timeout: 5000 })
  await page.getByLabel('Имя для организатора').fill('Юля')
  await button('Взять остаток').click()
  await button('Подтвердить долю').click()
  await expect(page.getByRole('alert')).toContainText('изменил')
  await expect(page.getByLabel('Ваша доля, ₽')).toHaveValue('4000')
  await button('Взять остаток').click()
  await button('Подтвердить долю').click()
  await expect(page.getByRole('alert')).toContainText('соединение')
  await button('Подтвердить долю').click()
  await expect(page.getByText('Сумма набрана. Покупку организует Анна')).toBeVisible()
  await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/QR-код/)
  await page.screenshot({ path: info.outputPath('guest-taken.png'), fullPage: true })
  expect(requests[0]).not.toBe(requests[1])
  expect(requests[1]).toBe(requests[2])
  stage = 4
  await button('Обновить').click()
  await expect(page.getByText('Приглашение больше не действует. Попросите организатора прислать новое')).toBeVisible()
  await expect(page.getByText('Велосипед')).toHaveCount(0)
  await expect(page.locator('canvas')).toHaveCount(0)
})

for (const withPhoto of [false, true]) test(`free organizer publishes an invitation ${withPhoto ? 'with a chosen photo' : 'without a removed photo'}`, async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const origin = withPhoto ? appOrigin : testOrigin
  const path = withPhoto ? '/wishlist' : '/api/v1/auth/preview?wishlist'
  const unexpected = await localOrigin(page, baseURL!, origin)
  const token = 'B'.repeat(43)
  const giftId = '77777777-7777-4777-8777-777777777777'
  const otherId = '88888888-8888-4888-8888-888888888888'
  const gift = { id: giftId, title: 'Паровоз', price: null, status: 'free', priority: 'normal', url: 'https://shop.example/gift' }
  const eventGift = { ...gift, version: 1, mine: null, plan: null, pledges: [], familyGift: null, freePhoto: null, basePriority: 'normal' }
  const other = { ...eventGift, id: otherId, title: 'Конструктор' }
  let published = false
  let invitation: unknown
  await page.route('**/free-wishlist/invitation', route => {
    expect(route.request().postDataJSON().token).toBe(token)
    return route.fulfill({ json: invitation })
  })
  await page.route('**/free-wishlist/list', route => route.fulfill({ json: {
    title: 'Подарки', version: 1, expiresAt: '9026-12-28T00:00:00.000Z', link: 'C'.repeat(43),
    items: [{ ...gift, photo: null }], nextCursor: null,
  } }))
  await page.route('**/free-wishlist/events', route => {
    const body = route.request().postDataJSON()
    if (body.action === 'save') {
      expect(body.items).toEqual([{ giftId: otherId, priority: 'high' }])
      expect(body.card.occasion).toBe('other')
      expect(body.card.age).toBe(7)
      expect(body.card.date).toBe('2027-01-19')
      expect(body.card.occasionLabel).toBe('Наш праздник')
      expect(body.photoConsent).toBe(withPhoto)
      if (withPhoto) expect(body.card.photo).toMatch(/^data:image\/jpeg;base64,/)
      else expect(body.card.photo).toBeNull()
      expect(body.timezone).toBeTruthy()
      published = body.publish
      invitation = { card: body.card, gifts: [], nextCursor: null }
      const summary = { id: giftId, title: body.card.title, date: body.card.date, version: 1, state: 'published', active: true, count: 1 }
      return route.fulfill({ json: {
        events: [summary], event: { ...summary, card: body.card, items: body.items, token, photoConsent: body.photoConsent, timezone: body.timezone },
        gifts: [{ ...other, priority: 'high' }], nextCursor: null,
      } })
    }
    return route.fulfill({ json: { events: [], event: null, gifts: [body.cursor ? other : eventGift], nextCursor: body.cursor ? null : giftId } })
  })
  await page.goto(origin + '/wishlist')
  await expect(page.getByRole('link', { name: 'Сохранить в memoLy' })).toHaveAttribute('href', withPhoto ? '/' : '/api/v1/auth/preview')
  await page.getByText('Поделиться вишлистом', { exact: true }).click()
  await expect(page.getByLabel('Общая ссылка для близких')).toHaveValue(origin + path + '#' + 'C'.repeat(43))
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Пригласить гостей').click({ timeout: 5000 })
  await button('Свой повод').click()
  await button('Подписать открытку').click()
  await page.getByLabel('Заголовок').fill('Саша')
  await page.getByLabel('Повод', { exact: true }).fill('Наш праздник')
  await page.getByLabel('Дата', { exact: true }).fill('2027-01-19')
  await page.getByLabel('Возраст, по желанию').fill('7')
  expect(await page.locator('.pc-row').evaluate(row => {
    const [date, age] = Array.from(row.querySelectorAll('input'), el => el.getBoundingClientRect())
    return date.bottom <= age.top || date.right <= age.left
  })).toBe(true)
  await page.screenshot({ path: test.info().outputPath('manual-fields.png') })
  await page.getByLabel(/У меня сейчас/).check()
  await button('Готово').click()
  await expect(button('Создать приглашение')).toBeDisabled()
  await button('Выбрать желания').click()
  await button('Показать ещё').click()
  await page.getByLabel('Конструктор', { exact: true }).check()
  await button('Отметить любимые подарки').click()
  await page.getByLabel('На этот праздник').selectOption('high')
  await button('Готово').click()
  const preview = page.locator('.pc-stage canvas')
  await button('Фото').click()
  await page.getByLabel('Файл фотографии').setInputFiles('public/assets/max-demo/autumn.webp')
  await button('Отмена').click()
  await expect(preview).not.toHaveAccessibleName(/с фотографией/)
  await button('Фото').click()
  await page.getByLabel('Файл фотографии').setInputFiles('public/assets/max-demo/autumn.webp')
  await button('Добавить в открытку').click()
  await expect(preview).toHaveAccessibleName(/с фотографией/)
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  if (!withPhoto) {
    await button('Фото').click()
    await button('Убрать фото').click()
    await expect(preview).not.toHaveAccessibleName(/с фотографией/)
  }
  await button('Создать приглашение').click()
  await expect(button('Отправить приглашение')).toBeEnabled()
  expect(published).toBe(true)
  await expect(page.locator('body')).not.toContainText(token)
  await expect(button('Скопировать ссылку')).toHaveCount(0)
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('denied') } } })
  })
  await button('Отправить приглашение').click()
  const manual = page.getByLabel('Скопируйте приглашение')
  expect(await manual.inputValue()).toContain(origin + path + '#event=' + token)
  expect(await manual.inputValue()).not.toContain('C'.repeat(43))
  await expect(page.getByText('Паровоз', { exact: true })).toHaveCount(0)
  const pixels = (selector: string) => page.locator(selector).evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
  const exported = await pixels('.pc-actions canvas')
  const decoded = await page.locator('.pc-actions canvas').evaluate(async (canvas: HTMLCanvasElement) => {
    const helper = '/e2e/helpers/postcards.ts'
    const { inspectExport } = await import(helper) as typeof import('./helpers/postcards')
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(file => resolve(file!)))
    return (await inspectExport(blob)).decoded
  })
  expect(decoded).toBe(origin + path + '#event=' + token)
  await button('Ещё о приглашении').click()
  await expect(page.getByRole('option', { name: 'Код приглашения для фото' })).toHaveCount(1)
  await button('Изменить приглашение').click()
  await expect(page.locator('.pc-stage canvas')).toHaveAccessibleName(/QR-код/)
  expect(await pixels('.pc-stage canvas') === exported).toBe(true)
  await page.goto(origin + '/wishlist#event=' + token)
  await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/QR-код/)
  if (withPhoto) await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/с фотографией/)
  else await expect(page.locator('.wish-invitation canvas')).not.toHaveAccessibleName(/с фотографией/)
  expect(await pixels('.wish-invitation canvas') === exported).toBe(true)
  expect(unexpected).toEqual([])
})

async function openTestFamily(page: Page, baseURL: string, free = false, origin = testOrigin) {
  const unexpected = await localOrigin(page, baseURL, origin)
  await page.route(origin + '/api/v1/free-wishlist/{list,events}', async route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/v1/free-wishlist/list') return route.fulfill({ json: !free ? null : {
      title: 'К празднику', link: 'F'.repeat(43), expiresAt: '9026-12-28T00:00:00.000Z', version: 3,
      items: [{ id: '00000000-0000-4000-8000-000000000001', title: 'Лодка', price: null, status: 'free', photo: null, url: 'https://shop.example/1' }],
    } })
    if (url.pathname === '/api/v1/free-wishlist/events') {
      const cursor = route.request().postDataJSON().cursor
      const id = '00000000-0000-4000-8000-00000000000' + (cursor ? '2' : '1')
      return route.fulfill({ json: { events: [], event: null, nextCursor: cursor ? null : id, gifts: [{
        id, title: cursor ? 'Самолёт' : 'Лодка', url: cursor ? 'https://shop.example/2' : 'https://shop.example/1',
        price: null, familyGift: null, freePhoto: null, priority: 'high', basePriority: 'high', version: 3,
        status: cursor ? 'taken' : 'free', plan: null, mine: null, pledges: cursor ? [{ id, name: 'Фёдор', amount: null }] : [],
      }] } })
    }
  })
  await page.goto(origin + '/e2e/selected-family-app.harness.html?giftSiblings&albums&feedPhotos&invitationPhotos&monthPhotos=4')
  await startProductionFeed(page)
  await page.getByRole('button', { name: 'Вишлист', exact: true }).click()
  return unexpected
}
test('family birthday invitation uses the last day of February in a non-leap year', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2027-02-28T15:00:00Z'))
  await openTestFamily(page, baseURL!)
  // Let the first wishlist render complete before disposing the intercepted asset responses.
  await expect(page.locator('.gift-card img')).toBeVisible()
  const dates = await page.evaluate(async () => {
    await document.fonts.ready
    const path = '/src/features/gifts/event-api.ts'
    const { nextBirthday } = await import(path) as typeof import('../src/features/gifts/event-api')
    return [nextBirthday('2024-02-29', 'Europe/Moscow'), nextBirthday('2024-02-29', 'Asia/Tokyo')]
  })
  expect(dates).toEqual([{ date: '2027-02-28', age: 3 }, { date: '2028-02-29', age: 4 }])
})

for (const width of [320, 390, 430]) for (const scheme of ['light', 'dark'] as const) {
  test(`invitation editor • family albums and design on ${width} ${scheme}`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : width === 390 ? 844 : 932 })
    await page.emulateMedia({ colorScheme: scheme })
    await page.clock.setFixedTime(new Date('2027-01-03T11:00:00Z'))
    await openTestFamily(page, baseURL!)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const snapshot = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      const dialog = page.getByRole('dialog').last()
      if (await dialog.isVisible()) {
        await expect(dialog.getByRole('button', { name: 'Назад' })).toBeInViewport({ ratio: 1 })
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      }
      await page.screenshot({ path: info.outputPath(`${scheme}-${width === 390 ? '' : width + '-'}${name}.png`) })
    }
    await page.getByRole('group', { name: 'Чей вишлист' }).getByRole('button', { name: 'Миша' }).click()
    await expect(button('Добавить подарок')).toHaveCSS('background-color', 'rgb(255, 153, 92)')
    await expect(button('Пригласить гостей')).toHaveCSS('border-radius', '12px')
    await expect(button('Поделиться вишлистом')).toBeInViewport({ ratio: 1 })
    expect(await page.locator('.wish-toolbar').evaluate(toolbar => {
      const [a, b] = Array.from(toolbar.children, el => el.getBoundingClientRect())
      return a.top === b.top && b.left - a.right >= 8 && Math.abs(a.width - b.width) < 1 && b.right <= toolbar.getBoundingClientRect().right
    })).toBe(true)
    await snapshot('00-list')
    await button('Пригласить гостей').click({ timeout: 5000 })
    const picker = page.getByRole('dialog', { name: 'Какой праздник?' })
    const occasions = ['День рождения', 'Новый год', 'Рождение ребёнка', 'Крестины', 'Свой повод']
    await expect(picker).toContainText('один из 22 дизайнов')
    await expect(picker.locator('.wish-occasion')).toHaveCount(occasions.length)
    for (const name of occasions) await expect(button(name)).toBeInViewport({ ratio: 1 })
    await snapshot('00-occasion')
    await button(occasions[0]).click()
    await expect(button('День рождения Сменить')).toBeInViewport({ ratio: 1 })
    const preview = page.locator('.pc-stage canvas')
    await expect(preview).toHaveAccessibleName(/Миша.*4 августа 2027 · 4 года/s)
    await expect(preview).not.toHaveAccessibleName(/QR-код/)
    await expect(button('Подписать открытку')).toBeInViewport({ ratio: 1 })
    await expect(button('Фото')).toBeInViewport({ ratio: 1 })
    expect(await page.locator('.pc-tools').evaluate(el => el.getBoundingClientRect().height)).toBeLessThanOrEqual(48)
    await expect(button('Дизайн')).toBeInViewport({ ratio: 1 })
    await expect(button('Выбрать желания')).toBeInViewport({ ratio: 1 })
    await snapshot('01-editor')
    await button('Подписать открытку').click({ timeout: 2500 })
    const age = page.getByLabel('Возраст, по желанию')
    await expect(age).toHaveCount(0)
    await expect(page.getByLabel('Имя на открытке')).toHaveValue('Миша')
    expect(await page.getByLabel('Имя на открытке').evaluate(el => el.getBoundingClientRect().height)).toBeLessThan(60)
    const date = page.getByLabel('Дата', { exact: true })
    await expect(date).toHaveCount(0)
    const fields = page.locator('.pc-fields')
    expect(await fields.evaluate(el => {
      const area = el.getBoundingClientRect()
      const inputs = [...el.querySelectorAll('input, textarea')].map(field => field.getBoundingClientRect())
      return inputs.every((a, index) => a.left >= area.left && a.right <= area.right &&
        inputs.slice(index + 1).every(b => a.right <= b.left || a.bottom <= b.top || a.left >= b.right || a.top >= b.bottom))
    })).toBe(true)
    if (width === 320) await page.setViewportSize({ width, height: 330 })
    await page.getByLabel('Слова для гостей').fill('Отпразднуем вместе!')
    await expect(page.getByLabel('Слова для гостей')).toBeInViewport()
    await expect(button('Готово')).toBeInViewport({ ratio: 1 })
    await snapshot('01-fields')
    if (width === 320) await page.setViewportSize({ width, height: 568 })
    await button('Готово').click()
    await button('День рождения Сменить').click()
    await expect(button(occasions[0])).toHaveAttribute('aria-pressed', 'true')
    await button(occasions[1]).click()
    await expect(preview).toHaveAccessibleName(/Новый год.*Миша.*Отпразднуем вместе!/s)
    await expect(preview).not.toHaveAccessibleName(/августа|4 года/)
    await button('Подписать открытку').click()
    await date.fill('2027-12-31')
    await button('Готово').click()
    await expect(preview).toHaveAccessibleName(/31 декабря 2027/)
    await button('Новый год Сменить').click()
    await button(occasions[0]).click()
    await button('Подписать открытку').click()
    await expect(date).toHaveCount(0)
    await expect(age).toHaveCount(0)
    await page.getByLabel('Слова для гостей').fill('Отменённые слова')
    await page.keyboard.press('Escape')
    await expect(preview).toHaveAccessibleName(/Отпразднуем вместе!/)
    await button('Выбрать желания').click()
    await expect(page.getByLabel('Конструктор', { exact: true })).toHaveCount(0)
    await page.getByLabel('Паровоз', { exact: true }).check()
    await button('Готово').click()
    await button('Фото').click()
    await expect(button('У бабушки').locator('img').first()).toBeVisible()
    await expect(button('Фото с устройства')).toBeInViewport({ ratio: 1 })
    await snapshot('02-albums')
    await button('Первый год Алисы').click()
    await expect(button('Снимок 4')).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(button('Первый год Алисы')).toBeFocused()
    await button('У бабушки').click()
    await expect(button('Снимок 2')).toBeEnabled()
    await snapshot('03-photos')
    await button('Снимок 2').click()
    await expect(button('Добавить в открытку')).toBeEnabled()
    await expect(button('Добавить в открытку')).toBeInViewport({ ratio: 1 })
    await expect(button('Кадрировать')).toBeInViewport({ ratio: 1 })
    await snapshot('04-photo')
    await button('Добавить в открытку').click()
    await expect(page.getByRole('checkbox')).toHaveCount(0)
    await expect(preview).toHaveAccessibleName(/с фотографией/)
    await button('Дизайн').click()
    const designs = page.getByRole('group', { name: 'Оформление' }).getByRole('button')
    const series = page.getByLabel('Серия', { exact: true })
    await expect(series).toHaveValue('all')
    await expect(designs).toHaveCount(22)
    await expect(designs.nth(3)).toHaveAccessibleName('Чаепитие в облаках')
    await designs.nth(3).click()
    await expect(button('Применить дизайн')).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('dialog', { name: 'Дизайн открытки' }).getByRole('img', { name: /с фотографией/ }).first()).toBeVisible()
    await expect(page.locator('.pc-proof canvas')).toHaveAccessibleName(/с фотографией/)
    await snapshot('05-design')
    await button('Применить дизайн').click()
    await expect(preview).toHaveAccessibleName(/с фотографией/)
    const chosen = await preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
    await button('Дизайн').click()
    await expect(designs.nth(3)).toHaveAttribute('aria-pressed', 'true')
    await designs.nth(3).press('ArrowRight')
    await expect(designs.nth(4)).toHaveAccessibleName('До Луны и обратно')
    await expect(designs.nth(4)).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await expect(button('Дизайн')).toBeFocused()
    await button('Дизайн').click()
    await expect(designs.nth(3)).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('dialog', { name: 'Дизайн открытки' }).getByRole('button', { name: 'Назад' }).click()
    await button('Фото').click()
    await button('Из ленты').click()
    await button('Снимок 1').click()
    await expect(button('Добавить в открытку')).toBeEnabled()
    await button('Отмена').click()
    expect(await preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()) === chosen).toBe(true)
    await expect(preview).toHaveAccessibleName(/с фотографией.*Миша.*4 августа 2027.*Отпразднуем вместе!/s)
    await expect(button('Желания · 1')).toBeVisible()
    await expect(button('Создать приглашение')).toBeInViewport({ ratio: 1 })
    await snapshot('06-result')
    await button('Дизайн').click()
    await series.selectOption('winter')
    await expect(designs).toHaveCount(4)
    await expect(button('Снежный экспресс')).toHaveAttribute('aria-pressed', 'true')
    await button('Применить дизайн').click()
    await expect(button('День рождения Сменить')).toBeVisible()
    await expect(preview).toHaveAccessibleName(/День рождения.*Миша.*4 августа 2027.*Отпразднуем вместе!/s)
    await button('Дизайн').click()
    await expect(button('Снежный экспресс')).toHaveAttribute('aria-pressed', 'true')
    await button('Чаепитие в облаках').click()
    await button('Применить дизайн').click()
    await expect(preview).toHaveAccessibleName(/с фотографией/)
    expect(await preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()) === chosen).toBe(true)
    await button('Фото').click()
    await page.getByLabel('Файл фотографии').setInputFiles('public/assets/max-demo/reading.webp')
    await button('Добавить в открытку').click()
    await expect(preview).toHaveAccessibleName(/с фотографией/)
    expect(await preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()) === chosen).toBe(false)
    await expect(page.getByRole('checkbox')).toHaveCount(0)
    await button('Создать приглашение').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(button('Отправить приглашение')).toBeEnabled()
    await expect(button('Отправить приглашение')).toBeInViewport({ ratio: 1 })
    await expect(button('К вишлисту')).toBeInViewport({ ratio: 1 })
    await expect(page.locator('.wish-ready canvas')).toHaveAccessibleName(/Миша.*4 года/s)
    await expect(page.locator('.gifts-page')).not.toContainText(/Europe|Опубликовано|PNG|SVG|Управление событием|Скопировать ссылку|Приоритет/)
    await expect(button('Забронирую')).toHaveCount(0)
    await snapshot('07-ready')
    await button('Действия с подарком «Паровоз»').click()
    await expect(button('Забронирую')).toBeVisible()
    await expect(button('Подарить вместе')).toBeVisible()
    await button('Действия с подарком «Паровоз»').click()
    await button('К вишлисту').click()
    await expect(button('Добавить подарок')).toBeVisible()
    await expect(page.locator('.gift-card')).toContainText('Паровоз')
    await snapshot('08-main')
    await button('Мои приглашения').click()
    await page.getByRole('button', { name: /Миша.*4 августа 2027/ }).click()
    await expect(button('Отправить приглашение')).toBeEnabled()
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'canShare', { value: () => true })
      Object.defineProperty(navigator, 'share', { value: async (data: ShareData) => {
        document.body.dataset.shared = JSON.stringify([data.text, data.files?.[0]?.type])
      } })
    })
    await button('Отправить приглашение').click()
    await expect(page.locator('body')).toHaveAttribute('data-shared', /Отпразднуем вместе!.*#event=P{43}.*image\/png/)
    const evidence = await page.evaluate(() => (window as typeof window & {
      __albumsEvidence: { log: { path: string }[]; rawPaths: string[] }
    }).__albumsEvidence)
    expect(evidence.log.some(({ path }) => path.includes('/albums?filter=all'))).toBe(true)
    expect(evidence.log.some(({ path }) => path.includes('/entries?limit='))).toBe(true)
    expect(evidence.log.some(({ path }) => path.includes('/sources?kind=photo'))).toBe(true)
    expect(evidence.rawPaths.some(path => path.includes('variant=display'))).toBe(true)
    expect(evidence.rawPaths.some(path => path.includes('variant=original'))).toBe(false)
  })
}

test('PROD public product keeps its URL through anonymous creation, and the archive still requires MAX login', async ({ page, baseURL }) => {
  const unexpected = await localOrigin(page, baseURL!, appOrigin)
  const product = 'https://www.ozon.ru/product/1234567/?a=1&b=2'
  await page.route(appOrigin + '/api/v1/free-wishlist/list', route => {
    const body = route.request().postDataJSON()
    expect(route.request().headers().authorization).toBeUndefined()
    expect(body.action).toMatch(/^(open|create)$/)
    return route.fulfill({ json: body.action === 'open' ? null : {
      title: body.title, version: 1, items: [], nextCursor: null, link: 'C'.repeat(43), expiresAt: '9026-12-28T00:00:00.000Z',
    } })
  })
  await page.route(appOrigin + '/api/v1/free-wishlist/events', route =>
    route.fulfill({ json: { events: [], event: null, gifts: [], nextCursor: null } }))
  await page.goto(appOrigin + '/wishlist#product=' + encodeURIComponent(product))
  const create = page.getByRole('button', { name: 'Создать без регистрации' })
  await expect(create).toBeVisible()
  await expect(page.locator('body')).not.toContainText('TEST')
  await create.click()
  await expect(page.getByLabel('Ссылка на товар')).toHaveValue(product)
  await expect(page.locator('a[href*="preview"]')).toHaveCount(0)
  expect(unexpected).toEqual([])

  const id = '1'.repeat(24)
  const expiresAt = '2029-01-01T00:00:00.000Z'
  await page.route(authenticatedApi('auth/refresh'), route => route.fulfill({ status: 401 }))
  await page.route(authenticatedApi('auth/logout'), route => route.fulfill({ status: 204 }))
  await page.route(authenticatedApi('auth/browser-link/start'), route => route.fulfill({ json: {
    challengeId: id, displayCode: '123456', startParam: 'browser_' + id, expiresAt,
  } }))
  await page.route(authenticatedApi('auth/browser-link/' + id + '/status'), route => route.fulfill({ json: { status: 'pending', expiresAt } }))
  await page.getByRole('link', { name: 'Сохранить в memoLy' }).click()
  await expect(page.getByText('Вход через MAX')).toBeVisible()
  await expect(page.getByText('123456')).toBeVisible()
  expect(unexpected).toEqual([])
})

test('PROD restored MAX identity can open onboarding while an explicit family link requires its own confirmation', async ({ page, baseURL }) => {
  const unexpected = await localOrigin(page, baseURL!, appOrigin)
  const id = '11111111-1111-4111-8111-111111111111'
  const token = 'D'.repeat(43)
  const actions: string[] = []
  await page.route(authenticatedApi('auth/refresh'), route => route.fulfill({ json: { accessToken: 'local-only' } }))
  await page.route(authenticatedApi('auth/me'), route => route.fulfill({ json: {
    user: { id, email: null, displayName: null, role: 'user', createdAt: '2026-10-01T00:00:00.000Z' }, externalIdentityProvider: 'max',
  } }))
  await page.route(authenticatedApi('activity'), route => route.fulfill({ status: 204 }))
  await page.route(authenticatedApi('me/welcome/claim'), route => route.fulfill({ json: { showWelcome: true } }))
  await page.route(authenticatedApi('me/families'), route => route.fulfill({ json: {
    version: 1, ownFamilyId: null, ownFamilyStatus: null, canCreateOwnFamily: true, items: [], nextCursor: null,
  } }))
  await page.route(authenticatedApi('max/intro'), route => {
    expect(route.request().headers().authorization).toBe('Bearer local-only')
    const { action } = route.request().postDataJSON()
    actions.push(action)
    if (action === 'product') {
      const url = 'https://www.ozon.ru/product/1234567/'
      expect(route.request().postDataJSON().message).toBe(url)
      return route.fulfill({ json: { phase: 'welcome', turn: id, first: true, families: [], product: { shop: 'Ozon', url },
        reminders: false, reminderDue: false, remindersAvailable: true } })
    }
    return route.fulfill({ json: { phase: action === 'begin' ? 'name' : 'welcome', turn: id, first: true, families: [],
      reminders: false, reminderDue: false, remindersAvailable: true } })
  })
  await page.route(authenticatedApi('invites/preview'), route => {
    expect(route.request().postDataJSON()).toEqual({ token })
    return route.fulfill({ json: { family: { id, name: 'Семья' }, role: 'viewer', expiresAt: '2029-01-01T00:00:00.000Z' } })
  })
  await page.goto(appOrigin + '/?max=1')
  await expect(page.getByRole('link', { name: 'Создать вишлист' })).toHaveAttribute('href', '/wishlist')
  await expect(page.locator('body')).not.toContainText('TEST')
  await page.getByRole('button', { name: 'Создать историю ребёнка' }).click()
  await expect(page.getByLabel('Как зовут вашего ребёнка?')).toBeVisible()
  expect(actions).toEqual(['open', 'begin'])
  await page.goto(appOrigin + '/#family=' + token)
  await page.getByRole('button', { name: 'Посмотреть приглашение' }).click()
  await expect(page.getByRole('button', { name: 'Присоединиться' })).toBeVisible()
  expect(actions).toEqual(['open', 'begin'])
  await page.goto(appOrigin + '/?max=1')
  await page.getByText('Добавить подарок по ссылке', { exact: true }).click()
  await page.getByLabel('Ссылка на товар').fill('https://www.ozon.ru/product/1234567/')
  await page.getByRole('button', { name: 'Открыть', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Кому добавить подарок?' })).toBeVisible()
  expect(actions.at(-1)).toBe('product')
  expect(unexpected).toEqual([])
})

test('PROD MAX gift launch wins over onboarding and a conflicting family fragment', async ({ page, baseURL }) => {
  const unexpected = await localOrigin(page, baseURL!, appOrigin)
  const initData = 'start_param=wish_' + 'W'.repeat(43)
  const user = { id: '11111111-1111-4111-8111-111111111111', email: null, displayName: null, role: 'user', createdAt: '2026-10-01T00:00:00.000Z' }
  await page.addInitScript(data => Object.assign(window, { WebApp: { initData: data, ready() {}, version: '1' } }), initData)
  await page.route(authenticatedApi('auth/refresh'), route => route.fulfill({ json: { accessToken: 'existing' } }))
  await page.route(authenticatedApi('auth/me'), route => route.fulfill({ json: { user, externalIdentityProvider: 'max' } }))
  await page.route(authenticatedApi('auth/max'), route => {
    expect(route.request().postDataJSON()).toEqual({ initData })
    return route.fulfill({ json: { user, accessToken: 'after-host-auth' } })
  })
  await page.route(authenticatedApi('gift-guest/open'), route => {
    expect(route.request().headers().authorization).toBe('Bearer after-host-auth')
    expect(route.request().postDataJSON().token).toBe('W'.repeat(43))
    return route.fulfill({ status: 403 })
  })
  await page.goto(appOrigin + '/?max=1#family=' + 'P'.repeat(43))
  await page.getByRole('button', { name: 'Открыть вишлист' }).click()
  await expect(page.getByRole('alert')).toContainText('Ссылка недоступна')
  expect(unexpected).toEqual([])
})

test('PROD shares the selected child’s wishlist in one step without a guest list or expiry choices', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const unexpected = await openTestFamily(page, baseURL!, false, appOrigin)
  await page.getByRole('group', { name: 'Чей вишлист' }).getByRole('button', { name: 'Миша' }).click()
  const share = page.getByRole('button', { name: 'Поделиться вишлистом', exact: true })
  await expect(share).toHaveCount(1)
  await share.click()
  const sheet = page.getByRole('dialog', { name: 'Ссылка на вишлист' })
  await expect(sheet.getByLabel('Общая ссылка')).toHaveValue(new RegExp('^https://max[.]ru/[A-Za-z0-9_]+[?]startapp=wish_' + 'A'.repeat(43) + '$'))
  await expect(sheet).not.toContainText(/7 дней|список гостей|личн(ая|ую) ссылк/i)
  await expect(sheet.getByRole('button', { name: 'Скопировать ссылку' })).toBeInViewport({ ratio: 1 })
  await expect(sheet.getByRole('button', { name: 'Закрыть доступ' })).toBeVisible()
  expect(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  const evidence = await page.evaluate(() => (window as typeof window & { __selectedFamilyGiftEvidence: GiftEvidence }).__selectedFamilyGiftEvidence)
  expect(evidence.shareBodies).toEqual([{ childId: '66666666-6666-4666-8666-666666666666', group: true }])
  await expect(sheet.getByRole('button', { name: 'Готово' })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('share-320.png') })
  await sheet.getByRole('button', { name: 'Готово' }).click()
  await expect(sheet).toHaveCount(0)
  expect(unexpected).toEqual([])
})

test('PROD family can manage events and choose private MAX question delivery', async ({ page, baseURL }) => {
  const unexpected = await openTestFamily(page, baseURL!, false, appOrigin)
  await expect(page.getByRole('button', { name: 'Пригласить гостей' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Добавить подарок' })).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'Создать вишлист без регистрации' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  await page.getByText('Маленькие вопросы', { exact: true }).click()
  await expect(page.getByText('Открыть чат MAX')).toHaveCount(0)
  await expect(page.getByText('Задать вопрос сейчас')).toHaveCount(0)
  await page.getByRole('radio', { name: 'Каждый день' }).check()
  await page.getByLabel('По времени семьи').fill('18:30')
  await page.getByRole('button', { name: 'Получать в MAX', exact: true }).click()
  await expect(page.getByText(/Каждый день в 18:30/)).toBeVisible()
  await page.getByText('Маленькие вопросы', { exact: true }).click()
  await page.getByRole('radio', { name: 'Отключить' }).check()
  await page.getByRole('button', { name: 'Отключить вопросы' }).click()
  await expect(page.getByText(/Каждый день в 18:30/)).toHaveCount(0)
  expect(unexpected).toEqual([])
})

test('transfer previews commitments on later pages and binds all wishes to the confirmed list version', async ({ page, baseURL }) => {
  await openTestFamily(page, baseURL!, true)
  await page.getByRole('button', { name: 'Из бесплатного списка' }).click()
  await expect(page.getByText(/Самолёт.*Фёдор/)).toBeVisible()
  await page.getByRole('button', { name: 'Скопировать подарки' }).click()
  await expect(page.getByText('Подарки добавлены в семейный список.')).toBeVisible()
  const bodies = await page.evaluate(() => (window as typeof window & { __selectedFamilyGiftEvidence: GiftEvidence }).__selectedFamilyGiftEvidence.createBodies)
  expect(bodies).toEqual(['1', '2'].map(index => expect.objectContaining({
    transfer: { id: '00000000-0000-4000-8000-00000000000' + index, version: 3, confirmed: true },
    priority: 'high',
  })))
})

for (const [width, height] of [[1280, 720], [320, 568]]) test(`manual family entry skips store lookup and retains the chosen priority at ${width}×${height}`, async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width, height })
  await openTestFamily(page, baseURL!)
  await page.getByRole('button', { name: 'Добавить подарок', exact: true }).click()
  const form = page.locator('[data-slot="gift-form"]')
  await form.getByLabel('Заполнить вручную').check({ timeout: 4500 })
  await form.getByLabel('Ссылка на товар').fill('https://shop.example/manual')
  await form.getByLabel('Название').fill('Игра')
  const priority = form.getByLabel('Как сильно хочется?')
  const save = form.getByRole('button', { name: 'Сохранить' })
  await expect(save).toBeInViewport({ ratio: 1 })
  if (width === 320) await page.setViewportSize({ width, height: 330 })
  await priority.focus()
  await priority.selectOption('high')
  await expect(priority).toBeInViewport({ ratio: 1 })
  await expect(save).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath(`gift-manual-${width}.png`) })
  await save.click()
  await expect(page.getByText('Подарок добавлен.')).toBeVisible()
  const evidence = await page.evaluate(() => (window as typeof window & { __selectedFamilyGiftEvidence: GiftEvidence }).__selectedFamilyGiftEvidence)
  expect(evidence.metadataRequests).toHaveLength(0)
  expect(evidence.createBodies[0]).toMatchObject({ title: 'Игра', priority: 'high' })
})

test('wishlist carousel keeps the full list and returns to the selected invitation', async ({ page, baseURL, browserName }, info) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const unexpected = await localOrigin(page, baseURL!, appOrigin)
  const gifts = ['Ночник', 'Лисёнок', 'Домик', 'Книга'].map((title, i) => ({
    id: '00000000-0000-4000-8000-00000000000' + i, title, price: null, status: 'free', priority: 'normal',
    url: 'https://shop.example/' + i,
  }))
  const items = gifts.map(gift => ({ ...gift, version: 1, mine: null, plan: null, pledges: [], familyGift: null, freePhoto: null, basePriority: 'normal' }))
  const events = Array.from({ length: 12 }, (_, i) => ({
    id: '11111111-1111-4111-8111-1111111111' + String(i).padStart(2, '0'), title: 'Праздник №' + (i + 1),
    date: '2027-01-' + (12 + i), version: 1, state: 'published', active: true, count: 2,
  }))
  let count = 0
  let requests = 0
  await page.route('**/free-wishlist/list', route => route.fulfill({ json: {
    title: 'Вишлист Лилии', version: 1, expiresAt: '9026-12-28T00:00:00.000Z', link: 'C'.repeat(43),
    items: gifts.map(gift => ({ ...gift, photo: null })), nextCursor: null,
  } }))
  await page.route('**/free-wishlist/events', route => {
    requests++
    const { eventId } = route.request().postDataJSON()
    const active = events.find(item => item.id === eventId)
    return route.fulfill({ json: {
      events: events.slice(0, count).reverse(), nextCursor: null, gifts: active ? items.slice(0, 2) : items,
      event: active ? { ...active, card: { title: active.title, date: active.date, age: 3, occasion: 'birthday',
        message: '', templateId: 'birthday-1', photo: null }, items: gifts.slice(0, 2).map(gift => ({ giftId: gift.id, priority: null })),
        timezone: 'Europe/Moscow', token: 'P'.repeat(43), photoConsent: false } : null,
    } })
  })
  await page.goto(appOrigin + '/wishlist')
  const cover = page.getByRole('region', { name: 'Праздники' })
  const dots = cover.getByRole('group', { name: 'Выбор праздника' }).getByRole('button')
  const card = cover.getByRole('button', { name: /Открыть праздник/ })
  const list = page.getByRole('listitem')
  await expect(list).toHaveCount(4)
  await expect(cover).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Пригласить гостей' })).toBeVisible()
  const refresh = page.getByRole('button', { name: 'Обновить подарки' })
  count = 1
  await refresh.click()
  await expect(card).toContainText('Праздник №1')
  await expect(dots).toHaveCount(0)
  count = 2
  await refresh.click()
  await expect(dots).toHaveCount(2)
  await dots.last().click()
  await expect(card).toContainText('Праздник №2')
  await expect(list).toHaveCount(4)
  count = 12
  await refresh.click()
  await expect(card).toHaveAccessibleName(/2 из 12/)
  const before = requests
  await card.press('ArrowRight')
  await expect(card).toHaveAccessibleName(/3 из 12/)
  const box = (await card.boundingBox())!
  await page.mouse.move(box.x + 185, box.y + 40)
  await page.mouse.down()
  await page.mouse.move(box.x + 60, box.y + 42, { steps: 8 })
  await page.mouse.up()
  await expect(card).toContainText('Праздник №4')
  await expect(list).toHaveCount(4)
  await expect(dots).toHaveCount(5)
  await expect(cover.getByRole('button', { pressed: true })).toHaveAccessibleName(/4 из 12/)
  if (browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page)
    const swipe = async (dx: number, dy: number) => {
      for (let step = 0; step <= 6; step++) {
        await cdp.send('Input.dispatchTouchEvent', { type: step ? 'touchMove' : 'touchStart', touchPoints: [{
          x: box.x + 135 + dx * step / 6, y: box.y + 65 + dy * step / 6, id: 1,
        }] })
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await swipe(100, 0)
    await expect(card).toContainText('Праздник №3')
    await swipe(-100, 0)
    await expect(card).toContainText('Праздник №4')
    await swipe(0, -80)
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
    // Let inertial scrolling finish before setting the exact position to restore.
    let previousY = -1
    await expect.poll(async () => {
      const y = await page.evaluate(() => window.scrollY)
      const settled = y === previousY
      previousY = y
      return settled
    }).toBe(true)
    await expect(card).toContainText('Праздник №4')
    await cdp.detach()
  }
  expect(requests).toBe(before)
  await page.evaluate(() => window.scrollTo(0, 40))
  await page.screenshot({ path: info.outputPath('carousel.png') })
  expect(await page.evaluate(() => window.scrollY)).toBe(40)
  await card.click()
  await expect(list).toHaveCount(2)
  await expect(cover).toHaveCount(0)
  await expect(page.locator('.wish-ready canvas')).toHaveAccessibleName(/Праздник №4/)
  await expect(page.getByRole('button', { name: 'Редактировать приглашение' })).toBeVisible()
  events[0].date = '2027-02-01'
  await page.getByRole('button', { name: 'К вишлисту' }).click()
  await expect(card).toHaveAccessibleName(/Праздник №4.*3 из 12/)
  await expect(list).toHaveCount(4)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(40)
  await expect(card).toBeFocused()
  await page.route('**/free-wishlist/invitation', route => route.fulfill({ json: {
    card: { title: 'Праздник №4', date: '2027-01-15', age: 3, occasion: 'birthday', message: '', templateId: 'birthday-1', photo: null },
    gifts: gifts.slice(0, 2).map(gift => ({ ...gift, version: 1, mine: null, plan: null })), nextCursor: null,
  } }))
  await page.goto(appOrigin + '/wishlist#event=' + 'P'.repeat(43))
  await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/Праздник №4/)
  await expect(list).toHaveCount(2)
  await expect(page.getByText('Домик')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Редактировать приглашение' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('guest-selected.png'), fullPage: true })
  expect(unexpected).toEqual([])
})
