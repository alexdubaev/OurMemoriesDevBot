import { useEffect, useRef, useState } from 'react'
import type { GiftEventAction, GiftEventCard, GiftPriority } from '@web-app-demo/contracts'
import { Typography as Text } from '@/components/typography'
import { PostcardEditor, type PostcardData } from '@/features/postcards'
import { Button, Check, Field, PriorityPicker } from './EventControls'
import { FamilyPhotoPicker } from './FamilyPhotoPicker'
import { occasions, postcard, type Birthday, type FamilySource, type GiftItem, type SelectedEvent } from './event-api'

const series = { birthday: 'birthday', newYear: 'winter', birth: 'birth', christening: 'christening', other: 'custom' }
export type SaveEvent = Omit<Extract<GiftEventAction, { action: 'save' }>, 'requestId'>

export function EventEditor({ initial, birthday, childName, source, gifts, more, onMore, onCreate, added, busy, onCancel, save, issue }: {
  initial: SelectedEvent | null; birthday?: Birthday; childName?: string; source?: FamilySource
  gifts: GiftItem[]; more: boolean; onMore: () => void; onCreate: () => void; added?: string
  busy: boolean; onCancel: () => void; save: (input: SaveEvent) => void; issue: string
}) {
  const [occasion, setOccasion] = useState<GiftEventCard['occasion']>(initial?.card.occasion ?? 'birthday')
  const [data, setData] = useState<PostcardData>(() => initial ? postcard(initial.card) : {
    templateId: 'birthday-1', title: childName || 'Приглашаем на праздник', occasion: occasions.birthday, message: '',
  })
  const [timezone, setTimezone] = useState(initial?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [confirmed, setConfirmed] = useState(false)
  const [consent, setConsent] = useState(initial?.photoConsent ?? false)
  const [selected, setSelected] = useState(() => new Map(initial?.items.map(item => [item.giftId, item.priority])))
  const [picking, setPicking] = useState(false)
  const resolve = useRef<((value: Blob | null) => void) | null>(null)
  const alreadyAdded = useRef(added)
  useEffect(() => {
    if (added && added !== alreadyAdded.current) {
      alreadyAdded.current = added
      setSelected(prev => new Map(prev).set(added, null))
    }
  }, [added])
  useEffect(() => () => { resolve.current?.(null) }, [])
  function select(id: string, value: GiftPriority | null | undefined) {
    const next = new Map(selected)
    if (value === undefined) next.delete(id)
    else next.set(id, value)
    setSelected(next)
  }
  let error = ''
  if (!data.title.trim() || !data.date || !data.occasion?.trim()) error = 'Укажите повод, заголовок и дату.'
  else if (data.age && (!/^\d{1,3}$/.test(data.age) || Number(data.age) > 150)) error = 'Укажите возраст от 0 до 150 лет или оставьте поле пустым.'
  else if (!source && !initial && !confirmed) error = 'Подтвердите часовой пояс.'
  if (!source && timezone) {
    try { new Intl.DateTimeFormat('ru', { timeZone: timezone }) } catch { error = 'Проверьте часовой пояс, например Europe/Moscow.' }
  }
  function submit(publish: boolean) {
    if (error || busy || (publish && !selected.size)) return
    save({
      action: 'save', publish, eventId: initial?.id, expectedVersion: initial?.version,
      timezone: source ? undefined : timezone, photoConsent: !!data.photo && consent,
      card: { title: data.title.trim(), occasion, occasionLabel: data.occasion?.trim(), date: data.date!,
        message: data.message?.trim() ?? '', age: data.age ? Number(data.age) : null,
        templateId: data.templateId, photo: data.photo ?? null },
      items: [...selected].map(([giftId, priority]) => ({ giftId, priority })),
    })
  }
  return <section className="wish-fields">
    <div className="gift-card-actions">
      <Text as="h2" variant="memoryEmptyTitle">{initial ? 'Изменить событие' : 'Новое событие'}</Text>
      <Button kind="link" disabled={busy} onClick={onCancel}>Отмена</Button>
    </div>
    <label className="gift-field"><Text variant="memoryMeta">Вид события</Text>
      <select value={occasion} disabled={busy} onChange={event => {
        const value = event.target.value as GiftEventCard['occasion']
        setOccasion(value)
        setData({ ...data, templateId: series[value] + '-1', occasion: value === 'other' ? '' : occasions[value] })
      }}>
        {Object.entries(occasions).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
    {occasion === 'birthday' && birthday && <>
      <Text variant="memoryBody">Ближайший день рождения — {new Date(birthday.date).toLocaleDateString('ru-RU', { timeZone: 'UTC' })}. Возраст — {birthday.age}.</Text>
      <div className="gift-card-actions">
        <Button onClick={() => setData({ ...data, date: birthday.date })}>Выбрать дату</Button>
        <Button onClick={() => setData({ ...data, age: String(birthday.age) })}>Добавить возраст</Button>
      </div>
    </>}
    <PostcardEditor data={data} series={[series[occasion]]}
      onChange={next => { if (next.photo !== data.photo) setConsent(false); setData(next) }}
      onPickFamilyPhoto={source ? () => new Promise(done => { resolve.current = done; setPicking(true) }) : undefined}/>
    {source && picking && <FamilyPhotoPicker source={source} finish={value => {
      resolve.current?.(value); resolve.current = null; setPicking(false)
    }}/>}
    {data.photo && <Check checked={consent} onChange={event => setConsent(event.target.checked)}>
      Разрешаю показать копию фото всем, у кого есть приглашение. Сохранённые снимки останутся у гостей.
    </Check>}
    {data.photo && !consent && <Text variant="memoryCaption">Гости получат открытку без фотографии.</Text>}
    {!source && !initial && <>
      <Field value={timezone} maxLength={80} onChange={event => { setTimezone(event.target.value); setConfirmed(false) }}>Часовой пояс</Field>
      <Check checked={confirmed} disabled={!timezone} onChange={event => setConfirmed(event.target.checked)}>Подтверждаю часовой пояс</Check>
    </>}
    <Text as="h3" variant="memoryEmptyTitle">Выбрано желаний — {selected.size}</Text>
    <Text variant="memoryCaption">Приоритет можно изменить только для этого события. Снятые желания останутся в общем списке.</Text>
    <Button onClick={onCreate} disabled={busy}>Добавить новое желание</Button>
    {gifts.map(item => <div key={item.id} className="wish-choice">
      <Check disabled={busy || (item.status === 'gifted' && !selected.has(item.id))} checked={selected.has(item.id)}
        onChange={event => select(item.id, event.target.checked ? null : undefined)}>{item.title}</Check>
      <Text variant="memoryCaption">{[item.price, item.status === 'gifted' ? 'Подарено' : new URL(item.url).hostname].filter(Boolean).join(' · ')}</Text>
      {selected.has(item.id) && <PriorityPicker value={selected.get(item.id) ?? null} disabled={busy}
        onChange={value => select(item.id, value)} inherit={() => select(item.id, null)}/>}
    </div>)}
    {more && <Button disabled={busy} onClick={onMore}>Показать ещё</Button>}
    {!selected.size && <Text variant="memoryCaption">Для публикации выберите хотя бы одно желание. Черновик можно сохранить пустым.</Text>}
    <Text variant="memoryCaption">Гости увидят заголовок, дату, личные слова, выбранные желания и указанный возраст. Общую ссылку можно переслать.</Text>
    {(error || issue) && <Text role={issue ? 'alert' : 'status'} variant="memoryBody">{issue || error}</Text>}
    <Button kind="primary" disabled={!!error || !selected.size || busy} onClick={() => submit(true)}>
      {initial?.state === 'published' ? 'Сохранить изменения' : 'Опубликовать'}
    </Button>
    {initial?.state !== 'published' && <Button disabled={!!error || busy} onClick={() => submit(false)}>Сохранить черновик</Button>}
    <Button kind="link" disabled={busy} onClick={onCancel}>Отмена</Button>
  </section>
}
