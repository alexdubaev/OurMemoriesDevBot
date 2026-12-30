import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ChildHeader } from '../src/components/ChildHeader'
import { MemoryCardPresentation } from '../src/features/feed/presentation/MemoryCardPresentation'
import { Button } from '../src/components/ui/button'
import { UiV2Button } from '../src/components/ui-v2/UiV2Button'
import { readFileSync } from 'node:fs'

const css = (name: string) => readFileSync(new URL('../src/styles/' + name, import.meta.url), 'utf8')

test('Cinema publishes five accents and a complete portal palette at the document root', () => {
  const tokens = css('tokens.css') + css('astryx-tokens.css')
  const sources = [...tokens.matchAll(/@import ["']\.\/(cinema[^"']+\.css)["']/g)]
  const theme = sources.map(([, path]) => css(path)).join('\n')
  expect(theme).toContain('html[data-cinema]')
  expect(theme).toMatch(/color-scheme:\s*dark/)
  for (const accent of ['orange', 'pink', 'green', 'blue', 'cyan']) {
    expect(theme).toContain('--cinema-primary: var(--cinema-' + accent + ')')
  }
  for (const name of ['bg', 'surface', 'raised', 'text', 'muted', 'on-primary', 'soft', 'focus', 'border', 'error']) {
    expect(theme).toContain('--cinema-' + name + ':')
  }
})

test('The feed, albums and comments only consume defined color roles', () => {
  const palette = css('cinema-tokens.css') + css('tokens.css') + css('astryx-tokens.css')
  const known = new Set([...palette.matchAll(/(--[\w-]+):/g)].map(match => match[1]))
  const sheets = [
    'styles/cinema-controls.css',
    'features/feed/presentation/cinema-feed.css',
    'features/feed/presentation/memoly-feed.css',
    'features/albums/albums.css',
    'features/albums/cinema-albums.css',
    'features/comments/comments.css',
    'features/photo-books/books.css',
  ]
  for (const file of sheets) {
    const sheet = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
    expect(sheet).not.toMatch(/#[a-f\d]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/i)
    for (const [, token] of sheet.matchAll(/var\((--(?:cinema|astryx|ui-v2)-[\w-]+)/g)) {
      expect(known, file).toContain(token)
    }
  }
})

test('Busy submission keeps its label and cannot be submitted twice, including via the legacy adapter', () => {
  for (const component of [
    <Button loading type="submit" variant="primary">Сохранить</Button>,
    <UiV2Button loading type="submit" variant="primary">Сохранить</UiV2Button>,
  ]) {
    const html = renderToStaticMarkup(component)
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('disabled=""')
    expect(html).toContain('type="submit"')
    expect(html).toContain('Сохранить')
    expect(html).toContain('data-slot="button"')
  }
})

test('Feed profile exposes an editor only when a child action was granted', () => {
  const view = (allowed: boolean) => renderToStaticMarkup(
    <ChildHeader childName="Алёна" childSubtitle="2 года" mode="feed" theme="mint" onOpenChild={allowed ? () => {} : undefined} />,
  )
  expect(view(true)).toContain('aria-label="Редактировать профиль ребёнка: Алёна"')
  expect(view(false)).not.toContain('Редактировать профиль')
})

test('An empty feed card offers a reaction and comments, but a preview has neither action', () => {
  const view = (mode: 'feed' | 'delete-preview') => renderToStaticMarkup(
    <MemoryCardPresentation actions={null} authorInitials="П" authorName="Папа" body="На прогулке" commentCount={0}
      currentUserReaction={null} kind="note" media={null} memoryId="story" mode={mode} occurredTime="13:00"
      onComments={() => {}} onOpen={() => {}} onReaction={() => {}} reactionCounts={{}} />,
  )
  expect(view('feed')).toContain('aria-label="Поставить реакцию"')
  expect(view('feed')).toContain('aria-label="Открыть комментарии, 0"')
  expect(view('delete-preview')).not.toContain('Поставить реакцию')
  expect(view('delete-preview')).not.toContain('Открыть комментарии')
})
