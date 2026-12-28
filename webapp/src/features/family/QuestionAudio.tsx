import copy from '@/content/ru'
import { useEffect, useRef, useState } from 'react'
import { Typography } from '@/components/typography'

type Props = { disabled: boolean; attach: (file: File) => void; onBusy: (value: boolean) => void }
type Take = { recorder?: MediaRecorder; stream?: MediaStream; timer?: number; limit?: number }

function release(take: Take) {
  window.clearInterval(take.timer)
  window.clearTimeout(take.limit)
  if (take.recorder?.state === 'recording') take.recorder.stop()
  take.stream?.getTracks().forEach(track => track.stop())
}

export function QuestionAudio({ disabled, attach, onBusy }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const current = useRef<Take | null>(null)
  const [phase, setPhase] = useState<'idle' | 'asking' | 'recording' | 'stopping'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState('')
  const mime = typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function' &&
    typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function'
    ? ['audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type))
    : undefined

  useEffect(() => {
    const details = box.current?.closest('details')
    const cancelHidden = () => {
      if (!current.current || (document.visibilityState === 'visible' && details?.open)) return
      const take = current.current
      current.current = null
      release(take)
      setPhase('idle')
      onBusy(false)
      setError('Запись прервана. Можно записать ещё раз.')
    }
    details?.addEventListener('toggle', cancelHidden)
    document.addEventListener('visibilitychange', cancelHidden)
    return () => {
      details?.removeEventListener('toggle', cancelHidden)
      document.removeEventListener('visibilitychange', cancelHidden)
      const take = current.current
      current.current = null
      if (take) release(take)
    }
  }, [onBusy])

  if (!mime) return null
  function cancel(message = '') {
    const take = current.current
    current.current = null
    if (take) release(take)
    setPhase('idle')
    setError(message)
    onBusy(false)
  }
  function stop(take: Take) {
    if (current.current !== take) return
    setPhase('stopping')
    release(take)
  }
  async function record() {
    if (current.current || disabled || !mime) return
    const take: Take = {}
    current.current = take
    setError('')
    setSeconds(0)
    setPhase('asking')
    onBusy(true)
    try {
      take.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (current.current !== take) { release(take); return }
      const type = mime.split(';')[0]!
      const recorder = new MediaRecorder(take.stream, { mimeType: mime })
      take.recorder = recorder
      const chunks: Blob[] = []
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      recorder.onerror = () => { if (current.current === take) cancel('Не удалось записать голос. Попробуйте ещё раз.') }
      recorder.onstop = () => {
        if (current.current !== take) return
        if (!chunks.length) return cancel('Запись получилась пустой. Попробуйте ещё раз.')
        const ext = type === 'audio/mp4' ? 'm4a' : type.split('/')[1]
        cancel()
        attach(new File(chunks, 'Голосовой ответ.' + ext, { type }))
      }
      recorder.start()
      setPhase('recording')
      take.timer = window.setInterval(() => setSeconds(n => n + 1), 1000)
      take.limit = window.setTimeout(() => stop(take), 120_000)
    } catch {
      if (current.current === take) cancel('Микрофон недоступен. Разрешите запись или прикрепите готовый файл.')
    }
  }

  return <div ref={box} className="little-record">
    {phase === 'idle' ? <button type="button" disabled={disabled} onClick={() => void record()}>
      <Typography as="span" variant="memoryButton">{copy.recordVoice}</Typography>
    </button> : <>
      <Typography as="p" variant="memoryCaption">{phase === 'asking' ? 'Ждём доступа к микрофону…' : phase === 'stopping' ? 'Готовим запись…' :
        'Идёт запись · ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' из 2:00'}</Typography>
      <div className="little-actions">
        {phase === 'recording' && <button className="little-submit" type="button" onClick={() => { if (current.current) stop(current.current) }}>
          <Typography as="span" variant="memoryButton">Остановить</Typography>
        </button>}
        <button type="button" onClick={() => cancel()}><Typography as="span" variant="memoryButton">Отменить запись</Typography></button>
      </div>
    </>}
    {error && <Typography as="p" role="status" variant="memoryCaption">{error}</Typography>}
  </div>
}

export function AudioReview({ file }: { file: File }) {
  const audio = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const element = audio.current
    if (!element) return
    const url = URL.createObjectURL(file)
    element.src = url
    const details = element.closest('details')
    const pause = () => { if (!details?.open || document.hidden) element.pause() }
    details?.addEventListener('toggle', pause)
    document.addEventListener('visibilitychange', pause)
    return () => {
      details?.removeEventListener('toggle', pause)
      document.removeEventListener('visibilitychange', pause)
      element.pause()
      element.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }, [file])
  return <audio aria-label="Прослушать ответ" ref={audio} controls preload="metadata" />
}
