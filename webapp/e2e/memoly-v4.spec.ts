import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { cinemaColor } from './fixtures/cinema-color'

test('Cinema controls and canvas work without a theme provider despite a saved legacy color', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => localStorage.setItem('memoly-theme', 'rose'))
  await page.goto('/e2e/fixed-carousel.harness.html')
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(nav).toBeVisible()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
  await expect(page.locator('body')).toHaveCSS('background-color', await cinemaColor(page, '--cinema-bg'))
  await expect(nav.getByRole('button', { name: 'Вишлист' }).locator('[data-astryx-icon="gift"]')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('astryx-direct.png'), animations: 'disabled' })
})

test('Cinema keeps each photo edge to edge, including the next slide and stale image dimensions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  for (const route of ['/e2e/cinema.harness.html', '/e2e/selected-family-app.harness.html?albums=8&feedPhotos&invitationPhotos']) {
    await page.goto(route)
    const welcome = page.getByRole('button', { name: 'Продолжить', exact: true })
    const cards = page.locator('.feed-section')
    await expect(welcome.or(cards.first()).first()).toBeVisible()
    if (await welcome.isVisible()) await welcome.click()
    await expect(cards).toHaveCount(6)
    await expect(page.locator('.astryx-feed-identity')).toHaveCount(1)
    await expect(page.locator('.astryx-feed-identity')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const checkFrame = async (position: number, slide = 1) => {
      const row = cards.nth(position)
      if (position) await row.evaluate(element => element.scrollIntoView({ block: 'start' }))
      const photo = row.locator(`[data-carousel-active="true"][data-carousel-position="${slide}"] img`)
      await expect(row.locator('.memory-media-slot')).toHaveCSS('border-radius', '0px')
      await expect(photo).toHaveCSS('mask-image', 'none')
      await expect.poll(() => photo.evaluate((img: HTMLImageElement) => {
        if (!img.naturalWidth) return false
        const rect = img.getBoundingClientRect()
        return Math.abs(rect.x) < 1 && rect.width === document.documentElement.clientWidth
          && Math.abs(rect.height - rect.width * img.naturalHeight / img.naturalWidth) < 1
      })).toBe(true)
      if (!position && slide === 1) {
        const header = (await page.locator('.astryx-feed-identity .ui-v2-child-header').boundingBox())!
        const author = (await row.locator('.memory-header').boundingBox())!
        expect(author.y - header.y - header.height).toBeCloseTo(8, 0)
        expect((await photo.boundingBox())?.y).toBeCloseTo(author.y + author.height, 0)
        const fades = await photo.evaluate(img => ['::before', '::after'].map(pseudo => {
          const style = getComputedStyle(img.parentElement!, pseudo)
          return style.backgroundImage.includes('linear-gradient') && parseFloat(style.height) > 0 && style.pointerEvents === 'none'
        }))
        expect(fades).toEqual([true, true])
      }
    }
    await checkFrame(0)
    const avatar = page.locator('.astryx-feed-identity [data-slot="child-avatar-image"]')
    await expect(avatar).toBeVisible()
    const requests = await avatarRequestCount(page)
    const url = await avatar.getAttribute('src')
    expect(url).toBeTruthy()
    const decodes = await avatarDecodeCount(page, url!)
    expect(decodes).toBeGreaterThan(0)
    // On the second visit the existing IndexedDB entry is still warm.
    expect(requests).toBe(route.includes('cinema.harness') ? 1 : 0)
    const anchors = () => cards.evaluateAll(rows => [
      rows[0].querySelector('.caption')!.getBoundingClientRect().top,
      rows[1].getBoundingClientRect().top,
    ])
    const before = await anchors()
    for (const [from, to, target] of [[350, 40, 2], [40, 350, 1]]) {
      await page.mouse.move(from, 200)
      await page.mouse.down()
      await page.mouse.move(to, 200, { steps: 10 })
      await page.mouse.up()
      await checkFrame(0, target)
      expect(await anchors()).toEqual(before)
    }
    const header = await headerGeometry(page, '.astryx-feed-identity')
    for (let position = 1; position < 6; position++) {
      await checkFrame(position)
      expect(await headerGeometry(page, '.astryx-feed-identity')).toEqual(header)
    }
    const menu = page.getByRole('button', { name: 'Меню memoLy' })
    await expect(menu).toBeInViewport()
    const logo = menu.locator('img[src="/assets/brand/memoly-logo-correct.webp"]')
    await expect(logo).toBeInViewport()
    await expect(logo).toHaveJSProperty('naturalWidth', 1200)
    await menu.click()
    await expect(page.getByRole('menuitem', { name: 'Даты' })).toBeVisible()
    await page.keyboard.press('Escape')
    await cards.first().evaluate(element => element.scrollIntoView({ block: 'start' }))
    await expect(avatar).toBeInViewport()
    expect(await avatarRequestCount(page)).toBe(requests)
    await expect(avatar).toHaveAttribute('src', url!)
    expect(await avatarDecodeCount(page, url!)).toBe(decodes)
    await cards.last().evaluate(element => element.scrollIntoView({ block: 'start' }))
    await avatar.click()
    await expect(page.getByLabel('Имя ребёнка')).toHaveValue('Алиса')
  }
})

test('Cinema demo supports selecting, changing, removing a reaction and sending a comment', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/cinema.harness.html')
  const welcome = page.getByRole('button', { name: 'Продолжить', exact: true })
  const card = page.locator('.feed-section').first()
  await expect(welcome.or(card).first()).toBeVisible()
  if (await welcome.isVisible()) await welcome.click()
  const reaction = card.getByRole('button', { name: /Поставить реакцию|Изменить или убрать реакцию/ })
  await expect(card.getByRole('button', { name: 'Открыть комментарии, 0' })).toBeVisible()
  for (const [label, selected] of [['Сердце', 'heart'], ['Смех', 'laugh'], ['Смех, выбрана', '']]) {
    await reaction.click()
    await page.getByRole('button', { name: label, exact: true }).click()
    await expect(reaction).toBeFocused()
    const counts = card.locator('[data-reaction-result]')
    await expect(counts).toHaveCount(selected ? 1 : 0)
    if (selected) await expect(counts).toHaveAttribute('data-reaction', selected)
  }
  await card.getByRole('button', { name: 'Открыть комментарии, 0' }).click()
  await page.getByRole('textbox', { name: 'Написать комментарий' }).fill('Тёплый момент')
  await page.getByRole('button', { name: 'Отправить', exact: true }).click()
  await expect(page.locator('.comments-panel')).toContainText('Тёплый момент')
  await page.keyboard.press('Escape')
  await expect(card.getByRole('button', { name: 'Открыть комментарии, 1' })).toBeVisible()
})

