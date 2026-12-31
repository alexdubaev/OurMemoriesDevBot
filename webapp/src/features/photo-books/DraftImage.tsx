import { useContext, useEffect, useState, type ComponentProps } from 'react'
import { BookImage } from './BookImage'
import { SavingDraft } from './draft'

// The server retires revision-specific URLs before the save response arrives.
// Unmount unfinished previews before PATCH and mount them for the returned revision.
export function DraftImage({ frame, ...props }: ComponentProps<typeof BookImage> & { frame?: boolean }) {
  const saving = useContext(SavingDraft)
  const [loaded, setLoaded] = useState<string>()
  const pending = loaded !== props.path
  // DraftPage keys each frame by photo within the current book. Let its existing
  // node finish painting while the newly confirmed revision decodes. Never
  // remount an old URL, keep a second copy, or transition across a conflict.
  if (pending && saving && loaded) setLoaded(undefined)
  const outgoing = frame && pending && !saving ? loaded : undefined
  useEffect(() => {
    if (!outgoing) return
    const timer = setTimeout(() => setLoaded(current => current === outgoing ? undefined : current), 250)
    return () => clearTimeout(timer)
  }, [outgoing])
  if (saving && pending) return <span className="book-image" aria-busy="true" />
  const paths = outgoing ? [outgoing, props.path] : [props.path]
  return paths.map(path => <BookImage key={path} {...props} path={path} onSize={size => {
    if (path !== props.path) return
    setLoaded(path)
    props.onSize?.(size)
  }} />)
}
