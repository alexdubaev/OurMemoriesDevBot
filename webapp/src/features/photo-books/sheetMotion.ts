// Move the existing photo nodes, including when a swap changes the layout.
// The transparent hit targets stay anchored to the sheet during the gesture.
export function sheetMotion(stage: HTMLElement, id: string, target: HTMLElement) {
  const frames = Array.from(stage.querySelectorAll<HTMLElement>('[data-frame]'))
  const source = frames.find(node => node.dataset.frame === id && target.parentElement?.contains(node))
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  let neighbor: HTMLElement | undefined
  let docked: HTMLElement | undefined

  function position(frame: HTMLElement, from: DOMRect, end = 'none') {
    for (const animation of frame.getAnimations()) {
      if (animation.id === 'book-shift') animation.cancel()
    }
    frame.style.removeProperty('transform')
    const to = frame.getBoundingClientRect()
    if (end !== 'none') frame.style.transform = end
    if (reduced || !frame.isConnected || !to.width || !to.height) return
    const x = from.left - to.left + (from.width - to.width) / 2
    const y = from.top - to.top + (from.height - to.height) / 2
    const sx = from.width / to.width
    const sy = from.height / to.height
    if (end === 'none' && Math.abs(x) + Math.abs(y) < .5 && Math.abs(1 - sx) + Math.abs(1 - sy) < .01) return
    const start = 'translate(' + x + 'px,' + y + 'px) scale(' + sx + ',' + sy + ')'
    frame.animate([{ transform: start }, { transform: end }], {
      id: 'book-shift', duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)',
    })
  }
  function fitInto(frame: HTMLElement, slot: HTMLElement, inset = 1) {
    const x = (slot.closest<HTMLElement>('[data-sheet]')!.offsetLeft - frame.closest<HTMLElement>('[data-sheet]')!.offsetLeft) + slot.offsetLeft - frame.offsetLeft + (slot.offsetWidth - frame.offsetWidth) / 2
    const y = slot.offsetTop - frame.offsetTop + (slot.offsetHeight - frame.offsetHeight) / 2
    const scale = inset * Math.min(slot.offsetWidth / frame.offsetWidth, slot.offsetHeight / frame.offsetHeight)
    return 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')'
  }
  function hover(next?: HTMLElement) {
    if (next === neighbor || !source) return
    if (neighbor) position(neighbor, neighbor.getBoundingClientRect())
    neighbor = next
    if (!next) return
    position(next, next.getBoundingClientRect(), fitInto(next, source))
  }
  const paper = source?.parentElement
  function guide(active: boolean, scale: number) {
    if (!paper || !source) return
    if (!active) {
      paper.removeAttribute('data-guide')
      for (const prop of ['left', 'top', 'width', 'height']) paper.style.removeProperty('--guide-' + prop)
      return
    }
    if (paper.hasAttribute('data-guide')) return
    const width = source.offsetWidth / scale
    const height = source.offsetHeight / scale
    const left = source.offsetLeft + (source.offsetWidth - width) / 2
    const top = source.offsetTop + (source.offsetHeight - height) / 2
    const neighbors = frames.filter(f => f !== source && f.parentElement === paper)
    const x = Math.min(...neighbors.map(f => f.offsetLeft))
    const y = Math.min(...neighbors.map(f => f.offsetTop))
    const right = Math.max(...neighbors.map(f => f.offsetLeft + f.offsetWidth))
    const bottom = Math.max(...neighbors.map(f => f.offsetTop + f.offsetHeight))
    const vertical = Math.abs(left - x) < 2 && Math.abs(left + width - right) < 2
    const horizontal = Math.abs(top - y) < 2 && Math.abs(top + height - bottom) < 2
    paper.dataset.guide = horizontal ? 'row' : vertical ? 'column' : 'slot'
    const bounds = {
      left: horizontal ? Math.min(x, left) : left, top: vertical ? Math.min(y, top) : top,
      width: horizontal ? Math.max(right, left + width) - Math.min(x, left) : width,
      height: vertical ? Math.max(bottom, top + height) - Math.min(y, top) : height,
    }
    for (const [prop, value] of Object.entries(bounds)) paper.style.setProperty('--guide-' + prop, value + 'px')
  }
  return {
    guide,
    lift() {
      if (!source) return
      for (const animation of source.getAnimations()) if (animation.id === 'book-shift') animation.cancel()
      source.dataset.lift = 'press'
      if (!reduced) source.style.transform = 'translateY(-7px) scale(1.09)'
    },
    pinch(transform: string) {
      if (!source) return
      hover()
      docked = undefined
      source.dataset.lift = 'pinch'
      source.style.removeProperty('translate')
      for (const animation of source.getAnimations()) if (animation.id === 'book-shift') animation.cancel()
      source.style.transform = transform
    },
    drag(dx: number, dy: number, to?: string) {
      if (!source) return
      const next = frames.find(frame => frame.dataset.frame === to)
      const slot = next && (next.offsetWidth < source.offsetWidth || next.offsetHeight < source.offsetHeight) ? next : undefined
      const changing = slot !== docked
      const before = changing ? source.getBoundingClientRect() : undefined
      const first = source.dataset.lift !== 'drag'
      source.dataset.lift = 'drag'
      hover(next)
      docked = slot
      // Only translation tracks the finger. Finishing a size animation must not
      // delay the next pointer movement or change the sheet's hit targets.
      source.style.translate = slot ? '' : dx + 'px ' + dy + 'px'
      if (before) position(source, before, slot ? fitInto(source, slot, .87) : 'translateY(-7px) scale(1.09)')
      else if (first) source.style.transform = 'translateY(-7px) scale(1.09)'
    },
    reflow(show: () => void, mode: 'drag' | 'pinch' = 'drag') {
      if (!source) return
      const before = frames.map(frame => frame.getBoundingClientRect())
      neighbor = docked = undefined
      source.dataset.lift = mode
      source.style.removeProperty('translate')
      for (const frame of frames) frame.style.removeProperty('transform')
      show()
      frames.forEach((frame, i) => position(frame, before[i]!))
    },
    finish(apply?: () => void) {
      if (!source?.hasAttribute('data-lift')) { apply?.(); return }
      const before = frames.map(frame => frame.getBoundingClientRect())
      guide(false, 1)
      source.removeAttribute('data-lift')
      source.style.removeProperty('translate')
      for (const frame of frames) frame.style.removeProperty('transform')
      apply?.()
      frames.forEach((frame, i) => position(frame, before[i]!))
    },
  }
}
