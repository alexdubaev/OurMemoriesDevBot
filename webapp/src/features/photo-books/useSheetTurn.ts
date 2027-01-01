import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'

// Only the first image in each frame is painted during a draft revision change.
function state(sheet: Element | null) {
  if (!sheet) return 'loading'
  for (const slot of sheet.querySelectorAll('.book-image:first-child')) {
    if (slot.getAttribute('aria-busy') === 'true') return 'loading'
    const image = slot.querySelector('img')
    if (image && !image.complete) return 'loading'
    if (!image?.naturalWidth) return 'failed'
  }
  return 'ready'
}

export function useSheetTurn(enabled: boolean, index: number, last: number, turn: (next: number) => void) {
  const spread = useRef<HTMLDivElement>(null)
  const [recent, setRecent] = useState<number[]>([])
  const [request, setRequest] = useState<{ from: number; to: number }>()
  const [failed, setFailed] = useState<number>()
  const pending = enabled && request?.from === index && request.to <= last ? request.to : undefined
  if (request && pending === undefined) setRequest(undefined)
  if (failed !== undefined && (!enabled || failed > last || failed === index)) setFailed(undefined)
  const cursor = pending ?? index
  const positions = [...new Set([index, cursor, cursor + 1, cursor - 1, ...recent])]
    .filter(n => n >= 0 && n <= last).slice(0, 5)

  function show(next: number) {
    setRequest(undefined)
    if (next === index) return
    if (enabled) setRecent(old => [index, ...old.filter(n => n !== index && n !== next)].slice(0, 3))
    turn(next)
  }
  function change(next: number) {
    setFailed(undefined)
    const root = spread.current
    if (!enabled || next === index || !root || state(root.querySelector(`[data-sheet="${next}"]`)) === 'ready') {
      show(next)
      return
    }
    // A cold turn leaves the current sheet and its counter together. Another
    // arrow press can skip ahead or cancel without waiting for a slow response.
    setRequest({ from: index, to: next })
  }

  const complete = useEffectEvent(show)
  useLayoutEffect(() => {
    if (pending === undefined) return
    const sheet = spread.current?.querySelector(`[data-sheet="${pending}"]`)
    if (!sheet) return
    const fail = () => { setFailed(pending); setRequest(undefined) }
    const check = () => {
      const status = state(sheet)
      if (status === 'ready') complete(pending)
      if (status === 'failed') fail()
    }
    const observer = new MutationObserver(check)
    observer.observe(sheet, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-busy'] })
    sheet.addEventListener('load', check, true)
    sheet.addEventListener('error', fail, true)
    const timeout = window.setTimeout(fail, 15000)
    check()
    return () => {
      observer.disconnect()
      sheet.removeEventListener('load', check, true)
      sheet.removeEventListener('error', fail, true)
      clearTimeout(timeout)
    }
  }, [pending])

  return { spread, positions: positions.filter(n => n === index || n !== failed), cursor, change,
    cancel: () => setRequest(undefined), failed: enabled ? failed : undefined }
}
