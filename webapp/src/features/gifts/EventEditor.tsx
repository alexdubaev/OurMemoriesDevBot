import { useEffect, useMemo, useRef, useState } from 'react'
import type { GiftEventAction, GiftEventCard, GiftPriority } from '@web-app-demo/contracts'
import { Typography as Text } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import { templates, postcardArtworkUrl, Postcard, PostcardEditor, PostcardFields, PostcardScreen, type PostcardData } from '@/features/postcards'
import { Button, Check, Field, PriorityPicker } from './EventControls'
import { FamilyPhotoPicker } from './FamilyPhotoPicker'
import { occasions, postcard, type Birthday, type FamilySource, type GiftItem, type SelectedEvent } from './event-api'

const series = { birthday: 'birthday', newYear: 'winter', birth: 'birth', christening: 'christening', other: 'custom' }
type Occasion = GiftEventCard['occasion']
const options = (Object.keys(series) as Occasion[]).map(value => {
  const designs = templates.filter(t => t.series === series[value])
  return { value, cover: designs[0].id, count: designs.length }
})

const designCount = options.reduce((total, option) => total + option.count, 0)

function OccasionPicker({ current, onChoose, back, suspended }: {
  current?: Occasion; onChoose: (choice: Occasion) => void; back: () => void; suspended: boolean
}) {
  return <PostcardScreen title="Какой праздник?" className="wish-occasions" back={back} suspended={suspended} actions={null}>
    <Text as="p" variant="memoryCaption" tone="muted">Выберите повод, а потом один из {designCount} дизайнов.</Text>
    {options.map(({ value, cover }) => <button key={value} type="button" className="wish-occasion"
      aria-pressed={current === value} onClick={() => onChoose(value)}>
      <img src={postcardArtworkUrl(cover, true)} alt="" width={56} height={70} />
      <Text as="span" variant="memoryBodyMedium">{occasions[value]}</Text>
      <WebpIcon name="chevron" decorative size={18}/>
    </button>)}
  </PostcardScreen>
}

export type SaveEvent = Omit<Extract<GiftEventAction, { action: 'save' }>, 'requestId'>

