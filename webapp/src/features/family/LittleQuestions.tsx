import copy from '@/content/ru'
import { useEffect, useState } from 'react'
import { littleQuestionSchema, type LittleQuestionAction } from '@web-app-demo/contracts'
import { MaxPostcard } from './MaxPostcard'
import { Typography } from '@/components/typography'
import type { AuthenticatedTransport } from '@/platform/api'
import { uploadAnswerVoice, uploadFamilyPhoto } from './api'
import { AudioReview, QuestionAudio } from './QuestionAudio'
import './questions.css'

type Props = { familyId: string; profiles: ReadonlyArray<{ id: string; name: string }>; transport: AuthenticatedTransport }
export function LittleQuestions({ familyId, profiles, transport }: Props) {
  const [opened, setOpened] = useState(false)
  const [selected, setSelected] = useState(profiles[0]?.id)
  const child = profiles.find(p => p.id === selected) ?? profiles[0]
  if (!child) return null
  return <details className="little-chat" onToggle={event => { if (event.currentTarget.open) setOpened(true) }}>
    <summary><Typography as="span" variant="memoryBodyMedium">{copy.questionsTitle}</Typography></summary>
    <Typography as="p" variant="memoryCaption">Пробный чат MAX без отправки сообщений. Ответ увидит семья. Если отвечаете вместе, спросите ребёнка, чем он хочет поделиться.</Typography>
    {profiles.length > 1 && <label><Typography as="span" variant="memoryMeta">О ком спрашивать</Typography>
      <select value={child.id} onChange={event => setSelected(event.target.value)}>
        {profiles.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select></label>}
    {opened && <Dialogue key={child.id} familyId={familyId} childId={child.id} transport={transport} />}
  </details>
}

type Turn = ReturnType<typeof littleQuestionSchema.parse>
export function Dialogue({ familyId, childId, transport }: Omit<Props, 'profiles'> & { childId: string }) {
  const path = '/api/v1/families/' + familyId + '/questions/' + childId + '?hints=1'
  const [turn, setTurn] = useState<Turn>()
  const [text, setText] = useState('')
  const [file, setFile] = useState<File>()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [last, setLast] = useState<{ question: string; answer: string }>()
  const [refresh, setRefresh] = useState(0)
  const [answering, setAnswering] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    async function read() {
      try {
        const response = await transport.request(path, littleQuestionSchema, { method: 'POST', body: { action: 'open' }, signal: controller.signal })
        if (!controller.signal.aborted) setTurn(response)
      } catch { if (!controller.signal.aborted) setNotice('Не удалось получить вопрос.') }
    }
    void read()
    return () => controller.abort()
  }, [path, transport, refresh])
  useEffect(() => {
    if (!turn?.dueAt || turn.question || busy) return
    const delay = Math.max(10000, Date.parse(turn.dueAt) - Date.now())
    const timer = window.setTimeout(() => setRefresh(n => n + 1), delay)
    return () => window.clearTimeout(timer)
  }, [turn, busy])
  async function send(command: LittleQuestionAction) {
    if (busy || capturing) return
    setBusy(true)
    setNotice('')
    try {
      if (command.action === 'answer' && file) {
        const type = file.type.split(';')[0]
        if (type === 'image/png' || type === 'image/jpeg' || type === 'image/webp') {
          command.attachment = { kind: 'photo', mediaId: await uploadFamilyPhoto(transport, familyId, file, type, 'memory', undefined, undefined, crypto.randomUUID()) }
        } else if (type === 'audio/ogg' || type === 'audio/opus' || type === 'audio/mp4' || type === 'audio/webm') {
          command.attachment = { kind: 'voice', mediaId: await uploadAnswerVoice(transport, familyId, file, type) }
        } else { setNotice('Выберите JPEG, PNG, WebP или запись OGG, WebM, M4A.'); return }
      }
      const result = await transport.request(path, littleQuestionSchema, { method: 'POST', body: command, timeoutMs: 20000 })
      if (command.action === 'answer' && turn?.question) {
        setLast({ question: turn.question, answer: command.text || (command.attachment?.kind === 'voice' ? 'Голосовой ответ' : 'Фотография') })
        setNotice('Сохранено в семейной ленте.')
      }
      setTurn(result)
      setAnswering(false)
      if (command.action !== 'open' || result.turn !== turn?.turn) {
        setText('')
        setFile(undefined)
      }
    } catch { setNotice('Не удалось сохранить. Обновите переписку и проверьте ответ в ленте.') }
    finally { setBusy(false) }
  }
  return <div className="little-dialog">
    {turn?.needsBirthDate && <Typography as="p" variant="memoryCaption">Пока доступны общие вопросы. Укажите дату рождения в профиле ребёнка, чтобы появились вопросы по возрасту.</Typography>}
    {turn && <label><Typography as="span" variant="memoryMeta">Настроить частоту</Typography>
      <select value={turn.days} disabled={busy || capturing || Boolean(file || text)} onChange={e => void send({ action: 'schedule', days: Number(e.target.value) as 0 | 1 | 3 | 7 })}>
        <option value="0">Только по запросу</option><option value="1">Каждый день</option>
        <option value="3">Раз в три дня</option><option value="7">Раз в неделю</option>
      </select></label>}
    {turn && (turn.days > 0 || turn.question) && <button type="button" disabled={busy || capturing} onClick={() => void send({ action: 'schedule', days: 0 })}>
      <Typography as="span" variant="memoryButton">Не получать вопросы</Typography>
    </button>}
    {last && <><Typography as="p" className="little-prompt" variant="memoryBody">{last.question}</Typography><Typography as="p" className="little-reply" variant="memoryBody">{last.answer}</Typography></>}
    {notice && <Typography as="p" role="status" variant="memoryCaption">{notice}</Typography>}
    {turn?.question ? <>
      <MaxPostcard series="question" title={turn.question} message={turn.hint} />
      <div className="little-prompt">
        <Typography as="p" variant="memoryBodyMedium">{turn.question}</Typography>
        {turn.hint && <Typography as="p" className="little-hint" variant="memoryBody">{turn.hint}</Typography>}
      </div>
      {!answering ? <button className="little-submit" onClick={() => setAnswering(true)}><Typography as="span" variant="memoryButton">Ответить</Typography></button> : <>
      <textarea key={turn.turn} aria-label="Ваш ответ" disabled={busy} rows={3} value={text} placeholder="Ваш ответ" maxLength={3000} onChange={e => setText(e.target.value)} />
      {!file && <QuestionAudio key={turn.turn} disabled={busy} attach={setFile} onBusy={setCapturing} />}
      {!capturing && <label className="little-file"><Typography as="span" variant="memoryCaption">{file?.name ?? copy.attachFile}</Typography>
        <input key={turn.turn} type="file" accept="image/png,image/jpeg,image/webp,audio/ogg,audio/opus,audio/mp4,audio/webm" disabled={busy} onChange={e => { setFile(e.target.files?.[0]); e.target.value = '' }} /></label>}
      {file?.type.startsWith('audio/') && <AudioReview file={file} />}
      {file && <button disabled={busy} onClick={() => setFile(undefined)}><Typography as="span" variant="memoryButton">Убрать вложение</Typography></button>}
      <button className="little-submit" disabled={busy || capturing || (!text.trim() && !file)} onClick={() => void send({ action: 'answer', turn: turn.turn, text })}><Typography as="span" variant="memoryButton">{busy ? 'Сохраняем…' : copy.saveAnswer}</Typography></button>
      </>}
      <button disabled={busy || capturing || Boolean(file || text)} onClick={() => void send({ action: 'skip', turn: turn.turn })}><Typography as="span" variant="memoryButton">Другой вопрос</Typography></button>
    </> : turn?.exhausted ? (
      <Typography as="p" role="status" variant="memoryBody">Вы посмотрели все подходящие вопросы. Загляните снова, когда сменится сезон или ребёнок подрастёт.</Typography>
    ) : turn ? <>
      {turn.dueAt && <Typography as="p" variant="memoryCaption">Следующий вопрос появится здесь {new Date(turn.dueAt).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</Typography>}
      <button className="little-submit" disabled={busy} onClick={() => void send({ action: 'ask', turn: turn.turn })}><Typography as="span" variant="memoryButton">Задать вопрос сейчас</Typography></button>
    </> : null}
    {notice && notice !== 'Сохранено в семейной ленте.' && <button disabled={busy || capturing} onClick={() => void send({ action: 'open' })}><Typography as="span" variant="memoryButton">Обновить переписку</Typography></button>}
  </div>
}
