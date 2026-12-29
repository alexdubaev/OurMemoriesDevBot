import { useState, type ReactNode } from 'react'
import { Typography as Text } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import { monthLabel } from './caption'
import { getTemplate, type PostcardData } from './catalog'
import { Postcard } from './Postcard'
import { DesignPicker } from './DesignPicker'
import { PhotoChooser } from './PhotoChooser'

export type PhotoLibraryProps = {
  finish: (file: Blob) => void
  navigate: (page?: { title: string; back: () => void }) => void
  active: boolean
}

export interface PostcardEditorProps {
  data: PostcardData
  onChange: (data: PostcardData) => void
  series?: readonly string[]
  onPickFamilyPhoto?: () => Promise<Blob | null>
  library?: (props: PhotoLibraryProps) => ReactNode
  onDetails?: () => void
  onPhotoChange?: (photo?: string) => void
}

const months = Array.from({ length: 13 }, (_, n) => n + 1)

export function PostcardFields({ data, onChange, invitation }: PostcardEditorProps & {
  invitation?: { profileBirthday: boolean; custom: boolean; family: boolean }
}) {
  const active = getTemplate(data.templateId)
  const event = ['birthday', 'winter', 'birth', 'christening', 'custom'].includes(active.series)
  const renderField = (key: 'title' | 'date' | 'age' | 'message' | 'duration' | 'occasion', label: string) => {
    const attrs = {
      value: data[key] ?? '',
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...data, [key]: e.target.value }),
    }
    return <label>
      <Text variant="label">{label}</Text>
      {key === 'message' ? <textarea {...attrs} rows={4} maxLength={480} placeholder={invitation ? 'Приходите отмечать вместе с нами!' : undefined} />
        : <input {...attrs} type={key === 'date' && (!data.date || /^\d{4}-\d\d-\d\d$/.test(data.date)) ? 'date' : 'text'}
          inputMode={key === 'age' ? 'numeric' : undefined} maxLength={key === 'age' ? 3 : key === 'title' ? 100 : 48} />}
    </label>
  }
  return <div className="pc-fields">
      {renderField('title', invitation?.family ? 'Имя на открытке' : 'Заголовок')}
      {(invitation ? invitation.custom : active.series === 'custom' || data.occasion !== undefined) && renderField('occasion', 'Повод')}
      {event && !invitation?.profileBirthday && <div className="pc-row">
        {renderField('date', 'Дата')}
        {!invitation?.family && renderField('age', 'Возраст, по желанию')}
      </div>}
      {active.series === 'year' && <label>
        <Text variant="label">Памятная дата</Text>
        <select value={data.month ?? ''} onChange={(e) => onChange({ ...data, month: Number(e.target.value) || undefined })}>
          <option value="">Не указывать</option>
          {months.map((n) => <option key={n} value={n}>{monthLabel(n)}</option>)}
        </select>
      </label>}
      {active.id === 'memory-2' && renderField('duration', 'Длительность записи')}
      {renderField('message', invitation ? 'Слова для гостей' : 'Личные слова')}
  </div>
}

export function PostcardEditor(props: PostcardEditorProps) {
  const { data, onChange, series, onDetails } = props
  const [design, setDesign] = useState(false)
  return <section className="pc-editor" aria-label="Редактор открытки">
    <div className="pc-stage"><Postcard data={data}/></div>
    <div className="pc-tools">
      {onDetails && <button type="button" onClick={onDetails}>
        <WebpIcon name="edit" decorative size={18}/><Text variant="memoryButton">Подписать открытку</Text>
      </button>}
      <PhotoChooser {...props}/>
      <button type="button" onClick={() => setDesign(true)}>
        <WebpIcon name="palette" decorative size={onDetails ? 18 : 24}/><Text variant="memoryButton">Дизайн</Text>
      </button>
    </div>
    {design && <DesignPicker data={data} series={series} choose={next => { onChange(next); setDesign(false) }} cancel={() => setDesign(false)}/>}
    {!onDetails && <PostcardFields {...props}/>}
  </section>
}
