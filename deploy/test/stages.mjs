// Trusted TEST publisher only. The runner receives one command at a time, never
// a receipt, private key or an option to choose which checks count as complete.
import { changedPaths, planFor, selectProfile } from '../../scripts/verify-local.mjs'
import { git, hash, catalogs } from './policy.mjs'

const lifetime = 86_400_000
export function fullStages(p, prod) {
  if (p.profile !== 'full') throw Error('Expected TEST FULL')
  let base = p.main
  let paths = p.paths
  if (paths.some(path => path.startsWith('deploy/test/'))) {
    if (prod.length !== 2) throw Error('Both production bases required')
    const cumulative = changedPaths(...prod)
    if (selectProfile(cumulative).profile !== 'full') throw Error('Expected cumulative FULL')
    base = cumulative.base
    paths = [...new Set([...paths, ...cumulative.paths])].sort()
    for (const ref of cumulative.bases) git('diff','--check',ref,p.source)
  }
  const commands = planFor('full',paths,base).map(([name,[bin,args]]) =>
    [name,[bin === 'python' ? 'python3' : bin,args]])
  if (p.paths.includes(catalogs[0])) commands.push(['Question catalog tests',['bun',['test','backend/src/modules/max/application/question-picker.test.ts']]])
  if (p.paths.includes(catalogs[1])) commands.push(['First year catalog tests',['bun',['test','webapp/tests/first-year.test.ts']]])
  return [
    ['TEST publisher tests',['bun',['test','deploy/test/release.test.mjs']]],
    ['TEST receiver',['python3',['-B','deploy/test/receiver_test.py']]],
    ...commands,
  ]
}

// Project complete Git entries (mode, object ID and path), never just file names.
// Only known independent source roots may be absent from an input. Shared
// contracts, tools, configs, migrations, lockfiles and unknown paths always count.
const web = ['webapp/src/','webapp/e2e/','webapp/tests/']
const site = ['website/src/','website/tests/']
const server = ['backend/src/']
const independent = new Map([
  ['TEST publisher tests',[...web,...site,...server]],
  ['TEST receiver',[...web,...site,...server]],
  ['Architecture boundaries',['webapp/e2e/','webapp/tests/','website/tests/']],
  ['Shared contracts typecheck',[...web,...site,...server]],
  ['MAX and platform-neutral shared contract tests',[...web,...site,...server]],
  ['Backend typecheck',[...web,...site]],
  ['Backend unit tests (MAX/platform-neutral catalog)',[...web,...site]],
  ['Web app typecheck',site], // e2e also imports backend sources
  ['Web app lint',[...site,...server]],
  ['Web app production build',[...site,...server,'webapp/e2e/','webapp/tests/']],
  ['Web app unit tests',site],
  ['Website typecheck and build',[...web,...server]],
  ['Website production build',[...web,...server]],
  ['Website boundary tests',[...web,...server]],
])
export function stageInputs(stages, entries) {
  const rows = entries.split('\0').filter(Boolean)
  if (!rows.length || rows.some(row=>!/^\d{6} (blob|commit) [a-f0-9]{40}\t/.test(row))) throw Error('Invalid TEST tree')
  return stages.map(([name])=>{
    const exclude=independent.get(name) ?? []
    return hash(rows.filter(row=>{
      const path=row.slice(row.indexOf('\t')+1)
      return catalogs.includes(path) || !row.startsWith('100644 blob ') || !exclude.some(dir=>path.startsWith(dir))
    }).join('\0'))
  })
}

// Only the trusted signer calls this with verified previous state. No CLI
// input may mark a step complete. Retain later independent results across
// another failure while a changed earlier step is being retried.
export function runStages({ binding, stages, source, tree, inputs, previous, run, save, now = Date.now }) {
  if (!stages.length || !binding || !source || !tree || inputs?.length!==stages.length) throw Error('Missing TEST verification plan')
  const context = hash(JSON.stringify([binding,stages]))
  const start = now()
  const resume = previous?.purpose === 'TEST-stages-v1' && previous.context === context &&
    Number.isSafeInteger(previous.started) && start >= previous.started && start - previous.started < lifetime
  if (resume && (!Array.isArray(previous.passed) || previous.passed.length!==stages.length)) throw Error('Invalid TEST checkpoint')
  const passed=stages.map((_,i)=>{
    const old=resume && previous.passed[i]
    return old && old.input===inputs[i] && old.source && old.tree ? old : null
  })
  const started = resume ? previous.started : start
  const record=()=>save({purpose:'TEST-stages-v1',context,started,source,tree,passed:[...passed]})
  for (const [i,stage] of stages.entries()) {
    if (passed[i]) {
      console.log('TEST retained (same inputs)',stage[0],passed[i].source)
      continue
    }
    try { run(stage) } catch (error) { record(); throw error }
    const elapsed = now() - started
    if (elapsed < 0 || elapsed >= lifetime) throw Error('TEST verification expired')
    passed[i]={input:inputs[i],source,tree}
    record()
  }
  if (passed.some((entry,i)=>!entry || entry.input!==inputs[i])) throw Error('Incomplete TEST evidence')
  return started
}
