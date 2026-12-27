import { astryxGiftCover } from '@/components/astryx-icon-manifest'
import { resolveWebpIconSource } from '@/components/webp-icon-manifest'
import type { UiVersion } from '@/features/ui-version'

export async function fetchGiftFallbackIcon(signal: AbortSignal, uiVersion: UiVersion): Promise<File> {
  const controller = new AbortController()
  let timedOut = false
  const abortWithSave = () => controller.abort()
  if (signal.aborted) abortWithSave()
  else signal.addEventListener('abort', abortWithSave, { once: true })
  const timeout = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, 10_000)
  try {
    const iconUrl = uiVersion === 'v2' ? astryxGiftCover.url : resolveWebpIconSource('gift', 'default', 3).src
    const response = await fetch(iconUrl, { credentials: 'same-origin', signal: controller.signal })
    if (!response.ok || !response.headers.get('content-type')?.toLowerCase().includes('image/webp')) {
      throw new Error('Не удалось подготовить значок подарка')
    }
    const blob = await response.blob()
    if (timedOut) throw new Error('Не удалось подготовить значок подарка')
    return new File([blob], 'gift-default.webp', { type: 'image/webp' })
  } catch (error) {
    if (timedOut) throw new Error('Не удалось подготовить значок подарка', { cause: error })
    throw error
  } finally {
    window.clearTimeout(timeout)
    signal.removeEventListener('abort', abortWithSave)
  }
}
