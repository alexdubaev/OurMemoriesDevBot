import { test, expect } from 'bun:test'
import { fullStages, runStages, stageInputs } from './stages.mjs'
import { executePlan } from '../../scripts/verify-local.mjs'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { transition, runtimeBundles, runtimeTarArgs, catalogs, classify, git, hash, matches, siteTarOptions, validateCopy } from './policy.mjs'

test('TEST receiver accepts only a successful nonempty Python unittest run', () => {
  const stages = fullStages({profile:'full',main:'HEAD',paths:[]}, [])
  const receiver = stages.find(([, [bin,args]]) => bin==='python3' && args.includes('deploy/test/receiver_test.py'))
  expect(receiver[0]).toBe('TEST receiver')
  const check = (stderr, status=0) => executePlan([receiver], () => ({stderr,stdout:'',status}))[0].status
  const ok='Ran 12 tests in 0.123s\n\nOK\n'
  expect(check(ok)).toBe(0)
  expect(check(ok,1)).not.toBe(0)
  for (const bad of ['',ok.replace('12','0'),ok.replace('OK','OK (skipped=1)'),ok.replace('OK','FAILED'),
    ' 12 pass\n 0 fail\nRan 12 tests across 1 file.']) expect(check(bad)).not.toBe(0)
})

test('a failed TEST stage never advances the checkpoint and resumes before the failed command', () => {
  const stages = ['first','broken','last']
  const calls = []
  let previous
  const options = {binding:['base','runner','review'],source:'first',tree:'tree',inputs:['a','b','c'],stages,now:()=>1000,
    save:record=>{previous=record},run:stage=>{calls.push(stage)}}
  expect(()=>runStages({...options,run:stage=>{
    calls.push(stage)
    if(stage==='broken') throw Error('failed')
  }})).toThrow('failed')
  expect(previous.passed.filter(Boolean)).toHaveLength(1)
  expect(runStages({...options,previous,now:()=>2000})).toBe(1000)
  expect(calls).toEqual(['first','broken','broken','last'])
  expect(previous.passed.filter(Boolean)).toHaveLength(3)
  const valid=previous
  for (const change of [{binding:['another']},{stages:['different','broken','last']},
    {now:()=>1000+86400000},{now:()=>999},{previous:{...valid,purpose:'receipt'}}]) {
    calls.length=0
    runStages({...options,previous:valid,...change})
    expect(calls).toHaveLength(3)
  }
  for (const passed of [null,[],[1],'1']) expect(()=>runStages({...options,previous:{...valid,passed}})).toThrow()
  expect(()=>runStages({...options,stages:[]})).toThrow()
})

test('a reviewed source fix only invalidates stages whose inputs changed', () => {
  const stages=[['Backend typecheck'],['Web app lint'],['Unknown guard']]
  const row=(name,byte)=>'100644 blob '+byte.repeat(40)+'\t'+name+'\0'
  const files=(byte,lock='f')=>row('bun.lock',lock)+row('backend/src/app.ts','a')+row('webapp/src/button.tsx',byte)
  const calls=[]
  let previous
  function attempt(source,entries,fail=false) {
    return runStages({binding:['same bases and full review'],stages,source,tree:hash(entries),
      inputs:stageInputs(stages,entries),previous,save:item=>{previous=item},run:([name])=>{
        calls.push(name)
        if(fail && name==='Web app lint') throw Error('bad lint')
      }})
  }
  expect(()=>attempt('original',files('b'),true)).toThrow('bad lint')
  attempt('fixed',files('c'))
  expect(calls).toEqual(['Backend typecheck','Web app lint','Web app lint','Unknown guard'])
  expect(previous.passed.map(p=>p.source)).toEqual(['original','fixed','fixed'])
  calls.length=0
  attempt('lock change',files('c','d'))
  expect(calls).toHaveLength(3)
  expect(()=>stageInputs(stages,'malformed')).toThrow()
  for (const path of catalogs) {
    const publisher=[['TEST publisher tests']]
    expect(stageInputs(publisher,row(path,'a'))).not.toEqual(stageInputs(publisher,row(path,'b')))
  }
})

test('a repeated TEST build ignores mtimes and creation order but binds every byte', () => {
  const root=mkdtempSync(join(tmpdir(),'test-web-tar-'))
  const tar=process.platform==='win32' ? join(git('--exec-path'),'../../../usr/bin/tar.exe') : 'tar'
  function pack(dir,files,mtime) {
    const cwd=join(root,dir)
    mkdirSync(cwd)
    for (const [file,data] of files) {
      writeFileSync(join(cwd,file),data)
      utimesSync(join(cwd,file),mtime,mtime)
    }
    utimesSync(cwd,mtime,mtime)
    return hash(execFileSync(tar,[...siteTarOptions,'-cf','-','.'],{cwd}))
  }
  try {
    const entries=[['index.html','start'],['preview-version.txt','version']]
    const first=pack('first',entries,1000000000)
    expect(pack('retry',[...entries].reverse(),1100000000)).toBe(first)
    expect(pack('different',[['index.html','other'],entries[1]],1000000000)).not.toBe(first)
  } finally {rmSync(root,{recursive:true,force:true})}
})