test('selected child avatar and header stay stable across feed and family', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/memoly-v4.harness.html?avatarDelay=300')
  const feedHeader = page.locator('.ui-v2-child-header')
  await expect(feedHeader).toBeVisible()
  await expect(page.locator('.memory-card').first()).toBeVisible()
  const coldState = await feedHeader.locator('[data-slot="child-avatar-loading"]').count().then((count) => count ? 'loading' : 'unknown')
  console.log(`cold child-avatar state before response: ${coldState}`)
  await expect(feedHeader.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const feedGeometry = await headerGeometry(page, '.ui-v2-child-header')

  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  const familyHeader = page.locator('.ui-v2-child-header[data-child-header-mode="family"]')
  await expect(familyHeader).toBeVisible()
  await expect(familyHeader.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const familyGeometry = await headerGeometry(page, '.ui-v2-child-header[data-child-header-mode="family"]')

  await page.getByRole('button', { name: 'Лента', exact: true }).click()
  await expect(feedHeader).toBeVisible()
  await expect(feedHeader.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const returnedGeometry = await headerGeometry(page, '.ui-v2-child-header')
  console.log(`feed/family header geometry: ${JSON.stringify({ feed: feedGeometry, family: familyGeometry })}`)
  expect.soft(coldState).toBe('loading')
  expect.soft(feedGeometry.avatar?.width).toBeGreaterThanOrEqual(44)
  expect.soft(familyGeometry.avatar?.width).toEqual(feedGeometry.avatar?.width)
  expect.soft(familyGeometry.avatar?.height).toEqual(feedGeometry.avatar?.height)
  expect.soft(returnedGeometry).toEqual(feedGeometry)
})

test('gift form handles marketplace clipboard shares before the single-line URL field', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/e2e/selected-family-app.harness.html')
  const welcome = page.getByRole('button', { name: 'Продолжить' })
  const feed = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')
  await expect(welcome.or(feed).first()).toBeVisible()
  if (await welcome.isVisible()) await welcome.click()
  await expect(feed).toBeVisible()
  await page.getByRole('button', { name: 'Вишлист', exact: true }).click()
  const addGift = page.getByRole('button', { name: 'Добавить подарок' })
  await expect(addGift).toHaveCSS('background-color', await cinemaColor(page, '--cinema-primary'))
  await addGift.click()

  const form = page.locator('[data-slot="gift-form"]')
  const urlField = form.getByLabel('Ссылка на товар')
  const titleField = form.getByLabel('Название')
  const saveButton = form.getByRole('button', { name: 'Сохранить' })
  const shareText = 'Magno World Магнитный конструктор робот трансформер спецтехника\nhttps://www.wildberries.ru/catalog/859795006/detail.aspx?size=1294253169'
  await page.evaluate(async (text) => navigator.clipboard.writeText(text), shareText)
  await urlField.focus()
  await page.keyboard.press('Control+V')
  await expect(urlField).toHaveValue('https://www.wildberries.ru/catalog/859795006/detail.aspx?size=1294253169')
  await expect(titleField).toHaveValue('Magno World Магнитный конструктор робот трансформер спецтехника')
  await expect(saveButton).toBeEnabled()
  await expect(urlField).toBeInViewport()
  await expect(titleField).toBeInViewport()
  await form.screenshot({ path: testInfo.outputPath('gift-share-paste-form.png'), animations: 'disabled' })

  await titleField.fill('Моё название')
  await page.evaluate(async () => navigator.clipboard.writeText('Неоднозначная ссылка\nhttps://shop.example/one https://shop.example/two'))
  await urlField.focus()
  await page.keyboard.press('Control+V')
  await expect(urlField).toHaveAttribute('aria-invalid', 'true')
  await expect(titleField).toHaveValue('Моё название')
  await expect(saveButton).toBeDisabled()

  await page.evaluate(async (text) => navigator.clipboard.writeText(text), shareText)
  await urlField.focus()
  await page.keyboard.press('Control+V')
  await expect(titleField).toHaveValue('Моё название')
  await expect(urlField).toHaveValue('https://www.wildberries.ru/catalog/859795006/detail.aspx?size=1294253169')

  await form.locator('input[type="file"]').setInputFiles({
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pT8AAAAASUVORK5CYII=', 'base64'),
  })
  await expect(saveButton).toBeEnabled()

  const initialValue = 'https://shop.example/keep-this-suffix'
  await urlField.fill(initialValue)
  await urlField.evaluate((input: HTMLInputElement) => input.setSelectionRange(8, 18))
  await page.evaluate(async (text) => navigator.clipboard.writeText(text), 'https://paste.example')
  await urlField.focus()
  await page.keyboard.press('Control+V')
  await expect(urlField).toHaveValue(`${initialValue.slice(0, 8)}https://paste.example${initialValue.slice(18)}`)
})

test('production App keeps the selected child avatar through tabs and editor return', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?avatarDelay=250')
  const welcome = page.getByRole('button', { name: 'Продолжить' })
  const feed = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')
  await expect(welcome.or(feed).first()).toBeVisible()
  if (await welcome.isVisible()) {
    await expect(welcome).toBeEnabled()
    await welcome.click()
  }
  await expect(feed).toBeVisible()
  await expect(feed.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const feedUrl = await feed.locator('[data-slot="child-avatar-image"]').getAttribute('src')
  const feedGeometry = await headerGeometry(page, '[data-navigation-surface="feed"] .ui-v2-child-header')
  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  const family = page.locator('[data-navigation-surface="family"] .ui-v2-child-header[data-child-header-mode="family"]')
  await expect(family).toBeVisible()
  await expect(family.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const familyUrl = await family.locator('[data-slot="child-avatar-image"]').getAttribute('src')
  const familyGeometry = await headerGeometry(page, '[data-navigation-surface="family"] .ui-v2-child-header[data-child-header-mode="family"]')
  const warmRequestCount = await avatarRequestCount(page)
  const warmDecodeCount = await avatarDecodeCount(page)
  const warmBlobCount = await liveChildBlobCount(page)
  for (let cycle = 0; cycle < 3; cycle += 1) {
    await page.getByRole('button', { name: 'Лента', exact: true }).click()
    await expect(page.locator('[data-navigation-surface="feed"] [data-slot="child-avatar-image"]')).toBeVisible()
    await page.getByRole('button', { name: 'Семья', exact: true }).click()
    await expect(page.locator('[data-navigation-surface="family"] [data-slot="child-avatar-image"]')).toBeVisible()
  }
  await page.locator('[data-navigation-surface="family"] .ui-v2-settings').click()
  await expect(page.locator('.ml-settings-sheet[data-view="menu"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect.poll(() => page.evaluate(() => document.activeElement?.classList.contains('ui-v2-settings') ?? false)).toBe(true)
  expect(pageErrors).toEqual([])
  await page.getByRole('button', { name: 'Лента', exact: true }).click()
  await expect(page.locator('[data-navigation-surface="feed"] [data-slot="child-avatar-image"]')).toBeVisible()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect.poll(() => avatarRequestCount(page)).toBe(warmRequestCount)
  const retainedAfterReturn = await page.locator('[data-navigation-surface="feed"] [data-slot="child-avatar-image"]').getAttribute('src')
  expect.soft(retainedAfterReturn).toBe(feedUrl)
  expect.soft(await avatarDecodeCount(page)).toBe(warmDecodeCount)
  expect.soft(await liveChildBlobCount(page)).toBe(warmBlobCount)
  expect.soft(await isChildBlobLive(page, feedUrl ?? '')).toBe(true)
  const countsBeforeEditor = await avatarRequestCount(page)

  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  await expect(page.locator('[data-navigation-surface="family"] .ui-v2-child-header[data-child-header-mode="family"]')).toBeVisible()
  await page.getByRole('button', { name: /Редактировать профиль ребёнка: Алиса/ }).click()
  await expect(page.locator('[data-slot="child-profile-editor"]')).toBeVisible()
  await page.getByRole('button', { name: 'Назад к семье' }).click()
  await expect(page.locator('[data-navigation-surface="family"] .ui-v2-child-header[data-child-header-mode="family"]')).toBeVisible()
  await expect(page.locator('[data-navigation-surface="family"] [data-slot="child-avatar-image"]')).toBeVisible()
  const familyUrlAfterEditor = await page.locator('[data-navigation-surface="family"] [data-slot="child-avatar-image"]').getAttribute('src')
  const countsAfterEditor = await avatarRequestCount(page)

  console.log(`production App child-avatar request count through editor return: ${countsBeforeEditor} -> ${countsAfterEditor}; feed/family URL equal: ${feedUrl === familyUrl}`)
  expect.soft(feedGeometry.avatar?.width).toBeGreaterThanOrEqual(44)
  expect.soft(familyGeometry.avatar?.width).toEqual(feedGeometry.avatar?.width)
  expect.soft(familyGeometry.avatar?.height).toEqual(feedGeometry.avatar?.height)
  expect.soft(feedUrl).toBe(familyUrl)
  expect.soft(familyUrlAfterEditor).toBe(familyUrl)
  expect.soft(countsAfterEditor).toBe(countsBeforeEditor + 1) // The editor owns one source read for its crop preview.
})

test('production App reuses one child avatar across feed, family and same-family hub round trips', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?avatarDelay=180&channelMemory&onlyOneFamily')
  await startProductionFeed(page)

  const feedAvatar = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header [data-slot="child-avatar-image"]')
  await expect(feedAvatar).toBeVisible()
  const readyUrl = await feedAvatar.getAttribute('src')
  const initialRequests = await avatarRequestCount(page)
  const initialDecodes = await avatarDecodeCount(page)
  const channelPath = '/api/v1/families/11111111-1111-4111-8111-111111111111/media/max-channels/1234567890123456789/avatar'
  await expect(page.getByText('Домашний канал')).toBeVisible()

  await page.evaluate(() => {
    const win = window as typeof window & { __selectedFamilyAvatarLoadingMutations?: number; __selectedFamilyAvatarLoadingObserver?: MutationObserver }
    win.__selectedFamilyAvatarLoadingMutations = 0
    win.__selectedFamilyAvatarLoadingObserver = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue
        if (node.matches('[data-slot="child-avatar-loading"]') || node.querySelector('[data-slot="child-avatar-loading"]')) {
          win.__selectedFamilyAvatarLoadingMutations = (win.__selectedFamilyAvatarLoadingMutations ?? 0) + 1
        }
      }
    })
    win.__selectedFamilyAvatarLoadingObserver.observe(document.body, { childList: true, subtree: true })
  })

  for (let cycle = 0; cycle < 2; cycle += 1) {
    await page.getByRole('button', { name: 'Семья', exact: true }).click()
    const familyAvatar = page.locator('[data-navigation-surface="family"] .ui-v2-child-header [data-slot="child-avatar-image"]')
    await expect(familyAvatar).toBeVisible()
    await expect(familyAvatar).toHaveAttribute('src', readyUrl ?? '')
    await page.getByRole('button', { name: 'Лента', exact: true }).click()
    await expect(feedAvatar).toBeVisible()
    await expect(feedAvatar).toHaveAttribute('src', readyUrl ?? '')

    await chooseFeedAction(page, 'Мои семьи')
    await expect(page.getByRole('heading', { name: 'Мои семьи' })).toBeVisible()
    const familyCard = page.locator('.family-hub-card').filter({ hasText: 'Семья Алисы' })
    await expect(familyCard.locator('[data-slot="child-avatar-image"]')).toBeVisible()
    await expect(familyCard.locator('[data-slot="child-avatar-image"]')).toHaveAttribute('src', readyUrl ?? '')
    await familyCard.click()
    await expect(feedAvatar).toBeVisible()
    await expect(feedAvatar).toHaveAttribute('src', readyUrl ?? '')
  }

  expect(await avatarRequestCount(page)).toBe(initialRequests)
  expect(await avatarDecodeCount(page)).toBe(initialDecodes)
  expect(await page.evaluate(() => (window as typeof window & { __selectedFamilyAvatarLoadingMutations?: number }).__selectedFamilyAvatarLoadingMutations ?? 0)).toBe(0)
  expect(await rawRequestPaths(page)).not.toContain(channelPath)
  await page.evaluate(() => {
    const win = window as typeof window & { __selectedFamilyUpdateAvatar?: (mediaId: string, crop: { x: number; y: number; width: number; height: number }) => void }
    win.__selectedFamilyUpdateAvatar?.('aaa00000-0000-4000-8000-000000000012', { x: 0.18, y: 0.12, width: 0.48, height: 0.48 })
  })
  const channelSlot = page.locator('.publication-channel-avatar')
  const channelAvatarImage = channelSlot.locator('[data-slot="child-avatar-image"]')
  await expect(channelAvatarImage).toHaveAttribute('src', readyUrl ?? '')
  await expect(channelAvatarImage).toHaveCSS('position', 'absolute')
  const channelAvatarGeometry = () => channelSlot.evaluate((container) => {
    const avatar = container.querySelector<HTMLElement>('[data-slot="child-avatar"]')
    const image = container.querySelector<HTMLImageElement>('[data-slot="child-avatar-image"]')
    if (!avatar || !image) return null
    const slot = container.getBoundingClientRect()
    const bounds = avatar.getBoundingClientRect()
    const imageBounds = image.getBoundingClientRect()
    return {
      slot: { width: slot.width, height: slot.height, clientWidth: container.clientWidth, clientHeight: container.clientHeight, left: slot.left, top: slot.top, borderLeft: Number.parseFloat(getComputedStyle(container).borderLeftWidth), borderTop: Number.parseFloat(getComputedStyle(container).borderTopWidth) },
      avatar: { width: bounds.width, height: bounds.height },
      image: { width: imageBounds.width, height: imageBounds.height },
      contained: bounds.left >= slot.left + Number.parseFloat(getComputedStyle(container).borderLeftWidth) - 1
        && bounds.top >= slot.top + Number.parseFloat(getComputedStyle(container).borderTopWidth) - 1
        && bounds.right <= slot.right - Number.parseFloat(getComputedStyle(container).borderRightWidth) + 1
        && bounds.bottom <= slot.bottom - Number.parseFloat(getComputedStyle(container).borderBottomWidth) + 1,
      imageLoaded: image.complete && image.naturalWidth > 0,
    }
  })
  const normalChannelGeometry = await channelAvatarGeometry()
  expect(normalChannelGeometry).not.toBeNull()
  expect(normalChannelGeometry!.slot.clientWidth).toBeGreaterThan(0)
  expect(normalChannelGeometry!.slot.clientHeight).toBeGreaterThan(0)
  expect(Math.abs(normalChannelGeometry!.avatar.width - normalChannelGeometry!.slot.clientWidth)).toBeLessThanOrEqual(1)
  expect(Math.abs(normalChannelGeometry!.avatar.height - normalChannelGeometry!.slot.clientHeight)).toBeLessThanOrEqual(1)
  expect(normalChannelGeometry!.contained).toBe(true)
  expect(normalChannelGeometry!.imageLoaded).toBe(true)
  await page.setViewportSize({ width: 320, height: 800 })
  const narrowChannelGeometry = await channelAvatarGeometry()
  expect(narrowChannelGeometry).not.toBeNull()
  expect(narrowChannelGeometry!.slot.clientWidth).toBeGreaterThan(0)
  expect(narrowChannelGeometry!.slot.clientHeight).toBeGreaterThan(0)
  expect(Math.abs(narrowChannelGeometry!.avatar.width - narrowChannelGeometry!.slot.clientWidth)).toBeLessThanOrEqual(1)
  expect(Math.abs(narrowChannelGeometry!.avatar.height - narrowChannelGeometry!.slot.clientHeight)).toBeLessThanOrEqual(1)
  expect(narrowChannelGeometry!.contained).toBe(true)
  expect(narrowChannelGeometry!.imageLoaded).toBe(true)
  expect(await channelAvatarImage.getAttribute('src')).toBe(readyUrl)
  const avatarStages = await page.evaluate(() => (window as typeof window & { __selectedFamilyAvatarTimeline?: Array<{ stage: string; at: number; cacheHit?: boolean; duration?: number }> }).__selectedFamilyAvatarTimeline ?? [])
  const stageAt = (stage: string) => avatarStages.find((item) => item.stage === stage)?.at
  console.log(`avatar stage durations (ms): rights=${avatarStages.find((item) => item.stage === 'rights:data:home')?.duration?.toFixed(1) ?? 'n/a'}, idb=${avatarStages.find((item) => item.stage === 'idb:image:ready')?.duration?.toFixed(1) ?? 'n/a'} (hit=${avatarStages.find((item) => item.stage === 'idb:image:ready')?.cacheHit ?? 'n/a'}), network=${stageAt('fetch:start') !== undefined && stageAt('fetch:ready') !== undefined ? Math.round(stageAt('fetch:ready')! - stageAt('fetch:start')!) : 'avoided'}, decode=${stageAt('decode:start') !== undefined && stageAt('decode:ready') !== undefined ? Math.round(stageAt('decode:ready')! - stageAt('decode:start')!) : 'n/a'}`)
  await page.evaluate(() => (window as typeof window & { __selectedFamilyAvatarLoadingObserver?: MutationObserver }).__selectedFamilyAvatarLoadingObserver?.disconnect())

  const replacementId = 'aaa00000-0000-4000-8000-000000000013'
  const replacementCrop = { x: 0.2, y: 0.1, width: 0.6, height: 0.7 }
  await page.evaluate(({ replacementId, replacementCrop }) => {
    const win = window as typeof window & { __selectedFamilyUpdateAvatar?: (mediaId: string | null, crop: typeof replacementCrop) => void }
    win.__selectedFamilyUpdateAvatar?.(replacementId, replacementCrop)
  }, { replacementId, replacementCrop })
  await expect(feedAvatar).toBeVisible()
  const replacementUrl = await feedAvatar.getAttribute('src')
  expect(replacementUrl).not.toBe(readyUrl)
  const feedCropLeft = Number.parseFloat(await feedAvatar.evaluate((image) => image.style.left))
  expect(feedCropLeft).toBeCloseTo(-33.333, 2)
  await chooseFeedAction(page, 'Мои семьи')
  await expect(page.getByRole('heading', { name: 'Мои семьи' })).toBeVisible()
  const updatedCardAvatar = page.locator('.family-hub-card').filter({ hasText: 'Семья Алисы' }).locator('[data-slot="child-avatar-image"]')
  await expect(updatedCardAvatar).toBeVisible()
  await expect(updatedCardAvatar).toHaveAttribute('src', replacementUrl ?? '')
  const hubCropLeft = Number.parseFloat(await updatedCardAvatar.evaluate((image) => image.style.left))
  expect(hubCropLeft).toBeCloseTo(feedCropLeft, 4)
  await page.locator('.family-hub-card').filter({ hasText: 'Семья Алисы' }).click()
  await expect(feedAvatar).toHaveAttribute('src', replacementUrl ?? '')
  const channelAvatar = page.locator('.publication-channel-avatar img')
  await expect(channelAvatar).toHaveAttribute('src', replacementUrl ?? '')
  const channelCropLeft = Number.parseFloat(await channelAvatar.evaluate((image) => image.style.left))
  expect(channelCropLeft).toBeCloseTo(feedCropLeft, 4)
  expect(await rawRequestPaths(page)).not.toContain(channelPath)
})

