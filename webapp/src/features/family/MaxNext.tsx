import { useState } from 'react'
import type { IntroView } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'
import type { AuthenticatedTransport } from '@/platform/api'
import { Postcard, PostcardActions, PostcardEditor, type PostcardData } from '@/features/postcards'
import { createInvite } from './api'
import { firstYearReminder } from './first-year'
import { familyCalendarDate } from './model'
import { Dialogue } from './LittleQuestions'
import type { EntryProps } from './MaxEntry'
import { recordIntro } from './max-metrics'

type Family = IntroView['families'][number]
type Props = EntryProps & { transport: AuthenticatedTransport; family: Family; child: Family['children'][number] }

export function MaxNext({ state, send, exit, transport, family, child }: Props) {
  const [invite, setInvite] = useState(false)
  const [questions, setQuestions] = useState(false)
  const familyId = family.id
  const destination = { familyId, childId: child.id }
  const now = new Date()
  const month = firstYearReminder(child.birth, family.timezone, now)
  const birthday = nextBirthday(child.birth, family.timezone, now)
  return <>
    <button className="primary" onClick={() => exit(destination)}><Typography as="span" variant="memoryBodyMedium">Открыть историю</Typography></button>
    <button onClick={() => send({ action: 'again', turn: state.turn })}><Typography as="span" variant="memoryBodyMedium">Добавить ещё</Typography></button>
    {state.first && !state.deferred && <section>
      <Typography as="h2" variant="memoryScreen">Кому ещё будет приятно увидеть этот момент?</Typography>
      <Typography as="p" variant="memoryBody">Пригласите близких в семейный альбом. Вы сами выбираете, кто сможет смотреть записи и кто сможет добавлять свои.</Typography>
      {invite ? <FamilyLetter transport={transport} family={family} /> :
        <button onClick={() => setInvite(true)}><Typography as="span" variant="memoryBodyMedium">Пригласить близких</Typography></button>}
      <button onClick={() => send({ action: 'defer', turn: state.turn })}><Typography as="span" variant="memoryButton">Позже</Typography></button>
    </section>}
    {state.first && !state.noQuestions && <section>
      <Typography as="h2" variant="memoryScreen">Маленькие вопросы</Typography>
      <Typography as="p" variant="memoryBody">Выберите частоту. Вопрос и ваш ответ увидят в семейной ленте только после того, как вы нажмёте «Сохранить ответ».</Typography>
      {questions ? <div className="little-chat"><Dialogue familyId={familyId} childId={child.id} transport={transport} /></div> : <>
        <button onClick={() => setQuestions(true)}><Typography as="span" variant="memoryBodyMedium">Получать маленькие вопросы</Typography></button>
        <button onClick={() => send({ action: 'noQuestions', turn: state.turn })}><Typography as="span" variant="memoryButton">Пока не нужно</Typography></button>
      </>}
    </section>}
    {month ? <section>
      <Postcard data={{ templateId: 'year-1', title: child.name, month: month.month === 12 ? 13 : month.month, message: month.idea }} />
      <Typography as="p" variant="memoryBody">{month.title} {month.idea}</Typography>
      <button onClick={() => exit({ ...destination, show: 'photo' })}><Typography as="span" variant="memoryButton">Добавить снимок · {child.name}</Typography></button>
    </section> : birthday ? <button onClick={() => exit({ familyId, birthdayHint: { childId: child.id, ...birthday } })}>
      <Typography as="span" variant="memoryButton">Подготовить день рождения · {child.name}</Typography>
    </button> : state.hint === 'album' ? <button onClick={() => exit({ ...destination, show: 'albums' })}>
      <Typography as="span" variant="memoryButton">Собрать альбом из фотографий</Typography>
    </button> : state.hint === 'voice' ? <button onClick={() => exit({ ...destination, show: 'voice' })}>
      <Typography as="span" variant="memoryButton">Послушать голосовые записи вместе</Typography>
    </button> : null}
  </>
}

function nextBirthday(birth: string | null, zone: string, now: Date) {
  if (!birth) return null
  const today = familyCalendarDate(zone, now)
  const born = new Date(birth)
  let year = Number(today.slice(0, 4))
  for (let n = 0; n < 2; n++, year++) {
    const month = born.getUTCMonth()
    const day = Math.min(born.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate())
    const date = new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10)
    if (date >= today && date > birth && Date.parse(date) - Date.parse(today) <= 30 * 86400000) return { date, age: year - born.getUTCFullYear() }
  }
  return null
}

function FamilyLetter({ family, transport }: { family: Family; transport: AuthenticatedTransport }) {
  const [role, setRole] = useState<'viewer' | 'full'>('viewer')
  const [data, setData] = useState<PostcardData>({ templateId: 'family-1', title: family.name, message: 'Приглашаю вас в наш семейный альбом. Давайте сохраним эти моменты вместе!' })
  const [id, setId] = useState(() => crypto.randomUUID())
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const label = role === 'viewer' ? 'Только просмотр' : 'Полный доступ, включая изменение и удаление записей'
  async function prepare() {
    setBusy(true)
    try {
      const result = await createInvite(transport, family.id, { role }, id)
      recordIntro(transport, { action: 'invited', familyId: family.id })
      setLink(location.origin + '/#family=' + result.rawToken)
      setNotice('Одноразовую ссылку отправьте отдельно только этому человеку. Она не попала на открытку.')
    } catch { setNotice('Приглашение не создано. Проверьте права и попробуйте ещё раз.') }
    finally { setBusy(false) }
  }
  return <section>
    <label><Typography as="span" variant="memoryCaption">Права в семье «{family.name}»</Typography>
      <select value={role} disabled={busy || Boolean(link)} onChange={event => {
        setRole(event.target.value === 'full' ? 'full' : 'viewer')
        setId(crypto.randomUUID())
      }}><option value="viewer">Просмотр</option><option value="full">Полный доступ</option></select>
    </label>
    <Typography as="p" variant="memoryBody">{label}</Typography>
    {link ? <PostcardActions data={data} /> : <>
      <PostcardEditor data={data} series={['family']} onChange={setData} />
      <button className="primary" disabled={busy || !data.title.trim()} onClick={() => void prepare()}><Typography as="span" variant="memoryButton">Создать приглашение</Typography></button>
    </>}
    {notice && <Typography as="p" variant="memoryCaption" role="status">{notice}</Typography>}
    {link && <>
      <input aria-label="Персональная ссылка" value={link} readOnly onFocus={e => e.currentTarget.select()} />
      <button onClick={() => void navigator.clipboard.writeText(['Семья «' + family.name + '» · ' + label, data.message, link].join('\n'))
        .then(() => setNotice('Текст и ссылка скопированы.')).catch(() => setNotice('Выделите ссылку и скопируйте вручную.'))}>
        <Typography as="span" variant="memoryButton">Скопировать приглашение со ссылкой</Typography>
      </button>
    </>}
  </section>
}
