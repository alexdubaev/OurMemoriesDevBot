import { useLayoutEffect, useRef, type PointerEvent, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { PhotoBookPage } from '@web-app-demo/contracts'
import { clearProof, previewPaper, stopTurn, turnPaper } from './paper'
import { sheetState } from './useSheetTurn'
import type { Fold, PhotoAction } from './photoGesture'

export function useCorners(root: RefObject<HTMLDivElement | null>, pages: PhotoBookPage[] | undefined,
  index: number, before: number, after: number, change: (next: number, animated?: boolean) => void,
  commit?: (choice: PhotoAction) => void, compose?: (choice: Fold) => PhotoBookPage[] | undefined) {
  const grip = useRef<{ id: number; paper: NonNullable<ReturnType<typeof turnPaper>> } | null>(null)
  const pending = useRef<HTMLElement | null>(null)
  const enabled = !!pages
  useLayoutEffect(() => {
    const node = root.current
    if (!node || !enabled) return
    const reset = () => { grip.current = null; stopTurn(node) }
    window.addEventListener('blur', reset)
    window.addEventListener('resize', reset)
    return () => {
      reset()
      clearProof(node)
      window.removeEventListener('blur', reset)
      window.removeEventListener('resize', reset)
    }
  }, [enabled, root])

  // Server font metrics and rounding can shift the same composition slightly.
  const layout = JSON.stringify(pages?.slice(index, index + 2).map(p =>
    [p.number, p.width, p.height, p.template, p.frames.map(f => f.photoId)]))
  // Keep the composed spread on top only until its new frame elements have
  // decoded. It is an in-place transition, never a source for another page.
  useLayoutEffect(() => {
    const node = root.current
    const proof = pending.current
    if (!node || !proof || !node.contains(proof)) return
    pending.current = null
    const clear = () => {
      observer.disconnect()
      node.removeEventListener('load', check, true)
      node.removeEventListener('error', check, true)
      if (node.contains(proof)) clearProof(node)
    }
    const check = () => {
      const shown = Array.from(node.querySelectorAll('.book-page'), sheetState)
      if (!shown.includes('loading') || shown.includes('failed')) clear()
    }
    const observer = new MutationObserver(check)
    observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] })
    node.addEventListener('load', check, true)
    node.addEventListener('error', check, true)
    check()
    return clear
  }, [layout, index, root])

  function apply(action: PhotoAction) {
    const node = root.current
    if (node) {
      stopTurn(node)
      clearProof(node)
      if ('mode' in action && action.mode === 'wide') {
        const pair = compose?.(action)
        if (pair) pending.current = previewPaper(node, pair) ?? null
      }
    }
    commit?.(action)
  }
  type Event = PointerEvent<HTMLDivElement>
  function down(event: Event) {
    const node = root.current
    if (!node || !pages || event.button !== 0) return
    stopTurn(node)
    if (grip.current || !event.isPrimary) { grip.current = null; return }
    const rect = node.getBoundingClientRect()
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    const top = y < rect.height / 2
    if (x < 0 || y < 0 || x > rect.width || y > rect.height ||
      Math.min(x, rect.width - x) > Math.min(42, rect.width * .14) ||
      Math.min(y, rect.height - y) > Math.min(46, rect.height * .18)) return
    const next = x < rect.width / 2 ? before : after
    if (index === next) return
    // Commit the new sheets in the frame that removes the curl. Otherwise
    // React can paint the old spread for a frame after the canvas is gone.
    const paper = turnPaper(node, pages, index, next, { top, done: animate => {
      if (animate) change(next)
      else flushSync(() => change(next, false))
    } })
    if (!paper) return
    grip.current = { id: event.pointerId, paper }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.stopPropagation()
    paper.move(event.clientX, event.clientY)
  }
  function drag(event: Event) {
    const current = grip.current
    if (current?.id !== event.pointerId) return
    event.stopPropagation()
    if (event.type === 'pointermove') current.paper.move(event.clientX, event.clientY)
    else {
      grip.current = null
      current.paper.end(event.type !== 'pointerup')
    }
  }
  return {
    apply: commit ? apply : undefined,
    held: () => !!grip.current,
    handlers: { onPointerDownCapture: down, onPointerMoveCapture: drag, onPointerUpCapture: drag,
      onPointerCancelCapture: drag, onLostPointerCapture: drag },
  }
}