test('welcome CTA is keyboard-ready without animation and completes the real App transition', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?avatarDelay=250&welcomeFirst')

  const splash = page.locator('[data-slot="welcome-splash"]')
  const welcome = splash.getByRole('button', { name: 'Продолжить', exact: true })
  await expect(welcome).toBeVisible({ timeout: 1_500 })
  await expect(splash.getByRole('heading', { level: 1, name: 'Семейные воспоминания' })).toBeVisible()
  await expect(welcome).toBeEnabled()
  await page.keyboard.press('Tab')
  await expect(welcome).toBeFocused()

  expect(await splash.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation instanceof CSSAnimation).length)).toBe(0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  expect(await splash.evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation instanceof CSSAnimation).length)).toBe(0)

  await welcome.evaluate((button: HTMLButtonElement) => {
    button.click()
    button.click()
  })
  await expect(page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')).toBeVisible()
  await expect(splash).toHaveCount(0)
})

test('production App skips the welcome after the account claim has been used', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/selected-family-app.harness.html?welcomeFirst')
  const splash = page.locator('[data-slot="welcome-splash"]')
  const welcome = splash.getByRole('button', { name: 'Продолжить', exact: true })
  await expect(welcome).toBeVisible()
  await welcome.click()
  await expect(page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')).toBeVisible()

  await page.reload()
  await expect(page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')).toBeVisible()
  await expect(splash).toHaveCount(0)
})

test('production entry blocks page pinch zoom while preserving ordinary input and PhotoSwipe gestures', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page)
  let pinchScale: number
  try {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 740,
      deviceScaleFactor: 1,
      mobile: true,
    })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await page.goto('/')
    const blockingZoomListeners = async () => {
      const remoteDocument = await cdp.send('Runtime.evaluate', { expression: 'document' })
      if (!remoteDocument.result.objectId) throw new Error('Could not inspect document event listeners')
      const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: remoteDocument.result.objectId })
      return listeners
        .filter((listener) => ['gesturestart', 'gesturechange', 'touchmove'].includes(listener.type) && listener.passive !== true)
        .map((listener) => listener.type)
        .sort()
    }
    expect(await blockingZoomListeners()).toEqual([])
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 300, id: 1 }] })
    expect(await blockingZoomListeners()).toEqual(['gesturestart'])
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await blockingZoomListeners()).toEqual([])
    await cdp.send('Input.synthesizePinchGesture', {
      x: 195,
      y: 300,
      scaleFactor: 1.6,
      relativeSpeed: 800,
      gestureSourceType: 'touch',
    })
    pinchScale = await page.evaluate(() => window.visualViewport?.scale ?? 1)
  } finally {
    await cdp.detach()
  }

  const outcomes = await page.evaluate(() => {
    const dispatch = (target: EventTarget, type: string, properties: Record<string, unknown> = {}) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      for (const [key, value] of Object.entries(properties)) Object.defineProperty(event, key, { configurable: true, value })
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    const pswp = document.createElement('div')
    pswp.className = 'pswp'
    const image = document.createElement('img')
    pswp.append(image)
    document.body.append(pswp)

    const outcome = {
      rootTouchAction: getComputedStyle(document.documentElement).touchAction,
      firstFinger: dispatch(document, 'touchstart', { touches: [{}] }),
      gestureStart: dispatch(document, 'gesturestart'),
      secondFinger: dispatch(document, 'touchstart', { touches: [{}, {}] }),
      multiTouch: dispatch(document, 'touchmove', { touches: [{}, {}] }),
      gestureChange: dispatch(document, 'gesturechange'),
      lastFinger: dispatch(document, 'touchend', { touches: [{}] }),
      singleTouch: dispatch(document, 'touchmove', { touches: [{}] }),
      finalFinger: dispatch(document, 'touchend', { touches: [] }),
      ctrlWheel: dispatch(document, 'wheel', { ctrlKey: true }),
      metaWheel: dispatch(document, 'wheel', { metaKey: true }),
      ordinaryWheel: dispatch(document, 'wheel', { ctrlKey: false, metaKey: false }),
      photoSwipeTouchStart: dispatch(image, 'touchstart', { touches: [{}] }),
      photoSwipeGesture: dispatch(image, 'gesturestart'),
      photoSwipeTouchEnd: dispatch(image, 'touchend', { touches: [] }),
    }
    pswp.remove()
    return outcome
  })

  expect(pinchScale).toBe(1)
  expect(outcomes).toEqual({
    rootTouchAction: 'pan-x pan-y',
    firstFinger: false,
    gestureStart: true,
    secondFinger: false,
    multiTouch: true,
    gestureChange: true,
    lastFinger: false,
    singleTouch: false,
    finalFinger: false,
    ctrlWheel: true,
    metaWheel: true,
    ordinaryWheel: false,
    photoSwipeTouchStart: false,
    photoSwipeGesture: false,
    photoSwipeTouchEnd: false,
  })
})

