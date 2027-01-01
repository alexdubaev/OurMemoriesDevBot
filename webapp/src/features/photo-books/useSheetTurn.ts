import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'

// Only the first image in each frame is painted during a draft revision change.
export function sheetState(sheet: Element | null) {
  if (!sheet) return 'loading'
  for (const slot of sheet.querySelectorAll('.book-image:first-child')) {
    if (slot.getAttribute('aria-busy') === 'true') return 'loading'
    const image = slot.querySelector('img')
    if (image && !image.complete) return 'loading'
    if (!image?.naturalWidth) return 'failed'
  }
  return 'ready'
}

export function leaves(index: number, last: number) {
  return index >= 2 && index + 1 < last ? [index, index + 1] : [index]
}
export function previous(index: number, last: number) {
  const page = Math.max(0, index - 1)
  return page >= 2 && page < last ? page - page % 2 : page
}

// Prepare the whole short book before revealing it.
// Do not restart the opening screen on autosave or while returning from tools.
export function useOpening(spread: React.RefObject<HTMLElement | null>, enabled: boolean) {
  const [opening, setOpening] = useState(enabled)
  const [ready, setReady] = useState(0)
  const [incomplete, setIncomplete] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const waiting = enabled && opening
  useLayoutEffect(() => {
    const node = spread.current
    if (!node || !waiting) return
    const inspect = () => {
      const states = Array.from(node.querySelectorAll('[data-sheet]'), sheetState)
      const done = states.filter(s => s === 'ready').length
      setReady(done)
      if (done === states.length) setOpening(false)
      if (states.includes('failed')) setIncomplete(true)
    }
    const observer = new MutationObserver(inspect)
    observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] })
    node.addEventListener('load', inspect, true)
    node.addEventListener('error', inspect, true)
    const timeout = window.setTimeout(() => setIncomplete(true), 20000)
    inspect()
    return () => {
      observer.disconnect()
      node.removeEventListener('load', inspect, true)
      node.removeEventListener('error', inspect, true)
      clearTimeout(timeout)
    }
  }, [waiting, attempt, spread])
  return { waiting, ready, incomplete, attempt,
    retry: () => { setIncomplete(false); setAttempt(n => n + 1) } }
}

export function useSheetTurn(enabled: boolean, index: number, last: number, turn: (next: number) => void,
  animate: (root: HTMLElement, from: number, to: number) => void, stop: (root: HTMLElement) => void) {
  const spread = useRef<HTMLDivElement>(null)
  const [recent, setRecent] = useState<number[]>([])
  const [request, setRequest] = useState<{ from: number; to: number }>()
  const [failed, setFailed] = useState<number>()
  const pending = enabled && request?.from === index && request.to <= last ? request.to : undefined
  if (request && pending === undefined) setRequest(undefined)
  if (failed !== undefined && (!enabled || failed > last || failed === index)) setFailed(undefined)
  const cursor = pending ?? index
  const windowPages = [...new Set([index, cursor, cursor + leaves(cursor, last).length, previous(cursor, last), ...recent])]
    .filter(n => n >= 0 && n <= last && n !== failed).slice(0, 4).flatMap(n => leaves(n, last))
  // Keep short books mounted from opening to close. Larger volumes use a
  // bounded neighbourhood, with the current and requested sheets first.
  const positions = enabled && last <= 8
    ? [...windowPages, ...Array.from({ length: last + 1 }, (_, n) => n).filter(n =>
      failed === undefined || !leaves(failed, last).includes(n))]
    : windowPages
  function status(root: Element, next: number) {
    const states = leaves(next, last).map(n => sheetState(root.querySelector('[data-sheet="' + n + '"]')))
    return states.includes('failed') ? 'failed' : states.includes('loading') ? 'loading' : 'ready'
  }

  function show(next: number, animated = true) {
    setRequest(undefined)
    if (next === index) return
    if (enabled) setRecent(old => [index, ...old.filter(n => n !== index && n !== next)].slice(0, 3))
    if (enabled && animated && spread.current) animate(spread.current, index, next)
    turn(next)
  }
  function change(next: number, animated = true) {
    setFailed(undefined)
    const root = spread.current
    // A cold request also supersedes a settling corner, before its done callback.
    if (root) stop(root)
    if (!enabled || next === index || !root || status(root, next) === 'ready') {
      show(next, animated)
      return
    }
    // A slow turn keeps the current sheet and its counter together.
    setRequest({ from: index, to: next })
  }

  const complete = useEffectEvent(show)
  const inspect = useEffectEvent(status)
  useLayoutEffect(() => {
    if (pending === undefined) return
    const sheet = spread.current
    if (!sheet) return
    // The animation inserts its canvas under the observed root. Disconnect
    // synchronously before that mutation, without waiting for React to commit.
    const finish = (ready: boolean) => {
      disconnect()
      if (ready) complete(pending)
      else { setFailed(pending); setRequest(undefined) }
    }
    const check = () => {
      const result = inspect(sheet, pending)
      if (result !== 'loading') finish(result === 'ready')
    }
    const observer = new MutationObserver(check)
    observer.observe(sheet, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] })
    sheet.addEventListener('load', check, true)
    sheet.addEventListener('error', check, true)
    const timeout = window.setTimeout(() => finish(false), 15000)
    const disconnect = () => {
      observer.disconnect()
      sheet.removeEventListener('load', check, true)
      sheet.removeEventListener('error', check, true)
      clearTimeout(timeout)
    }
    check()
    return disconnect
  }, [pending, last])

  return { spread, positions: [...new Set(positions)], cursor, change,
    cancel: () => setRequest(undefined), failed: enabled ? failed : undefined }
}