// check.mjs supplies a freshly migrated private database for FULL.
const dbUrl = process.env.TEST_DATABASE_URL && new URL(process.env.TEST_DATABASE_URL)
if (dbUrl && /^\/preview_[a-f0-9]{16}_test$/.test(dbUrl.pathname)) {
  test('the frozen install reproduces the pinned TEST runtime archives', () => {
    const schema=JSON.parse(readFileSync('backend/package.json')).dependencies['pdf-lib'] ? 73 : 72
    for (const {packages,digest} of runtimeBundles(schema)) {
      expect(hash(execFileSync('tar',runtimeTarArgs(packages),{maxBuffer:128<<20}))).toBe(digest)
    }
  })
  test('PostgreSQL fingerprint binds column widths, numeric scale and enum values', async () => {
    if (dbUrl.hostname!=='127.0.0.1') throw Error('Expected isolated TEST preview database')
    const {Client}=await import('pg')
    const db=new Client({connectionString:dbUrl.href})
    const sql=execFileSync('python3',['-B','-c','import receiver; print(receiver.CATALOG)'],
      {cwd:'deploy/test',encoding:'utf8'})
    const fingerprint=async()=>Object.values((await db.query(sql)).rows[0])[0]
    await db.connect()
    try {
      const pins=JSON.parse(execFileSync('python3',['-B','-c','import json, receiver; print(json.dumps(receiver.SCHEMAS))'],
        {cwd:'deploy/test',encoding:'utf8'}))
      const {rows}=await db.query(`SELECT CASE WHEN finished_at IS NOT NULL AND rolled_back_at IS NULL
        AND applied_steps_count=1 THEN migration_name||'|'||checksum ELSE 'unfinished' END AS entry
        FROM public._prisma_migrations ORDER BY migration_name COLLATE "C"`)
      expect([hash(rows.map(row=>row.entry).join('\n')),await fingerprint()]).toEqual(pins[rows.length])
      await db.query('BEGIN')
      await db.query("CREATE TYPE public.test_catalog_color AS ENUM ('red','blue')")
      await db.query("CREATE TABLE public.test_catalog_shape (label varchar(16), amount numeric(8,2))")
      const before=await fingerprint()
      await db.query('ALTER TABLE public.test_catalog_shape ALTER COLUMN label TYPE varchar(17)')
      const wider=await fingerprint()
      expect(wider).not.toBe(before)
      await db.query('ALTER TABLE public.test_catalog_shape ALTER COLUMN amount TYPE numeric(8,3)')
      const scaled=await fingerprint()
      expect(scaled).not.toBe(wider)
      await db.query("ALTER TYPE public.test_catalog_color ADD VALUE 'yellow' BEFORE 'blue'")
      expect(await fingerprint()).not.toBe(scaled)
    } finally {
      await db.query('ROLLBACK')
      await db.end()
    }
  })
}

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
  const p={profile:'full',tree:'t',source:'s',api:'a',web:'b',backend:true,paths:['a'],main:'m',instance:'i',policy:'p',migration:true,schema:72,dependencies:false}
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

test('TEST accepts only exact forward transitions, including the cumulative #340 patch', () => {
  const patch=['bun.lock','package.json']
  const books=['backend/package.json','backend/prisma/migrations/20261230121500_photo_books/migration.sql',
    'backend/prisma/schema.prisma','bun.lock']
  const all=[...books,'package.json']
  expect(transition('wishlist','wishlist','patched',patch)).toEqual({schema:72,migration:false,dependencies:true})
  expect(transition('wishlist','wishlist','books',all)).toEqual({schema:73,migration:true,dependencies:true})
  expect(transition('patched','patched','books',books)).toEqual({schema:73,migration:true,dependencies:true})
  expect(transition('books','books','books',[])).toEqual({schema:73,migration:false,dependencies:false})
  expect(transition('books','books','audited',patch)).toEqual({schema:73,migration:false,dependencies:true})
  expect(transition('audited','audited','audited',[])).toEqual({schema:73,migration:false,dependencies:false})
  expect(runtimeBundles(73,true)[0].digest).not.toEqual(runtimeBundles(73)[0].digest)
  expect(runtimeBundles(73)).toHaveLength(2)
  expect(runtimeBundles(72)).toHaveLength(1)
  for(const [a,w,target,paths] of [
    ['books','books','audited',[]],['books','books','audited',all],['audited','audited','books',patch],
    ['books','audited','audited',patch],['patched','patched','audited',patch],
    ['wishlist','patched','books',all],['patched','wishlist','books',all],
    ['initial','initial','books',all],['books','books','patched',books],['wishlist','wishlist','books',books],
    ['patched','patched','books',all],['wishlist','wishlist','books',[...all,'webapp/package.json']],
    ['wishlist','wishlist','patched',[]],['patched','patched','patched',patch],
  ]) expect(()=>transition(a,w,target,paths)).toThrow()
})
