import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { PhotoBookPage } from '@web-app-demo/contracts'
import { release, texture } from './paper'
import { leaves } from './useSheetTurn'

export function Filmstrip({ root, pages, positions, index, change }: {
  root: RefObject<HTMLDivElement | null>; pages: PhotoBookPage[]; positions: number[]; index: number; change: (n: number) => void
}) {
  const bar = useRef<HTMLDivElement>(null)
  const last = pages.length - 1
  useLayoutEffect(() => {
    const spread = root.current
    if (!spread) return
    const draw = () => {
      for (const canvas of bar.current?.querySelectorAll('canvas') ?? []) {
        const page = pages[Number(canvas.dataset.mini)]
        if (!page) continue
        const thumb = texture(spread, page, 90)
        const context = canvas.getContext('2d')
        context?.clearRect(0, 0, canvas.width, canvas.height)
        if (thumb) context?.drawImage(thumb, 0, 0)
        release(thumb)
      }
    }
    draw()
    spread.addEventListener('load', draw, true)
    return () => spread.removeEventListener('load', draw, true)
  }, [pages, positions, root])
  return <div ref={bar} className="book-film">
    {positions.filter(n => n !== 1 || pages[n]?.template !== 'spacer').filter(n => n < 2 || n === last || n % 2 === 0).sort((a, b) => a - b).map(n =>
      <button key={n} type="button" aria-current={index === n} onClick={() => change(n)}
        aria-label={n === 0 ? 'К обложке' : n === last ? 'К задней обложке' : 'К странице ' + n}>
        {leaves(n, last).filter(i => pages[i]?.template !== 'spacer').map(i => <canvas key={i} data-mini={i} width={90} height={Math.round(90 * pages[i]!.height / pages[i]!.width)} />)}
      </button>)}
  </div>
}
