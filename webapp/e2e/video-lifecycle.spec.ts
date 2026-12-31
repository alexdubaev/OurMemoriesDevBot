import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const cinemaFeed = '/e2e/selected-family-app.harness.html?albums=8&feedPhotos&invitationPhotos&cinemaDemo=1&cinemaVideos='

async function serveCinemaVideo(page: Page, orientation: 'portrait' | 'landscape') {
  const clip = await readFile(fileURLToPath(new URL(`./fixtures/${orientation}-edges.mp4`, import.meta.url)))
  // The real private media worker issues a range request on behalf of the player.
  await page.context().route('**/media/*/content?variant=playback', route => route.fulfill({
    status: 206, contentType: 'video/mp4', body: clip,
    headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes 0-${clip.length - 1}/${clip.length}` },
  }))
}

test('Cinema starts each first post eight pixels below the child header', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 })
  for (const [kind, query] of [['photo', ''], ['note', '&firstPost=note'], ['voice', '&firstPost=voice'], ['media', 'mixed']] as const) {
    await page.goto(cinemaFeed + query)
    const card = page.locator('.memory-card').first()
    await expect(card).toHaveAttribute('data-memory-kind', kind)
    const header = (await page.locator('.astryx-feed-identity .ui-v2-child-header').boundingBox())!
    const author = card.locator('.memory-header')
    const row = (await author.boundingBox())!
    expect(row.y - header.y - header.height).toBeCloseTo(8, 0)
    await expect(author.locator('.author-avatar')).toBeVisible()
    await expect(author.locator('.author-name')).toBeVisible()
    const content = (await card.locator('[data-seen-main]').boundingBox())!
    const reactions = (await card.locator('.memory-reaction-footer').boundingBox())!
    const date = (await card.locator('.memory-timestamp .date-heading').boundingBox())!
    const time = (await card.locator('.memory-timestamp .author-time').boundingBox())!
    expect(content.y).toBeGreaterThanOrEqual(row.y + row.height)
    expect(reactions.y).toBeGreaterThanOrEqual(content.y + content.height)
    expect(date.y).toBeGreaterThanOrEqual(reactions.y + reactions.height)
    expect(time.x).toBeGreaterThan(date.x + date.width)
    expect(time.y).toBeCloseTo(date.y, 0)
    const caption = card.locator('.caption:not(.note-story-slot)')
    if (await caption.count()) {
      const text = (await caption.boundingBox())!
      expect(text.y).toBeGreaterThanOrEqual(reactions.y + reactions.height)
      expect(date.y).toBeGreaterThanOrEqual(text.y + text.height)
    }
  }
})

test('Cinema singles keep the entire MP4 frame below the header and through playback', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  for (const [orientation, width, height] of [['portrait', 360, 640], ['landscape', 640, 360]] as const) {
    await serveCinemaVideo(page, orientation)
    await page.goto(cinemaFeed + orientation)
    const first = page.locator('.memory-card').first()
    const video = first.locator('video')
    await expect(video).toBeVisible()
    if (orientation === 'portrait') {
      // The leading video and the following photo share a calendar day.
      const dates = page.locator('.memory-card .memory-timestamp .date-heading')
      await expect(dates).toHaveCount(await page.locator('.memory-card').count())
      await expect(dates.nth(1)).toHaveText(await dates.first().innerText())
      for (const card of [first, page.locator('.memory-card').nth(1)]) {
        const media = await card.locator('.memory-media-slot').boundingBox()
        const date = await card.locator('.date-heading').boundingBox()
        expect(date!.y).toBeGreaterThanOrEqual(media!.y + media!.height)
      }
    }
    const fade = () => video.evaluate(v => {
      const style = getComputedStyle(v.parentElement!, '::after')
      return style.pointerEvents === 'none' && style.backgroundImage.match(/linear-gradient/g)?.length === 2
    })
    expect(await fade()).toBe(true)
    const poster = first.locator('[data-slot="private-video-poster"] img')
    await expect.poll(() => poster.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight])).toEqual([width, height])
    const rect = await poster.boundingBox()
    const header = (await page.locator('.astryx-feed-identity .ui-v2-child-header').boundingBox())!
    const author = (await first.locator('.memory-header').boundingBox())!
    expect(author.y - header.y - header.height).toBeCloseTo(8, 0)
    expect(rect!.y).toBeCloseTo(author.y + author.height, 0)
    const nav = (await page.locator('.astryx-nav:visible').boundingBox())!
    const available = nav.y - rect!.y - 12
    const expectedHeight = Math.min(390 * height / width, available)
    expect(rect!.height).toBeCloseTo(expectedHeight, 0)
    expect(rect!.width).toBeCloseTo(expectedHeight * width / height, 0)
    expect(rect!.x + rect!.width / 2).toBeCloseTo(195, 0)
    await expect(video).not.toHaveAttribute('src', /.+/)
    await page.getByRole('button', { name: 'Меню memoLy' }).click({ trial: true })
    await page.getByRole('button', { name: /Редактировать профиль ребёнка/ }).click({ trial: true })
    await first.getByRole('button', { name: 'Воспроизвести видео' }).click()
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight, v.paused])).toEqual([width, height, false])
    expect(await fade()).toBe(true)
    await first.getByRole('button', { name: 'Поставить видео на паузу' }).click()
    expect(await video.boundingBox()).toEqual(rect)
    expect(await video.evaluate(v => getComputedStyle(v).objectFit)).toBe('contain')
    await first.getByRole('slider', { name: 'Позиция видео' }).fill('1.2')
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(1.2)
    await first.getByRole('button', { name: 'На весь экран' }).click()
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
    expect(await fade()).toBe(false)
    await page.evaluate(() => document.exitFullscreen())
    await expect.poll(() => video.boundingBox()).toEqual(rect)
  }
})

test('Cinema portrait stays visible above mobile navigation and inside desktop after resize', async ({ page }) => {
  await serveCinemaVideo(page, 'portrait')
  await page.goto(cinemaFeed + 'portrait')
  const first = page.locator('.memory-card').first()
  const poster = first.locator('[data-slot="private-video-poster"] img')
  await expect(poster).toBeVisible()
  const video = first.locator('video')
  for (const [width, height] of [[1280, 720], [1440, 900], [390, 844], [375, 667], [667, 320], [390, 844]] as const) {
    await page.setViewportSize({ width, height })
    const nav = page.locator('.astryx-nav:visible')
    await expect.poll(async () => {
      const frame = (await video.boundingBox())!
      const menu = (await nav.boundingBox())!
      const bottom = width < 768 ? menu.y : height
      const header = (await page.locator('.astryx-feed-identity .ui-v2-child-header').boundingBox())!
      const author = (await first.locator('.memory-header').boundingBox())!
      return Math.abs(author.y - header.y - header.height - 8) < 1 &&
        Math.abs(frame.y - author.y - author.height) < 1 && frame.y + frame.height <= bottom - 6 &&
        frame.height >= Math.min(width * 16 / 9, bottom - frame.y) - 24
    }).toBe(true)
    const frame = (await video.boundingBox())!
    const story = (await first.boundingBox())!
    expect(frame.x + frame.width / 2).toBeCloseTo(story.x + story.width / 2, 0)
    if (width === 1280) {
      expect(await poster.boundingBox()).toEqual(frame)
      await first.getByRole('button', { name: 'Воспроизвести видео' }).click()
      await first.getByRole('button', { name: 'Поставить видео на паузу' }).click()
      expect(await video.boundingBox()).toEqual(frame)
    }
    await first.getByRole('slider', { name: 'Позиция видео' }).click({ trial: true })
    await first.getByRole('button', { name: 'На весь экран' }).click({ trial: true })
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  }
})

test('Cinema mixed posts keep the count clear and the caption still through swipes', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(cinemaFeed + '1')
  const cards = page.locator('.memory-card')
  const mixed = cards.nth(5)
  await mixed.scrollIntoViewIfNeeded()
  await expect(mixed.locator('[data-carousel-dot]')).toHaveCount(4)
  const count = mixed.locator('.memoly-mixed-count')
  const duration = mixed.locator('.memoly-private-video-v2-duration')
  await expect(count).toBeVisible()
  await expect(duration).toBeVisible()
  const counter = (await count.boundingBox())!
  expect(counter.y + counter.height).toBeLessThan((await duration.boundingBox())!.y)
  const viewport = mixed.locator('.memoly-mixed-viewport')
  const geometry = () => Promise.all([viewport.boundingBox(), mixed.locator('.caption').boundingBox(), cards.nth(6).boundingBox()])
  const before = await geometry()
  const { x, y, width, height } = before[0]!
  const expectedSizes = [[640, 360], [360, 640], [1100, 733], [880, 1100]]
  for (const position of [2, 3, 4, 3, 2, 1]) {
    const forward = position > Number(await mixed.locator('[aria-pressed="true"][data-carousel-dot]').getAttribute('data-carousel-dot'))
    await page.mouse.move(x + (forward ? width - 18 : 18), y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + (forward ? 18 : width - 18), y + height / 2, { steps: 10 })
    await page.mouse.up()
    const active = mixed.locator(`[data-carousel-position="${position}"]`)
    await expect(active).toHaveAttribute('data-carousel-active', 'true')
    await expect.poll(async () => Math.abs((await active.boundingBox())!.x - x)).toBeLessThan(1)
    const image = active.locator(position <= 2 ? '[data-slot="private-video-poster"] img' : '.ml-media-button img')
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight])).toEqual(expectedSizes[position - 1])
    await expect(image).toHaveCSS('object-fit', 'contain')
    expect(await geometry()).toEqual(before)
  }
  for (const [width, height] of [[1280, 720], [667, 320]] as const) {
    await page.setViewportSize({ width, height })
    await expect.poll(async () => {
      const frame = (await viewport.boundingBox())!
      const media = (await mixed.locator('[data-carousel-active="true"] video').boundingBox())!
      const dots = (await mixed.locator('.memoly-mixed-dots').boundingBox())!
      const nav = (await page.locator('.astryx-nav:visible').boundingBox())!
      const available = width < 768 ? nav.y : height
      return dots.y + dots.height - frame.y <= available && Math.abs(media.height - frame.height) < 1
    }).toBe(true)
    expect(await mixed.locator('.memoly-mixed-dots').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  }
})

test('production feed releases private video sources after scroll and stays bounded across a long feed', async ({ page }) => {
  const clip = await readFile(fileURLToPath(new URL('./fixtures/portrait-edges.mp4', import.meta.url)))
  let sessions = 0
  let delayFirstSession = true
  let releaseFirstSession!: () => void
  await page.addInitScript(() => {
    const state = { playEvents: 0, maxAttached: 0, rejectNextVideoPlay: false }
    Object.assign(window, { __videoLifecycleProbe: state })
    const nativePlay = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function() {
      if (this instanceof HTMLVideoElement && state.rejectNextVideoPlay) {
        state.rejectNextVideoPlay = false
        return Promise.reject(new DOMException('Playback requires a user gesture', 'NotAllowedError'))
      }
      return nativePlay.call(this)
    }
    const observer = new MutationObserver(() => {
      const attached = document.querySelectorAll('video[src]').length
      state.maxAttached = Math.max(state.maxAttached, attached)
    })
    observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] })
    document.addEventListener('play', () => { state.playEvents += 1 }, true)
    const activeLifecycleObservers = new Set<object>()
    const NativeObserver = window.IntersectionObserver
    window.IntersectionObserver = class extends NativeObserver {
      private tracked: boolean
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super(callback, options)
        this.tracked = !options?.rootMargin || options.rootMargin === '0px'
        if (this.tracked) activeLifecycleObservers.add(this)
      }
      disconnect() { super.disconnect(); activeLifecycleObservers.delete(this) }
    }
    const subscriptions = new Map<string, number>()
    const key = (target: EventTarget, type: string) => `${target === document ? 'document' : target === window ? 'window' : 'other'}:${type}`
    const add = EventTarget.prototype.addEventListener
    const remove = EventTarget.prototype.removeEventListener
    EventTarget.prototype.addEventListener = function(type, listener, options) {
      if (!listener) return
      if (this === document || this === window) { const eventKey = key(this, type); subscriptions.set(eventKey, (subscriptions.get(eventKey) ?? 0) + 1) }
      return add.call(this, type, listener, options)
    }
    EventTarget.prototype.removeEventListener = function(type, listener, options) {
      if (!listener) return
      if (this === document || this === window) { const eventKey = key(this, type); subscriptions.set(eventKey, Math.max(0, (subscriptions.get(eventKey) ?? 0) - 1)) }
      return remove.call(this, type, listener, options)
    }
    Object.assign(state, { activeLifecycleObservers, subscriptions })
  })
  await page.route('**/api/v1/families/*/media/playback-session', async (route) => { sessions += 1; if (delayFirstSession) { delayFirstSession = false; await new Promise<void>((resolve) => { releaseFirstSession = resolve }) }; await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }).catch(() => undefined) })
  await page.route('**/media/**/content', (route) => route.fulfill({ status: 200, contentType: 'video/mp4', body: clip, headers: { 'Access-Control-Allow-Origin': '*' } }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/e2e/fixed-carousel.harness.html?lifecycle=1')
  const card = page.locator('.memory-card').nth(3)
  const play = card.getByRole('button', { name: 'Воспроизвести видео' })
  await expect(play).toBeVisible()
  expect(sessions).toBe(0)
  const idleSubscriptions = await page.evaluate(() => {
    const probe = (window as typeof window & { __videoLifecycleProbe: { subscriptions: Map<string, number>; activeLifecycleObservers: Set<object> } }).__videoLifecycleProbe
    return { listeners: Object.fromEntries([...probe.subscriptions].filter(([key, count]) => count > 0 && /:(visibilitychange|pagehide|memoly:feed-inactive)$/.test(key))), observers: probe.activeLifecycleObservers.size }
  })
  await play.click()
  const video = card.locator('video')
  await expect.poll(() => sessions).toBe(1)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(video).not.toHaveAttribute('src', /.+/)
  releaseFirstSession()
  await expect(video).not.toHaveAttribute('src', /.+/)
  await card.scrollIntoViewIfNeeded()
  await page.evaluate(() => { (window as typeof window & { __videoLifecycleProbe: { rejectNextVideoPlay: boolean } }).__videoLifecycleProbe.rejectNextVideoPlay = true })
  const sessionsBeforeReturn = sessions
  await card.getByRole('button', { name: 'Воспроизвести видео' }).click()
  await expect.poll(() => sessions).toBeGreaterThan(sessionsBeforeReturn)
  await expect(video).toHaveAttribute('src', /.+/)
  await expect(card.getByRole('button', { name: 'Воспроизвести видео' })).toBeVisible()
  const sessionsAfterPrepared = sessions
  await card.getByRole('button', { name: 'Воспроизвести видео' }).click()
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(0.1)
  expect(sessions).toBe(sessionsAfterPrepared)
  const commentsEntry = card.locator('.comments-entry')
  await expect(commentsEntry).toBeVisible()
  await commentsEntry.click()
  const commentsPanel = page.locator('.comments-panel')
  await expect(commentsPanel).toBeVisible()
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.paused)).toBe(true)
  await page.getByRole('button', { name: 'Закрыть комментарии' }).click()
  await expect(commentsPanel).toBeHidden()
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.paused)).toBe(true)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect(video).not.toHaveAttribute('src', /.+/)
  await expect(card.getByRole('button', { name: 'Воспроизвести видео' })).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  const sessionsBeforeReplay = sessions
  await card.getByRole('button', { name: 'Воспроизвести видео' }).click()
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(0.1)
  expect(sessions).toBeGreaterThan(sessionsBeforeReplay)
  expect(sessions).toBeLessThanOrEqual(sessionsBeforeReplay + 2)
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => node.paused)).toBe(true)
  await expect.poll(() => video.getAttribute('src')).toBeNull()
  await expect.poll(() => video.evaluate((node: HTMLVideoElement) => ({ networkState: node.networkState, buffered: node.buffered.length }))).toEqual({ networkState: 0, buffered: 0 })
  const releasedSubscriptions = await page.evaluate(() => {
    const probe = (window as typeof window & { __videoLifecycleProbe: { subscriptions: Map<string, number>; activeLifecycleObservers: Set<object> } }).__videoLifecycleProbe
    return { listeners: Object.fromEntries([...probe.subscriptions].filter(([key, count]) => count > 0 && /:(visibilitychange|pagehide|memoly:feed-inactive)$/.test(key))), observers: probe.activeLifecycleObservers.size }
  })
  expect(releasedSubscriptions).toEqual(idleSubscriptions)
  await page.evaluate(() => { (window as typeof window & { __videoLifecycleProbe: { playEvents: number } }).__videoLifecycleProbe.playEvents = 0 })
  let previousCheck: (() => Promise<void>) | null = null
  for (let index = 3; index < 63; index += 1) {
    const currentCard = page.locator('.memory-card').nth(index)
    await currentCard.evaluate((element) => element.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' }))
    if (index > 3) {
      const previousCard = page.locator('.memory-card').nth(index - 1)
      await expect.poll(() => previousCard.evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(0)
    }
    if (previousCheck) await previousCheck()
    const sessionsBeforeClick = sessions
    await currentCard.getByRole('button', { name: 'Воспроизвести видео' }).click()
    const currentVideo = currentCard.locator('video')
    await expect.poll(() => currentVideo.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(0.05)
    expect(sessions).toBeGreaterThan(sessionsBeforeClick)
    previousCheck = async () => {
      await expect.poll(() => currentVideo.evaluate((node: HTMLVideoElement) => node.paused)).toBe(true)
      await expect(currentVideo).not.toHaveAttribute('src', /.+/)
      await expect.poll(() => currentVideo.evaluate((node: HTMLVideoElement) => node.buffered.length)).toBe(0)
    }
    await expect.poll(async () => page.evaluate(() => document.querySelectorAll('video[src]').length)).toBeLessThanOrEqual(1)
  }
  const maxCard = page.locator('.memory-card').nth(63)
  await page.addStyleTag({ content: 'body { padding-bottom: 300px !important; }' })
  await maxCard.evaluate((element) => element.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' }))
  await expect.poll(() => page.locator('.memory-card').nth(62).evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThanOrEqual(0)
  if (previousCheck) await previousCheck()
  await expect(maxCard.getByRole('button', { name: 'Смотреть видео' })).toBeVisible()
  const sessionsBeforeMaxClick = sessions
  await page.evaluate(() => { (window as typeof window & { __videoLifecycleProbe: { rejectNextVideoPlay: boolean } }).__videoLifecycleProbe.rejectNextVideoPlay = true })
  await maxCard.getByRole('button', { name: 'Смотреть видео' }).click()
  const maxVideo = maxCard.locator('video')
  await expect.poll(() => sessions).toBeGreaterThan(sessionsBeforeMaxClick)
  await expect(maxVideo).toHaveAttribute('src', /.+/)
  await expect(maxCard.getByRole('button', { name: 'Смотреть видео' })).toBeVisible()
  const sessionsAfterMaxSource = sessions
  await maxCard.getByRole('button', { name: 'Смотреть видео' }).click()
  await expect.poll(() => maxVideo.evaluate((node: HTMLVideoElement) => node.currentTime)).toBeGreaterThan(0.1)
  expect(sessions).toBe(sessionsAfterMaxSource)
  await page.evaluate(() => document.dispatchEvent(new Event('memoly:feed-inactive')))
  await expect.poll(() => maxVideo.evaluate((node: HTMLVideoElement) => node.paused)).toBe(true)
  await expect.poll(() => maxVideo.evaluate((node: HTMLVideoElement) => ({ networkState: node.networkState, buffered: node.buffered.length }))).toEqual({ networkState: 0, buffered: 0 })
  const stats = await page.evaluate(() => (window as typeof window & { __videoLifecycleProbe: { maxAttached: number; playEvents: number } }).__videoLifecycleProbe)
  expect(stats.maxAttached).toBeLessThanOrEqual(1)
  expect(stats.playEvents).toBeGreaterThan(0)
  expect(await page.locator('video').evaluateAll((videos) => videos.filter((node) => !(node as HTMLVideoElement).paused).length)).toBe(0)
  expect(await page.locator('video[src]').count()).toBe(0)
})
