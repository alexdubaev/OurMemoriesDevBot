import { createContext, useContext, useEffect, useRef, useState, type ComponentProps } from 'react'
import { BookImage } from './BookImage'
import { SavingDraft } from './draft'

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

function FrameImage(props: ComponentProps<typeof BookImage>) {
  const queue = useContext(ImageQueue)
  const [attempt, setAttempt] = useState(0)
  const [admitted, setAdmitted] = useState(-1)
  const release = useRef<() => void>(undefined)
  const timer = useRef<number>(undefined)
  useEffect(() => {
    if (!queue) return
    const finish = queue(() => setAdmitted(attempt))
    release.current = finish
    return () => { clearTimeout(timer.current); finish() }
  }, [queue, attempt])
  if (!queue) return <BookImage {...props} />
  if (admitted !== attempt) return <span className="book-image" aria-busy="true" />
  return <BookImage {...props} onSize={size => {
    release.current?.()
    props.onSize?.(size)
  }} onFailure={() => {
    release.current?.()
    if (attempt < 2) {
      setAdmitted(-1)
      timer.current = window.setTimeout(() => setAttempt(attempt + 1), 400 * (attempt + 1))
    }
  }} />
}

// The server retires revision-specific URLs before the save response arrives.
// Unmount unfinished previews before PATCH and mount them for the returned revision.
export function DraftImage({ frame, ...props }: ComponentProps<typeof BookImage> & { frame?: boolean }) {
  const saving = useContext(SavingDraft)
  const [loaded, setLoaded] = useState<string>()
  const pending = loaded !== props.path
  // A frame belongs to one photo on this sheet. Keep its painted node until
  // the replacement loads. A subsequent save cancels only the unfinished one.
  const painted = frame && pending ? loaded : undefined
  if (saving && pending && !painted) return <span className="book-image" aria-busy="true" />
  const paths = painted ? (saving ? [painted] : [painted, props.path]) : [props.path]
  return paths.map(path => <FrameImage key={path} {...props} path={path} onSize={size => {
    if (path !== props.path) return
    setLoaded(path)
    props.onSize?.(size)
  }} />)
}
