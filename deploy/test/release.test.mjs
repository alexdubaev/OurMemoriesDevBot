import { test, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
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
  const p={profile:'full',tree:'t',source:'s',api:'a',web:'b',backend:true,paths:['a'],main:'m',instance:'i',policy:'p',migration:true,schema:72}
  expect(matches(p,p)).toBe(true)
  for(const k of Object.keys(p)) expect(matches(p,{...p,[k]:'changed'})).toBe(false)
})

test('TEST uses live components independently and rejects code in a content branch', () => {
  const temp=mkdtempSync(join(tmpdir(),'test-plan-'))
  const run=(cmd,...args)=>execFileSync(cmd,args,{cwd:temp,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  const git=(...args)=>run('git',...args)
  const policy=pathToFileURL(join(process.cwd(),'deploy/test/policy.mjs')).href
  const get=(api,web)=>JSON.parse(run('node','--input-type=module','-e',
    "import {plan} from "+JSON.stringify(policy)+";console.log(JSON.stringify(plan("+JSON.stringify({api,web})+")))"))
  function change(file,value) {
    mkdirSync(join(temp,file,'..'),{recursive:true})
    writeFileSync(join(temp,file),value)
    git('add','--',file)
    git('-c','user.name=TEST','-c','user.email=test@example.invalid','commit','-m','test')
    return git('rev-parse','HEAD')
  }
  try {
    git('init','-b','main')
    const api=change('backend/src/app.ts','// protected\n')
    const web=change(catalogs[1],'export default {\n  "title": "Первый текст"\n}\n')
    git('update-ref','refs/remotes/origin/main',web)
    git('switch','-c','content/demo')
    change(catalogs[1],'export default {\n  "title": "Другой текст"\n}\n')
    expect(get(api,web)).toMatchObject({profile:'content',backend:false,paths:[catalogs[1]]})
    change('backend/src/app.ts','// changed\n')
    expect(()=>get(api,web)).toThrow()
    git('switch','-c','feature')
    expect(get(api,web)).toMatchObject({profile:'full',backend:true,migration:false,schema:70})
    change('backend/prisma/migrations/20261228120000_gift_events/migration.sql','SELECT 1;\n')
    expect(()=>get(api,web)).toThrow()
    change('backend/prisma/migrations/20261228180000_max_introduction/migration.sql','SELECT 1;\n')
    change('backend/prisma/schema.prisma','bad\n')
    change('webapp/package.json','{}\n')
    change('bun.lock','bad\n')
    expect(()=>get(api,web)).toThrow()
    writeFileSync(join(temp,'dirty'),'dirty')
    expect(()=>get(api,web)).toThrow()
  } finally {rmSync(temp,{recursive:true,force:true})}
},20000)
