import { useContext, useState, type ComponentProps } from 'react'
import { BookImage } from './BookImage'
import { SavingDraft } from './draft'

// The server retires revision-specific URLs before the save response arrives.
// Unmount unfinished previews before PATCH and mount them for the returned revision.
export function DraftImage(props: ComponentProps<typeof BookImage>) {
  const saving = useContext(SavingDraft)
  const [loaded, setLoaded] = useState<string>()
  if (saving && loaded !== props.path) return <span className="book-image" aria-busy="true" />
  return <BookImage {...props} onSize={size => {
    setLoaded(props.path)
    props.onSize?.(size)
  }} />
}
