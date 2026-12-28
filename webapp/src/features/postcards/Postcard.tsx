import { useEffect, useRef, useState } from 'react'
import { Typography } from '@/components/typography'
import { postcardText } from './caption'
import type { PostcardData } from './catalog'
import { renderPostcard, sizes, type Format } from './render'
import './postcards.css'

export function Postcard({ data, format = 'chat', thumbnail = false }: {
  data: PostcardData
  format?: Format
  thumbnail?: boolean
}) {
  const view = useRef<HTMLDivElement>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    const node = view.current!
    let stale = false
    const handle = requestAnimationFrame(() => {
      setProblem('')
      renderPostcard(data, format, thumbnail).then((canvas) => {
        if (stale) return
        canvas.setAttribute('role', 'img')
        canvas.setAttribute('aria-label', (data.photo ? 'Открытка с фотографией. ' : 'Открытка. ') + postcardText({ ...data, url: undefined }) + (data.url ? '. QR-код списка желаний.' : ''))
        node.replaceChildren(canvas)
      }).catch((error: unknown) => {
        if (!stale) setProblem(error instanceof Error && !(error instanceof DOMException)
          ? error.message : 'Не удалось прочитать изображение. Выберите другой снимок.')
      })
    })
    return () => {
      stale = true
      cancelAnimationFrame(handle)
      node.replaceChildren()
    }
  }, [data, format, thumbnail])

  return <div className="pc-print">
    <div hidden={!!problem} ref={view} style={{ aspectRatio: sizes[format].join('/') }} />
    {problem && <Typography as="span" variant="bodySm" role="alert">{problem}</Typography>}
  </div>
}
