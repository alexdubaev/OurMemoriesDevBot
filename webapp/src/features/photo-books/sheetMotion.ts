// Move the existing photo nodes, including when a swap changes the layout.
// The transparent hit targets stay anchored to the sheet during the gesture.
export function sheetMotion(stage: HTMLElement, id: string) {
  const frames = Array.from(stage.querySelectorAll<HTMLElement>('[data-frame]'))
  const source = frames.find(node => node.dataset.frame === id)
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  let neighbor: HTMLElement | undefined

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
  function hover(next?: HTMLElement) {
    if (next === neighbor || !source) return
    if (neighbor) position(neighbor, neighbor.getBoundingClientRect())
    neighbor = next
    if (!next) return
    const x = source.offsetLeft - next.offsetLeft + (source.offsetWidth - next.offsetWidth) / 2
    const y = source.offsetTop - next.offsetTop + (source.offsetHeight - next.offsetHeight) / 2
    const scale = Math.min(source.offsetWidth / next.offsetWidth, source.offsetHeight / next.offsetHeight)
    position(next, next.getBoundingClientRect(), 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')')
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
    const neighbors = frames.filter(f => f !== source)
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
    move(transform: string, pinch: boolean, to?: string) {
      if (!source) return
      source.dataset.lift = pinch ? 'pinch' : 'drag'
      source.style.transform = transform
      hover(frames.find(frame => frame.dataset.frame === to))
    },
    finish(apply?: () => void) {
      if (!source?.hasAttribute('data-lift')) { apply?.(); return }
      const before = frames.map(frame => frame.getBoundingClientRect())
      guide(false, 1)
      source.removeAttribute('data-lift')
      for (const frame of frames) frame.style.removeProperty('transform')
      apply?.()
      frames.forEach((frame, i) => position(frame, before[i]!))
    },
  }
}
