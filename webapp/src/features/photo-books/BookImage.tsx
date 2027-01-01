import { useEffect, useRef, useState, useEffectEvent } from 'react'
import { ApiRequestError } from '@/platform/api'
import { Button } from '@/components/ui/button'
import { useLibrary } from './scope'

// A rendered page has its own access check. Discard its bytes on unmount or a change of identity.
export function BookImage({ path, alt = '', onUnavailable, lazy = false, onSize, onFailure }: {
  path: string; alt?: string; lazy?: boolean; onUnavailable?: () => void
  onFailure?: () => void
  onSize?: (size: { width: number; height: number }) => void
}) {
  const { api } = useLibrary()
  const ref = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState<{ path: string; url: string }>()
  const [retry, setRetry] = useState(0)
  const failed = useEffectEvent(() => onFailure?.())
  const unavailable = useEffectEvent(() => onUnavailable?.())
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    async function read() {
      try {
        const blob = await api.file(path, controller.signal)
        if (controller.signal.aborted) return
        url = URL.createObjectURL(blob)
        setImage({ path, url })
      } catch (reason) {
        if (controller.signal.aborted) return
        setImage({ path, url: '' })
        if (reason instanceof ApiRequestError && [401, 403, 404, 409].includes(reason.status)) unavailable()
        else failed()
      }
    }
    const observer = lazy && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
      if (entries.some(item => item.isIntersecting)) { observer?.disconnect(); void read() }
    }, { rootMargin: '250px' }) : null
    if (observer && ref.current) observer.observe(ref.current)
    else void read()
    return () => { observer?.disconnect(); controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [api, lazy, path, retry])
  const src = image?.path === path ? image.url : undefined
  return <span className="book-image" ref={ref} aria-busy={src === undefined}>
    {src ? <img alt={alt} draggable="false" src={src} onError={onFailure} onLoad={event => {
      const { naturalWidth: width, naturalHeight: height } = event.currentTarget
      if (width && height) onSize?.({ width, height })
    }} /> : src === '' && alt ?
      <Button variant="secondary" onClick={() => setRetry(n => n + 1)}>Повторить</Button> : null}
  </span>
}