test('ordinary launch opens the feed and only a long absence resets navigation', async ({ page }) => {
  const feed = page.locator('[data-navigation-surface="feed"]')
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  const button = (name: string) => nav.getByRole('button', { name, exact: true })
  await page.goto('/e2e/selected-family-app.harness.html?savedTab=family&albums=8')
  await expect(feed).toBeVisible()
  await button('Альбомы').click()
  const albums = page.locator('[data-navigation-surface="albums"]')
  await expect(albums).toBeVisible()
  const away = (seconds: number) => page.evaluate(duration => {
    const now = Date.now
    try {
      Date.now = () => now() - duration * 1000
      window.dispatchEvent(new Event('pagehide'))
    } finally { Date.now = now }
    window.dispatchEvent(new Event('pageshow'))
  }, seconds)
  await away(10)
  await expect(albums).toBeVisible()
  await away(300)
  await expect(feed).toBeVisible()
  await button('Семья').click()
  await page.locator('[data-navigation-surface="family"]').getByRole('button', { name: 'Настройки', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Настройки' })
  await expect(settings).toBeVisible()
  await away(301)
  await expect(settings).toBeHidden()
  await expect(feed).toBeVisible()
  await button('Альбомы').click()
  await albums.getByRole('button', { name: 'Создать альбом', exact: true }).click()
  await page.getByRole('button', { name: /Свободный альбом/ }).click()
  const title = page.getByLabel('Название альбома')
  await title.fill('Семейная поездка')
  await away(301)
  await expect(title).toBeVisible()
  await expect(title).toHaveValue('Семейная поездка')
  await page.goto('/e2e/selected-family-app.harness.html?savedTab=gifts')
  await expect(feed).toBeVisible()
})

test('production App confirms a cold hub family before loading and keeps its avatar on first selection', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?hubFirst&onlyOneFamily&homeDelay=450&avatarDelay=180&welcomeFirst')
  const welcome = page.getByRole('button', { name: 'Продолжить' })
  const card = page.locator('.family-hub-card').filter({ hasText: 'Семья Алисы' })
  await expect(welcome).toBeVisible()
  await welcome.click()
  await expect(card).toBeVisible()
  await expect(card.locator('[data-slot="child-avatar-loading"]')).toBeVisible()
  expect(await avatarRequestCount(page)).toBe(0)
  await expect(card.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const readyUrl = await card.locator('[data-slot="child-avatar-image"]').getAttribute('src')
  const requestsBeforeSelection = await avatarRequestCount(page)
  await card.click()
  const feedAvatar = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header [data-slot="child-avatar-image"]')
  await expect(feedAvatar).toBeVisible()
  await expect(feedAvatar).toHaveAttribute('src', readyUrl ?? '')
  expect(requestsBeforeSelection).toBe(1)
  expect(await avatarRequestCount(page)).toBe(requestsBeforeSelection)
  const timeline = await page.evaluate(() => (window as typeof window & { __selectedFamilyAvatarTimeline?: Array<{ stage: string; at: number; cacheHit?: boolean; duration?: number }> }).__selectedFamilyAvatarTimeline ?? [])
  expect(timeline.findIndex((item) => item.stage === 'rights:data:home')).toBeLessThan(timeline.findIndex((item) => item.stage === 'fetch:start'))
  expect(await isChildBlobLive(page, readyUrl ?? '')).toBe(true)
})

test('production App remains usable with a delayed cold child avatar', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?avatarDelay=1400')
  await startProductionFeed(page)
  const header = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')
  await expect(header.locator('[data-slot="child-avatar-loading"]')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Семья', exact: true })).toBeVisible()
  const loadingGeometry = await headerGeometry(page, '[data-navigation-surface="feed"] .ui-v2-child-header')
  await expect(header.locator('[data-slot="child-avatar-image"]')).toBeVisible({ timeout: 5000 })
  expect(await headerGeometry(page, '[data-navigation-surface="feed"] .ui-v2-child-header')).toEqual(loadingGeometry)
  const timeline = await page.evaluate(() => (window as typeof window & { __selectedFamilyAvatarTimeline?: Array<{ stage: string; at: number; cacheHit?: boolean; duration?: number }> }).__selectedFamilyAvatarTimeline ?? [])
  const fetchStart = timeline.find((item) => item.stage === 'fetch:start')?.at
  const fetchReady = timeline.find((item) => item.stage === 'fetch:ready')?.at
  const decodeReady = timeline.find((item) => item.stage === 'decode:ready')?.at
  const idbReady = timeline.find((item) => item.stage === 'idb:image:ready')
  console.log(`cold avatar stage durations (ms): rights=${timeline.find((item) => item.stage === 'rights:data:home')?.duration?.toFixed(1) ?? 'n/a'}, idb=${idbReady?.duration?.toFixed(1) ?? 'n/a'} (hit=${idbReady?.cacheHit ?? 'n/a'}), network=${fetchStart !== undefined && fetchReady !== undefined ? Math.round(fetchReady - fetchStart) : 'n/a'}, decode=${timeline.find((item) => item.stage === 'decode:start')?.at !== undefined && decodeReady !== undefined ? Math.round(decodeReady - timeline.find((item) => item.stage === 'decode:start')!.at) : 'n/a'}`)
})

test('production App uses the saved private child photo while a refresh is delayed', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?cached&avatarDelay=1400')
  await startProductionFeed(page)
  const header = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')
  await expect(header.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const url = await header.locator('[data-slot="child-avatar-image"]').getAttribute('src')
  const requests = await avatarRequestCount(page)
  const timeline = await page.evaluate(() => (window as typeof window & { __selectedFamilyAvatarTimeline?: Array<{ stage: string; at: number; cacheHit?: boolean; duration?: number }> }).__selectedFamilyAvatarTimeline ?? [])
  expect(requests).toBe(0)
  expect(timeline.some((item) => item.stage === 'decode:ready')).toBe(true)
  expect(timeline.some((item) => item.stage === 'fetch:ready')).toBe(false)
  const fetchStart = timeline.find((item) => item.stage === 'fetch:start')?.at
  const idbReady = timeline.find((item) => item.stage === 'idb:image:ready')
  const decodeReady = timeline.find((item) => item.stage === 'decode:ready')?.at
  expect(idbReady?.cacheHit).toBe(true)
  expect(decodeReady).toBeDefined()
  if (fetchStart !== undefined) expect(decodeReady!).toBeLessThan(fetchStart)
  console.log(`cached avatar stage durations (ms): rights=${timeline.find((item) => item.stage === 'rights:data:home')?.duration?.toFixed(1) ?? 'n/a'}, idb=${idbReady?.duration?.toFixed(1) ?? 'n/a'} (hit=${idbReady?.cacheHit ?? 'n/a'}), decode=${timeline.find((item) => item.stage === 'decode:start')?.at !== undefined && decodeReady !== undefined ? Math.round(decodeReady - timeline.find((item) => item.stage === 'decode:start')!.at) : 'n/a'}, network=${fetchStart === undefined ? 'avoided for immutable child resource' : 'unexpected'} (delay configured=1400 ms)`)
  await expect(header.locator('[data-slot="child-avatar-image"]')).toHaveAttribute('src', url ?? '')
})

test('production App drops the previous avatar across family and account changes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?avatarDelay=500')
  await startProductionFeed(page)
  const original = page.locator('[data-navigation-surface="feed"] [data-slot="child-avatar-image"]')
  await expect(original).toBeVisible()
  const firstUrl = await original.getAttribute('src')

  await chooseFeedAction(page, 'Мои семьи')
  await expect(page.getByRole('heading', { name: 'Мои семьи' })).toBeVisible()
  await page.getByRole('button', { name: /Семья Миши, Миша/ }).click()
  const secondHeader = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')
  await expect(secondHeader.locator('[data-slot="child-avatar-loading"]')).toBeVisible()
  await expect(secondHeader.locator('[data-slot="child-avatar-image"]')).toHaveCount(0)
  expect(await isChildBlobLive(page, firstUrl ?? '')).toBe(false)
  await expect(secondHeader.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const secondUrl = await secondHeader.locator('[data-slot="child-avatar-image"]').getAttribute('src')
  expect(secondUrl).not.toBe(firstUrl)

  await page.evaluate(() => (window as typeof window & { __selectedFamilyChangeAccount?: () => void }).__selectedFamilyChangeAccount?.())
  await startProductionFeed(page)
  await expect(page.locator('[data-navigation-surface="feed"] .ui-v2-child-header [data-slot="child-avatar-loading"]')).toBeVisible()
  await expect(page.locator('[data-navigation-surface="feed"] .ui-v2-child-header [data-slot="child-avatar-image"]')).toHaveCount(0)
  expect(await isChildBlobLive(page, secondUrl ?? '')).toBe(false)
  await expect(page.locator('[data-navigation-surface="feed"] .ui-v2-child-header [data-slot="child-avatar-image"]')).toBeVisible()
  expect(await page.locator('[data-navigation-surface="feed"] [data-slot="child-avatar-image"]').getAttribute('src')).not.toBe(secondUrl)
})

test('production App replaces, recrops, removes and revokes only the current child avatar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/e2e/selected-family-app.harness.html?avatarDelay=350')
  await startProductionFeed(page)
  const feedHeader = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')
  await expect(feedHeader.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const firstUrl = await feedHeader.locator('[data-slot="child-avatar-image"]').getAttribute('src')
  const requestsBefore = await avatarRequestCount(page)
  const replacementId = 'aaa00000-0000-4000-8000-000000000013'
  await page.evaluate(({ replacementId }) => {
    const win = window as typeof window & { __selectedFamilyUpdateAvatar?: (mediaId: string | null, crop: { x: number; y: number; width: number; height: number } | null) => void }
    win.__selectedFamilyUpdateAvatar?.(replacementId, { x: 0.2, y: 0.1, width: 0.6, height: 0.7 })
  }, { replacementId })
  await expect(feedHeader.locator('[data-slot="child-avatar-loading"]')).toBeVisible()
  await expect(feedHeader.locator('[data-slot="child-avatar-image"]')).toHaveCount(0)
  await expect(feedHeader.locator('[data-slot="child-avatar-image"]')).toBeVisible()
  const replacementUrl = await feedHeader.locator('[data-slot="child-avatar-image"]').getAttribute('src')
  const replacementImage = feedHeader.locator('[data-slot="child-avatar-image"]')
  expect(Number.parseFloat(await replacementImage.evaluate((image) => (image as HTMLImageElement).style.left))).toBeCloseTo(-33.3333, 2)
  expect(replacementUrl).not.toBe(firstUrl)
  expect(await avatarRequestCount(page)).toBe(requestsBefore + 1)

  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  const familyImage = page.locator('[data-navigation-surface="family"] [data-slot="child-avatar-image"]')
  await expect(familyImage).toBeVisible()
  expect(Number.parseFloat(await familyImage.evaluate((image) => (image as HTMLImageElement).style.left))).toBeCloseTo(-33.3333, 2)
  expect(await familyImage.getAttribute('src')).toBe(replacementUrl)

  await page.evaluate(({ replacementId }) => {
    const win = window as typeof window & { __selectedFamilyUpdateAvatar?: (mediaId: string | null, crop: { x: number; y: number; width: number; height: number } | null) => void }
    win.__selectedFamilyUpdateAvatar?.(replacementId, { x: 0.1, y: 0.15, width: 0.8, height: 0.75 })
  }, { replacementId })
  await expect.poll(() => familyImage.evaluate((image) => Number.parseFloat((image as HTMLImageElement).style.left))).toBeCloseTo(-12.5, 2)
  const requestCountAfterCrop = await avatarRequestCount(page)
  await expect(familyImage).toHaveAttribute('src', replacementUrl ?? '')
  expect(requestCountAfterCrop).toBe(requestsBefore + 1)

  await page.evaluate(() => {
    const win = window as typeof window & { __selectedFamilyUpdateAvatar?: (mediaId: string | null, crop: { x: number; y: number; width: number; height: number } | null) => void }
    win.__selectedFamilyUpdateAvatar?.(null, null)
  })
  await expect(page.locator('[data-navigation-surface="family"] [data-slot="child-avatar-loading"]')).toHaveCount(0)
  await expect(page.locator('[data-navigation-surface="family"] [data-slot="child-avatar-image"]')).toHaveCount(0)
  await expect(page.locator('[data-navigation-surface="family"] .ui-v2-child-avatar [data-slot="avatar-letter"]')).toBeVisible()
  expect(await isChildBlobLive(page, replacementUrl ?? '')).toBe(false)

  await page.evaluate(({ replacementId }) => {
    const win = window as typeof window & { __selectedFamilyUpdateAvatar?: (mediaId: string | null, crop: { x: number; y: number; width: number; height: number } | null) => void }
    win.__selectedFamilyUpdateAvatar?.(replacementId, null)
  }, { replacementId })
  await expect(page.locator('[data-navigation-surface="family"] [data-slot="child-avatar-image"]')).toBeVisible()
  const authorizedUrl = await page.locator('[data-navigation-surface="family"] [data-slot="child-avatar-image"]').getAttribute('src')
  await page.evaluate(() => (window as typeof window & { __selectedFamilyRevokeAccess?: () => void }).__selectedFamilyRevokeAccess?.())
  await expect(page.locator('[data-navigation-surface="family"] .ui-v2-child-header')).toHaveCount(0)
  expect(await isChildBlobLive(page, authorizedUrl ?? '')).toBe(false)
})

async function avatarRequestCount(page: import('@playwright/test').Page) {
  return page.evaluate(() => (window as typeof window & { __selectedFamilyAvatarRequests?: number[] }).__selectedFamilyAvatarRequests?.length ?? 0)
}

async function rawRequestPaths(page: import('@playwright/test').Page) {
  return page.evaluate(() => (window as typeof window & { __selectedFamilyRawPaths?: string[] }).__selectedFamilyRawPaths ?? [])
}

async function startProductionFeed(page: import('@playwright/test').Page) {
  const welcome = page.getByRole('button', { name: 'Продолжить' })
  const feed = page.locator('[data-navigation-surface="feed"] .ui-v2-child-header')
  await expect(welcome.or(feed).first()).toBeVisible()
  if (await welcome.isVisible()) await welcome.click()
  await expect(feed).toBeVisible()
}

async function avatarDecodeCount(page: import('@playwright/test').Page, src?: string) {
  // The harness records HTMLImageElement.decode for all photos, including feed entries.
  return page.evaluate((url) => (window as typeof window & { __selectedFamilyAvatarTimeline?: Array<{ stage: string; url?: string }> })
    .__selectedFamilyAvatarTimeline?.filter((item) => item.stage === 'decode:ready' && (!url || item.url === url)).length ?? 0, src)
}

async function liveChildBlobCount(page: import('@playwright/test').Page) {
  return page.evaluate(() => (window as typeof window & { __selectedFamilyLiveBlobCount?: () => number }).__selectedFamilyLiveBlobCount?.() ?? 0)
}

async function isChildBlobLive(page: import('@playwright/test').Page, url: string) {
  return page.evaluate((candidate) => (window as typeof window & { __selectedFamilyIsBlobLive?: (url: string) => boolean }).__selectedFamilyIsBlobLive?.(candidate) ?? false, url)
}

