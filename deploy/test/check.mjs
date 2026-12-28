// Runs in the disconnected-from-SSH build container. No deploy credentials here.
import { execFileSync } from 'node:child_process'
import { executePlan, planFor } from '../../scripts/verify-local.mjs'
import { git, plan, catalogs } from './policy.mjs'

const [api, web, head, main, profile, dbName, prodBackend, prodWeb] = process.argv.slice(2)
const p = plan({api,web})
if (p.source !== head || p.main !== main || p.profile !== profile) throw Error('Different CHECK inputs')
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio:'inherit' })
for (const base of new Set([api,web,main])) run('git','diff','--check',base,head)
if (['standard','full'].includes(profile)) {
  const u = new URL(process.env.TEST_DATABASE_URL)
  if (u.hostname !== '127.0.0.1' || u.pathname !== '/' + dbName || !/^preview_[0-9a-f]{16}_test$/.test(dbName)) throw Error('Expected isolated test database')
  run('bun','run','--cwd','backend','prisma:generate')
  run('bun','run','--cwd','backend','prisma:deploy')
}
if (profile === 'full') {
  run('bun','test','deploy/test/release.test.mjs')
  run('python3','-B','deploy/test/receiver_test.py')
}
if (profile === 'full' && prodBackend && prodWeb) {
  // For a protected rollout of the publisher itself, check the cumulative release as well.
  run('node','scripts/release-plan.mjs','plan',prodBackend,prodWeb)
  run('node','scripts/release-plan.mjs','check',prodBackend,prodWeb,'full')
} else if (['standard','full'].includes(profile)) {
  const checks = planFor(profile,p.paths,main)
  const results = executePlan(checks)
  if (!checks.length || checks.length !== results.length || results.some(r => r.status !== 0)) throw Error('TEST verification failed')
} else if (!['fast','content'].includes(profile)) throw Error('No executable preview plan')
if (p.paths.includes(catalogs[0])) run('bun','test','backend/src/modules/max/application/question-picker.test.ts')
if (p.paths.includes(catalogs[1])) run('bun','test','webapp/tests/first-year.test.ts')
if (git('status','--porcelain') || git('rev-parse','HEAD') !== head || git('rev-parse','origin/main') !== main) throw Error('Source changed during verification')
console.log('TEST checks passed', profile, head)
