// Approved controller installed outside the product checkout. Never execute build scripts on the signing host.
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes, sign, verify, createPublicKey } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, mkdirSync, realpathSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { hash, sha, git, plan, matches, rolloutFiles, runtimeBundles, runtimeTarArgs, siteTarOptions } from './policy.mjs'
import { requireReview } from '../../scripts/release-risk.mjs'
import { fullStages, runStages, stageInputs } from './stages.mjs'
import { executePlan } from '../../scripts/verify-local.mjs'

const home = join(homedir(),'.memoly-test-release')
const installed = join(home,'current')
const script = fileURLToPath(import.meta.url)
const [action = 'publish',...extra] = process.argv.slice(2)
if (extra.length || !['publish','check','plan','content'].includes(action)) throw Error('Usage: publish.sh [plan|check|content]')
if (realpathSync(script) !== realpathSync(join(installed,'deploy/test/release.mjs'))) throw Error('Use the installed TEST publisher')
const pinned = ['deploy/test/release.mjs','deploy/test/check.mjs','deploy/test/policy.mjs','deploy/test/stages.mjs','deploy/test/publish.sh',
  'deploy/test/receiver.py','deploy/test/receive.sh','scripts/verify-local.mjs','scripts/release-risk.mjs',
  'scripts/release-plan.mjs','deploy/selectel/frontend-safe-paths.txt','deploy/selectel/frontend-scope.sh']
const config = JSON.parse(readFileSync(join(home,'config.json'),'utf8'))
const run = (bin,args,options={}) => execFileSync(bin,args,{maxBuffer:180<<20,windowsHide:true,...options})
const docker = (...args) => run('docker',args).toString().trim()
const live = (bin,args) => run(bin,args,{stdio:'inherit'})
const runner = 'memo-risk-320', pg = 'memo-risk-pg-320'
const root = '/tmp/qa'
const ssh = (command,input) => run('C:/Windows/System32/OpenSSH/ssh.exe',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=30',
  ...(config.proxy ? ['-o','ProxyCommand='+config.proxy] : []),'root@app.memoly.ru',command],{input}).toString().trim()
