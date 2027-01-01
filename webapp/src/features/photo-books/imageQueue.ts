import { createContext } from 'react'

// Admission belongs to one open editor. It holds mount callbacks only, never
// image bytes or URLs. A waiting frame is still busy for sheet readiness.
export function createImageQueue() {
  const waiting = new Set<() => void>()
  let active = 0
  function advance() {
    if (active < 3) waiting.values().next().value?.()
  }
  return (mount: () => void) => {
    let running = false
    const start = () => {
      waiting.delete(start)
      running = true
      active++
      mount()
    }
    waiting.add(start)
    advance()
    return () => {
      waiting.delete(start)
      if (!running) return
      running = false
      active--
      advance()
    }
  }
}

export const ImageQueue = createContext<ReturnType<typeof createImageQueue> | null>(null)
