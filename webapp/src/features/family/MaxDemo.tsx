import { useEffect, useRef, useState } from 'react'
import { Typography } from '@/components/typography'

const pictures = [
  { url: '/assets/max-demo/reading.webp', alt: 'Аня с мамой читают книгу', caption: 'Сентябрь · Читаем по очереди' },
  { url: '/assets/max-demo/autumn.webp', alt: 'Аня с осенним кленовым листом', caption: 'Октябрь · Нашли самый большой лист' },
]

// Synthetic family only. No account, query cache, storage or delivery capability.
export function MaxDemo({ start, close }: { start: () => void; close: () => void }) {
  const [page, setPage] = useState(0)
  const [notice, setNotice] = useState('')
  const [speaking, setSpeaking] = useState(false)
  const voice = useRef<SpeechSynthesisUtterance | null>(null)
  useEffect(() => {
    window.speechSynthesis?.getVoices()
    return () => { if (voice.current) window.speechSynthesis?.cancel() }
  }, [])
  const picture = pictures[page]!
  const phrase = 'Я собрала целый лес, а он помещается в одну ладошку!'
  function play() {
    if (speaking) { window.speechSynthesis.cancel(); setSpeaking(false); return }
    const local = window.speechSynthesis?.getVoices().find(v => v.localService && v.lang.startsWith('ru'))
    if (!local) { setNotice('На устройстве нет русского голоса. Фраза доступна текстом.'); return }
    const audio = new SpeechSynthesisUtterance(phrase)
    voice.current = audio
    audio.voice = local
    audio.onend = () => setSpeaking(false)
    audio.onerror = () => setSpeaking(false)
    setNotice('')
    setSpeaking(true)
    window.speechSynthesis.speak(audio)
  }
  return <main className="max-dialogue">
    <header className="max-demo-bar">
      <Typography as="span" variant="memoryToolbar">Демо</Typography>
      <button className="primary" onClick={start}><Typography as="span" variant="memoryButton">Создать историю своей семьи</Typography></button>
    </header>
    <Typography as="h1" variant="memoryHero">Как растёт Аня</Typography>
    <Typography as="p" variant="memoryCaption">Ане четыре года. Это вымышленная семья, все примеры останутся здесь.</Typography>
    <figure>
      <img className="max-album" src={picture.url} alt={picture.alt} />
      <Typography as="p" variant="memoryBodyMedium">{picture.caption}</Typography>
    </figure>
    <button onClick={() => setPage(1 - page)}><Typography as="span" variant="memoryButton">{page ? 'Назад к первой фотографии' : 'Листать альбом · 1 из 2'}</Typography></button>
    <Typography as="h2" variant="memoryScreen">Маленький вопрос</Typography>
    <Typography as="p" className="max-bubble" variant="memoryBody">Что сегодня вызвало улыбку?</Typography>
    <Typography as="p" variant="memoryBody">Аня собрала охапку листьев и сказала «{phrase}»</Typography>
    <button onClick={play}><Typography as="span" variant="memoryButton">{speaking ? 'Остановить' : 'Послушать фразу · озвученный пример'}</Typography></button>
    {notice && <Typography as="p" role="status" variant="memoryCaption">{notice}</Typography>}
    <Typography as="p" className="max-bubble" variant="memoryBody">Бабушка · Давайте засушим их вместе и сделаем закладки!</Typography>
    <Typography as="h2" variant="memoryScreen">Два месяца в кадре</Typography>
    <DemoVideo />
    <Typography as="h2" variant="memoryScreen">Вишлист Ани</Typography>
    <Typography as="p" variant="memoryBody">Книга о деревьях и альбом для гербария</Typography>
    <button onClick={close}><Typography as="span" variant="memoryButton">Вернуться в чат</Typography></button>
  </main>
}

// A silent two-shot home movie assembled locally from the approved synthetic demo stills.
function DemoVideo() {
  const [clip, setClip] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    let url = ''
    let recorder: MediaRecorder | undefined
    let stream: MediaStream | undefined
    async function render() {
      const images = await Promise.all(pictures.map(async p => {
        const image = new Image()
        image.src = p.url
        await image.decode()
        return image
      }))
      if (cancelled) return
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 480
      const ctx = canvas.getContext('2d')!
      stream = canvas.captureStream(10)
      recorder = new MediaRecorder(stream, { videoBitsPerSecond: 700000 })
      const parts: Blob[] = []
      recorder.ondataavailable = event => parts.push(event.data)
      recorder.onerror = () => { if (!cancelled) setFailed(true) }
      recorder.onstop = () => {
        stream?.getTracks().forEach(track => track.stop())
        if (!cancelled) {
          url = URL.createObjectURL(new Blob(parts, { type: recorder?.mimeType }))
          setClip(url)
        }
      }
      recorder.start()
      for (let frame = 0; frame < 42; frame++) {
        if (cancelled) return
        const photo = images[frame < 21 ? 0 : 1]!
        const scale = Math.min(640 / photo.width, 480 / photo.height)
        ctx.fillStyle = '#273830'
        ctx.fillRect(0, 0, 640, 480)
        ctx.drawImage(photo, (640 - photo.width * scale) / 2, (480 - photo.height * scale) / 2, photo.width * scale, photo.height * scale)
        await new Promise(resolve => window.setTimeout(resolve, 100))
      }
      if (!cancelled) recorder.stop()
    }
    void render().catch(() => { if (!cancelled) setFailed(true) })
    return () => {
      cancelled = true
      if (recorder?.state === 'recording') recorder.stop()
      stream?.getTracks().forEach(track => track.stop())
      if (url) URL.revokeObjectURL(url)
    }
  }, [])
  return clip ? <video controls playsInline aria-label="Сентябрь и октябрь, без звука" src={clip} /> :
    <Typography as="p" variant="memoryCaption">{failed ? 'В этом браузере видео недоступно. Фотографии можно полистать в альбоме.' : 'Готовим короткое видео…'}</Typography>
}
