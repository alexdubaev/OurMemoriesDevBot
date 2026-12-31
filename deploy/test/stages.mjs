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

// A signed prefix cannot be used as a final release receipt. Bind even the
// commands and their order. A failure never extends the verified prefix.
export function runStages({ binding, stages, previous, run, save, now = Date.now }) {
  if (!stages.length || !binding) throw Error('Missing TEST verification plan')
  const context = hash(JSON.stringify([binding,stages]))
  const start = now()
  const resume = previous?.purpose === 'TEST-stage-prefix-v1' && previous.context === context &&
    Number.isSafeInteger(previous.started) && start >= previous.started && start - previous.started < lifetime
  let done = resume ? previous.done : 0
  if (!Number.isSafeInteger(done) || done < 0 || done > stages.length) throw Error('Invalid TEST checkpoint')
  const started = resume ? previous.started : start
  if (done) console.log('TEST verified stages retained:',done,'of',stages.length)
  for (;done < stages.length;done++) {
    run(stages[done])
    const elapsed = now() - started
    if (elapsed < 0 || elapsed >= lifetime) throw Error('TEST verification expired')
    save({purpose:'TEST-stage-prefix-v1',context,started,done:done+1})
  }
  return started
}