async function chooseFeedAction(page: import('@playwright/test').Page, name: string) {
  await page.getByRole('button', { name: 'Меню memoLy' }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

async function headerGeometry(page: import('@playwright/test').Page, selector: string) {
  return page.locator(selector).evaluate((header) => {
    const rect = (element: Element | null) => {
      if (!element) return null
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }
    return {
      header: rect(header),
      avatar: rect(header.querySelector('.ui-v2-child-avatar')),
      name: rect(header.querySelector('.ui-v2-child-name')),
      age: rect(header.querySelector('.ui-v2-child-subtitle')),
      settings: rect(header.querySelector('.ui-v2-settings')),
    }
  })
}
test('feed and family navigation expose working controls', async ({ page }) => {
  await page.goto('/e2e/memoly-v4.harness.html')
  await expect(page.locator('.memory-card').first()).toBeVisible()
  await chooseFeedAction(page, 'Настройки')
  await expect(page.locator('.ml-settings-sheet[data-view="menu"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.goto('/e2e/memoly-v4.harness.html?family=1&role=owner')
  await expect(page.locator('.family-screen')).toBeVisible()
  await expect(page.locator('.family-invite-btn')).toBeVisible()
})

test('feed photo and free album retain their visual anchors through app navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/selected-family-app.harness.html?albums=6&feedPhotos')
  await startProductionFeed(page)

  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  const feed = page.locator('[data-navigation-surface="feed"]')
  const card = feed.locator('article[data-memory-id]').filter({ hasText: 'Синтетическая работа 2' })
  const photo = card.getByRole('button', { name: 'Открыть фото', exact: true }).locator('img')
  const imageReady = (image: HTMLImageElement) => image.complete && image.naturalWidth > 0
  await photo.scrollIntoViewIfNeeded()
  await expect.poll(() => photo.evaluate(imageReady)).toBe(true)
  const anchorTop = await photo.evaluate((image) => image.getBoundingClientRect().top)
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  const memoryId = await card.getAttribute('data-memory-id')
  expect(memoryId).toBeTruthy()

  await nav.getByRole('button', { name: 'Семья', exact: true }).click()
  await page.locator('[data-navigation-surface="family"]').getByRole('button', { name: 'Настройки', exact: true }).click()
  await expect(page.locator('.ml-settings-sheet[data-view="menu"]')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.ml-settings-sheet[data-view="menu"]')).toBeHidden()
  await nav.getByRole('button', { name: 'Альбомы', exact: true }).click()

  type AlbumFixtureWindow = Window & { __albumsHoldPageReads: () => void; __albumsReleasePageReads: () => void }
  const albums = page.locator('[data-navigation-surface="albums"]')
  const album = albums.getByRole('button', { name: /У бабушки/ })
  const gallery = albums.getByRole('group', { name: 'Фотографии альбома', exact: true })
  const first = gallery.getByRole('button', { name: 'Открыть фото 1', exact: true }).locator('img')
  const second = gallery.getByRole('button', { name: 'Открыть фото 2', exact: true }).locator('img')
  await album.waitFor({ state: 'visible' })
  await page.evaluate(() => (window as unknown as AlbumFixtureWindow).__albumsHoldPageReads())
  let pending: Awaited<ReturnType<typeof first.boundingBox>>
  try {
    await album.click()
    const placeholder = albums.getByRole('status', { name: 'Загружаем фотографии…', exact: true })
    await expect(placeholder).toBeVisible()
    pending = await placeholder.boundingBox()
    expect(pending?.height).toBeGreaterThan(0)
  } finally {
    await page.evaluate(() => (window as unknown as AlbumFixtureWindow).__albumsReleasePageReads())
  }

  await expect.poll(() => first.evaluate(imageReady)).toBe(true)
  await expect.poll(() => second.evaluate(imageReady)).toBe(true)
  const loaded = await first.boundingBox()
  expect(loaded).not.toBeNull()
  expect(Math.abs(loaded!.y - pending!.y)).toBeLessThanOrEqual(2)
  expect(Math.abs(loaded!.height - pending!.height)).toBeLessThanOrEqual(2)

  await albums.getByRole('button', { name: '‹ Альбомы', exact: true }).click()
  await album.waitFor({ state: 'visible' })
  await page.evaluate(() => (window as unknown as AlbumFixtureWindow).__albumsHoldPageReads())
  try {
    await album.click()
    await expect.poll(() => first.evaluate(imageReady)).toBe(true)
    await expect.poll(() => second.evaluate(imageReady)).toBe(true)
  } finally {
    await page.evaluate(() => (window as unknown as AlbumFixtureWindow).__albumsReleasePageReads())
  }

  const returned = await page.evaluateHandle((id) => {
    const state: { frame: { ready: boolean; top: number | null } | null } = { frame: null }
    const sample = () => {
      const surface = document.querySelector<HTMLElement>('[data-navigation-surface="feed"]')
      if (!surface || surface.hidden) {
        requestAnimationFrame(sample)
        return
      }
      const image = surface.querySelector<HTMLImageElement>(`article[data-memory-id="${id}"] button[aria-label="Открыть фото"] img`)
      const bounds = image?.getBoundingClientRect()
      state.frame = { ready: Boolean(image?.complete && image.naturalWidth > 0 && bounds?.height), top: bounds?.top ?? null }
    }
    requestAnimationFrame(sample)
    return state
  }, memoryId)
  try {
    await nav.getByRole('button', { name: 'Лента', exact: true }).click()
    await expect.poll(() => returned.evaluate(({ frame }) => frame)).not.toBeNull()
    const frame = await returned.evaluate(({ frame }) => frame!)
    expect(frame.ready).toBe(true)
    expect(frame.top).not.toBeNull()
    expect(Math.abs(frame.top! - anchorTop)).toBeLessThanOrEqual(2)
  } finally {
    await returned.dispose()
  }
})

test('returning to Albums restores the previous scroll without resetting to the top', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 })
  await page.goto('/e2e/selected-family-app.harness.html?channelMemory&albums=80')
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  const albums = page.locator('[data-navigation-surface="albums"]:visible')
  await nav.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await albums.getByRole('button', { name: /Мастерская/ }).click()
  await expect(albums.getByRole('heading', { name: 'Мастерская' })).toBeVisible()
  await expect(albums.locator('[data-album-tile]').first()).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, 700))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(700)

  await nav.getByRole('button', { name: 'Лента', exact: true }).click()
  await expect(page.locator('[data-navigation-surface="feed"]:visible')).toBeVisible()
  await page.evaluate(() => {
    const scrollTo = window.scrollTo.bind(window)
    const albumScrollPositions: number[] = []
    Object.assign(window, { albumScrollPositions })
    window.scrollTo = (x?: number | ScrollToOptions, y?: number) => {
      if (typeof x === 'number') scrollTo(x, y ?? 0)
      else scrollTo(x)
      albumScrollPositions.push(window.scrollY)
    }
  })

  await nav.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await expect(albums.getByRole('heading', { name: 'Мастерская' })).toBeVisible()
  const restored = await page.evaluate(() => ({
    position: window.scrollY,
    steps: (window as Window & { albumScrollPositions?: number[] }).albumScrollPositions,
  }))
  expect(restored).toEqual({ position: 700, steps: [700] })
})

test('add sheet traps focus and closes with Escape or browser Back', async ({ page }) => {
  await page.goto('/e2e/memoly-v4.harness.html')
  const opener = page.getByRole('button', { name: 'Добавить' })
  await opener.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  const firstControl = dialog.locator('button:visible').first()
  const lastControl = dialog.locator('button:visible').last()
  await lastControl.focus()
  await page.keyboard.press('Tab')
  await expect(firstControl).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(lastControl).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()

  await opener.click()
  await expect(dialog).toBeVisible()
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.memory-card').first()).toBeVisible()
})

test('viewer can open an attributed publication, navigate attachments and return to the feed', async ({ page }) => {
  await page.goto('/e2e/memoly-v4.harness.html?attribution&role=viewer')
  const cards = page.locator('.memory-card')
  await expect(cards).toHaveCount(6)
  const channelCard = cards.nth(0)
  await expect(channelCard.locator('.author-name')).not.toBeEmpty()
  await expect(channelCard.locator('.publication-channel-avatar img')).toBeVisible()
  const fallbackCard = cards.nth(3)
  await expect(fallbackCard.locator('.publication-channel-avatar img')).toBeVisible()
  const memberCard = cards.nth(1)
  await expect(memberCard.locator('.author-avatar img')).toBeVisible()
  await channelCard.locator('[data-carousel-position="1"] button').click()
  const viewer = page.locator('[data-mixed-viewer]')
  await expect(viewer).toBeVisible()
  await expect(viewer.locator('.memoly-viewer-author')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(viewer.locator('.memoly-viewer-count')).toContainText('2')
  await page.keyboard.press('ArrowLeft')
  await expect(viewer.locator('.memoly-viewer-count')).toContainText('1')
  await viewer.getByRole('button', { name: 'Закрыть просмотр' }).click()
  await expect(viewer).toHaveCount(0)
  await expect(channelCard).toBeVisible()
  await fallbackCard.locator('[data-carousel-position="1"] button').click()
  await expect(page.locator('[data-mixed-viewer] .memoly-viewer-author')).toBeVisible()
  await page.locator('[data-mixed-viewer]').getByRole('button', { name: 'Закрыть просмотр' }).click()
  await memberCard.locator('[data-carousel-position="1"] button').click()
  await expect(page.locator('[data-mixed-viewer] .memoly-viewer-author')).toBeVisible()
  await page.locator('[data-mixed-viewer]').getByRole('button', { name: 'Закрыть просмотр' }).click()
})
test('family screen exposes actions allowed by each membership role', async ({ page }) => {
  for (const role of ['owner', 'full', 'viewer'] as const) {
    await page.goto('/e2e/memoly-v4.harness.html?family=1&role=' + role)
    await expect(page.locator('.family-screen')).toBeVisible()
    await expect(page.locator('.family-member-row')).toHaveCount(2)
    const canWrite = role !== 'viewer'
    await expect(page.locator('.family-invite-btn')).toHaveCount(canWrite ? 1 : 0)
    if (canWrite) await expect(page.locator('nav').getByRole('button', { name: 'Добавить' })).toBeVisible()
    else await expect(page.getByRole('img', { name: 'Режим просмотра' })).toBeVisible()
    if (role === 'full') await expect(page.locator('.family-leave-action')).toBeVisible()
  }
})
test('photo-only album uses the unified viewer and navigates its loaded slides', async ({ page }) => {
  await page.goto('/e2e/memoly-v4.harness.html')
  const album = page.locator('.memory-card').nth(3)
  await album.scrollIntoViewIfNeeded()
  await album.getByRole('button', { name: 'Открыть фото' }).click()
  const viewer = page.locator('[data-mixed-viewer]')
  await expect(viewer).toBeVisible()
  const thumbnails = viewer.locator('.memoly-viewer-thumbnails button')
  await expect(thumbnails).toHaveCount(3)
  await expect(viewer.locator('.memoly-viewer-caption')).toBeVisible()
  await expect.poll(() => thumbnails.locator('img').evaluateAll((images) => images.every((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0))).toBe(true)
  await thumbnails.nth(1).click()
  await expect(thumbnails.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(viewer.getByText('2 / 3')).toBeVisible()
  const activeSlide = viewer.locator('.memoly-mixed-viewer-slide[data-carousel-active="true"]')
  await expect(activeSlide).toHaveCount(1)
  await expect.poll(() => activeSlide.locator('img').evaluate((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0 && image.getBoundingClientRect().width > 0)).toBe(true)
})
test('Cinema invitation access fits a single row and switches by pointer and keyboard', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/e2e/selected-family-app.harness.html?feedPhotos&invitationPhotos&cinemaDemo=1')
  await page.getByRole('button', { name: 'Семья', exact: true }).click()
  await page.getByRole('button', { name: 'Пригласить родственника', exact: true }).click()
  const group = page.getByRole('radiogroup', { name: 'Доступ' })
  const viewer = group.getByRole('radio', { name: 'Просмотр', exact: true })
  const full = group.getByRole('radio', { name: 'Полный доступ', exact: true })
  const checkChoice = async (title: string) => {
    await expect(group.getByRole('radio', { checked: true })).toHaveAccessibleName(title)
    const selected = group.getByText(title, { exact: true })
    await expect(selected).toHaveCSS('background-color', await cinemaColor(page, '--cinema-primary'))
    await expect(selected).toHaveCSS('color', await cinemaColor(page, '--cinema-on-primary'))
  }
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await checkChoice('Просмотр')
    const left = await full.boundingBox()
    const right = await viewer.boundingBox()
    expect(left!.height).toBeGreaterThanOrEqual(44)
    expect(right!.height).toEqual(left!.height)
    expect(left!.y).toEqual(right!.y)
    expect(right!.x + right!.width).toBeLessThanOrEqual(width)
    for (const title of ['Полный доступ', 'Просмотр']) {
      const label = group.getByText(title, { exact: true })
      expect(await label.evaluate(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return range.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth
      })).toBe(true)
    }
    await page.screenshot({ path: testInfo.outputPath(`invite-viewer-${width}.png`) })
    await full.click()
    await checkChoice('Полный доступ')
    await page.screenshot({ path: testInfo.outputPath(`invite-full-${width}.png`) })
    await page.keyboard.press('ArrowRight')
    await expect(viewer).toBeFocused()
    await checkChoice('Просмотр')
  }
})

test('Cinema family keeps public sharing separate and opens the owner photo picker from the portrait', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/memoly-v4.harness.html?family=1&role=owner')
  const invite = page.getByRole('button', { name: 'Пригласить родственника', exact: true })
  await expect(invite).toBeVisible()
  await expect(invite.locator('+ button')).toContainText('Поделиться ботом')
  await page.screenshot({ path: testInfo.outputPath('family-owner.png'), fullPage: true })
  await page.getByRole('button', { name: 'Открыть участника: Папа' }).click()
  const portrait = page.getByRole('button', { name: 'Выбрать новое фото профиля' })
  await expect(portrait).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('family-profile.png'), fullPage: true })
  const picker = page.waitForEvent('filechooser')
  await portrait.click()
  await (await picker).setFiles([])
  await page.goto('/e2e/memoly-v4.harness.html?family=1&role=viewer')
  await expect(page.getByRole('button', { name: /Поделиться ботом/ })).toBeVisible()
  await expect(invite).toHaveCount(0)
  await page.getByRole('button', { name: 'Открыть участника: Дедушка' }).click()
  await expect(page.getByRole('heading', { name: 'Дедушка' })).toBeVisible()
  await expect(portrait).toHaveCount(0)
  await expect(page.locator('input[type=file]')).toHaveCount(0)
})

