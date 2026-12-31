import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import type { PhotoBookEdits, PhotoBookPage, PhotoBookPlacement } from '@web-app-demo/contracts'
import { flushSync } from 'react-dom'
import { sheetMotion } from './sheetMotion'
import { update } from './selection'

export function emphasize(edits: PhotoBookEdits, frames: string[], id: string, featured: boolean, placement?: PhotoBookPlacement) {
  let photos = edits.photos
  for (const other of frames) {
    if (other === id) photos = update(photos, { id, featured, scale: 1, placement })
    else if (photos?.some(p => p.id === other && p.featured)) photos = update(photos, { id: other, featured: false, placement: undefined })
  }
  return photos
}

export type Placement = { id: string; placement: PhotoBookPlacement }
export type PhotoAction = Placement | { id: string; to: string } | { id: string; scale: number; promote: boolean }
type Point = { x: number; y: number }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
type Interaction = {
  id: string; start: Point; points: Map<number, Point>; source: HTMLElement; motion: ReturnType<typeof sheetMotion>
  edge?: string; targets: HTMLElement[]; over?: HTMLElement; snapped?: boolean; span?: number; scale: number; action?: PhotoAction
}

// Use the original sheet for hit testing even while the preview is rearranged.
function edgeDrop(current: Interaction, point: Point, edits?: PhotoBookEdits) {
  const { source, targets, start, id } = current
  if (targets.length < 3 || distance(start, point) < 24) return
  const page = source.parentElement!.getBoundingClientRect()
  const x = (point.x - page.left) / page.width
  const y = (point.y - page.top) / page.height
  if (x < 0 || y < 0 || x > 1 || y > 1) return
  const side = x < .16 ? 'left' : x > .84 ? 'right' : y < .12 ? 'top' : y > .88 ? 'bottom' : undefined
  if (!side) return
  const area = (node: HTMLElement) => node.offsetWidth * node.offsetHeight
  const largest = targets.reduce((a, b) => area(a) > area(b) ? a : b)
  const featured = targets.find(t => edits?.photos?.some(p => p.id === t.dataset.photo && p.featured))
  const hero = featured ?? (area(largest) > area(source) * 1.4 ? largest : source)
  const index = targets.filter(t => t !== hero).indexOf(source)
  const placement: PhotoBookPlacement = hero !== source && (side === 'left' || side === 'right')
    ? { single: side, index } : side
  return { side, action: { id: typeof placement === 'string' ? id : hero.dataset.photo!, placement } }
}

// Keep motion local to the sheet. Only a completed gesture enters undo history.
export function usePhotoGesture(index: number, edits?: PhotoBookEdits, commit?: (action: PhotoAction) => void,
  preview?: (choice: Placement) => PhotoBookPage | undefined) {
  const [trial, setTrial] = useState<PhotoBookPage>()
  const active = useRef<Interaction | null>(null)
  const moved = useRef(false)
  const finish = useCallback((apply?: () => void, cleanup = false) => {
    const current = active.current
    if (!current) return
    current.over?.removeAttribute('data-drop')
    current.source.removeAttribute('data-moving')
    active.current = null
    const update = () => {
      if (current.edge) setTrial(undefined)
      apply?.()
    }
    // Restore the sheet before measuring the return trip on cancel.
    current.motion.finish(() => cleanup ? update() : flushSync(update))
  }, [])
  const clear = useCallback(() => finish(), [finish])
  const enabled = !!commit
  useLayoutEffect(() => {
    if (!enabled) return
    window.addEventListener('blur', clear)
    return () => { window.removeEventListener('blur', clear); finish(undefined, true) }
  }, [index, enabled, clear, finish])

  function arrange(current: Interaction, page?: PhotoBookPage, side?: string) {
    current.edge = side
    current.motion.reflow(() => flushSync(() => setTrial(page)))
  }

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
      if (current.edge) arrange(current)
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
      motion.pinch('scale(' + (promote ? 1.12 / scale : next / scale) + ')')
    } else {
      if (targets.length < 2) return
      const over = targets.find(target => {
        if (target === source) return false
        const rect = target.getBoundingClientRect()
        return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
      })
      const drop = !over && preview ? edgeDrop(current, point, edits) : undefined
      if (drop && current.edge === drop.side) return
      current.over?.removeAttribute('data-drop')
      current.over = undefined
      if (drop) {
        const page = preview?.(drop.action)
        if (page) {
          source.setAttribute('data-moving', '')
          current.action = drop.action
          arrange(current, page, drop.side)
          return
        }
      }
      if (current.edge) arrange(current)
      over?.setAttribute('data-drop', '')
      current.over = over
      current.action = over ? { id, to: over.dataset.photo! } : undefined
      motion.drag(point.x - start.x, point.y - start.y, over?.dataset.photo)
    }
    source.setAttribute('data-moving', '')
  }

  function up(event: PointerEvent<HTMLDivElement>) {
    const current = active.current
    if (!current?.points.has(event.pointerId)) return
    if (!current.span && moved.current) move(event)
    const action = current.action
    finish(action ? () => commit?.(action) : undefined)
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (active.current?.points.has(event.pointerId)) clear()
  }
  const touch = commit ? {
    onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: cancel, onLostPointerCapture: cancel,
    onClickCapture(event: MouseEvent) {
      if (moved.current && event.detail) { event.preventDefault(); event.stopPropagation() }
    },
  } : {}
  return { touch, trial }
}
