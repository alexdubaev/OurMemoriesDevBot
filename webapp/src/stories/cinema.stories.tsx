import type { Meta, StoryObj } from '@storybook/react-vite'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { lazy, Suspense, useLayoutEffect, useState, type PropsWithChildren } from 'react'

import { Typography } from '@/components/typography'
import { WebpIcon } from '@/components/WebpIcon'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CommentComposer } from '@/features/comments'
import { loadFamilyGuide } from '@/features/family'
import { ChildFilterChips, EmptyState, InlineError, VoiceSeek } from '@/features/feed'
import { Postcard } from '@/features/postcards'

import '@/styles/cinema-stories.css'

const FamilyGuide = lazy(async () => ({ default: (await loadFamilyGuide()).FamilyGuide }))

type Controls = { accent: string; role: 'full' | 'viewer' }

function Preview({ accent, children }: PropsWithChildren<Pick<Controls, 'accent'>>) {
  const [client] = useState(() => new QueryClient())
  useLayoutEffect(() => {
    const root = document.documentElement.dataset
    const { cinema, cinemaAccent } = root
    root.cinema = ''
    root.cinemaAccent = accent
    return () => {
      if (cinema === undefined) delete root.cinema
      else root.cinema = cinema
      if (cinemaAccent === undefined) delete root.cinemaAccent
      else root.cinemaAccent = cinemaAccent
    }
  }, [accent])
  return <QueryClientProvider client={client}>
    <div className="memoly-app-root"><div className="mx-auto grid max-w-md gap-5">{children}</div></div>
  </QueryClientProvider>
}

const meta = {
  title: 'memoLy/Cinema',
  args: { accent: 'orange', role: 'full' },
  argTypes: {
    accent: { control: 'select', options: ['orange', 'pink', 'green', 'blue', 'cyan'] },
    role: { control: 'radio', options: ['full', 'viewer'] },
  },
  decorators: [(Story, { args }) => <Preview accent={args.accent}><Story /></Preview>],
  parameters: { docs: { story: { inline: false, height: '720px' } } },
} satisfies Meta<Controls>

export default meta
type Story = StoryObj<Controls>

/** Главная кнопка одна. Ожидание сохраняет подпись и блокирует повтор. Для удаления нужны отдельная роль и подтверждение. */
export const Actions: Story = {
  name: 'Кнопки и подтверждение',
  render: () => <>
    <Button variant="primary">Отправить приглашение</Button>
    <Button loading>Отправить приглашение</Button>
    <Button disabled>Отправить приглашение</Button>
    <Button variant="secondary">Выбрать другое фото</Button>
    <Button variant="ghost">В черновики</Button>
    <Button asChild variant="link"><a href="#event">К празднику</a></Button>
    <Button aria-label="Выбрать фотографию" size="icon" variant="outline"><WebpIcon decorative name="photo" /></Button>
    <Dialog>
      <DialogTrigger asChild><Button variant="destructive">Удалить черновик</Button></DialogTrigger>
      <DialogContent>
        <DialogTitle>Удалить черновик?</DialogTitle>
        <DialogDescription>Восстановить приглашение не получится.</DialogDescription>
        <DialogClose asChild><Button variant="secondary">Оставить</Button></DialogClose>
        <DialogClose asChild><Button variant="destructive">Удалить</Button></DialogClose>
      </DialogContent>
    </Dialog>
    <div id="event"><Typography as="h2" variant="h3">День рождения Алёны</Typography></div>
  </>,
}

/** Длинные имена переносятся. Ошибка объясняет причину и сохраняет введённый текст. При отсутствии записей не показываем ошибку сети. */
export const Lists: Story = {
  name: 'Поля, вкладки и выбор ребёнка',
  render: function ListsExample() {
    const [name, setName] = useState('Алёна')
    const [child, setChild] = useState<string | null>(null)
    const [error, setError] = useState(true)
    return <>
      <label>
        <Typography as="span" variant="memoryMeta">Имя ребёнка</Typography>
        <Input aria-invalid={!name.trim()} onChange={event => setName(event.target.value)} value={name} />
      </label>
      {!name.trim() && <Typography role="alert" variant="bodySm">Введите имя ребёнка</Typography>}
      <div data-memoly-feed="">
        <ChildFilterChips chips={[{ value: null, label: 'Все' }, { value: 'a', label: name || 'Алёна' }, { value: 'b', label: 'Александра-Мария' }]} value={child} onChange={setChild} />
      </div>
      <Tabs defaultValue="list">
        <TabsList>
          <TabsTrigger value="list">Семья</TabsTrigger>
          <TabsTrigger value="empty">Лента</TabsTrigger>
        </TabsList>
        <TabsContent value="list">
          <ul className="divide-y">
            {['Мама', 'Папа', 'Бабушка Людмила'].map(person => <li className="py-3" key={person}><Typography variant="body">{person}</Typography></li>)}
          </ul>
        </TabsContent>
        <TabsContent value="empty">
          {error ? <InlineError onRetry={() => setError(false)} /> : <EmptyState mode="viewer" />}
        </TabsContent>
      </Tabs>
    </>
  },
}

/** У плеера остаётся собственная шкала с клавиатурным управлением. Пустое сообщение нельзя отправить. Смена акцента не меняет рисунок открытки. */
export const Conversation: Story = {
  name: 'Голос, комментарий и обложка события',
  render: function ConversationExample() {
    const [position, setPosition] = useState(9)
    const [text, setText] = useState('')
    const [sent, setSent] = useState('')
    return <>
      <Typography as="h2" variant="h3">Голос бабушки</Typography>
      <VoiceSeek current={position} duration={30} waveform={null} onSeek={setPosition} />
      {sent && <Typography role="status" variant="body">{sent}</Typography>}
      <CommentComposer busy={false} onChange={setText} onCreate={async attempt => { setSent(attempt.body); setText('') }} uncertainAttempt={null} value={text} />
      <Postcard data={{ templateId: 'birthday-1', title: 'Алёна', date: '12 октября', message: 'Будем рады видеть вас!' }} thumbnail />
    </>
  },
}

/** В учебной семье откройте снимок, выберите реакцию, перейдите к альбомам и забронируйте подарок. Сравните просмотр и полный доступ. Учебные действия не сохраняются в семейном архиве. */
export const Family: Story = {
  name: 'Шапка, аватар, меню, реакции, просмотр и строка подарка',
  render: function FamilyExample({ role }) {
    const [open, setOpen] = useState(false)
    return <>
      <Button onClick={() => setOpen(true)}>Открыть учебную семью</Button>
      {open && <Suspense fallback={null}>
        <FamilyGuide closeLabel="Вернуться в каталог" onClose={() => setOpen(false)} role={role} />
      </Suspense>}
    </>
  },
}