test('Cinema opens a circular child portrait from the feed at every screen size', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/selected-family-app.harness.html?feedPhotos&invitationPhotos&cinemaDemo=1')
  await page.getByRole('button', { name: 'Редактировать профиль ребёнка: Алиса' }).click()
  const photo = page.getByRole('img', { name: 'Текущий аватар ребёнка' })
  await expect(photo).toBeVisible()
  await photo.evaluate((img: HTMLImageElement) => img.decode())
  for (const width of [390, 320, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    const box = await photo.boundingBox()
    expect(box!.height).toBeCloseTo(box!.width)
    await expect(photo).toHaveCSS('border-radius', '50%')
    await expect(photo).toHaveCSS('object-fit', 'cover')
    await page.screenshot({ path: testInfo.outputPath(`child-portrait-${width}.png`) })
  }
})

test('owner family child card opens the editor directly with separate avatar actions', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/memoly-v4.harness.html?family=1&role=owner')
  await page.getByRole('button', { name: /Редактировать профиль ребёнка: Алиса/ }).click()
  await expect(page.locator('[data-slot="child-profile-editor"]')).toBeVisible()
  await expect(page.locator('.child-profile')).toHaveCount(0)
  await expect(page.getByLabel('Имя ребёнка')).toHaveValue('Алиса')
  await expect(page.getByLabel('Дата рождения')).toHaveValue('2024-01-17')
  await expect(page.getByRole('radio', { name: /Девочка/ })).toBeChecked()
  await expect(page.getByText('Имя в семье', { exact: true })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('family-child-editor.png'), fullPage: true })
  await page.getByRole('button', { name: 'Изменить кадр' }).click()
  const cropper = page.getByRole('dialog', { name: 'Редактирование фотографии' })
  await expect(cropper).toBeVisible()
  await expect(cropper.getByRole('slider', { name: 'Масштаб' })).toBeEnabled()
  await cropper.getByRole('button', { name: 'Отмена' }).click()
  await page.locator('#child-avatar').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/R8kAAAAASUVORK5CYII=', 'base64') })
  await expect(cropper).toBeVisible()
  await cropper.getByRole('button', { name: 'Отмена' }).click()
  await expect(page.locator('[data-slot="child-profile-editor"]')).toBeVisible()
  await page.getByRole('button', { name: 'Назад к семье' }).click()
  await page.getByRole('button', { name: 'Открыть участника: Папа' }).click()
  await expect(page.getByText('Имя в семье', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Имя профиля')).toBeVisible()
})
test('nonowner family child card stays static and its family alias remains visible', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/memoly-v4.harness.html?family=1&role=viewer')
  await expect(page.getByRole('button', { name: /Редактировать профиль ребёнка/ })).toHaveCount(0)
  await expect(page.locator('[data-child-header-mode="family"] .ui-v2-child-identity')).toHaveCount(1)
  await expect(page.locator('[data-slot="child-profile-editor"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Открыть участника: Дедушка' }).click()
  await expect(page.getByRole('heading', { name: 'Имя в семье' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Имя в семье' })).toHaveValue('Дедушка')
})

async function visibleTextCount(page: import('@playwright/test').Page, text: string) {
  return page.evaluate((text) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let visible = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.includes(text)) continue
      const element = node.parentElement
      if (!element) continue
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      const clipped = rect.width <= 1 || rect.height <= 1 || style.visibility === 'hidden' || element.closest('.sr-only')
      const onScreen = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
      if (!clipped && onScreen && element.checkVisibility()) visible += 1
    }
    return visible
  }, text)
}

test('Cinema settings apply a local account accent independently of avatar colors', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/e2e/selected-family-app.harness.html?albums=6&feedPhotos')
  await startProductionFeed(page)
  await chooseFeedAction(page, 'Настройки')
  const sheet = page.getByRole('dialog', { name: 'Настройки' })
  await expect(sheet).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('family-settings.png'), animations: 'disabled' })
  await expect(sheet.getByText(/Оформление|Помощь и приватность|Поделиться ботом/)).toHaveCount(0)
  await expect(sheet.getByText(/только в этом браузере/i)).toBeVisible()
  const colors = sheet.getByRole('group', { name: 'Цвет акцента' })
  await expect(colors.getByRole('radio')).toHaveCount(5)
  const html = page.locator('html')
  for (const [label, value] of Object.entries({ Оранжевый: 'orange', Розовый: 'pink', Зелёный: 'green', Синий: 'blue', Голубой: 'cyan' })) {
    const option = colors.getByRole('radio', { name: label })
    await option.check()
    await expect(colors.getByText(label, { exact: true })).toBeVisible()
    await expect(option).toBeChecked()
    await expect(html).toHaveAttribute('data-cinema-accent', value)
    await expect(html).toHaveAttribute('data-memoly-theme', 'lavender')
    expect(await cinemaColor(page, '--cinema-primary')).toBe(await cinemaColor(page, '--cinema-' + value))
  }
  await page.reload()
  await expect(html).toHaveAttribute('data-cinema-accent', 'cyan')
  await page.evaluate(() => (window as typeof window & { __selectedFamilyChangeAccount: () => void }).__selectedFamilyChangeAccount())
  await expect(html).toHaveAttribute('data-cinema-accent', 'orange')
})

test('mobile glass navigation can return to classic from Settings', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 740 })
  await page.addInitScript(() => {
    const blobUniforms = new WeakSet<WebGLUniformLocation>()
    const prototype = WebGLRenderingContext.prototype
    const getUniformLocation = prototype.getUniformLocation
    const uniform4fv = prototype.uniform4fv
    prototype.getUniformLocation = function (program, name) {
      const location = getUniformLocation.call(this, program, name)
      if (location && name === 'uBlob') blobUniforms.add(location)
      return location
    }
    prototype.uniform4fv = function (location, values) {
      uniform4fv.call(this, location, values)
      if (!location || !blobUniforms.has(location) || !(values instanceof Float32Array) || !(this.canvas instanceof HTMLCanvasElement)) return
      const canvas = this.canvas
      const selected = canvas.parentElement?.querySelector<HTMLElement>('[aria-current="page"]')
      if (!selected?.offsetWidth) return
      const target = 14 + selected.offsetLeft + selected.offsetWidth / 2
      const stretched = Math.abs(values[0] - values[4]) > 6
      if (Math.abs(values[0] - target) > 6) canvas.dataset.leftTarget = 'true'
      if (stretched) canvas.dataset.stretched = 'true'
      if (values[11] > 0) canvas.dataset.split = 'true'
      canvas.dataset.aligned = String(Math.abs(values[0] - target) < 2 && !stretched)
    }
  })
  await page.goto('/e2e/selected-family-app.harness.html?albums=6&feedPhotos&channelMemory')
  const navigation = page.getByTestId('bottom-navigation').filter({ visible: true })
  const canvas = navigation.locator('.nimbus-water')
  const currentTab = navigation.locator('[aria-current="page"]')
  await expect(navigation).toHaveAttribute('data-nav-style', 'glass')
  await expect(currentTab).toHaveText('Лента')
  await expect(canvas).toBeVisible()
  await expect(canvas).toHaveAttribute('data-aligned', 'true')

  const bar = navigation.locator('.astryx-nav-list')
  const items = bar.locator('[data-liquid-nav-item]')
  await expect(items).toHaveCount(5)
  await expect(items.nth(2)).toHaveAccessibleName('Добавить')
  const positions = await items.evaluateAll(buttons => buttons.map(button => {
    const rect = button.getBoundingClientRect()
    const label = button.querySelector('.nimbus-label')!.getBoundingClientRect()
    return { center: rect.x + rect.width / 2, labelTop: label.top }
  }))
  const bounds = (await bar.boundingBox())!
  const step = positions[1].center - positions[0].center
  for (const [index, item] of positions.entries()) {
    expect(item.center).toBeCloseTo(bounds.x + bounds.width / 2 + (index - 2) * step, 0)
    expect(item.labelTop).toBeCloseTo(positions[2].labelTop, 0)
  }

  await navigation.getByRole('button', { name: 'Семья', exact: true }).click()
  await expect(currentTab).toHaveText('Семья')
  await expect(canvas).toHaveAttribute('data-stretched', 'true')
  await expect(canvas).toHaveAttribute('data-split', 'true')
  await expect(canvas).toHaveAttribute('data-aligned', 'true')
  await page.screenshot({ path: testInfo.outputPath('mobile-nav-glass.png'), animations: 'disabled' })
  await navigation.getByRole('button', { name: 'Добавить', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Добавить воспоминание' })).toBeVisible()
  await expect(page.locator('[data-navigation-surface="family"]')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.locator('[data-navigation-surface="family"]').getByRole('button', { name: 'Настройки', exact: true }).click()
  const styleOptions = page.getByRole('group', { name: 'Нижнее меню' })
  const classic = styleOptions.getByRole('button', { name: 'Классическое' })
  const glass = styleOptions.getByRole('button', { name: 'Стекло' })
  await expect(glass).toHaveAttribute('aria-pressed', 'true')
  await classic.click()
  await expect(classic).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(navigation).toHaveAttribute('data-nav-style', 'classic')
  await expect(canvas).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('mobile-nav-classic.png'), animations: 'disabled' })
  await page.reload()
  await expect(navigation).toHaveAttribute('data-nav-style', 'classic')

  await chooseFeedAction(page, 'Настройки')
  await expect(classic).toHaveAttribute('aria-pressed', 'true')
  await glass.click()
  await page.keyboard.press('Escape')
  await expect(navigation).toHaveAttribute('data-nav-style', 'glass')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await navigation.getByRole('button', { name: 'Альбомы', exact: true }).click()
  await expect(currentTab).toHaveText('Альбомы')
  await expect(canvas).toHaveAttribute('data-aligned', 'true')
  await expect(canvas).not.toHaveAttribute('data-left-target', 'true')
  await page.setViewportSize({ width: 1200, height: 800 })
  await expect(canvas).toHaveCount(0)
})

