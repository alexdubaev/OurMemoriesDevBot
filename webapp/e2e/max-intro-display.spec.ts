import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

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
  // Serve the whole TEST origin from memory. No requests reach the network.
  await page.route('**/*', route => {
    switch (new URL(route.request().url()).pathname) {
      case '/': return route.fulfill({ contentType: 'text/html', body:
        '<style>main{margin-top:200vh;width:300px}canvas{width:100%;height:auto}</style><main></main><script type="module" src="/test.js"></script>' })
      case '/test.js': return route.fulfill({ contentType: 'text/javascript', body: script.code })
      case '/fixture.webp': return route.fulfill({ contentType: 'image/webp', body: photo })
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
