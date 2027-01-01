import { expect, test } from '@playwright/test'

export function registerVolumeRegression() {
  test('B15 resumes only uncreated volumes after a selection conflict', async ({ page }) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await page.goto('/e2e/selected-family-app.harness.html?albums=8&feedPhotos&books=0&volumes&volumeConflict')
    const welcome = button('Продолжить')
    await expect(welcome.or(button('Меню memoLy')).first()).toBeVisible()
    if (await welcome.isVisible()) await welcome.click()
    await button('Альбомы').click()
    await page.getByRole('tab', { name: 'Фотокниги' }).click()
    await button('Осенняя прогулка').click()
    await button('Проверить книгу').click()
    await button('Разделить на две').click()
    await button('Собрать книги').click()
    await expect(page.getByText('Отбор обновлён. Новых фото — 1, вне отбора — 1')).toBeVisible()
    await expect(page.getByText(/Уже создано томов: 1/)).toBeVisible()
    const posts = () => page.evaluate(() => (window as unknown as {
      __bookEvents: { method: string; path: string; body?: { selectedIds?: string[]; selectionId?: string } }[]
    }).__bookEvents.filter(e => e.method === 'POST' && e.path.endsWith('/photo-books')).map(e => e.body))
    expect((await posts()).map(body => body?.selectedIds)).toEqual([['forest-1', 'forest-2'], ['forest-3']])
    await button('Проверить оставшиеся тома').click()
    await expect(page.getByText('Том 2 · 1 фото')).toBeVisible()
    expect(await posts()).toHaveLength(2)
    await button('Собрать книги').click()
    await button('PDF для печати').click()
    await expect(button('Скачать PDF')).toBeVisible()
    const requests = await posts()
    expect(requests.map(body => body?.selectedIds)).toEqual([['forest-1', 'forest-2'], ['forest-3'], ['forest-3']])
    expect(requests[1]?.selectionId).not.toBe(requests[2]?.selectionId)
  })
}