test('mobile feed applies and clears a family timezone date period', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/e2e/selected-family-app.harness.html?albums=6&feedPhotos')
  await chooseFeedAction(page, 'Даты')
  await expect(page.getByRole('dialog', { name: 'Даты в ленте' })).toBeVisible()
  await page.getByRole('tab', { name: 'День' }).click()
  await expect(page.getByRole('grid', { name: /^[а-яё]+\s+\d{4}$/i })).toBeVisible()
  await page.getByRole('tab', { name: 'Месяц', exact: true }).click()
  await page.getByRole('spinbutton', { name: 'Год' }).fill('2024')
  await page.getByRole('tabpanel', { name: 'Месяц' }).getByRole('combobox', { name: 'Месяц' }).selectOption('12')
  await page.getByRole('button', { name: 'Показать', exact: true }).click()
  await expect(page.getByText('декабрь 2024', { exact: false })).toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const calls = (window as typeof window & { __selectedFamilyMemoryQueries: string[] }).__selectedFamilyMemoryQueries
    return calls.some((path) => path.includes('occurredFrom=2024-11-30T21%3A00%3A00.000Z') && path.includes('occurredBefore=2024-12-31T21%3A00%3A00.000Z'))
  })).toBe(true)
  const photos = page.locator('.feed-section .memory-media-slot')
  await expect(photos).toHaveCount(6)
  const frames = await photos.evaluateAll(slots => slots.map(slot => slot.getBoundingClientRect().toJSON()))
  for (const [index, frame] of frames.entries()) {
    expect(frame.x).toBe(0)
    expect(frame.width).toBe(320)
    expect(frame.height).toBeGreaterThan(0)
    if (index) expect(frame.top).toBeGreaterThanOrEqual(frames[index - 1].bottom)
  }
  await page.getByRole('button', { name: 'Сбросить период дат' }).click()
  await expect(page.locator('.astryx-feed-period')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Меню memoLy' })).toBeVisible()
})

