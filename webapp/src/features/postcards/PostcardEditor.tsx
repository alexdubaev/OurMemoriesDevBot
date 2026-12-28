import { useEffect, useRef, useState } from 'react'
import { Typography as Text } from '@/components/typography'

import { monthLabel } from './caption'
import { getTemplate, seriesNames, templates, type PostcardData } from './catalog'
import { preparePhoto, type Crop } from './photo'
import { Postcard } from './Postcard'

export interface PostcardEditorProps {
  data: PostcardData
  onChange: (data: PostcardData) => void
  series?: readonly string[]
  onPickFamilyPhoto?: () => Promise<Blob | null>
}

const cropControls = ['zoom', 'x', 'y'] as const
const months = Array.from({ length: 13 }, (_, n) => n + 1)
const defaultCrop = { x: 50, y: 50, zoom: 1 }

function PhotoChooser({ data, onChange, onPickFamilyPhoto }: PostcardEditorProps) {
  const [file, setFile] = useState<Blob>()
  const [crop, setCrop] = useState<Crop>()
  const [preview, setPreview] = useState<string>()
  const [issue, setIssue] = useState('')
  const [pending, setPending] = useState(false)
  const [picking, setPicking] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])

  const show = async (source: Blob, next?: Crop) => {
    const revision = ++generation.current
    setIssue('')
    setPending(true)
    setCrop(next)
    try {
      const photo = await preparePhoto(source, next)
      if (revision !== generation.current) return
      setFile(source)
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
  return <div className="pc-photo">
    <div className="pc-row">
      <input hidden ref={input} type="file" accept="image/jpeg,image/webp,image/png" aria-label="Файл фотографии"
        onChange={(e) => {
          const selected = e.target.files?.[0]
          e.target.value = ''
          if (selected) void show(selected)
        }} />
      <button type="button" disabled={picking} onClick={() => input.current?.click()}>
        <Text variant="label">{data.photo ? 'Заменить фото' : 'Фото с устройства'}</Text>
      </button>
      {onPickFamilyPhoto && <button type="button" disabled={picking} onClick={async () => {
        setPicking(true)
        try {
          const selected = await onPickFamilyPhoto()
          if (selected) await show(selected)
        } catch {
          setIssue('Не удалось открыть семейный снимок. Проверьте доступ и попробуйте снова.')
        } finally {
          setPicking(false)
        }
      }}><Text variant="label">Из семейного архива</Text></button>}
      {data.photo && <button type="button" onClick={() => {
        generation.current++
        setFile(undefined)
        setPreview(undefined)
        setPending(false)
        setIssue('')
        onChange({ ...data, photo: undefined })
      }}><Text variant="label">Убрать фото</Text></button>}
    </div>
    {issue && <Text variant="bodySm" role="alert">{issue}</Text>}
    {file && preview && <div className="pc-crop">
      <img src={preview} alt="Выбранная область фотографии" />
      {crop && cropControls.map((field) => <label key={field}>
        <Text variant="label">{{zoom: 'Масштаб', x: 'По горизонтали', y: 'По вертикали'}[field]}</Text>
        <input type="range" min={field === 'zoom' ? 1 : 0} max={field === 'zoom' ? 4 : 100}
          step={field === 'zoom' ? 0.05 : 1} value={crop[field]}
          onChange={adjust(field)} />
      </label>)}
      <div className="pc-row">
        <button type="button" onClick={() => void show(file, crop ? undefined : defaultCrop)}>
          <Text variant="label">{crop ? 'Вернуть исходный кадр' : 'Кадрировать'}</Text>
        </button>
        <button type="button" disabled={pending || !!issue} className="pc-primary" onClick={() => {
          onChange({ ...data, photo: preview })
          setPreview(undefined)
        }}><Text variant="label">Добавить в открытку</Text></button>
        <button type="button" onClick={() => {
          generation.current++
          setPreview(undefined)
          setPending(false)
          setIssue('')
        }}><Text variant="label">Отмена</Text></button>
      </div>
      <Text variant="bodySm">Получатели увидят отдельную копию. Сохранённые у них картинки останутся даже после отзыва доступа.</Text>
    </div>}
    {file && !preview && data.photo && <button type="button" onClick={() => void show(file, crop)}>
      <Text variant="label">Изменить кадр</Text>
    </button>}
  </div>
}

export function PostcardEditor(props: PostcardEditorProps) {
  const { data, onChange, series } = props
  const active = getTemplate(data.templateId)
  const [filter, setFilter] = useState(active.series)
  const [withPhoto, setWithPhoto] = useState(true)
  const choices = Object.keys(seriesNames).filter((entry) => !series || series.includes(entry))
  const visible = choices.includes(filter) ? filter : choices[0]
  const event = ['birthday', 'winter', 'birth', 'christening', 'custom'].includes(active.series)
  const renderField = (key: 'title' | 'date' | 'age' | 'message' | 'duration' | 'occasion', label: string) => {
    const attrs = {
      value: data[key] ?? '',
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...data, [key]: e.target.value }),
    }
    return <label>
      <Text variant="label">{label}</Text>
      {key === 'message' ? <textarea {...attrs} rows={4} maxLength={480} />
        : <input {...attrs} type={key === 'date' && (!data.date || /^\d{4}-\d\d-\d\d$/.test(data.date)) ? 'date' : 'text'}
          inputMode={key === 'age' ? 'numeric' : undefined} maxLength={key === 'age' ? 3 : key === 'title' ? 100 : 48} />}
    </label>
  }
  return <section className="pc-editor" aria-label="Редактор открытки">
    <div className="pc-stage">
      <Postcard data={data} />
      <Text variant="bodySm">{active.name}</Text>
    </div>
    <div className="pc-fields">
      <div className="pc-row">
        {choices.length > 1 && <label>
          <Text variant="label">Серия</Text>
          <select value={visible} onChange={(e) => setFilter(e.target.value)}>
            {choices.map((key) => <option key={key} value={key}>{seriesNames[key]}</option>)}
          </select>
        </label>}
        {data.photo && <label>
          <Text variant="label">Миниатюры</Text>
          <select value={withPhoto ? 'photo' : 'art'} onChange={(e) => setWithPhoto(e.target.value === 'photo')}>
            <option value="photo">С фото</option><option value="art">Без фото</option>
          </select>
        </label>}
      </div>
      <div className="pc-samples" role="group" aria-label="Оформление">
        {templates.filter((t) => t.series === visible).map((t) => (
          <button type="button" key={t.id} aria-label={t.name} aria-pressed={t.id === data.templateId}
            onClick={() => onChange({ ...data, templateId: t.id })}>
            <Postcard thumbnail data={{ ...data, title: data.title.trim() || t.name, templateId: t.id, photo: withPhoto ? data.photo : undefined }} />
            <Text variant="label">{t.name}</Text>
          </button>
        ))}
      </div>
      {renderField('title', 'Заголовок')}
      {(active.series === 'custom' || data.occasion !== undefined) && renderField('occasion', 'Повод')}
      {event && <div className="pc-row">{renderField('date', 'Дата')}{renderField('age', 'Возраст, по желанию')}</div>}
      {active.series === 'year' && <label>
        <Text variant="label">Памятная дата</Text>
        <select value={data.month ?? ''} onChange={(e) => onChange({ ...data, month: Number(e.target.value) || undefined })}>
          <option value="">Не указывать</option>
          {months.map((n) => <option key={n} value={n}>{monthLabel(n)}</option>)}
        </select>
      </label>}
      {active.id === 'memory-2' && renderField('duration', 'Длительность записи')}
      {renderField('message', 'Личные слова')}
      <PhotoChooser {...props} />
    </div>
  </section>
}
