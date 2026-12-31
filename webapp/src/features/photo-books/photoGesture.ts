import { useCallback, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from 'react'
import type { PhotoBookEdits } from '@web-app-demo/contracts'
import { flushSync } from 'react-dom'
import { sheetMotion } from './sheetMotion'
import { update } from './selection'

export function emphasize(edits: PhotoBookEdits, frames: string[], id: string, featured: boolean) {
  let photos = edits.photos
  for (const other of frames) {
    if (other === id) photos = update(photos, { id, featured, scale: 1 })
    else if (photos?.some(p => p.id === other && p.featured)) photos = update(photos, { id: other, featured: false })
  }
  return photos
}

export type PhotoAction = { id: string; to: string } | { id: string; scale: number; promote: boolean }
type Point = { x: number; y: number }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
type Interaction = {
  id: string; start: Point; points: Map<number, Point>; source: HTMLElement; motion: ReturnType<typeof sheetMotion>
  targets: HTMLElement[]; over?: HTMLElement; snapped?: boolean; span?: number; scale: number; action?: PhotoAction
}

// Keep motion local to the sheet. Only a completed gesture enters undo history.
export function usePhotoGesture(index: number, edits?: PhotoBookEdits, commit?: (action: PhotoAction) => void) {
  const active = useRef<Interaction | null>(null)
  const moved = useRef(false)
  const finish = useCallback((apply?: () => void) => {
    const current = active.current
    if (!current) return
    current.over?.removeAttribute('data-drop')
    current.source.removeAttribute('data-moving')
    current.source.style.removeProperty('transform')
    active.current = null
    current.motion.finish(apply)
  }, [])
  const clear = useCallback(() => finish(), [finish])
  const enabled = !!commit
  useLayoutEffect(() => {
    if (!enabled) return
    window.addEventListener('blur', clear)
    return () => { window.removeEventListener('blur', clear); clear() }
  }, [index, enabled, clear])

  function down(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !edits) return
    const point = { x: event.clientX, y: event.clientY }
    const current = active.current
    if (current) {
      if (current.points.size !== 1) { clear(); return }
      event.currentTarget.setPointerCapture(event.pointerId)
      current.span = Math.max(1, distance(Array.from(current.points.values())[0]!, point))
      current.points.set(event.pointerId, point)
      current.action = undefined
      current.over?.removeAttribute('data-drop')
      current.over = undefined
      moved.current = true
      return
    }
    moved.current = false
    const source = (event.target as HTMLElement).closest<HTMLElement>('[data-photo]')
    const id = source?.dataset.photo
    if (!id || !source) return
    source.setPointerCapture(event.pointerId)
    const motion = sheetMotion(event.currentTarget, id)
    motion.lift()
    active.current = {
      id, source, start: point, points: new Map([[event.pointerId, point]]),
      scale: edits.photos?.find(p => p.id === id)?.scale ?? 1,
      targets: Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-photo]')),
      motion,
    }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const current = active.current
    if (!current?.points.has(event.pointerId)) return
    const point = { x: event.clientX, y: event.clientY }
    current.points.set(event.pointerId, point)
    if (!moved.current && distance(point, current.start) < 6) return
    moved.current = true
    const { source, motion, start, id, targets, span, scale } = current
    let transform: string
    if (span) {
      const points = Array.from(current.points.values())
      const factor = distance(points[0]!, points[1]!) / span
      // A slightly wider release threshold prevents jitter at the grid edge.
      const raw = scale * factor
      current.snapped = targets.length >= 3 && raw >= (current.snapped ? .90 : .95)
      const next = current.snapped ? 1 : Math.max(.1, Math.min(1, Math.round(raw * 100) / 100))
      const promote = raw > 1.12 && targets.length > 1 && !edits?.photos?.find(p => p.id === id)?.featured
      motion.guide(current.snapped && !promote, scale)
      current.action = next === scale && !promote ? undefined : { id, scale: next, promote }
      transform = 'scale(' + (promote ? 1.12 / scale : next / scale) + ')'
    } else {
      if (targets.length < 2) return
      const over = targets.find(target => {
        if (target === source) return false
        const rect = target.getBoundingClientRect()
        return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
      })
      current.over?.removeAttribute('data-drop')
      over?.setAttribute('data-drop', '')
      current.over = over
      current.action = over ? { id, to: over.dataset.photo! } : undefined
      transform = 'translate(' + (point.x - start.x) + 'px,' + (point.y - start.y) + 'px) translateY(-7px) scale(1.09)'
    }
    source.setAttribute('data-moving', '')
    source.style.transform = transform
    motion.move(transform, !!span, current.over?.dataset.photo)
  }

  function up(event: PointerEvent<HTMLDivElement>) {
    const current = active.current
    if (!current?.points.has(event.pointerId)) return
    if (!current.span && moved.current) move(event)
    const action = current.action
    finish(action ? () => flushSync(() => commit?.(action)) : undefined)
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (active.current?.points.has(event.pointerId)) clear()
  }
  return commit ? {
    onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: cancel, onLostPointerCapture: cancel,
    onClickCapture(event: MouseEvent) {
      if (moved.current && event.detail) { event.preventDefault(); event.stopPropagation() }
    },
  } : {}
}