test('mobile glass navigation still follows the selected tab without WebGL', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.addInitScript(() => {
    const prototype = HTMLCanvasElement.prototype
    prototype.getContext = new Proxy(prototype.getContext, {
      apply(target, canvas, args) {
        return args[0] === 'webgl' ? null : Reflect.apply(target, canvas, args)
      },
    })
  })
  await page.goto('/e2e/selected-family-app.harness.html?albums=6&feedPhotos')
  const navigation = page.getByTestId('bottom-navigation').filter({ visible: true })
  const drop = navigation.locator('.nimbus-drop')
  await expect(drop).toBeVisible()
  await navigation.getByRole('button', { name: 'Альбомы', exact: true }).click()
  const current = navigation.locator('[aria-current="page"]')
  await expect(current).toHaveText('Альбомы')
  await expect.poll(async () => {
    const [water, tab] = await Promise.all([drop.boundingBox(), current.boundingBox()])
    return water && tab && Math.abs(water.x + water.width / 2 - tab.x - tab.width / 2) < 2
  }).toBe(true)
  await navigation.getByRole('button', { name: 'Добавить', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Добавить воспоминание' })).toBeVisible()
})

for (const [source, tab] of [['feed', 'Лента'], ['family', 'Семья'], ['albums', 'Альбомы'], ['gifts', 'Вишлист']]) {
  test(`bottom Add sheet dims the open ${source} tab and returns to it`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/e2e/selected-family-app.harness.html?albums=6&feedPhotos&channelMemory')
    const navigation = page.locator('[data-testid="bottom-navigation"]').filter({ visible: true })
    const feed = page.locator('[data-navigation-surface="feed"]')
    await expect(feed.locator('.memory-card').first()).toBeVisible()
    if (source !== 'feed') await navigation.getByRole('button', { name: tab, exact: true }).click()

    const surface = page.locator(`[data-navigation-surface="${source}"]`)
    await expect(surface).toBeVisible()
    if (source === 'feed') await page.evaluate(() => window.scrollTo(0, 180))
    const scrollBeforeOpening = await page.evaluate(() => window.scrollY)
    await navigation.getByRole('button', { name: 'Добавить', exact: true }).click()

    const sheet = page.getByRole('dialog', { name: 'Добавить воспоминание' })
    await expect(sheet).toBeVisible()
    await expect(surface).toBeVisible()
    const backdrop = page.locator('[data-slot="drawer-overlay"][data-state="open"]')
    await expect(backdrop).toBeVisible()
    await expect(backdrop).toHaveCSS('background-color', await cinemaColor(page, '--cinema-scrim'))
    await expect(page.locator('[aria-label="Добавление воспоминания"]')).toBeHidden()
    if (source === 'feed' || source === 'family') {
      await page.screenshot({ path: testInfo.outputPath(`add-sheet-${source}.png`), animations: 'disabled' })
    }
    await expect.poll(() => visibleTextCount(page, 'Добавить воспоминание')).toBe(1)

    if (source === 'family') {
      await sheet.getByRole('button', { name: 'Добавить заметку', exact: true }).click()
      await expect(page.getByRole('textbox', { name: 'Текст заметки' })).toBeVisible()
      await page.getByRole('button', { name: 'Назад', exact: true }).click()
    } else {
      await page.keyboard.press('Escape')
    }
    await expect(sheet).toBeHidden()
    await expect(surface).toBeVisible()
    await expect(navigation.getByRole('button', { name: tab, exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(scrollBeforeOpening)
  })
}

async function expectSheetTransparentSoonAfterClose(page: import('@playwright/test').Page) {
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  // Лист ещё анимируется и смонтирован, но точки, где были оверлей и лист, уже отдают нажатие тому, что под ними.
  expect(await page.evaluate(() => {
    const drawer = document.querySelector('[data-vaul-drawer]')
    if (!drawer || drawer.getAttribute('data-state') !== 'closed') return 'drawer is not in its closing animation'
    const points = [[innerWidth / 2, innerHeight / 3], [innerWidth / 2, innerHeight - 30], [24, innerHeight - 80]]
    const blocked = points.map(([x, y]) => document.elementFromPoint(x, y)).filter((hit) => hit?.closest('[data-vaul-overlay], [data-vaul-drawer]'))
    return blocked.length ? `blocked by ${blocked[0]!.outerHTML.slice(0, 80)}` : 'clear'
  })).toBe('clear')
}

test('a closing bottom sheet does not swallow the next tap', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/selected-family-app.harness.html?albums=6&feedPhotos')
  const navigation = page.locator('[data-testid="bottom-navigation"]').filter({ visible: true })
  await expect(navigation).toBeVisible()
  const install = page.getByRole('button', { name: 'Продолжить без установки' })
  if (await install.isVisible().catch(() => false)) await install.click()
  const feed = page.locator('[data-navigation-surface="feed"]')
  await expect(feed.locator('.memory-card').first()).toBeVisible()

  await navigation.getByRole('button', { name: 'Добавить', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Добавить воспоминание' })).toBeVisible()
  const albumsButton = navigation.locator('[data-nav-position="archive-box"]')
  const albumsBox = await albumsButton.boundingBox()
  if (!albumsBox) throw new Error('missing albums navigation')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
  await page.mouse.click(albumsBox.x + albumsBox.width / 2, albumsBox.y + albumsBox.height / 2)
  await expect(page.locator('[data-navigation-surface="albums"]')).toBeVisible()
  await navigation.getByRole('button', { name: 'Лента', exact: true }).click()
  await expect(feed.locator('.memory-card').first()).toBeVisible()

  await feed.getByRole('button', { name: 'Действия с воспоминанием' }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expectSheetTransparentSoonAfterClose(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await chooseFeedAction(page, 'Настройки')
  await expect(page.locator('.ml-settings-sheet')).toBeVisible()
  await expectSheetTransparentSoonAfterClose(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('postcards • editor keeps the story, exports and validates the exact event link', async ({ page }) => {
  await page.goto('/e2e/postcards.harness.html?id=birthday-1')
  const title = page.getByLabel('Заголовок', { exact: true })
  await title.fill('Пётр-Илья — наше «солнышко»')
  await page.getByLabel('Возраст, по желанию').fill('11')
  const design = page.getByRole('button', { name: 'Дизайн', exact: true })
  const apply = page.getByRole('button', { name: 'Применить дизайн' })
  await design.click()
  const filter = page.getByRole('combobox', { name: 'Серия' })
  const strip = page.getByRole('group', { name: 'Оформление' })
  await expect(filter).toHaveValue('all')
  await expect(filter.locator('option:checked')).toHaveText('Все дизайны · 22')
  await expect(strip.getByRole('button')).toHaveCount(22)
  await expect(page.getByText('День рождения · 1 из 22')).toBeVisible()
  await page.getByRole('button', { name: 'Чаепитие в облаках' }).click()
  await expect(page.getByText('День рождения · 4 из 22')).toBeVisible()
  await apply.click()
  const preview = page.locator('.pc-stage canvas')
  await expect(preview).toHaveAccessibleName(/Пётр-Илья.*18 января 2027 · 11 лет/s)
  const src = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 240
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#365429'
    ctx.fillRect(0, 0, 240, 240)
    ctx.fillStyle = '#e6e2d9'
    ctx.fillRect(240, 0, 240, 240)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.getByRole('button', { name: 'Фото', exact: true }).click()
  await page.getByLabel('Файл фотографии').setInputFiles({
    name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(src, 'base64'),
  })
  await page.getByRole('button', { name: 'Кадрировать' }).click()
  await page.getByLabel('По горизонтали').press('End')
  await page.getByLabel('Масштаб').press('ArrowRight')
  const crop = page.getByAltText('Выбранная область фотографии')
  await expect.poll(() => crop.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(229)
  await page.getByRole('button', { name: 'Вернуть исходный кадр' }).click()
  await expect.poll(() => crop.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(480)
  await page.getByRole('button', { name: 'Добавить в открытку' }).click()
  await design.click()
  await filter.selectOption('winter')
  await expect(strip.getByRole('button')).toHaveCount(4)
  await expect(strip.getByRole('button', { name: 'Снежный экспресс' })).toHaveAttribute('aria-pressed', 'true')
  await filter.selectOption('all')
  await expect(page.getByText('Новый год · 9 из 22')).toBeVisible()
  await apply.click()
  await expect(preview).toHaveAccessibleName(/с фотографией.*День рождения.*Пётр-Илья.*18 января 2027 · 11 лет.*Приходите праздновать/s)
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 790 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
  await page.getByLabel('Формат открытки').selectOption('story')
  const save = page.getByRole('button', { name: 'Сохранить открытку' })
  const download = page.waitForEvent('download')
  await save.click()
  const file = await download
  expect(file.suggestedFilename()).toBe('memoLy-story.png')
  const exactPreview = await page.locator('.pc-actions canvas').evaluate((node: HTMLCanvasElement) => node.toDataURL().split(',')[1])
  expect(readFileSync(await file.path()).equals(Buffer.from(exactPreview, 'base64'))).toBe(true)
  await title.fill('Ж'.repeat(100))
  await expect(page.locator('.pc-stage [role="alert"]')).toContainText('Заголовок')
  await expect(save).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Скопировать ссылку' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Скачать QR-код · SVG' })).toBeVisible()
  await expect(page.locator('.pc-copy')).toContainText('#event=' + 'z'.repeat(43))
})

test('postcards • changing illustration keeps the custom occasion and personal message', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/e2e/postcards.harness.html?id=custom-1')
  const occasion = page.getByLabel('Повод', { exact: true })
  await occasion.fill('Первый звонок')
  await page.getByLabel('Личные слова').fill('Отметим вместе!')
  await page.getByRole('button', { name: 'Дизайн', exact: true }).click()
  await page.getByRole('button', { name: 'До Луны и обратно' }).click()
  await page.getByRole('button', { name: 'Применить дизайн' }).click()
  await expect(occasion).toHaveValue('Первый звонок')
  await expect(page.locator('.pc-stage canvas')).toHaveAccessibleName(/Первый звонок.*Наш праздник.*18 января 2027.*Отметим вместе!/s)
})

for (const [format, width, height] of [['chat', 1080, 1350], ['story', 1080, 1920], ['a5', 1748, 2480]] as const) {
  test(`postcards • actual rendered files decode after resampling and JPEG compression • ${format}`, async ({ page }) => {
    test.setTimeout(150_000)
    await page.goto('/e2e/postcards.harness.html')
    const url = 'https://test.memoly.ru/api/v1/auth/preview?wishlist#event=' + 'z'.repeat(43)
    if (format === 'chat') {
      const cards = page.locator('.sheet a')
      await expect(cards).toHaveCount(36)
      for (const card of await cards.all()) {
        await card.scrollIntoViewIfNeeded()
        await expect(card.locator('canvas')).toBeVisible()
      }
      await expect(page.locator('.sheet canvas')).toHaveCount(36)
      for (const kind of ['svg', 'png'] as const) {
        const qr = await page.evaluate(async ({ url, kind }) => {
          const { inspectExport, exportQr } = window.postcardProof
          return inspectExport(await exportQr(url, kind))
        }, { url, kind })
        expect(qr).toEqual({ width: 1200, height: 1200, decoded: url })
      }
    }
    const result = await page.evaluate(async (mode) => {
      const { render, samples } = window.postcardProof
      const rows = []
      for (const sample of samples) {
        if (!sample.url && mode !== 'chat') continue
        rows.push({ id: sample.templateId, ...await render(sample, mode) })
      }
      return rows
    }, format)
    expect(result).toHaveLength(format === 'chat' ? 36 : 22)
    result.forEach(({ id, ...output }, n) => expect(output, id).toEqual({ width, height, decoded: n < 22 ? url : null }))
    if (format === 'a5') {
      // A patterned token produces a dense alignment region after A5 resampling.
      const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'
      const token = Array.from({ length: 43 }, (_, n) => alphabet[(n * 27 + 41 * 13 + 11) % alphabet.length]).join('')
      const target = 'https://test.memoly.ru/api/v1/auth/preview?wishlist#event=' + token
      const print = await page.evaluate(async (url) => {
        const { render, samples } = window.postcardProof
        const item = samples.find((sample) => sample.templateId === 'birth-2')!
        return render({ ...item, url }, 'a5')
      }, target)
      expect(print.decoded).toBe(target)
    }
  })
}

const longInvitation = 'Александр-Константин и Мария-Антуанетта приглашают на праздник'

test('postcards • a long birthday invitation preserves all four corners of the portrait', async ({ page }) => {
  await page.goto('/e2e/postcards.harness.html?id=birthday-1')
  const intact = await page.evaluate(async (title) => {
    const { samples, exportPostcard } = window.postcardProof
    const sample = samples.find((card) => card.templateId === 'birthday-1')!
    const portrait = document.createElement('canvas')
    portrait.width = 300
    portrait.height = 400
    const corners = ['#ff00ff', '#00ffff', '#00ff00', '#0000ff']
    const ctx = portrait.getContext('2d')!
    corners.forEach((color, i) => {
      ctx.fillStyle = color
      ctx.fillRect(i % 2 ? 280 : 0, i < 2 ? 0 : 380, 20, 20)
    })
    const data = { ...sample, title, photo: portrait.toDataURL(), message: '' }
    const image = await createImageBitmap(await exportPostcard(data))
    portrait.width = image.width
    portrait.height = image.height
    ctx.drawImage(image, 0, 0)
    image.close()
    const pixels = ctx.getImageData(0, 0, portrait.width, portrait.height).data
    const found = new Set<number>()
    for (let i = 0; i < pixels.length; i += 4) {
      const rgb = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]
      if (rgb === 0xff00ff || rgb === 0x00ffff || rgb === 0x00ff00 || rgb === 0x0000ff) found.add(rgb)
    }
    return found.size
  }, longInvitation)
  expect(intact).toBe(4)
})

for (const format of ['chat', 'story', 'a5'] as const) {
  test(`postcards • long double names fit every invitation with a readable QR, with or without a photo • ${format}`, async ({ page }) => {
    test.setTimeout(150_000)
    await page.goto('/e2e/postcards.harness.html?id=birthday-1')
    const failures = await page.evaluate(async ({ format, title }) => {
      const { samples, render, preparePhoto } = window.postcardProof
      const portrait = await preparePhoto(await (await fetch('/assets/max-demo/autumn.webp')).blob())
      const failures = []
      for (const sample of samples.filter((card) => card.url)) {
        for (const photo of [undefined, portrait]) {
          const variant = sample.templateId + (photo ? ' with photo' : ' without photo')
          try {
            const result = await render({ ...sample, title, photo, message: '' }, format)
            if (result.decoded !== sample.url) failures.push(variant + ': unreadable QR')
          } catch (error) {
            failures.push(variant + ': ' + String(error))
          }
        }
      }
      return failures
    }, { format, title: longInvitation })
    expect(failures, format).toEqual([])
  })
}

test('postcards • all prompts and first-year milestones fit the printed layouts', async ({ page }) => {
  const copy = JSON.parse(readFileSync(new URL('../../backend/src/content/questions.json', import.meta.url), 'utf8')) as Record<string, { question: string }>
  const questions = Object.values(copy).map((item) => item.question)
  expect(questions.length).toBeGreaterThanOrEqual(30)
  await page.goto('/e2e/postcards.harness.html')
  await expect(page.locator('.sheet canvas').first()).toBeVisible()
  const count = await page.evaluate(async (prompts) => {
    const { exportPostcard } = window.postcardProof
    let total = 0
    for (const title of prompts) for (const templateId of ['question-1', 'question-2']) {
      if ((await exportPostcard({ title, templateId })).size > 0) total++
    }
    for (const templateId of ['year-1', 'year-2', 'year-3', 'year-4']) {
      for (let month = 1; month <= 13; month++) {
        if ((await exportPostcard({ title: 'Алиса-Мария', templateId, month })).size > 0) total++
      }
    }
    return total
  }, questions)
  expect(count).toBe(questions.length * 2 + 52)
})

const root = fileURLToPath(new URL('../', import.meta.url))

test('MAX counts a rendered first card once, after returning to a visible tab and scrolling it into view', async ({ page }) => {
  const bundle = await build({
    root, configFile: false, logLevel: 'error',
    resolve: { alias: { '@': root + 'src' } },
    build: { write: false, rolldownOptions: { input: 'display-test' } },
    plugins: [{
      name: 'display-test',
      resolveId: id => id === 'display-test' ? id : null,
      load: id => id === 'display-test' ? `
        import { createElement, StrictMode } from 'react'
        import { createRoot } from 'react-dom/client'
        import { MaxCapture } from '@/features/family/MaxCapture'
        const state = { phase: location.search === '?preview' ? 'memory' : 'card', first: true, turn: 'one', date: '2025-01-02',
          attachment: { mediaId: 'image', kind: 'photo' }, childId: 'child', familyId: 'family',
          families: [{ id: 'family', name: 'Тест', timezone: 'UTC', children: [{ id: 'child', name: 'Маша' }] }] }
        const transport = {
          raw: () => fetch('/fixture.webp'),
          request: async (_, schema, {body}) => { if (body.action === 'shown') document.body.append('shown') }
        }
        createRoot(document.querySelector('main')).render(createElement(StrictMode, null, createElement(MaxCapture, {state, transport})))
      ` : null,
    }],
  })
  const output = 'output' in bundle ? bundle.output : []
  const script = output.find(asset => asset.type === 'chunk' && asset.isEntry)
  if (script?.type !== 'chunk') throw new Error('Missing MAX test entry')
  const photo = await readFile(root + 'public/assets/max-demo/reading.webp')
  const artwork = await readFile(root + 'public/assets/postcards/memory-1.webp')
  // Serve the whole TEST origin from memory. No requests reach the network.
  await page.route('**/*', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/': return route.fulfill({ contentType: 'text/html', body:
        '<style>main{margin-top:200vh;width:300px}canvas{width:100%;height:auto}</style><main></main><script type="module" src="/test.js"></script>' })
      case '/test.js': return route.fulfill({ contentType: 'text/javascript', body: script.code })
      case '/fixture.webp': return route.fulfill({ contentType: 'image/webp', body: photo })
      case '/assets/postcards/memory-1.webp': return route.fulfill({ contentType: 'image/webp', body: artwork })
      default: return route.abort()
    }
  })
  await page.addInitScript(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }))
  await page.goto('https://test.memoly.ru/')
  const canvas = page.locator('canvas')
  await expect(canvas).toBeVisible()
  await canvas.scrollIntoViewIfNeeded()
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  await settle()
  await expect(page.locator('body')).not.toContainText('shown')
  await page.evaluate(() => window.scrollTo(0, 0))
  const visibility = (value: string) => page.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
    document.dispatchEvent(new Event('visibilitychange'))
  }, value)
  await visibility('visible')
  await settle()
  await expect(page.locator('body')).not.toContainText('shown')
  await canvas.scrollIntoViewIfNeeded()
  await expect(page.locator('body')).toContainText('shown')
  await visibility('hidden')
  await visibility('visible')
  await settle()
  await expect(page.locator('body')).not.toContainText('shownshown')

  await page.goto('https://test.memoly.ru/?preview')
  await page.getByRole('button', { name: 'Добавить фотографию' }).click()
  const file = page.locator('input[type=file]')
  await file.setInputFiles({ name: 'test.webp', mimeType: 'image/webp', buffer: photo })
  const image = page.getByAltText('Выбранная фотография')
  await expect(image).toBeVisible()
  await image.evaluate(node => (node as HTMLImageElement).decode())
  const src = await image.getAttribute('src')
  expect(src).toMatch(/^blob:https:\/\/test\.memoly\.ru\//)
  await file.setInputFiles({ name: 'invalid.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') })
  await expect(image).toHaveCount(0)
  await expect(page.getByRole('alert')).toContainText('JPEG')
  expect(await page.evaluate(url => fetch(url).then(() => false, () => true), src!)).toBe(true)
})
