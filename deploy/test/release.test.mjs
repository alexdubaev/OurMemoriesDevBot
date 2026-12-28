import { test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { catalogs, classify, matches, validateCopy } from './policy.mjs'

test('TEST independently selects content, styles, feature and protected checks', () => {
  expect(classify([],false)).toBe('current')
  expect(classify(['docs/how.md'],false)).toBe('docs')
  expect(classify(catalogs,true)).toBe('content')
  expect(classify(['webapp/src/features/gifts/gifts.css'],false)).toBe('fast')
  expect(classify(['webapp/src/features/feed/FeedPage.tsx'],false)).toBe('standard')
  for(const path of ['backend/prisma/schema.prisma','backend/src/app.ts','webapp/src/platform/media/use-private-image-url.ts','deploy/test/receiver.py','packages/contracts/src/gifts.ts']) {
    expect(classify([...catalogs,path],false)).toBe('full')
    expect(()=>classify([...catalogs,path],true)).toThrow('Content scope')
  }
  expect(()=>classify(['unknown.exe'],false)).toThrow('Unresolved')
})
test('content path accepts only plain strings of the same shape', () => {
  const [q,u]=catalogs
  const get = path=>readFileSync(path,'utf8').trimEnd().replace(/\r\n/g,'\n')
  const s=get(q), ui=get(u)
  validateCopy(q,s,s.replace('Как вы ласково','Как именно вы ласково'))
  validateCopy(u,ui,ui.replace('Записать голос','Записать голосовой ответ'))
  for (const bad of [ui+';run()',ui.replace('hide','run'),ui.replace('Скрыть','<script>'),ui.replace('Скрыть',''),ui.replace('Скрыть','https://example.com')]) {
    expect(()=>validateCopy(u,ui,bad)).toThrow()
  }
  expect(()=>validateCopy(q,s,s.replace('nickname','newid'))).toThrow()
})
test('a verification result is bound to the exact candidate, policy, environment and TEST pair', () => {
  const p={profile:'full',tree:'t',source:'s',api:'a',web:'b',backend:true,paths:['a'],main:'m',instance:'i',policy:'p'}
  expect(matches(p,p)).toBe(true)
  for(const k of Object.keys(p)) expect(matches(p,{...p,[k]:'changed'})).toBe(false)
})
