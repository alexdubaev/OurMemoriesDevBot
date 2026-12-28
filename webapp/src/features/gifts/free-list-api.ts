import { freeWishlistSchema, type FreeWishlistAction } from '@web-app-demo/contracts'

export async function freeList(action: FreeWishlistAction) {
  const response = await fetch('/api/v1/free-wishlist/list', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
  })
  if (!response.ok) throw new Error(response.status === 409
    ? 'Список изменился или такой подарок уже есть. Обновите список.'
    : response.status === 404 ? 'Список закрыт или ссылка устарела.'
      : response.status === 422 ? 'Проверьте ссылку и фотографию.' : 'Не удалось открыть список. Обновите страницу и попробуйте снова.')
  return freeWishlistSchema.parse(await response.json())
}
