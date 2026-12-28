import { useEffect, useRef, useState } from 'react'
import type { IntroAction, IntroView } from '@web-app-demo/contracts'
import { Typography } from '@/components/typography'
import type { AuthenticatedTransport } from '@/platform/api'
import { Postcard } from '@/features/postcards'
import { uploadAnswerVoice, uploadFamilyPhoto } from './api'
import { AudioReview, QuestionAudio } from './QuestionAudio'
import { familyCalendarDate, formatMaxIntroAge } from './model'
import { dateLabel, recordIntro } from './max-metrics'

type Props = {
  state: IntroView
  send: (action: IntroAction) => void
  transport: AuthenticatedTransport
  lock: (busy: boolean) => void
}

export function MaxCapture({ state, send, transport, lock }: Props) {
  const family = state.families.find(f => f.id === state.familyId)!
  const child = family.children.find(c => c.id === state.childId)!
  const [kind, setKind] = useState<'photo' | 'voice' | 'note' | null>(null)
  const [text, setText] = useState(state.text ?? '')
  const [date, setDate] = useState(state.date ?? familyCalendarDate(family.timezone))
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState('')
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])
  const [recording, setRecording] = useState(false)
  const [error, setError] = useState('')
  const [media, setMedia] = useState('')
  const [duration, setDuration] = useState('')
  const [reload, setReload] = useState(0)
  const card = state.phase === 'card'
  const review = state.phase === 'review'
  const attachment = state.attachment
  const postcard = useRef<HTMLDivElement>(null)
  const shown = useRef<string | null>(null)
  const age = child.birth && formatMaxIntroAge(child.birth, family.timezone)
  const turn = state.turn
  useEffect(() => {
    if (!attachment || (!review && !card)) return
    const controller = new AbortController()
    let url = ''
    const path = review ? '/api/v1/max/intro/attachment' :
      '/api/v1/families/' + family.id + '/media/' + attachment.mediaId + '/content?variant=original'
    void transport.raw(path, { signal: controller.signal, headers: review ? { 'If-Match': turn } : {} })
      .then(async response => {
        if (!response.ok) throw new Error()
        const blob = await response.blob()
        if (!controller.signal.aborted) {
          url = URL.createObjectURL(blob)
          setMedia(url)
          setError('')
        }
      }).catch(() => { if (!controller.signal.aborted) setError('Вложение недоступно. Проверьте подключение или выберите файл ещё раз.') })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [attachment, card, family.id, review, transport, turn, reload])
  useEffect(() => {
    const host = postcard.current
    if (!host || !card || !state.first || shown.current === turn) return
    // Postcard inserts its canvas asynchronously, after photo decoding and font loading.
    const visibility = new IntersectionObserver(entries => {
      if (shown.current === turn || document.visibilityState !== 'visible' ||
        !entries.some(entry => entry.isIntersecting && entry.intersectionRatio >= 0.5 &&
          entry.target.isConnected && host.contains(entry.target))) return
      shown.current = turn
      disconnect()
      recordIntro(transport, { action: 'shown', turn })
    }, { threshold: 0.5 })
    const observe = () => {
      visibility.disconnect()
      const canvas = host.querySelector('canvas')
      if (canvas && document.visibilityState === 'visible') visibility.observe(canvas)
    }
    const rendering = new MutationObserver(observe)
    function disconnect() {
      rendering.disconnect()
      visibility.disconnect()
      document.removeEventListener('visibilitychange', observe)
    }
    rendering.observe(host, { childList: true, subtree: true })
    document.addEventListener('visibilitychange', observe)
    observe()
    return disconnect
  }, [card, state.first, media, transport, turn])

  async function prepare() {
    lock(true)
    setError('')
    let upload = attachment
    try {
      if (file) {
        const mime = file.type.split(';')[0]
        if (mime === 'image/jpeg' || mime === 'image/webp' || mime === 'image/png') {
          upload = { kind: 'photo', mediaId: await uploadFamilyPhoto(transport, family.id, file, mime, 'memory', undefined, undefined, crypto.randomUUID()) }
        } else if (mime === 'audio/ogg' || mime === 'audio/mp4' || mime === 'audio/opus' || mime === 'audio/webm') {
          upload = { kind: 'voice', mediaId: await uploadAnswerVoice(transport, family.id, file, mime) }
        } else { setError('Выберите JPEG, PNG, WebP или запись OGG, M4A, WebM.'); return }
      }
    } catch {
      setError('Не удалось загрузить файл. Выбранный файл и подпись остались здесь. Повторите загрузку.')
      recordIntro(transport, { action: 'error' })
      return
    } finally { lock(false) }
    send({ action: 'draft', turn, date, text, attachment: upload })
  }
  if (kind) return <>
    <Typography as="h1" variant="memoryDialog">{kind === 'photo' ? 'Любимый снимок' : kind === 'voice' ? 'Голосовое воспоминание' : 'Запишите историю'}</Typography>
    {kind === 'voice' && <QuestionAudio disabled={false} attach={setFile} onBusy={setRecording} />}
    {kind !== 'note' && !recording && <label className="max-file">
      <Typography as="span" variant="memoryButton">{file?.name ?? (attachment ? 'Заменить файл' : 'Выбрать файл')}</Typography>
      <input type="file" accept={kind === 'photo' ? 'image/png,image/webp,image/jpeg' : 'audio/ogg,audio/webm,audio/opus,audio/mp4'} onChange={e => {
          const selected = e.target.files?.[0]
          const invalid = selected && kind === 'photo' && !['image/jpeg', 'image/png', 'image/webp'].includes(selected.type)
          setFile(invalid ? undefined : selected)
          setError(invalid ? 'Выберите фотографию JPEG, PNG или WebP.' : '')
          setPreview(selected && !invalid && kind === 'photo' ? URL.createObjectURL(selected) : '')
        }} />
    </label>}
    {file && kind === 'voice' && <AudioReview file={file} />}
    {preview && kind === 'photo' && <img src={preview} width="720" height="480" style={{ height: 'auto' }}
      decoding="async" alt="Выбранная фотография" onError={() => {
        setPreview('')
        setFile(undefined)
        setError('Не удалось прочитать фотографию. Выберите другой снимок.')
      }} />}
    {kind === 'photo' && !text && <Typography as="p" variant="memoryBody">Что происходило в этот момент? Добавьте пару слов, чтобы через несколько лет вспомнить, что осталось за кадром.</Typography>}
    <label><Typography as="span" variant="memoryCaption">{kind === 'note' ? 'История' : 'Подпись, если хотите'}</Typography>
      <textarea rows={4} maxLength={3000} value={text} onChange={e => setText(e.target.value)} />
    </label>
    <label><Typography as="span" variant="memoryCaption">Когда это было?</Typography>
      <input type="date" min="1900-01-01" max={familyCalendarDate(family.timezone)} value={date} onChange={e => setDate(e.target.value)} /></label>
    {error && <Typography as="p" role="alert" variant="memoryBody">{error}</Typography>}
    <button className="primary" disabled={recording || !date || (kind === 'note' ? !text.trim() : !file && !(attachment))} onClick={() => void prepare()}>
      <Typography as="span" variant="memoryBodyMedium">{kind === 'photo' && !text.trim() ? 'Сохранить без описания' : 'Предпросмотр'}</Typography>
    </button>
    <button disabled={recording} onClick={() => { setKind(null); setFile(undefined); setPreview(''); setError('') }}>
      <Typography as="span" variant="memoryButton">Назад</Typography>
    </button>
  </>
  if (!review && !card) return <>
    <Typography as="h1" variant="memoryDialog">{child.name}{age ? ' · ' + age : ''}</Typography>
    <Typography as="p" variant="memoryBody">Давайте сохраним один момент. Выберите любимую фотографию ребёнка. Может быть, первую улыбку, прогулку или обычный сегодняшний снимок. Отправьте её прямо сюда.</Typography>
    <button className="primary" onClick={() => setKind('photo')}><Typography as="span" variant="memoryBodyMedium">Добавить фотографию</Typography></button>
    <button onClick={() => setKind('voice')}><Typography as="span" variant="memoryBodyMedium">Записать голосовое воспоминание</Typography></button>
    <button onClick={() => setKind('note')}><Typography as="span" variant="memoryBodyMedium">Написать историю</Typography></button>
    <button onClick={() => send({ action: 'skip', turn })}><Typography as="span" variant="memoryButton">Пропустить</Typography></button>
  </>
  return <>
    <Typography as="h1" variant="memoryDialog">{card ? state.first ? 'Первое воспоминание сохранено ❤️' : 'Воспоминание сохранено' : 'Проверьте запись'}</Typography>
    {card && state.first && <Typography as="p" variant="memoryBody">{child.name} · Семейная история в memoLy началась!</Typography>}
    <Typography as="p" variant="memoryBodyMedium">{child.name} · {dateLabel(state.date!)}</Typography>
    <Typography as="p" variant="memoryCaption">Запись видят только участники семьи «{family.name}».</Typography>
    {error && <><Typography as="p" role="alert" variant="memoryBody">{error}</Typography>
      <button onClick={() => setReload(n => n + 1)}><Typography as="span" variant="memoryButton">Загрузить ещё раз</Typography></button></>}
    {(!attachment || media) && <div ref={postcard} style={{ display: 'grid' }}><Postcard data={{
      templateId: attachment?.kind === 'photo' ? 'memory-1' : attachment ? 'memory-2' : 'memory-3',
      title: child.name, date: state.date, photo: attachment?.kind === 'photo' ? media : undefined,
      duration: duration || undefined, message: state.text && state.text.length <= 280 ? state.text : undefined,
    }} /></div>}
    {attachment?.kind === 'voice' && media && <audio controls src={media} aria-label="Прослушать воспоминание" onLoadedMetadata={event => {
      const seconds = Math.round(event.currentTarget.duration)
      if (Number.isFinite(seconds)) setDuration(Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'))
    }} />}
    {state.text && <Typography as="p" className="max-bubble" variant="memoryBody">{state.text}</Typography>}
    {review && <>
      <button className="primary" disabled={Boolean(attachment && !media)} onClick={() => send({ action: 'save', turn })}><Typography as="span" variant="memoryBodyMedium">Сохранить</Typography></button>
      <button onClick={() => setKind(attachment?.kind ?? 'note')}><Typography as="span" variant="memoryButton">Изменить</Typography></button>
      <button onClick={() => send({ action: 'cancel', turn })}><Typography as="span" variant="memoryButton">Отменить</Typography></button>
    </>}
  </>
}
