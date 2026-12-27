#!/usr/bin/env node
// Local planner only. Never contacts a host, writes a receipt or deploys.
import { execFileSync, spawnSync } from 'node:child_process'
import { changedPaths, explainChanges, planFor, validateFrontendScope } from './verify-local.mjs'
import { fingerprint, installer, prepareBinding, withBinding, reviewKey, requireReview } from './release-risk.mjs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const usage = 'node scripts/release-plan.mjs <plan|prepare|check> <live-backend-sha> <live-webapp-sha> [planned paths for plan | expected fast/standard/full for check]'

function main([action, backend, web, ...extra]) {
  if (!['plan', 'check', 'prepare'].includes(action) || !backend || !web ||
    (action === 'prepare' && extra.length) || (action === 'check' && extra.length !== 1)) throw Error(usage)
  if (git('rev-parse', '--show-prefix') || git('status', '--porcelain')) throw Error('Run at the clean, committed repository root')
  const head = git('rev-parse', 'HEAD')
  const main = git('rev-parse', 'refs/remotes/origin/main')
  git('merge-base', '--is-ancestor', main, head)
  const { paths, facts, bases } = changedPaths(backend, web)
  console.log('Candidate', head, 'tree', git('rev-parse', 'HEAD^{tree}'))
  console.log('Backend', backend, 'webapp', web, 'main', main)
  if (action === 'plan') {
    for (const path of extra) {
      facts.delete(path)
      if (!paths.includes(path)) paths.push(path)
    }
  }
  if (!paths.length) {
    if (action !== 'plan') throw Error('No pending changes')
    console.log('No pending changes. No production deployment.')
    return
  }
  const { required, reasons } = explainChanges(paths, { facts })
  for (const item of reasons) console.log(item.profile, item.rule, item.path)
  if (required === 'review-required') throw Error('Unresolved scope. Review before running checks.')
  const test = paths.filter(p => p.startsWith('deploy/test/'))
  const product = paths.filter(p => !test.includes(p) && !/^(?:docs\/|AGENTS\.md$|README\.md$)/.test(p))
  if (test.length) console.log('TEST is separate. Never publish TEST assets to PROD.')
  let mode = product.length ? 'full' : 'none'
  if (product.some(p => p.startsWith('webapp/')) && product.every(p => p.startsWith('webapp/')) && required !== 'full') {
    validateFrontendScope(paths)
    mode = 'frontend'
  }
  const profile = mode === 'frontend' ? 'frontend' : required
  console.log('Checks:', profile, 'Production mode:', mode)
  if (mode === 'frontend') {
    console.log('Use the guarded FRONTEND command with both live bases, review receipts and browser journey in SELECTEL_RELEASE.md.')
    if (action !== 'plan') throw Error('Use the dedicated FRONTEND procedure')
    return
  }
  if (required === 'standard' || facts.has(installer)) console.log('Independent scope review required before merge. Protected semantics require FULL.')
  for (const [name] of planFor(required, paths, backend)) console.log('Check:', name)
  const binding = mode === 'full' && !(action === 'plan' && extra.length) &&
    (required !== 'full' || !paths.includes(installer))
  let proposed
  let needsBinding = false
  if (binding) {
    const digest = fingerprint(head)
    const current = execFileSync('git', ['show', head + ':' + installer])
    proposed = withBinding(current, digest)
    needsBinding = !proposed.equals(current)
    console.log('Executable:', digest, needsBinding ? 'Review new recovery binding' : 'Exact row present. Host checks still required.')
  }
  const needsReview = required !== 'full' && (required === 'standard' || needsBinding || facts.has(installer))
  if (needsReview && !(action === 'plan' && extra.length)) {
    const key = reviewKey(bases, proposed)
    console.log('RELEASE_KEY=' + key)
    if (action === 'check') console.log('Reviewed by', requireReview(key))
  }
  if (action === 'plan') {
    console.log('Plan only. No tests or approvals.')
    return
  }
  if (action === 'prepare') {
    if (!binding || required === 'full' || paths.includes(installer)) throw Error('Manual recovery review required')
    if (needsBinding && prepareBinding(main, head, bases)) console.log('Prepared one unstaged binding. Review compatibility, commit and re-plan.')
    else console.log('No change needed.')
    return
  }
  if (profile !== extra[0]) throw Error('Profile mismatch. No tests started.')
  if (needsBinding && required !== 'full') throw Error('Review recovery compatibility and prepare the binding before checking')
  for (const ref of bases) git('diff', '--check', ref, head)
  if (git('rev-parse', 'HEAD') !== head || git('status', '--porcelain')) throw Error('Source changed during planning')
  const result = spawnSync(process.execPath, ['scripts/verify-local.mjs', '--base', backend, '--frontend-base', web], { stdio: 'inherit' })
  if (result.error || result.status !== 0) throw Error('Verification did not complete successfully')
  if (git('rev-parse', 'HEAD') !== head || git('status', '--porcelain') || git('rev-parse', 'origin/main') !== main) throw Error('Source or main changed during verification')
  console.log('Verified', head, 'for', backend, web, 'only. Release authorization and host checks remain separate.')
}

try { main(process.argv.slice(2)) } catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
