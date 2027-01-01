import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import type { PhotoBookEdits, PhotoBookPage, PhotoBookPlacement } from '@web-app-demo/contracts'
import { flushSync } from 'react-dom'
import { clearProof, previewPaper } from './paper'
import { sheetMotion } from './sheetMotion'
import { update } from './selection'

export function emphasize(edits: PhotoBookEdits, frames: string[], id: string, featured: boolean, placement?: PhotoBookPlacement, scale = 1) {
  let photos = edits.photos
  for (const other of frames) {
    if (other === id) photos = update(photos, { id, featured, scale, placement })
    else if (photos?.some(p => p.id === other && p.featured)) photos = update(photos, { id: other, featured: false, placement: undefined })
  }
  return photos
}

export type Placement = { id: string; placement: PhotoBookPlacement; scale?: number }
export type Fold = { id: string; mode: 'wide' | 'page'; side: 'left' | 'right' }
export type PhotoAction = Fold | Placement | { id: string; to: string } | { id: string; scale: number }
type Point = { x: number; y: number }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
type Interaction = {
  id: string; start: Point; source: HTMLElement; motion: ReturnType<typeof sheetMotion>
  expanded?: boolean; larger?: { page: PhotoBookPage; choice: Placement } | null
  dwell?: number; spread?: HTMLElement;
  hold?: number; ready?: boolean; dragging?: boolean
  edge?: string; targets: HTMLElement[]; over?: HTMLElement; snapped?: boolean; span?: number; scale: number; action?: PhotoAction
}

// Use the original sheet for hit testing even while the preview is rearranged.
function edgeDrop(current: Interaction, point: Point, edits?: PhotoBookEdits) {
  const { source, start, id } = current
  const targets = current.targets.filter(t => t.parentElement === source.parentElement)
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
  if (hero !== source && targets.length === 4) {
    const opposite = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' } as const
    return { side, action: { id: hero.dataset.photo!, placement: opposite[side] } }
  }
  const index = targets.filter(t => t !== hero).indexOf(source)
  const placement: PhotoBookPlacement = hero !== source && (side === 'left' || side === 'right')
    ? { single: side, index } : side
  return { side, action: { id: typeof placement === 'string' ? id : hero.dataset.photo!, placement } }
}

// Stretching past a full cell can grow the print on its current side.
function largerSlot(current: Interaction, preview: (choice: Placement) => PhotoBookPage | undefined) {
  const { source, scale, id } = current
  const targets = current.targets.filter(t => t.parentElement === source.parentElement)
  const paper = source.parentElement!
  const x = (source.offsetLeft + source.offsetWidth / 2) / paper.offsetWidth - .5
  const y = (source.offsetTop + source.offsetHeight / 2) / paper.offsetHeight - .5
  const placement = Math.abs(x) > Math.abs(y) ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'top' : 'bottom')
  const choice: Placement = { id, placement, scale: 1 }
  const page = preview(choice)
  const frame = page?.frames[targets.indexOf(source)]
  if (!page || !frame || frame.photoId !== id) return null
  const width = frame.width * paper.offsetWidth / page.width
  const height = frame.height * paper.offsetHeight / page.height
  if (width * height <= 1.15 * source.offsetWidth * source.offsetHeight / (scale * scale)) return null
  return { page, choice }
}

