import { expect, test } from '@playwright/test'

const fixture = '/e2e/cinema-account.harness.html'
const userId = '11111111-1111-4111-8111-111111111111'

test('Cinema applies the latest choice immediately and rolls back only to a confirmed color', async ({ page }) => {
  let saved = 'blue'
  const writes: string[] = []
  let release!: () => void
  const barrier = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/users/me/diagnostics', (route) => route.fulfill({ json: { userId, allowed: false } }))
  await page.route('**/api/users/me/accent', async (route) => {
    if (route.request().method() === 'PATCH') {
      const { accent } = route.request().postDataJSON()
      writes.push(accent)
      if (accent === 'green') await barrier
      if (accent === 'pink' && writes.length === 2) return route.fulfill({ status: 503 })
      saved = accent
    }
    return route.fulfill({ json: { accent: saved } })
  })
  await page.goto(fixture)
  const root = page.locator('html')
  const color = (name: string) => page.getByRole('radio', { name, exact: true })
  await expect(root).toHaveAttribute('data-cinema', '')
  await expect(root).toHaveAttribute('data-cinema-accent', 'blue')
  await expect(color('Синий')).toBeChecked()
  await expect(page.getByRole('radio')).toHaveCount(5)
  await color('Зелёный').click()
  await expect(root).toHaveAttribute('data-cinema-accent', 'green')
  await color('Розовый').click()
  await expect(root).toHaveAttribute('data-cinema-accent', 'pink')
  release()
  await expect(root).toHaveAttribute('data-cinema-accent', 'green')
  await expect(page.getByRole('alert')).toContainText('Не удалось сохранить')
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect.poll(() => saved).toBe('pink')
  await expect(root).toHaveAttribute('data-memoly-theme', 'rose')
  await page.reload()
  await expect(root).toHaveAttribute('data-cinema-accent', 'pink')
  await page.getByRole('button', { name: 'guest' }).click()
  await expect(root).toHaveAttribute('data-cinema-accent', 'orange')
  expect(writes).toEqual(['green', 'pink', 'pink'])
})

test('only a currently confirmed owner can export or manually copy a sanitized report', async ({ page }) => {
  let allowed = true
  await page.route('**/api/users/me/diagnostics', (route) => route.fulfill({ json: { userId, allowed } }))
  await page.route('**/api/users/me/accent', (route) => route.fulfill({ json: { accent: 'blue' } }))
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await page.goto(fixture)
  const action = page.getByRole('button', { name: 'Скопировать отчёт об ошибке' })
  const manual = page.getByRole('textbox', { name: 'Отчёт об ошибке для ручного копирования' })
  await action.click()
  await expect(manual).toBeVisible()
  expect(JSON.parse(await manual.inputValue()).current.events).toBeDefined()
  expect(await manual.inputValue()).not.toContain(userId)
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
  await expect(manual).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
  await expect(action).toBeVisible()
  await action.click()
  await expect(manual).toBeVisible()
  for (const name of ['other', 'guest', 'pending', 'error']) {
    await page.getByRole('button', { name, exact: true }).click()
    await expect(action).toHaveCount(0)
    await expect(manual).toHaveCount(0)
    expect(await page.evaluate(() => 'report' in window.__MEMOLY_DIAGNOSTICS__!)).toBe(false)
    await page.getByRole('button', { name: 'owner' }).click()
    await expect(action).toBeVisible()
    await expect(manual).toHaveCount(0)
  }
  allowed = false
  await action.click()
  await expect(action).toHaveCount(0)
  await expect(manual).toHaveCount(0)
})