const stateCommand = 'cd /opt/memoly-test && cat releases/current/preview-version.txt && docker inspect memoly-test-api-1 memoly-test-mediaworker-1 --format "{{.Config.Image}} {{.Image}} {{.State.Running}}" && sha256sum compose.override.yml next.caddy compose.yml && docker inspect memoly-backend-1 memoly-static-1 --format "{{.Config.Image}}"'
function state() {
  const x = ssh(stateCommand).split('\n')
  const api = /^memoly-test-api:([a-f0-9]{40}) sha256:[a-f0-9]{64} true$/.exec(x[1])?.[1]
  if (x.length!==8 || !sha.test(x[0]) || !api || x[1]!==x[2] || x.slice(3,6).some(l=>!/^[0-9a-f]{64}  /.test(l))) throw Error('Unhealthy TEST baseline')
  return {web:x[0],api,instance:hash(x.slice(0,6).join('\n')),prod:[x[6].split(':')[1],x[7].split(':')[1]]}
}
function checkSource() {
  if (!['https://github.com/alexdubaev/OurMemoriesDevBot.git','git@github.com:alexdubaev/OurMemoriesDevBot.git'].includes(git('remote','get-url','origin'))) throw Error('Unexpected origin')
  if (git('status','--porcelain') || git('rev-parse','--show-prefix')) throw Error('Expected clean committed root')
  const blobs = pinned.map(path => {
    const bytes = run('git',['--no-replace-objects','show','HEAD:'+path])
    if (!bytes.equals(readFileSync(join(installed,path)))) throw Error('Separate controlled publisher upgrade required: '+path)
    return git('rev-parse','HEAD:'+path)
  })
  return hash(JSON.stringify(blobs))
}
// The non-exported DPAPI blob is provisioned separately on the release workstation.
function key() {
  return run('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "$env:PSModulePath=$PSHOME+'\\Modules'; $ErrorActionPreference='Stop'; $p=Join-Path $HOME '.memoly-test-release/key.dpapi'; $v=ConvertTo-SecureString (Get-Content -Raw -LiteralPath $p).Trim(); [Console]::Write([Net.NetworkCredential]::new('', $v).Password)"])
}
function signature(data) {
  return sign(null,data,key())
}
const output = mkdtempSync(join(tmpdir(),'memoly-test-'))
const lock = join(home,'busy')
let startedRunner=false, startedDb=false
const running = name => docker('inspect','-f','{{.State.Running}}',name)==='true'
// The signer only reads deterministic GNU tar output from the isolated frozen install.
// Recheck after the build as well. Neither credentials nor package scripts run here.
function dependencyArchives(p) {
  if (!p.dependencies) return []
  return runtimeBundles(p.schema,p.migration).map(({file,digest,packages})=>{
    const data=run('docker',['exec','-w',root,runner,'tar',...runtimeTarArgs(packages)])
    if (hash(data)!==digest) throw Error('Unapproved TEST runtime: '+file)
    const path=join(output,file)
    writeFileSync(path,data,{mode:0o600})
    return '--add-file='+path
  })
}
function sync(p) {
  const settings = name=>JSON.parse(docker('inspect',name))[0]
  const db = settings(pg), build = settings(runner)
  if (build.HostConfig.NetworkMode!=='container:'+db.Id || build.Mounts.length || build.HostConfig.Privileged ||
    db.HostConfig.NetworkMode!=='bridge' || Object.keys(db.HostConfig.PortBindings??{}).length ||
    !db.HostConfig.Tmpfs?.['/var/lib/postgresql'] || !db.Config.Env.includes('POSTGRES_DB=memoly_release_test'))
    throw Error('Isolated runner required')
  if(!running(pg)){docker('start',pg);startedDb=true}
  if(!running(runner)){docker('start',runner);startedRunner=true}
  const repo=(...args)=>docker('exec','-w',root,runner,'git',...args)
  if (repo('status','--porcelain')) throw Error('Runner is dirty')
  const base=repo('rev-parse','origin/main')
  const dependencies=['bun.lock','package.json','backend/package.json','webapp/package.json','website/package.json','packages/contracts/package.json']
  git('merge-base','--is-ancestor',base,p.main)
  if (repo('ls-tree','HEAD','--',...dependencies)!==git('ls-tree',p.source,'--',...dependencies))
    throw Error('Refresh frozen dependencies separately')
  if (repo('diff','--name-only',base,'HEAD','--',...dependencies) &&
      (!(p.migration || p.dependencies) || repo('rev-parse','HEAD^{tree}') !== p.tree))
    throw Error('Stale runner dependencies')
  dependencyArchives(p)
  if (p.schema>=72) {
    for (const [name,version] of [['@liquid-js/qrcode-generator','1.1.10'],['jsqr','1.4.0']]) {
      const pkg=JSON.parse(docker('exec','-w',root,runner,'cat','node_modules/'+name+'/package.json'))
      if (pkg.name!==name || pkg.version!==version) throw Error('Refresh frozen QR dependencies separately')
    }
  }
  const bundle=join(output,'candidate.bundle')
  if (base !== p.source) {
    git('bundle','create',bundle,'HEAD','refs/remotes/origin/main','^'+base)
    docker('cp',bundle,runner+':/tmp/preview.bundle')
    repo('fetch','/tmp/preview.bundle','HEAD',...(p.main!==base?['refs/remotes/origin/main:refs/remotes/origin/main']:[]))
  }
  repo('checkout','--detach',p.source)
  if(repo('status','--porcelain') || repo('rev-parse','HEAD^{tree}')!==p.tree || repo('rev-parse','origin/main')!==p.main) throw Error('Runner/source mismatch')
  return db.Config.Env.find(s=>s.startsWith('POSTGRES_PASSWORD='))?.slice('POSTGRES_PASSWORD='.length)
}
const runtime = ['exec','-w',root,'-e','PATH=/opt/node-v22.23.4-linux-x64/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin']
function verifyFull(p,prod,flags) {
  const exec = (...args) => live('docker',[...runtime,...flags,runner,...args])
  const source = () => {
    const repo = (...args) => docker('exec','-w',root,runner,'git',...args)
    if (repo('status','--porcelain') || repo('rev-parse','HEAD')!==p.source ||
        repo('rev-parse','origin/main')!==p.main) throw Error('Verification source changed')
  }
  source()
  for (const ref of new Set([p.api,p.web,p.main])) exec('git','diff','--check',ref,p.source)
  // Every attempt gets a separate new database, even after an interrupted journey.
  exec('bun','run','--cwd','backend','prisma:generate')
  exec('bun','run','--cwd','backend','prisma:deploy')
  if (p.paths.some(path=>path.startsWith('deploy/test/'))) exec('node','scripts/release-plan.mjs','plan',...prod)
  const stages = fullStages(p,prod)
  const environment = [pg,runner].map(name=>docker('inspect','-f','{{.Id}} {{.Image}}',name))
  // The container ID alone does not capture an installation in its writable layer.
  const versions = docker(...runtime,...flags,runner,'bash','-ec',`
    set -o pipefail
    node --version; bun --version; python3 --version; locale
    shopt -s nullglob
    tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner \\
      --exclude='*/node_modules/.tmp' --exclude='*/node_modules/.vite' --exclude='*/node_modules/.vite-temp' \\
      -cf - node_modules */node_modules packages/*/node_modules -C /opt playwright | sha256sum
  `)
  const checkpoint = join(home,'full-progress.json')
  const privateKey = key()
  let previous
  if (existsSync(checkpoint)) {
    const {value,sig} = JSON.parse(readFileSync(checkpoint,'utf8'))
    if (!verify(null,Buffer.from(value),createPublicKey(privateKey),Buffer.from(sig,'base64'))) throw Error('Invalid TEST checkpoint signature')
    previous=JSON.parse(value)
  }
  // reviewer(p) has already required fresh independent approval of this exact
  // source. Bind all other release inputs plus each command's full projection.
  const {source:sha,tree,paths,review,...scope}=p
  const inputs=stageInputs(stages,git('ls-tree','-r','-z',sha))
  const started = runStages({
    binding:[scope,prod,environment,versions,flags],stages,source:sha,tree,inputs,previous,
    run(stage) {
      const [result] = executePlan([stage],(bin,args,options)=>spawnSync('docker',
        [...runtime,...flags,runner,bin,...args],{...options,windowsHide:true}))
      if (!result || result.status!==0 || result.error) throw Error(result?.error || 'TEST stage failed: '+stage[0])
      source()
    },
    save(progress) {
      const value=JSON.stringify(progress)
      const sig=sign(null,Buffer.from(value),privateKey).toString('base64')
      writeFileSync(checkpoint+'.next',JSON.stringify({value,sig}),{mode:0o600})
      renameSync(checkpoint+'.next',checkpoint)
    },
  })
  source()
  console.log('TEST checks passed',p.profile,p.source)
  return started
}
function verifySource(p,dbPassword,prod) {
  const flags=[]
  const name='preview_'+randomBytes(8).toString('hex')+'_test'
  if (['standard','full'].includes(p.profile)) {
    if (!dbPassword) throw Error('No local test database')
    docker('exec',pg,'createdb','-U','test_user',name)
    process.env.DATABASE_URL=process.env.TEST_DATABASE_URL='postgresql://test_user:'+encodeURIComponent(dbPassword)+'@127.0.0.1:5432/'+name
    flags.push('-e','TEST_DATABASE_URL','-e','DATABASE_URL','-e','NODE_ENV=test','-e','TEST_SKIP_DOCKER=1','-e','E2E_SKIP_DOCKER=1','-e','CI=1','-e','E2E_AUTH_RATE_LIMIT_MAX=360')
  }
  try {
    if (p.profile==='full') return verifyFull(p,prod,[...flags,'-e','LC_ALL=C.UTF-8','-e','LANG=C.UTF-8'])
    live('docker',[...runtime,...flags,runner,'node','deploy/test/check.mjs',p.api,p.web,p.source,p.main,p.profile,name,
      ...(p.paths.some(s=>s.startsWith('deploy/test/')) ? prod : [])])
  } finally {
    if (flags.length) {
      delete process.env.DATABASE_URL
      delete process.env.TEST_DATABASE_URL
      docker('exec',pg,'dropdb','-U','test_user',name)
    }
  }
}
function artifact(p,proof) {
  const temp = '/tmp/preview-'+randomBytes(8).toString('hex')
  const sh = 'set -eu; mkdir "$1"; cd webapp; test -z "$(find . -maxdepth 1 -name .env\\* ! -name .env.example)"; env -i HOME="$HOME" PATH="$PATH" VITE_API_URL="" VITE_MEMOLY_UI_VERSION=v2 VITE_MAX_BOT_USERNAME=OurMemoriesMaxBot bunx --no-install vite build --outDir "$1/site" >/dev/null; echo "$2" >"$1/site/preview-version.txt"; dir=$1; source=$2; shift 2; tar "$@" -C "$dir/site" -cf "$dir/site.tar" .; test -z "$(git status --porcelain)"; test "$(git rev-parse HEAD)" = "$source"'
  live('docker',[...runtime,runner,'sh','-ec',sh,'build',temp,p.source,...siteTarOptions])
  const file=join(output,'site.tar')
  docker('cp',runner+':'+temp+'/site.tar',file)
  docker('exec',runner,'node','-e',"require('fs').rmSync(process.argv[1],{recursive:true})",temp)
  const web=readFileSync(file)
  const backend=p.backend ? run('git',['--no-replace-objects','-c','core.autocrlf=false','archive','--format=tar',...dependencyArchives(p),p.source,'--',
    'backend/src','packages/contracts/src','deploy/test/preview.ts','deploy/test/profiles.html',...rolloutFiles(p)]) : Buffer.alloc(0)
  const data = Buffer.concat([web,backend])
  const manifest = Buffer.from(JSON.stringify({version:2,source:p.source,tree:p.tree,api:p.api,web:p.web,
    schema:p.schema,migration:p.migration,dependencies:p.dependencies,
    instance:p.instance,policy:p.policy,checked:proof.source,profile:p.profile,verifiedAt:proof.verifiedAt,
    issued:Date.now(),size:data.length,split:web.length,digest:hash(data),backend:p.backend}))
  live('git',['fetch','origin','main'])
  if (checkSource()!==p.policy || git('rev-parse','HEAD')!==p.source || git('rev-parse','origin/main')!==p.main) throw Error('Checkout moved')
  const envelope = Buffer.concat([signature(manifest),manifest,Buffer.from('\n'),data])
  const result = ssh('bash /opt/memoly-test/receive.sh publish',envelope)
  console.log(result)
  if (!result.endsWith('TEST '+p.source)) throw Error('No TEST acknowledgement')
  const current=state()
  if(current.web!==p.source || current.api!==(p.backend?p.source:p.api)) throw Error('Published versions do not match')
}
function reviewer(p) {
  if (p.profile !== 'full') return requireReview(p.review)
  const receipt = realpathSync(process.env.MEMOLY_RELEASE_REVIEW || join(home,'full-review.txt'))
  const root = realpathSync(process.cwd()).toLowerCase()
  if (receipt.toLowerCase().startsWith(root+'\\')) throw Error('Review must be external')
  const rows = readFileSync(receipt,'utf8').trimEnd().split(/\r?\n/)
  if (rows.length!==4 || rows[0]!=='RELEASE_KEY='+p.review || !/^REVIEWER_ID=[a-zA-Z0-9._@/-]{3,120}$/.test(rows[1]) ||
      rows[2]!=='REVIEWED_SHA='+p.source || rows[3]!=='OPEN_P0_P1_P2=0' ||
      ['self','unknown','none','author',git('log','-1','--format=%ae').toLowerCase(),
        git('log','-1','--format=%an').toLowerCase()].includes(rows[1].slice(12).toLowerCase()))
    throw Error('Independent review of this exact protected source required')
  return rows[1].slice(12)
}
function release() {
  const policy=checkSource()
  live('git',['fetch','origin','main'])
  const base=state()
  const p={...plan(base,action==='content'),instance:base.instance,policy}
  if(p.paths.some(s=>s.startsWith('deploy/test/'))) p.productionBases=base.prod.join(':')
  console.log(JSON.stringify(p,null,2))
  if (action==='plan' || ['docs','current'].includes(p.profile)) return
  if (p.special.length && !p.migration && !p.dependencies) throw Error('Dedicated migration, configuration or dependency rollout required: '+p.special.join(', '))
  if (p.source===p.web && (!p.backend || p.source===p.api)) {console.log('TEST already current');return}
  const cache=join(home,'receipt.json')
  let proof
  if (existsSync(cache)) {
    const {value,sig}=JSON.parse(readFileSync(cache,'utf8'))
    if (verify(null,Buffer.from(value),createPublicKey(key()),Buffer.from(sig,'base64'))) {
      const previous=JSON.parse(value)
      const age=Date.now()-previous.verifiedAt
      if (Number.isSafeInteger(previous.verifiedAt) && age>=0 && age<86400000 && matches(previous,p)) proof=previous
    }
  }
  if (!proof && p.profile==='full' && action!=='check') throw Error('Missing matching verification. Run TEST check first.')
  if (!proof && p.review) {p.reviewer=reviewer(p);console.log('Independent review:',p.reviewer)}
  const password=sync(p)
  if (!proof) {
    const started=verifySource(p,password,base.prod)
    if (checkSource()!==policy || git('rev-parse','HEAD')!==p.source || git('rev-parse','origin/main')!==p.main) throw Error('Source changed')
    proof={...p,verifiedAt:started ?? Date.now()}
    const value=JSON.stringify(proof)
    writeFileSync(cache,JSON.stringify({value,sig:signature(Buffer.from(value)).toString('base64')}),{mode:0o600})
  } else console.log('Exact verified tree',proof.source,p.source,p.tree)
  if (action==='check') return
  if (p.profile==='full' && p.source!==p.main) throw Error('Protected TEST release requires the reviewed merge in origin/main')
  artifact(p,proof)
}
try {
  mkdirSync(lock)
  try {release()} finally {
    try {
      if(startedRunner) docker('stop','-t','5',runner)
      if(startedDb) docker('stop','-t','12',pg)
    } finally {rmSync(lock,{recursive:true})}
  }
} finally {rmSync(output,{recursive:true,force:true})}