export function EventEditor({ suspended, initial, birthdayShortcut, birthday, childName, source, gifts, more, onMore, onCreate, added, busy, onCancel, save, issue }: {
  suspended: boolean; initial: SelectedEvent | null; birthdayShortcut: boolean; birthday?: Birthday; childName?: string; source?: FamilySource
  gifts: GiftItem[]; more: boolean; onMore: () => void; onCreate: () => void; added?: string
  busy: boolean; onCancel: () => void; save: (input: SaveEvent) => void; issue: string
}) {
  const [picker, setPicker] = useState<'new' | 'change' | null>(initial || birthdayShortcut ? null : 'new')
  const [occasion, setOccasion] = useState<Occasion>(initial?.card.occasion ?? 'birthday')
  const [draft, setData] = useState<PostcardData>(() => initial ? postcard(
    { ...initial.card, photo: initial.photoConsent ? initial.card.photo : null },
    initial.active && initial.state === 'published' ? initial.token : null,
  ) : {
    templateId: 'birthday-1', title: childName || 'Приглашаем на праздник', occasion: occasions.birthday, message: '',
  })
  const profileBirthday = source && occasion === 'birthday' && birthday
  // Keep the original celebration when editing. Switching occasions must not leak birthday details.
  const data = useMemo(() => profileBirthday ? {
    ...draft,
    date: initial?.card.occasion === 'birthday' ? initial.card.date : profileBirthday.date,
    age: initial?.card.occasion === 'birthday' ? initial.card.age?.toString() : String(profileBirthday.age),
  } : draft, [draft, initial, profileBirthday])
  const [timezone, setTimezone] = useState(initial?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [confirmed, setConfirmed] = useState(false)
  // Older drafts may contain an owner-only copy. Preserve it without exposing it on unrelated edits.
  const [privatePhoto, setPrivatePhoto] = useState(initial && !initial.photoConsent ? initial.card.photo : null)
  const [selected, setSelected] = useState(() => new Map(initial?.items.map(item => [item.giftId, item.priority])))
  const [changeZone, setChangeZone] = useState(false)
  const [favorites, setFavorites] = useState(false)
  const [details, setDetails] = useState<{ data: PostcardData; timezone: string; confirmed: boolean }>()
  const [choices, setChoices] = useState<typeof selected>()
  const alreadyAdded = useRef(added)
  useEffect(() => {
    if (added && added !== alreadyAdded.current) {
      alreadyAdded.current = added
      setSelected(prev => new Map(prev).set(added, null))
    }
  }, [added])
  function select(id: string, value: GiftPriority | null | undefined) {
    const next = new Map(choices)
    if (value === undefined) next.delete(id)
    else next.set(id, value)
    setChoices(next)
  }
  let error = ''
  if (!data.occasion?.trim()) error = 'Добавьте повод на открытку.'
  else if (!data.title.trim() || !data.date) error = !data.title.trim() ? 'Подпишите открытку.' : 'Добавьте дату праздника на открытку.'
  else if (data.age && (!/^\d{1,3}$/.test(data.age) || Number(data.age) > 150)) error = 'Укажите возраст от 0 до 150 лет или оставьте поле пустым.'
  else if (!source && !initial && !confirmed) error = 'Проверьте местное время в «Подписать открытку».'
  if (!source) {
    if (!timezone.trim()) error = 'Укажите часовой пояс.'
    try { new Intl.DateTimeFormat('ru', { timeZone: timezone }) } catch { error = 'Проверьте часовой пояс, например Europe/Moscow.' }
  }
  function localTime(zone: string) {
    try {
      return new Date().toLocaleTimeString('ru-RU', { timeZone: zone, hour: '2-digit', minute: '2-digit' })
    } catch { return '' }
  }

  function submit(publish: boolean) {
    if (error || busy || (publish && !selected.size)) return
    save({
      action: 'save', publish, eventId: initial?.id, expectedVersion: initial?.version,
      timezone: source ? undefined : timezone, photoConsent: !!data.photo,
      card: { title: data.title.trim(), occasion, occasionLabel: data.occasion?.trim(), date: data.date!,
        message: data.message?.trim() ?? '', age: data.age ? Number(data.age) : null,
        templateId: data.templateId, photo: data.photo ?? privatePhoto },
      items: [...selected].map(([giftId, priority]) => ({ giftId, priority })),
    })
  }
  function chooseOccasion(value: Occasion) {
    if (value !== occasion) {
      setOccasion(value)
      const resetBirthday = profileBirthday || (source && value === 'birthday' && birthday)
      setData({ ...data, ...(resetBirthday && { age: undefined, date: undefined }), templateId: series[value] + '-1', occasion: value === 'other' ? '' : occasions[value] })
    }
    setPicker(null)
  }
  if (picker === 'new') return <OccasionPicker suspended={suspended} back={onCancel} onChoose={chooseOccasion}/>
  return <PostcardScreen title={initial ? 'Изменить приглашение' : 'Новое приглашение'} className="wish-compose"
    heading={<button type="button" className="wish-switch" disabled={busy} onClick={() => setPicker('change')}>
      <Text as="span" variant="memoryBodyMedium">{occasions[occasion]}</Text>
      <Text as="span" variant="memoryCaption">Сменить</Text>
    </button>}
    suspended={suspended} back={() => { if (!busy) onCancel() }} actions={<>
      {(error || issue) && <Text role={issue ? 'alert' : 'status'} variant="memoryCaption">{issue || error}</Text>}
      <div className="wish-save">
        {initial?.state !== 'published' && <Button kind="link" disabled={!!error || busy} onClick={() => submit(false)}>В черновики</Button>}
        <Button kind="primary" disabled={!!error || !selected.size || busy} onClick={() => submit(true)}>
          {initial?.state === 'published' ? 'Сохранить изменения' : 'Создать приглашение'}
        </Button>
      </div>
    </>}>
    <PostcardEditor data={data} series={[series[occasion], ...Object.values(series).filter(key => key !== series[occasion])]} onChange={setData}
      onPhotoChange={photo => { setPrivatePhoto(null); setData({ ...data, photo }) }}
      onDetails={() => setDetails({ data, confirmed, timezone })}
      library={source ? props => <FamilyPhotoPicker source={source} {...props}/> : undefined}/>
    <Button disabled={busy} onClick={() => { setFavorites(false); setChoices(new Map(selected)) }}>
      {selected.size ? 'Желания · ' + selected.size : 'Выбрать желания'}
    </Button>
    <Text variant="memoryCaption">{data.photo ? 'Гости увидят выбранные подарки и смогут сохранить фото.' : 'Гости увидят только те подарки, которые вы выберете.'}</Text>
    {picker === 'change' && <OccasionPicker suspended={suspended} current={occasion}
      back={() => setPicker(null)} onChoose={chooseOccasion}/>}
    {details && <PostcardScreen title="Подписать открытку" className="wish-details" back={() => setDetails(undefined)}
      actions={<Button kind="primary" onClick={() => {
        setData(details.data)
        setTimezone(details.timezone)
        setConfirmed(details.confirmed)
        setDetails(undefined)
      }}>Готово</Button>}>
      <Postcard data={details.data}/>
      <div className="wish-fields">
        <PostcardFields invitation={{ profileBirthday: !!profileBirthday, custom: occasion === 'other', family: !!source }}
          data={details.data} onChange={next => setDetails({ ...details, data: next })}/>
        {!source && !initial && <>
          <Check checked={details.confirmed} disabled={!localTime(details.timezone)}
            onChange={event => setDetails({ ...details, confirmed: event.target.checked })}>У меня сейчас {localTime(details.timezone)}</Check>
          <Button kind="link" aria-expanded={changeZone} onClick={() => setChangeZone(!changeZone)}>Изменить часовой пояс</Button>
          {changeZone && <Field value={details.timezone} maxLength={80}
            onChange={event => setDetails({ ...details, timezone: event.target.value, confirmed: false })}>Часовой пояс</Field>}
        </>}
      </div>
    </PostcardScreen>}
    {choices && <PostcardScreen title={'Желания · ' + choices.size} back={() => setChoices(undefined)} actions={
      <Button kind="primary" disabled={busy} onClick={() => { setSelected(choices); setChoices(undefined) }}>Готово</Button>
    }>
      <div className="wish-fields">
        <Button onClick={() => { setSelected(choices); setChoices(undefined); onCreate() }} disabled={busy}>Добавить новое желание</Button>
        <Text variant="memoryCaption">Выберите подарки для гостей. В основном списке останутся все желания.</Text>
        {gifts.map(item => <div key={item.id} className="wish-choice">
          <Check disabled={busy || (item.status === 'gifted' && !choices.has(item.id))} checked={choices.has(item.id)}
            onChange={event => select(item.id, event.target.checked ? null : undefined)}>{item.title}</Check>
          <Text variant="memoryCaption">{[item.price, item.status === 'gifted' ? 'Подарено' : new URL(item.url).hostname].filter(Boolean).join(' · ')}</Text>
          {favorites && choices.has(item.id) && <PriorityPicker value={choices.get(item.id) ?? null} disabled={busy}
            onChange={value => select(item.id, value)} inherit={() => select(item.id, null)}/>}
        </div>)}
        {more && <Button disabled={busy} onClick={onMore}>Показать ещё</Button>}
        {!!choices.size && <Button kind="link" aria-expanded={favorites} onClick={() => setFavorites(!favorites)}>
          {favorites ? 'Скрыть отметки' : 'Отметить любимые подарки'}
        </Button>}
        {issue && <Text role="alert" variant="memoryBody">{issue}</Text>}
      </div>
    </PostcardScreen>}
  </PostcardScreen>
}
