import { giftCommand, ozonMinWords } from '../../../bot-settings'
import { giftUrlSchema } from '@web-app-demo/contracts'
import { giftProductShop } from '../../gifts'

export type GiftShare = { url: string; shop: string; title?: string; image?: string }

/** A bare product link or a shop share with its short title, never a command or a list of links. */
export function parseGiftShare(text: string | null, preview?: { url?: string; title?: string; image?: string }): GiftShare | null {
  const message = text?.trim() ?? ''
  const explicit = message.startsWith(giftCommand + ' ')
  const raw = explicit ? message.slice(giftCommand.length).trim() : message
  if (raw.startsWith('/') || raw.length > 2550) return null
  const links = raw.match(/https?:\/\/\S+/gi) ?? []
  if ((raw.match(/https?:\/\//gi) ?? []).length > 1) return null
  const url = links[0] ?? preview?.url
  if (!url || !giftUrlSchema.safeParse(url).success) return null
  const shop = giftProductShop(url)
  if (!shop) return null
  const caption = raw.replace(url, '').trim()
  if (caption.length > 400 || /[\r\n]/.test(caption)) return null
  if (links.length && caption && !raw.endsWith('\n' + url) && !raw.startsWith(url + '\n')) {
    // Ozon shares a title and short link on one line. Keep short conversational notes in the feed.
    if (shop !== 'Ozon' || !raw.endsWith(url) || !/\s$/u.test(raw.slice(0, -url.length))) return null
    if (!preview && !explicit && caption.split(/\s+/u).length < ozonMinWords) return null
  }
  const matched = preview && (!preview.url || preview.url === url) ? preview : undefined
  const title = [matched?.title, caption].map((s) => s?.replace(/[\p{Cc}\s]+/gu, ' ').trim())
    .find((s) => s && !/captcha|доступ ограничен|access denied|проверка браузера|^ozon$|https?:\/\//i.test(s))
  return { url, shop, ...(title ? { title: title.slice(0, 120).replace(/[\uD800-\uDBFF]$/, '').trim() } : {}),
    ...(matched?.image && matched.image.length <= 4096 ? { image: matched.image } : {}) }
}
