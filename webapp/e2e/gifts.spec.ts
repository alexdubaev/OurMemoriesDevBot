import { expect, test } from '@playwright/test'

type GiftEvidence = {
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
  await expect(button('Участвовать')).toHaveCSS('background-color', 'rgb(27, 27, 27)')
  await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/QR-код/)
  await page.screenshot({ path: info.outputPath('guest-open.png'), fullPage: true })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.reload()
  await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/QR-код/)
  await expect(button('Участвовать')).toHaveCSS('background-color', 'rgb(245, 245, 245)')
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

for (const withPhoto of [false, true]) test(`free organizer publishes an invitation ${withPhoto ? 'with a chosen photo' : 'without a removed photo'}`, async ({ page }) => {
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
  await page.goto('/e2e/gift-free.harness.html')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('＋ Событие').click({ timeout: 5000 })
  await button('Текст и дата').click()
  await page.getByLabel('Заголовок').fill('Саша')
  await page.getByLabel('Повод', { exact: true }).fill('Наш праздник')
  await page.getByLabel('Дата', { exact: true }).fill('2027-01-19')
  await page.getByLabel('Подтверждаю часовой пояс').check()
  await button('Готово').click()
  await expect(button('Опубликовать')).toBeDisabled()
  await button('Выбрать желания').click()
  await button('Показать ещё').click()
  await page.getByLabel('Конструктор', { exact: true }).check()
  await page.getByLabel('Приоритет на праздник').selectOption('high')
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
  await button('Опубликовать').click()
  await expect(button('Скачать QR-код · PNG')).toBeVisible()
  expect(published).toBe(true)
  await expect(page.locator('.pc-copy')).toContainText('#event=' + token)
  await expect(page.locator('.pc-copy')).not.toContainText('C'.repeat(43))
  await expect(page.getByText('Паровоз', { exact: true })).toHaveCount(0)
  const pixels = (selector: string) => page.locator(selector).evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
  const exported = await pixels('.pc-actions canvas')
  await button('Изменить событие').click()
  await expect(page.locator('.pc-stage canvas')).toHaveAccessibleName(/QR-код/)
  expect(await pixels('.pc-stage canvas') === exported).toBe(true)
  await page.goto('/e2e/gift-free.harness.html?guest#event=' + token)
  await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/QR-код/)
  if (withPhoto) await expect(page.locator('.wish-invitation canvas')).toHaveAccessibleName(/с фотографией/)
  else await expect(page.locator('.wish-invitation canvas')).not.toHaveAccessibleName(/с фотографией/)
  expect(await pixels('.wish-invitation canvas') === exported).toBe(true)
})

async function openTestFamily(page: import('@playwright/test').Page, baseURL: string, free = false) {
  // Serve the selected-family harness from local Vite with the real TEST hostname gate.
  // Never connect this synthetic browser to TEST.
  const target = new URL(baseURL!)
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'test.memoly.ru') return route.abort()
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
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} })
    // Vite may close an idle keep-alive connection. Retry only a reset on a local asset GET.
    const response = await route.fetch({
      url: new URL(url.pathname + url.search, target).href, maxRedirects: 0,
      maxRetries: route.request().method() === 'GET' ? 1 : 0,
    })
    return route.fulfill({ response })
  })
  await page.routeWebSocket('**/*', socket => socket.close())
  await page.goto('https://test.memoly.ru/e2e/selected-family-app.harness.html?giftSiblings&albums&feedPhotos&invitationPhotos&monthPhotos=4')
  await startProductionFeed(page)
  await page.getByRole('button', { name: 'Вишлист', exact: true }).click()
}
for (const width of [320, 390, 430]) for (const scheme of ['light', 'dark'] as const) {
  test(`invitation editor • family albums and design on ${width} ${scheme}`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : width === 390 ? 844 : 932 })
    await page.emulateMedia({ colorScheme: scheme })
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
    await button('＋ Событие').click({ timeout: 5000 })
    const preview = page.locator('.pc-stage canvas')
    await expect(preview).toHaveAccessibleName(/Миша/)
    await expect(preview).not.toHaveAccessibleName(/QR-код/)
    await expect(button('Текст и дата')).toBeInViewport({ ratio: 1 })
    await expect(button('Фото')).toBeInViewport({ ratio: 1 })
    await expect(button('Дизайн')).toBeInViewport({ ratio: 1 })
    await expect(button('Выбрать желания')).toBeInViewport({ ratio: 1 })
    await snapshot('01-editor')
    await button('Текст и дата').click({ timeout: 2500 })
    await expect(page.getByLabel('Возраст, по желанию')).toHaveValue('')
    await page.getByLabel('Дата', { exact: true }).fill('2027-01-19')
    await page.getByLabel('Личные слова').fill('Отпразднуем вместе!')
    await button('Готово').click()
    await button('Текст и дата').click()
    await page.getByLabel('Личные слова').fill('Отменённые слова')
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
    await snapshot('04-photo')
    await button('Добавить в открытку').click()
    await expect(page.getByRole('checkbox')).toHaveCount(0)
    await expect(preview).toHaveAccessibleName(/с фотографией/)
    await button('Дизайн').click()
    await button('Медвежонок с тортом').click()
    await expect(button('Применить дизайн')).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('dialog', { name: 'Дизайн открытки' }).getByRole('img', { name: /с фотографией/ }).first()).toBeVisible()
    await expect(page.locator('.pc-proof canvas')).toHaveAccessibleName(/с фотографией/)
    await snapshot('05-design')
    await button('Применить дизайн').click()
    await expect(preview).toHaveAccessibleName(/с фотографией/)
    const chosen = await preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
    await button('Дизайн').click()
    await expect(button('Медвежонок с тортом')).toHaveAttribute('aria-pressed', 'true')
    await button('Медвежонок с тортом').press('ArrowRight')
    await expect(button('Экспедиция')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await expect(button('Дизайн')).toBeFocused()
    await button('Дизайн').click()
    await expect(button('Медвежонок с тортом')).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('dialog', { name: 'Дизайн открытки' }).getByRole('button', { name: 'Назад' }).click()
    await button('Фото').click()
    await button('Из ленты').click()
    await button('Снимок 1').click()
    await expect(button('Добавить в открытку')).toBeEnabled()
    await button('Отмена').click()
    expect(await preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()) === chosen).toBe(true)
    await expect(preview).toHaveAccessibleName(/с фотографией.*Миша.*19 января 2027.*Отпразднуем вместе!/s)
    await expect(button('Желания · 1')).toBeVisible()
    await expect(button('Опубликовать')).toBeInViewport({ ratio: 1 })
    await snapshot('06-result')
    await button('Фото').click()
    await page.getByLabel('Файл фотографии').setInputFiles('public/assets/max-demo/reading.webp')
    await button('Добавить в открытку').click()
    await expect(preview).toHaveAccessibleName(/с фотографией/)
    expect(await preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()) === chosen).toBe(false)
    await expect(page.getByRole('checkbox')).toHaveCount(0)
    await button('Опубликовать').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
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
  const priority = form.getByLabel('Приоритет')
  const save = form.getByRole('button', { name: 'Сохранить' })
  await expect(save).toBeInViewport({ ratio: 1 })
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