// Keep motion local to the sheet. Only a completed gesture enters undo history.
export function usePhotoGesture(index: number, edits?: PhotoBookEdits, commit?: (action: PhotoAction) => void,
  preview?: (choice: Placement) => PhotoBookPage | undefined, previewFold?: (choice: Fold) => PhotoBookPage[] | undefined) {
  const [trial, setTrial] = useState<PhotoBookPage>()
  const [picked, pick] = useState<string>()
  const fingers = useRef(new Map<number, Point>())
  const active = useRef<Interaction | null>(null)
  const releasing = useRef(false)
  const moved = useRef(false)
  const finish = useCallback((apply?: () => void, cleanup = false) => {
    const current = active.current
    if (!current) return
    clearTimeout(current.hold)
    clearTimeout(current.dwell)
    current.spread?.removeAttribute('data-fold')
    clearProof(current.spread)
    current.over?.removeAttribute('data-drop')
    current.source.removeAttribute('data-moving')
    active.current = null
    const update = () => {
      if (current.edge || current.expanded) setTrial(undefined)
      apply?.()
    }
    // Restore the sheet before measuring the return trip on cancel.
    current.motion.finish(() => cleanup ? update() : flushSync(update))
  }, [])
  const clear = useCallback(() => { fingers.current.clear(); finish() }, [finish])
  const enabled = !!commit
  useLayoutEffect(() => {
    if (!enabled) return
    const held = fingers.current
    window.addEventListener('blur', clear)
    return () => { window.removeEventListener('blur', clear); held.clear(); finish(undefined, true) }
  }, [index, enabled, clear, finish])

  function arrange(current: Interaction, page?: PhotoBookPage, side?: string) {
    current.edge = side
    current.motion.reflow(() => flushSync(() => setTrial(page)))
  }

  function down(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !edits) return
    const point = { x: event.clientX, y: event.clientY }
    const stage = event.currentTarget
    const points = fingers.current
    if (!points.size) releasing.current = false
    points.set(event.pointerId, point)
    if (releasing.current) return
    const current = active.current
    // A drag and a pinch cannot turn into one another mid-flight.
    if (points.size > 2 || current?.dragging) { releasing.current = true; finish(); return }
    const all = Array.from(stage.querySelectorAll<HTMLElement>('[data-photo]'))
    const related = (source: HTMLElement) => all.filter(t => t.parentElement?.dataset.story === source.parentElement?.dataset.story)
    if (points.size === 2) {
      stage.setPointerCapture(event.pointerId)
      const first = Array.from(points.values())[0]!
      const x = (first.x + point.x) / 2
      const y = (first.y + point.y) / 2
      // Even a small print can be pinched by straddling its edges.
      const middle = all.find(node => {
        const rect = node.getBoundingClientRect()
        return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
      })
      const source = current?.source ?? middle ?? (event.target as HTMLElement).closest<HTMLElement>('[data-photo]')
      const id = source?.dataset.photo
      if (!id || !source) return
      clearTimeout(current?.hold)
      const motion = current?.motion ?? sheetMotion(stage, id, source)
      active.current = {
        id, source, start: first, targets: related(source), motion, span: Math.max(1, distance(first, point)),
        scale: edits.photos?.find(p => p.id === id)?.scale ?? 1,
      }
      moved.current = true
      pick(id)
      source.setAttribute('data-moving', '')
      motion.pinch('scale(1)')
      return
    }
    moved.current = false
    const source = (event.target as HTMLElement).closest<HTMLElement>('[data-photo]')
    const id = source?.dataset.photo
    pick(id)
    if (!id || !source) {
      if (event.pointerType !== 'touch') points.delete(event.pointerId)
      return
    }
    source.setPointerCapture(event.pointerId)
    const next: Interaction = {
      id, source, start: point, targets: related(source), motion: sheetMotion(stage, id, source),
      scale: edits.photos?.find(p => p.id === id)?.scale ?? 1,
    }
    active.current = next
    if (next.targets.length < 2 && !source.closest('[data-studio=true]')) return
    const lift = () => {
      if (active.current !== next || points.size !== 1) return
      next.ready = true
      next.motion.lift()
      source.setAttribute('data-moving', '')
    }
    if (event.pointerType === 'touch') next.hold = window.setTimeout(lift, 300)
    else lift()
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const current = active.current
    if (!fingers.current.has(event.pointerId)) return
    const point = { x: event.clientX, y: event.clientY }
    fingers.current.set(event.pointerId, point)
    if (!current) return
    if (!current.span && !current.ready) {
      if (distance(point, current.start) > 10) {
        clearTimeout(current.hold)
        moved.current = true
      }
      return
    }
    if (!current.span && !current.dragging && distance(point, current.start) < 8) return
    moved.current = true
    const { source, motion, start, id, targets, span, scale } = current
    if (span) {
      const points = Array.from(fingers.current.values())
      const width = distance(points[0]!, points[1]!)
      const factor = width / span
      const raw = scale * factor
      if (source.hasAttribute('data-wide')) {
        const side = source.parentElement?.dataset.side === 'right' ? 'right' : 'left'
        current.action = factor < .79 ? { id, mode: 'page', side } : undefined
        motion.pinch('scale(' + Math.max(.45, Math.min(1, factor)) + ')')
        return
      }
      // Snap to the current grid first. Crossing both thresholds takes a
      // deliberate extra stretch. Reverse it before release to keep the grid.
      const extra = width - span / scale
      if (current.expanded) {
        if (raw > 1.17 && extra > 14) return
        current.expanded = false
        motion.reflow(() => flushSync(() => setTrial(undefined)), 'pinch')
      } else if (preview && targets.length > 1 && raw > 1.35 && extra > 32 &&
        !edits?.photos?.some(p => p.id === id && p.featured)) {
        if (current.larger === undefined) current.larger = largerSlot(current, preview)
        if (current.larger) {
          const { page, choice } = current.larger
          current.action = choice
          current.expanded = true
          motion.guide(false, scale)
          motion.reflow(() => flushSync(() => setTrial(page)), 'pinch')
          return
        }
      }
      current.snapped = targets.length >= 3 && raw >= (current.snapped ? .90 : .95)
      const next = Math.abs(width - span) < 2 ? scale : current.snapped ? 1 : Math.max(.1, Math.min(1, Math.round(raw * 100) / 100))
      motion.guide(current.snapped, scale)
      current.action = next === scale ? undefined : { id, scale: next }
      motion.pinch('scale(' + next / scale + ')')
    } else {
      current.dragging = true
      const spread = source.closest<HTMLElement>('[data-studio=true]')
      if (spread) {
        const rect = spread.getBoundingClientRect()
        const fold = rect.left + rect.width * (spread.dataset.pair === 'true' ? .5 : 1)
        const inside = point.y >= rect.top && point.y <= rect.bottom
        const side = source.parentElement?.dataset.side === 'right' ? 'right' : 'left'
        // A facing endpaper also occupies half of the spread. Keep the inner
        // edge of a collage usable for placement on either side of the spine.
        const sheet = source.parentElement!
        const canArrange = targets.filter(t => t.parentElement === sheet).length >= 3 && !sheet.hasAttribute('data-panorama')
        const tolerance = canArrange ? Math.min(16, sheet.clientWidth * .04) : Math.min(26, rect.width * .055)
        if (inside && Math.abs(point.x - fold) < tolerance) {
          if (current.dwell === undefined) {
            if (current.edge) arrange(current)
            current.over?.removeAttribute('data-drop')
            current.over = current.action = undefined
            current.spread = spread
            spread.dataset.fold = 'hold'
            current.dwell = window.setTimeout(() => {
              if (active.current !== current) return
              spread.dataset.fold = 'wide'
              current.action = { id, mode: 'wide', side }
              const pair = previewFold?.(current.action)
              if (pair) previewPaper(spread, pair)
            }, 350)
          }
          motion.drag(point.x - start.x, point.y - start.y)
          return
        }
        clearTimeout(current.dwell)
        current.dwell = undefined
        spread.removeAttribute('data-fold')
        clearProof(spread)
        if (source.hasAttribute('data-wide') && inside && point.x >= rect.left && point.x <= rect.right) {
          current.action = { id, mode: 'page', side: point.x < fold ? 'left' : 'right' }
          motion.drag(point.x - start.x, point.y - start.y)
          return
        }
      }
      const over = targets.find(target => {
        if (target.dataset.photo === id) return false
        const rect = target.getBoundingClientRect()
        return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom
      })
      const drop = !over && preview && !source.parentElement?.hasAttribute('data-panorama') ? edgeDrop(current, point, edits) : undefined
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
    if (!fingers.current.has(event.pointerId)) return
    if (current?.dragging) move(event)
    fingers.current.delete(event.pointerId)
    if (!current) return
    releasing.current = true
    const action = current.action
    finish(action ? () => commit?.(action) : undefined)
  }
  function cancel(event: PointerEvent<HTMLDivElement>) {
    if (fingers.current.delete(event.pointerId)) { releasing.current = true; finish() }
  }
  const touch = commit ? {
    onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: cancel, onLostPointerCapture: cancel,
    onClickCapture(event: MouseEvent) {
      if (moved.current && event.detail) { event.preventDefault(); event.stopPropagation() }
    },
  } : {}
  return { touch, trial, picked, dragging: () => !!active.current?.ready }
}
