import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { templates, type PostcardData } from '../src/features/postcards/catalog'
import { inspectExport } from './helpers/postcards'
import { Postcard, PostcardActions, PostcardEditor, exportPostcard, exportQr, preparePhoto, type Format } from '../src/features/postcards'

const captions: Record<string, string> = {
  birthday: 'Алиса', winter: 'Под нашей ёлкой', birth: 'Здравствуй, Лёва!',
  christening: 'Мария', custom: 'Наш праздник', family: 'Бабушка, давай вместе!',
  memory: 'Как мы строили дом', year: 'Алиса', welcome: 'Ваша семейная история',
  question: 'Что сегодня получилось впервые?',
}
const requested = new URLSearchParams(location.search).get('id')
const url = 'https://test.memoly.ru/api/v1/auth/preview?wishlist#event=' + 'z'.repeat(43)
function sample(t: typeof templates[number]): PostcardData {
  const invitation = ['birthday', 'winter', 'birth', 'christening', 'custom'].includes(t.series)
  return {
    templateId: t.id,
    title: captions[t.series],
    message: t.series === 'birthday' ? 'Приходите праздновать\nвместе с нами!' : t.series === 'year' ? 'Первые смешинки за завтраком.' : t.series === 'family' ? 'Давай запишем, как мы пекли пироги с яблоками, а потом до самой ночи читали сказки под старым пледом. Мне хочется, чтобы эти истории однажды услышали наши дети.' :
      t.series === 'question' ? '' : t.series === 'welcome' ? 'Сохраните первый момент в memoLy.' :
      t.series === 'memory' ? 'Из одеяла, четырёх стульев и папиной рубашки. Внутри поместились все, даже кот.' : 'Будем рады провести этот день вместе с вами.',
    date: invitation ? '2027-01-18' : undefined,
    age: t.series === 'birthday' ? '4' : undefined,
    month: t.series === 'year' ? 5 : undefined,
    duration: t.id === 'memory-2' ? '0:38' : undefined,
    url: invitation ? url : undefined,
  }
}

export function Studio({ initial }: { initial: PostcardData }) {
  const [data, setData] = useState(initial)
  return <>
    <PostcardEditor data={data} onChange={setData} series={initial.url
      ? ['birthday', 'winter', 'birth', 'christening', 'custom']
      : ['family', 'memory', 'year', 'welcome', 'question']} />
    <h2>Так выглядит готовая открытка</h2>
    <PostcardActions data={data} />
  </>
}

// Browser checks run only in this synthetic Vite harness, using the same public exports as the studio.
const proof = {
  inspectExport,
  exportQr,
  exportPostcard,
  preparePhoto,
  samples: templates.map(sample),
  render: async (data: PostcardData, format: Format) => inspectExport(await exportPostcard(data, format)),
}
declare global { interface Window { postcardProof: typeof proof } }
window.postcardProof = proof

const active = templates.find((item) => item.id === requested)
createRoot(document.getElementById('root')!).render(<>
  <h1>Открытки memoLy</h1>
  <nav><a href="?">Вся коллекция</a><a href="?id=birthday-1">День рождения</a><a href="?id=custom-2">Подарок</a><a href="?id=family-1">Письмо</a></nav>
  {active ? <Studio initial={sample(active)} /> : <div className="sheet">
    {templates.map((t) => <a key={t.id} href={'?id=' + t.id}>
      <Postcard data={sample(t)} thumbnail />
      {t.name}<small>{t.id}</small>
    </a>)}
  </div>}
</>)
