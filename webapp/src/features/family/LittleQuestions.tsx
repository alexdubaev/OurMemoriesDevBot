import { useEffect, useRef, useState } from 'react'
import { questionDeliverySchema } from '@web-app-demo/contracts'
import copy from '@/content/ru'
import { Typography } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import type { AuthenticatedTransport } from '@/platform/api'
import { isTestApp } from '@/platform/app-routes'
import './questions.css'

type Props = { familyId: string; profiles: ReadonlyArray<{ id: string; name: string }>; transport: AuthenticatedTransport }
type Delivery = ReturnType<typeof questionDeliverySchema.parse>
const periods = { 0: 'Отключить', 1: 'Каждый день', 3: 'Раз в три дня', 7: 'Раз в неделю' }

export function LittleQuestions(props: Props) {
  const [selected, select] = useState(props.profiles[0]?.id)
  const [open, expand] = useState(false)
  const child = props.profiles.find(p => p.id === selected) ?? props.profiles[0]
  if (!child) return null
  return <Settings {...props} key={child.id} child={child} open={open} expand={expand} select={select} />
}

function Settings({ familyId, transport, profiles, child, open, expand, select }: Props & {
  child: Props['profiles'][number]; open: boolean; expand: (value: boolean) => void; select: (id: string) => void
}) {
  const path = '/api/v1/families/' + familyId + '/questions/' + child.id
  const panel = useRef<HTMLElement>(null)
  const [saved, setSaved] = useState<Delivery>()
  const [days, setDays] = useState<Delivery['days']>(0)
  const [time, setTime] = useState('19:00')
  const [attempt, retry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void transport.request(path, questionDeliverySchema, { method: 'POST', body: { action: 'preferences' }, signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        setSaved(result)
        setDays(result.days)
        setTime(result.time)
        setFailed(false)
      }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [path, transport, attempt])
  async function save() {
    if (!saved || busy) return
    setBusy(true)
    try {
      const result = await transport.request(path, questionDeliverySchema, {
        method: 'POST', body: { action: 'subscribe', days, time, turn: saved.turn },
      })
      setSaved(result)
      setFailed(false)
      expand(false)
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  const bot = import.meta.env.VITE_MAX_BOT_USERNAME
  const link = bot && /^[a-zA-Z0-9_]{5,32}$/.test(bot) ? 'https://max.ru/' + bot : null
  const summary = saved?.days ? periods[saved.days] + ' в ' + saved.time : 'Получать в MAX'
  const offset = saved && new Intl.DateTimeFormat('ru', { timeZone: saved.timezone, timeZoneName: 'shortOffset' })
    .formatToParts(new Date()).find(part => part.type === 'timeZoneName')?.value
  const changed = saved && (days !== saved.days || (!!days && time !== saved.time))
  useEffect(() => {
    if (open) panel.current?.scrollIntoView({ block: 'nearest' })
  }, [open, saved, days, changed, failed])
  return <section ref={panel} className="mq-settings">
    <button className="mq-row" type="button" aria-expanded={open} disabled={busy} onClick={() => {
      if (saved) { setDays(saved.days); setTime(saved.time) }
      expand(!open)
    }}>
      <WebpIcon name="comments" decorative size={22} />
      <span className="mq-label">
        <Typography as="span" variant="memoryBodyMedium">{copy.questionsTitle}</Typography>
        {!open && <Typography as="span" variant="memoryCaption">{profiles.length > 1 ? child.name + ' · ' : ''}{summary}</Typography>}
      </span>
      <WebpIcon name="chevron" decorative size={18} />
    </button>
    {open && <div className="mq-editor">
      {profiles.length > 1 && <label>
        <Typography as="span" variant="memoryBody">О ком спрашивать</Typography>
        <select value={child.id} disabled={busy} onChange={event => select(event.target.value)}>
          {profiles.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}
      {failed ? <>
        <Typography as="p" variant="memoryBody" role="alert">Не удалось обновить настройки.</Typography>
        <button type="button" onClick={() => { setFailed(false); setSaved(undefined); retry(n => n + 1) }}><Typography as="span" variant="memoryButton">Попробовать снова</Typography></button>
      </> : !saved ? <Typography as="p" variant="memoryCaption" role="status">Загружаем…</Typography> :
      !saved.connected ? <>
        <Typography as="p" variant="memoryBody">{isTestApp ? 'На тестовом сайте сообщения в MAX отключены.' : 'Запустите бота memoLy в MAX и вернитесь сюда.'}</Typography>
        {!isTestApp && link && <a href={link} target="_blank" rel="noopener noreferrer"><Typography as="span" variant="memoryButton">Перейти к боту memoLy</Typography></a>}
        {!isTestApp && <button type="button" onClick={() => { setSaved(undefined); retry(n => n + 1) }}><Typography as="span" variant="memoryButton">Проверить подключение</Typography></button>}
      </> : <>
        <Typography as="p" variant="memoryCaption">Вопросы придут в личный чат MAX. Семья увидит только те ответы, которые вы сохраните.</Typography>
        <div className="mq-options" role="radiogroup" aria-label="Как часто">
          {([1, 3, 7, 0] as const).map(frequency => <label key={frequency}>
            <Typography as="span" variant="memoryBody">{periods[frequency]}</Typography>
            <input type="radio" name={'mq-' + child.id} checked={days === frequency}
              onChange={() => setDays(frequency)} disabled={busy} />
          </label>)}
        </div>
        {!!days && <label>
          <Typography as="span" variant="memoryBody">По времени семьи{offset ? ' · ' + offset : ''}</Typography>
          <input type="time" value={time} onChange={e => setTime(e.target.value)} disabled={busy} required />
        </label>}
        {changed && <button className="mq-save" type="button" disabled={busy || (!!days && !time)} onClick={() => void save()}>
          <Typography as="span" variant="memoryButton">{days === 0 ? 'Отключить вопросы' : saved.days ? 'Сохранить' : 'Получать в MAX'}</Typography>
        </button>}
      </>}
    </div>}
  </section>
}
