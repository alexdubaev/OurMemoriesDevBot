import { useEffect, useRef, useState } from 'react'
import { Typography as Text } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import { preparePhoto, type Crop } from './photo'
import type { PhotoLibraryProps, PostcardEditorProps } from './PostcardEditor'
import { PostcardScreen } from './PostcardScreen'

const cropControls = ['zoom', 'x', 'y'] as const
const defaultCrop = { x: 50, y: 50, zoom: 1 }

function Library({ render, ...props }: PhotoLibraryProps & { render: NonNullable<PostcardEditorProps['library']> }) {
  return render(props)
}

export function PhotoChooser({ data, onDetails, library, onChange, onPhotoChange, onPickFamilyPhoto }: PostcardEditorProps) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState<{ title: string; back: () => void }>()
  const [original, setOriginal] = useState<{ file: Blob; crop?: Crop; preview: string }>()
  const [file, setFile] = useState<Blob>()
  const [crop, setCrop] = useState<Crop>()
  const [preview, setPreview] = useState<string>()
  const [issue, setIssue] = useState('')
  const [pending, setPending] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  function reset() {
    generation.current++
    setPending(false)
    setIssue('')
    setFile(undefined)
    setPreview(undefined)
    setCrop(undefined)
  }
  function close() { reset(); setPage(undefined); setOpen(false) }
  function apply(photo?: string) {
    setOriginal(photo && file ? { file, crop, preview: photo } : undefined)
    if (onPhotoChange) onPhotoChange(photo)
    else onChange({ ...data, photo })
    close()
  }
  const show = async (source: Blob, next?: Crop) => {
    const revision = ++generation.current
    setFile(source)
    setIssue('')
    setPending(true)
    setCrop(next)
    try {
      const photo = await preparePhoto(source, next)
      if (revision !== generation.current) return
      setPreview(photo)
    } catch (error) {
      if (revision === generation.current) {
        setIssue(error instanceof DOMException ? 'Не удалось прочитать фото. Выберите другой снимок.' : (error as Error).message)
      }
    } finally {
      if (revision === generation.current) setPending(false)
    }
  }

  const adjust = (name: keyof Crop) => (e: React.ChangeEvent<HTMLInputElement>) => {
    if (file && crop) void show(file, { ...crop, [name]: Number(e.target.value) })
  }
  const device = <button type="button" className="pc-primary" disabled={pending} onClick={() => input.current?.click()}>
    <Text variant="memoryButton">Фото с устройства</Text>
  </button>
  return <>
    <button type="button" onClick={() => setOpen(true)}>
      <WebpIcon name="photo" decorative size={onDetails ? 18 : 24}/><Text variant="memoryButton">Фото</Text>
    </button>
    {open && <PostcardScreen title={file ? 'Кадр для открытки' : page?.title ?? 'Выберите фото'} className="pc-photo"
      back={file ? reset : page?.back ?? close} actions={file ? <>
        <button type="button" disabled={pending || !preview || !!issue} className="pc-primary" onClick={() => apply(preview)}>
          <Text variant="memoryButton">Добавить в открытку</Text>
        </button>
        <button type="button" onClick={close}><Text variant="memoryButton">Отмена</Text></button>
      </> : device}>
      <input hidden ref={input} type="file" accept="image/jpeg,image/webp,image/png" aria-label="Файл фотографии"
        onChange={e => {
          const selected = e.target.files?.[0]
          e.target.value = ''
          if (selected) void show(selected)
        }}/>
      {issue && <Text variant="memoryBody" role="alert">{issue}</Text>}
      <div hidden={!!file}>
        {data.photo && !page && <div className="pc-existing">
          <img alt="Фото на открытке" src={data.photo}/>
          {original?.preview === data.photo && <button type="button" onClick={() => void show(original.file, original.crop)}>
            <Text variant="memoryButton">Изменить кадр</Text>
          </button>}
          <button type="button" onClick={() => apply()}><Text variant="memoryButton">Убрать фото</Text></button>
        </div>}
        {library && <Library render={library} active={!file} navigate={setPage} finish={blob => void show(blob)}/>}
        {onPickFamilyPhoto && <button type="button" disabled={pending} onClick={async () => {
          const revision = ++generation.current
          setPending(true)
          try {
            const selected = await onPickFamilyPhoto()
            if (selected && revision === generation.current) await show(selected)
          } catch {
            if (revision === generation.current) setIssue('Проверьте доступ к семейным снимкам и попробуйте снова.')
          } finally {
            if (revision === generation.current) setPending(false)
          }
        }}><Text variant="memoryButton">Из семейного архива</Text></button>}
        {!library && !onPickFamilyPhoto && !data.photo && <Text variant="memoryBody">Выберите JPEG, PNG или WebP до 24 МБ. В открытку попадёт отдельная уменьшенная копия.</Text>}
      </div>
      {file && !preview && pending && <Text variant="memoryBody" role="status">Готовим снимок…</Text>}
      {file && preview && <div className="pc-crop">
        <img src={preview} alt="Выбранная область фотографии"/>
      {crop && cropControls.map((field) => <label key={field}>
        <Text variant="label">{{zoom: 'Масштаб', x: 'По горизонтали', y: 'По вертикали'}[field]}</Text>
        <input type="range" min={field === 'zoom' ? 1 : 0} max={field === 'zoom' ? 4 : 100}
          step={field === 'zoom' ? 0.05 : 1} value={crop[field]}
          onChange={adjust(field)} />
      </label>)}
        <button type="button" onClick={() => void show(file, crop ? undefined : defaultCrop)}>
          <Text variant="memoryButton">{crop ? 'Вернуть исходный кадр' : 'Кадрировать'}</Text>
        </button>
        <Text variant="memoryCaption">{onPhotoChange
          ? 'Гости увидят копию фото. Если они её сохранят, она останется у них после отзыва приглашения.'
          : 'На открытке будет отдельная копия фото.'}</Text>
      </div>}
    </PostcardScreen>}
  </>
}
